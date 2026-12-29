import { DurableObject } from 'cloudflare:workers';
import { deck, requiredCards } from './cards.js';
import { createRoom, newPlayer, play, stateFor, removePlayer, finishTimedTurn, RECONNECT_MS } from './game.js';

function json(value, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}
const error = (message, status) => json({ message }, status);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/mazo' && request.method === 'GET') {
      const { black, white } = deck();
      return Response.json({ black: black.map(text => ({ text, blanks: requiredCards(text) })), white });
    }
    if (url.pathname === '/sitemap.xml') {
      const paths = ['/', '/privacidad', '/terminos', '/contacto'];
      const entries = paths.map(path => '<url><loc>' + url.origin + path + '</loc></url>');
      return new Response('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + entries.join('') + '</urlset>',
        { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
    }
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) return error('Origen de sala inválido.', 403);

    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      const data = await request.json().catch(() => null);
      if (!data || typeof data.playerName !== 'string') return error('Ingresá tu nombre.', 400);
      for (let attempt = 0; attempt < 12; attempt++) {
        const code = crypto.randomUUID().slice(0, 4).toUpperCase();
        const room = env.ROOMS.get(env.ROOMS.idFromName(code));
        const response = await room.fetch('https://room/init/' + code, { method: 'POST', body: JSON.stringify(data) });
        if (response.status !== 409) return response;
      }
      return error('No se pudo reservar una sala. Intentá de nuevo.', 503);
    }

    const route = /^\/api\/rooms\/([A-F0-9]{4})\/(join|resume|socket)$/.exec(url.pathname);
    if (!route) return error('Sala no encontrada. Revisá el código.', 404);
    const [, code, action] = route;
    const isSocket = action === 'socket';
    if (request.method !== (isSocket ? 'GET' : 'POST')) return error('Método inválido.', 405);
    if (isSocket && request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return error('Se necesita WebSocket.', 426);
    return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(request);
  }
};

function emit(ws, event, data) {
  try { ws.send(JSON.stringify({ event, data })); } catch { /* El cierre libera la reserva mediante webSocketClose. */ }
}

export class GameRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    ctx.blockConcurrencyWhile(async () => {
      this.room = await ctx.storage.get('room');
      if (!this.room) return;
      const live = new Set(ctx.getWebSockets().map(ws => ws.deserializeAttachment()?.connection));
      let changed = false;
      for (const p of this.room.players) {
        if (p.connection && !live.has(p.connection)) {
          p.connection = null;
          p.expires = Date.now() + RECONNECT_MS;
          changed = true;
        }
      }
      if (changed) await this.save();
    });
  }

  async save() {
    const room = this.room;
    if (!room?.players.length) {
      this.room = null;
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      return;
    }
    const times = [room.deadline, ...room.players.map(p => p.expires)].filter(Number.isFinite);
    await Promise.all([
      this.ctx.storage.put('room', room),
      times.length ? this.ctx.storage.setAlarm(Math.min(...times)) : this.ctx.storage.deleteAlarm()
    ]);
  }

  owner(ws) {
    const connection = ws.deserializeAttachment()?.connection;
    return this.room?.players.find(p => p.connection && p.connection === connection);
  }
  broadcast(notice) {
    for (const ws of this.ctx.getWebSockets()) {
      const p = this.owner(ws);
      if (!p) continue;
      if (notice) emit(ws, 'notice', notice);
      emit(ws, 'game_state', stateFor(this.room, p));
    }
  }
  async advanceTime() {
    const room = this.room;
    if (!room) return;
    const now = Date.now();
    const expired = room.players.filter(p => p.expires && p.expires <= now);
    for (const p of expired) removePlayer(room, p);
    const timedOut = room.players.length && room.deadline && room.deadline <= now;
    if (timedOut) finishTimedTurn(room);
    if (expired.length || timedOut) {
      await this.save();
      this.broadcast(expired.length ? 'Venció la reserva de un jugador.' : null);
      return true;
    }
    return false;
  }
  async alarm() {
    const advanced = await this.advanceTime();
    if (!advanced && this.room) await this.save();
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    const data = request.method === 'POST' ? await request.json().catch(() => null) : null;
    await this.advanceTime();
    const init = path.startsWith('/init/');
    if (!init && !this.room) return error('Sala no encontrada. Revisá el código.', 404);
    if (path.endsWith('/socket')) return this.attach(request);
    if (path.endsWith('/resume')) {
      const p = this.room.players.find(p => p.token === data?.token);
      return p ? json({ code: this.room.code, token: p.token, name: p.name }) : error('La reserva de tu lugar venció.', 403);
    }
    const name = typeof data?.playerName === 'string' ? data.playerName.trim().slice(0, 20) : '';
    if (!name) return error('Ingresá tu nombre.', 400);
    const p = newPlayer(name);
    if (init) {
      if (this.room) return error('Código ocupado.', 409);
      this.room = createRoom(path.split('/').pop(), data, p);
    } else {
      if (this.room.phase !== 'lobby') return error('La partida ya comenzó.', 409);
      if (this.room.players.length >= this.room.limit) return error('La sala está llena.', 409);
      if (this.room.players.some(other => other.name.toLowerCase() === name.toLowerCase())) return error('Ese nombre ya está en uso.', 409);
      this.room.players.push(p);
    }
    await this.save();
    return json({ code: this.room.code, token: p.token, name: p.name }, 201);
  }

  async attach(request) {
    const protocol = request.headers.get('Sec-WebSocket-Protocol') || '';
    const p = this.room.players.find(p => protocol === 'ogt.' + p.token);
    if (!p) return error('La reserva de tu lugar venció.', 403);
    const previous = this.ctx.getWebSockets(p.id);
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [p.id]);
    p.connection = crypto.randomUUID();
    p.expires = null;
    server.serializeAttachment({ connection: p.connection });
    for (const ws of previous) ws.close(4001, 'Asiento abierto en otra pestaña');
    await this.save();
    this.broadcast();
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': protocol } });
  }

  async webSocketMessage(ws, message) {
    await this.advanceTime();
    const p = this.owner(ws);
    if (!p || typeof message !== 'string' || message.length > 4096) return;
    let packet;
    try { packet = JSON.parse(message); } catch { return; }
    if (packet?.event === 'leave_room') {
      const active = this.room.phase !== 'lobby';
      removePlayer(this.room, p);
      await this.save();
      ws.close(1000, 'Saliste de la sala');
      this.broadcast(active ? 'Un jugador salió. Pueden armar otra partida en esta sala.' : null);
      return;
    }
    let changed;
    try { changed = play(this.room, p, packet?.event, packet?.data); }
    catch (e) { emit(ws, 'room_error', { message: e.message }); return; }
    if (changed) { await this.save(); this.broadcast(); }
  }

  async webSocketClose(ws) {
    ws.close(1000, 'Conexión cerrada');
    const p = this.owner(ws);
    if (!p) return;
    p.connection = null;
    p.expires = Date.now() + RECONNECT_MS;
    await this.save();
    this.broadcast();
  }
  async webSocketError(ws) { await this.webSocketClose(ws); }
}
