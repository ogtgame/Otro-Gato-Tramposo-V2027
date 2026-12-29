'use strict';

const $ = id => document.getElementById(id);
let socket;
let retryTimer;
let retryDelay = 450;
let requestingSeat = false;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const modes = { classic: 'Mesa clásica', duel: 'Duelo de gatos' };
const invite = new URLSearchParams(location.search);
let mode = 'classic';
let current = 'menu';
let game = null;
let selection = [];
let tableVersion = '';
let session = readStorage(sessionStorage, 'ogt_seat', null);
let muted = readStorage(localStorage, 'ogt_muted', false);
let timer, toastTimer, audioContext;
let lastDeal = null;
let randomDeck;
let baseDeckRequest;
let expansionDeckRequest;
let drawCount = 0;
const flights = new Set();

function readStorage(storage, key, fallback) {
  try { return JSON.parse(storage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function store(storage, key, value) {
  try { if (value === null) storage.removeItem(key); else storage.setItem(key, JSON.stringify(value)); } catch {}
}
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.setAttribute('aria-hidden', 'true');
  svg.append(use);
  return svg;
}
function tone(frequency, duration = .07) {
  if (muted || !audioContext || audioContext.state !== 'running') return;
  const osc = audioContext.createOscillator(), gain = audioContext.createGain();
  const now = audioContext.currentTime;
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(frequency, now);
  osc.frequency.exponentialRampToValueAtTime(frequency * .7, now + duration);
  gain.gain.setValueAtTime(.06, now);
  gain.gain.exponentialRampToValueAtTime(.001, now + duration);
  osc.connect(gain).connect(audioContext.destination);
  osc.start(now); osc.stop(now + duration);
}
function unlockSound() {
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context || muted) return;
  try { audioContext ||= new Context(); audioContext.resume().catch(() => {}); } catch {}
}
document.addEventListener('pointerdown', unlockSound, { once: true });
document.addEventListener('keydown', unlockSound, { once: true });
function soundLabel() {
  $('sound').setAttribute('aria-pressed', String(!!muted));
  $('sound').setAttribute('aria-label', muted ? 'Activar efectos de sonido' : 'Silenciar efectos de sonido');
}
$('sound').onclick = () => {
  muted = !muted; store(localStorage, 'ogt_muted', muted); soundLabel();
  if (!muted) { unlockSound(); tone(570); }
};
soundLabel();

function toast(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message; $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3600);
}
function show(id) {
  if (current === id) return;
  cancelDeal();
  $(current).hidden = true;
  $(id).hidden = false;
  current = id;
  window.scrollTo(0, 0);
  const heading = $(id).querySelector('h1,h2');
  if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
}
const ageDialog = $('age');
ageDialog.close();
ageDialog.showModal();
ageDialog.addEventListener('cancel', event => event.preventDefault());
$('adult').onclick = () => {
  ageDialog.close();
  $('game-shell').inert = false;
  document.body.classList.remove('age-locked');
  const code = invite.get('sala') || invite.get('room');
  if (code && (!session || session.code !== code.toUpperCase())) {
    session = null;
    store(sessionStorage, 'ogt_seat', null);
    $('room-code').value = code.toUpperCase().slice(0, 4);
    show('join');
  } else {
    $('home').focus({ preventScroll: true });
  }
  if (session) resumeSeat(session);
};
$('minor').onclick = () => location.replace('https://www.google.com/');
document.querySelectorAll('.dismiss').forEach(button => { button.onclick = () => button.closest('dialog').close(); });
$('open-rules').onclick = () => $('rules').showModal();
function goHome() {
  if (game) return $('exit').showModal();
  if (location.search) history.replaceState(null, '', location.pathname);
  show('menu');
}
$('home').onclick = goHome;
document.querySelectorAll('.to-menu,.leave').forEach(button => button.onclick = goHome);
$('leave-confirm').onclick = () => {
  $('exit').close();
  clearTimeout(retryTimer);
  if (socket?.readyState === WebSocket.OPEN) send('leave_room');
  socket?.close();
  socket = null;
  session = null; game = null; selection = []; tableVersion = ''; lastDeal = null;
  store(sessionStorage, 'ogt_seat', null);
  clearInterval(timer);
  goHome();
};

function choices(id, name, values, chosen) {
  for (const value of values) {
    const label = el('label', 'choice'), input = el('input');
    Object.assign(input, { type: 'radio', name, value, checked: value === chosen });
    label.append(input, el('span', '', value)); $(id).append(label);
  }
}
choices('targets', 'target', [5, 7, 10], 5);
choices('limits', 'limit', [3, 4, 6, 8], 6);
const expansions = [
  ['👺', 'No se habla de política'],
  ['😏', 'El que escoge no coge'],
  ['⛪', 'En el nombre del padre'],
];
function renderExpansions(container) {
  expansions.forEach(([emoji, name], i) => {
    const label = el('label'), input = el('input');
    Object.assign(input, { type: 'checkbox', name: 'exp', value: i + 1 });
    label.className = 'expansion';
    const copy = el('span', 'exp-copy');
    copy.append(el('b', '', name), el('small', '', '50 cartas · 15 negras · 35 blancas'));
    const toggle = el('span', 'exp-toggle', 'Activar');
    input.onchange = () => { toggle.textContent = input.checked ? 'Activada ✓' : 'Activar'; };
    label.append(input, el('span', 'exp-emoji', emoji), copy, toggle);
    container.append(label);
  });
}
renderExpansions($('expansions'));
renderExpansions($('draw-expansions'));
function setup(chosen) {
  mode = chosen;
  const duel = mode === 'duel';
  $('setup-tag').textContent = duel ? '2 jugadores · Online' : '3–8 jugadores · Online';
  $('setup-title').textContent = modes[mode];
  $('setup-desc').textContent = duel ? 'El juez intenta reconocer la respuesta del rival entre dos jugadas. Si cae en la trampa del gato, el rival suma.' : 'Invitá a tus amigos, elijan sus respuestas y rótense para hacer de juez.';
  $('capacity').hidden = duel;
  show('setup');
}
document.querySelectorAll('[data-mode]').forEach(button => button.onclick = () => {
  if (button.dataset.mode === 'draw') { show('draw'); updatePiles(); }
  else setup(button.dataset.mode);
});
document.querySelectorAll('[data-join]').forEach(button => {
  button.onclick = () => show('join');
});
$('room-code').oninput = event => { event.target.value = event.target.value.toUpperCase(); };

function send(event, data) {
  if (socket?.readyState !== WebSocket.OPEN) return toast('Reconectando con la mesa…');
  socket.send(JSON.stringify({ event, data }));
}

async function requestSeat(path, data) {
  const response = await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  });
  const result = await response.json();
  if (!response.ok) {
    const e = new Error(result.message || 'No se pudo entrar a la sala.');
    e.status = response.status;
    throw e;
  }
  return result;
}

async function enterRoom(path, data) {
  if (requestingSeat || session) return;
  requestingSeat = true;
  const previousScreen = current;
  try {
    const seat = await requestSeat(path, data);
    if (current !== previousScreen) return;
    session = seat;
    store(sessionStorage, 'ogt_seat', seat);
    if (location.search) history.replaceState(null, '', location.pathname);
    openSocket(seat);
  } catch (e) { toast(e.status ? e.message : 'No se pudo conectar. Probá otra vez.'); }
  finally { requestingSeat = false; }
}
$('create-form').onsubmit = event => {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  enterRoom('/api/rooms', { mode, playerName: $('host-name').value, targetScore: Number(data.get('target')),
    maxPlayers: Number(data.get('limit')), expansions: data.getAll('exp').map(Number) });
};
$('join-form').onsubmit = event => {
  event.preventDefault();
  enterRoom('/api/rooms/' + encodeURIComponent($('room-code').value.trim().toUpperCase()) + '/join', { playerName: $('join-name').value });
};
$('start').onclick = () => send('start_game');
$('advance').onclick = () => send(game.phase === 'game_over' ? 'restart_game' : 'next_round');
$('copy').onclick = async () => {
  const url = new URL(location.pathname, location.origin); url.searchParams.set('sala', game.code);
  try { await navigator.clipboard.writeText(url.href); toast('Enlace copiado. ¡Invitá a la mesa!'); }
  catch { window.prompt('Copiá el enlace de la sala', url.href); }
};

function renderLobby(gs) {
  show('lobby'); tableVersion = ''; lastDeal = null; selection = [];
  $('lobby-mode').textContent = modes[gs.mode] + ' · A ' + gs.targetScore + ' puntos';
  $('lobby-code').textContent = gs.code;
  $('lobby-count').textContent = 'Jugadores · ' + gs.players.length + '/' + gs.maxPlayers;
  const rows = gs.players.map(p => {
    const row = el('li');
    row.append(el('b', '', p.name + (p.id === gs.playerId ? ' (vos)' : '')), el('small', '', !p.connected ? 'Reconectando' : p.isHost ? 'Anfitrión' : 'En la mesa'));
    return row;
  });
  $('players').replaceChildren(...rows);
  const min = gs.mode === 'duel' ? 2 : 3;
  const missing = Math.max(0, min - gs.players.filter(p => p.connected).length);
  const ready = !missing && gs.players.every(p => p.connected);
  $('start').hidden = !gs.isHost || !ready;
  $('lobby-wait').textContent = missing ? (missing === 1 ? 'Falta un jugador para empezar.' : 'Faltan ' + missing + ' jugadores para empezar.') : !ready ? 'Esperando que vuelva un jugador…' : gs.isHost ? 'Todos listos para el reparto.' : 'El anfitrión va a repartir las cartas.';
}

function cancelDeal() {
  for (const flight of flights) flight.cancel();
  flights.clear();
}
function animateDeal(source, targets) {
  if (reduceMotion.matches || !Element.prototype.animate) return;
  const origin = source.getBoundingClientRect();
  targets.forEach((node, i) => {
    const dest = node.getBoundingClientRect();
    // La carta viaja en el mismo sistema de coordenadas que la mesa al hacer scroll.
    const back = el('div', 'flying-back' + (source.id === 'draw-white' ? ' light' : ''));
    back.setAttribute('aria-hidden', 'true'); back.append(icon('claw'));
    Object.assign(back.style, { position: 'absolute', left: dest.left + scrollX + 'px', top: dest.top + scrollY + 'px',
      width: dest.width + 'px', height: dest.height + 'px' });
    document.body.append(back);
    const delay = i * 55;
    const from = 'translate(' + (origin.left - dest.left) + 'px,' + (origin.top - dest.top) + 'px) rotate(8deg) scale(' + (origin.width / dest.width) + ',' + (origin.height / dest.height) + ')';
    const travel = back.animate([{ transform: from, opacity: 0, offset: 0 }, { transform: from, opacity: 1, offset: .05 },
      { transform: 'rotate(-3deg) scale(.97)', opacity: 1, offset: .78 },
      { transform: 'perspective(560px) rotateY(88deg)', opacity: 1 }],
      { delay, duration: 350, easing: 'cubic-bezier(.22,.75,.28,1)', fill: 'backwards' });
    const face = node.animate([{ opacity: 0, transform: 'perspective(560px) rotateY(-84deg)' }, { opacity: 1, transform: 'none' }],
      { delay: delay + 330, duration: 155, easing: 'ease-out', fill: 'backwards' });
    flights.add(travel); flights.add(face);
    const clearBack = () => { back.remove(); flights.delete(travel); };
    travel.onfinish = clearBack; travel.oncancel = clearBack;
    face.onfinish = face.oncancel = () => flights.delete(face);
  });
}
function fillPrompt(node, text, cards = [], showBlanks = true) {
  const parts = text.split(/_{2,}/g);
  node.replaceChildren();
  parts.forEach((part, i) => {
    node.append(part);
    if (i === parts.length - 1) return;
    if (cards[i] !== undefined) node.append(el('mark', '', cards[i]));
    else if (showBlanks) { const blank = el('span', 'blank', ' '); blank.setAttribute('aria-label', 'espacio ' + (i + 1)); node.append(blank); }
  });
  if (parts.length === 1 && cards.length) node.append(' ', el('mark', '', cards[0]));
}
function whiteCard(text, label, button) {
  const card = el(button ? 'button' : 'article', 'white');
  card.append(el('small', '', label), el('span', '', text), icon('claw')); return card;
}
function handHead(title, subtitle) {
  const head = el('div', 'hand-head'), copy = el('div');
  copy.append(el('h3', '', title), el('p', '', subtitle));
  head.append(copy);
  return head;
}
function waitBlock(title, description) {
  const box = el('div', 'waiting'), img = el('img'), copy = el('div');
  img.src = 'img/gato2.webp'; img.alt = '';
  copy.append(el('h3', '', title), el('p', '', description)); box.append(img, copy); return box;
}
function refreshSelection(gs) {
  const hand = $('hand'), count = gs.currentBlackCard.blanks;
  Array.from(hand.children).forEach((card, i) => {
    const n = selection.indexOf(i);
    card.setAttribute('aria-pressed', String(n >= 0));
    card.firstChild.textContent = n >= 0 ? 'Jugada ' + (n + 1) : 'O.G.T. · Blanca';
  });
  $('submit').hidden = selection.length === 0;
  $('submit').disabled = selection.length !== count;
  $('submit').textContent = 'Enviar respuesta · ' + selection.length + '/' + count;
  fillPrompt($('prompt'), gs.currentBlackCard.text, selection.map(i => gs.hand[i]));
}
function renderHand(gs, body) {
  const count = gs.currentBlackCard.blanks;
  const head = handHead('Tu mano', count === 1 ? 'Elegí una blanca para responder.' : 'Elegí ' + count + ' blancas en el orden en que van.');
  const hand = el('div', 'hand'); hand.id = 'hand';
  gs.hand.forEach((text, i) => {
    const card = whiteCard(text, '', true);
    card.onclick = () => {
      const index = selection.indexOf(i);
      if (index >= 0) selection.splice(index, 1);
      else if (count === 1) selection = [i];
      else if (selection.length < count) selection.push(i);
      else return toast('Quitá una carta para cambiar el orden.');
      tone(520); refreshSelection(gs);
    };
    hand.append(card);
  });
  const submit = el('button', 'primary'); submit.id = 'submit';
  submit.onclick = () => send('submit_cards', { cards: selection.map(i => gs.hand[i]) });
  body.append(head, hand, submit); refreshSelection(gs);

}
function startClock(deadline) {
  clearInterval(timer);
  function tick() {
    const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    $('seconds').textContent = seconds + ' s';
    $('timer-bar').style.width = Math.min(100, seconds / 60 * 100) + '%';
  }
  tick(); timer = setInterval(tick, 250);
}
function renderTable(gs) {
  show('table');
  $('round').textContent = 'Ronda ' + gs.roundNumber;
  $('table-mode').textContent = modes[gs.mode] + ' · Sala ' + gs.code;
  $('scores').replaceChildren(...gs.players.map(p => el('span', 'score', p.name + (p.isJudge ? ' · Juez' : '') + ' · ' + p.score + (p.connected ? '' : ' · Reconectando'))));
  $('required').textContent = gs.currentBlackCard.blanks === 1 ? 'Jugá 1 blanca' : 'Jugá ' + gs.currentBlackCard.blanks + ' blancas';
  startClock(gs.deadline);
  const me = gs.players.find(p => p.id === gs.playerId);
  const key = [gs.code, gs.roundNumber, gs.phase, me.hasSubmitted].join('/');
  if (tableVersion === key) {
    if ($('response-count')) $('response-count').textContent = gs.submissionsCount + ' de ' + (gs.players.length - 1) + ' respuestas enviadas.';
    return;
  }
  cancelDeal(); tableVersion = key; selection = [];
  fillPrompt($('prompt'), gs.currentBlackCard.text);
  const body = $('turn-content'); body.replaceChildren();
  if (gs.phase === 'judging') {
    const duel = gs.mode === 'duel';
    const heading = gs.isJudge ? (duel ? '¿Cuál jugó tu rival?' : 'Elegí la más graciosa') : 'El juez está eligiendo';
    const head = handHead(heading, duel ? 'Una respuesta es del gato. La otra es del rival.' : 'Las respuestas están mezcladas.');
    const list = el('div', 'submission-list');
    gs.shuffledSubmissions.forEach((sub, i) => {
      const card = whiteCard(sub.cards.join('  /  '), 'Respuesta ' + (i + 1), gs.isJudge);
      if (gs.isJudge) card.onclick = () => send('judge_pick', { submissionId: sub.id });
      list.append(card);
    });
    body.append(head, list); animateDeal($('table-deck'), Array.from(list.children));
  } else if (gs.isJudge || me.hasSubmitted) {
    const box = waitBlock(gs.isJudge ? 'Sos el juez de esta ronda' : 'Tu respuesta está en la mesa', '');
    const count = box.querySelector('p'); count.id = 'response-count';
    count.textContent = gs.submissionsCount + ' de ' + (gs.players.length - 1) + ' respuestas enviadas.';
    body.append(box);
  } else {
    renderHand(gs, body);
  }
  const roundKey = gs.code + '/' + gs.roundNumber;
  if (gs.phase === 'playing' && lastDeal !== roundKey) {
    lastDeal = roundKey;
    animateDeal($('table-deck'), [$('prompt-card'), ...body.querySelectorAll('.hand .white')]);
  }
}
function renderResult(gs) {
  const final = gs.phase === 'game_over', win = gs.roundWinner;
  const firstReveal = current !== 'result';
  show('result');
  $('result-kicker').textContent = modes[gs.mode] + ' · ' + (final ? 'Partida terminada' : 'Ronda ' + gs.roundNumber);
  $('winner').textContent = final ? '¡' + win.playerName + ' ganó la partida!' : 'Punto para ' + win.playerName;
  $('result-note').textContent = gs.mode === 'duel' ? (win.cat ? 'El juez eligió la del gato. El rival se lleva el punto.' : 'El juez reconoció la respuesta de su rival.') : 'La mesa ya tiene su respuesta ganadora.';
  fillPrompt($('filled'), gs.currentBlackCard.text, win.cards);
  $('answers').replaceChildren(...gs.shuffledSubmissions.map(s => {
    const row = el('div', 'played' + (s.id === win.id ? ' win' : ''));
    row.append(el('b', '', s.author + (s.id === win.id ? ' · Elegida' : '')), s.cards.join(' / ')); return row;
  }));
  $('ranking').replaceChildren(...gs.finalRanking.map(p => {
    const row = el('li'); row.append(el('b', '', p.name), el('span', '', p.score + ' / ' + gs.targetScore)); return row;
  }));
  $('advance').hidden = !gs.isHost;
  $('advance').textContent = final ? 'Jugar la revancha →' : 'Siguiente ronda →';
  $('result-wait').textContent = gs.isHost ? '' : 'Esperando al anfitrión…';
  if (firstReveal) {
    tone(740, .16);
    if (final && !reduceMotion.matches) celebrate();
  }
}

function celebrate() {
  const burst = el('div', 'confetti');
  burst.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 28; i++) {
    const piece = el('i');
    piece.style.left = Math.random() * 100 + '%';
    piece.style.animationDelay = Math.random() * .45 + 's';
    piece.style.setProperty('--drift', (Math.random() - .5) * 140 + 'px');
    burst.append(piece);
  }
  document.body.append(burst);
  setTimeout(() => burst.remove(), 2200);
}

function shuffled(cards) {
  const pile = [...cards];
  for (let i = pile.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1)); [pile[i], pile[j]] = [pile[j], pile[i]];
  }
  return pile;
}
async function fetchCards(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('No se pudo cargar el mazo.');
  return response.json();
}

async function loadRandomDeck() {
  const selected = Array.from($('draw-expansions').querySelectorAll('input:checked'), input => input.value);
  const key = selected.join(',');
  if (randomDeck?.key === key) return;

  baseDeckRequest ||= fetchCards('/api/mazo').catch(error => { baseDeckRequest = null; throw error; });
  if (selected.length) {
    expansionDeckRequest ||= fetchCards('expansiones.json').catch(error => { expansionDeckRequest = null; throw error; });
  }
  const [base, extras] = await Promise.all([baseDeckRequest, selected.length ? expansionDeckRequest : null]);
  const source = { black: [...base.black], white: [...base.white] };
  for (const id of selected) {
    const pack = extras[id];
    for (const text of pack.black) {
      source.black.push({ text, blanks: Math.max(1, text.split(/_{2,}/g).length - 1) });
    }
    source.white.push(...pack.white);
  }
  randomDeck = { key, source, black: [], white: [] };
}
function take(color) {
  if (!randomDeck[color].length) randomDeck[color] = shuffled(randomDeck.source[color]);
  return randomDeck[color].pop();
}
let blackDraw = null;
let whiteDraws = [];
let drawingBlack = false;

function updatePiles() {
  const remaining = blackDraw ? blackDraw.blanks - whiteDraws.length : 0;
  $('draw-black').disabled = drawingBlack || remaining > 0;
  $('draw-white').disabled = remaining === 0;
  let message = 'Tocá el mazo negro para empezar.';
  if (blackDraw) {
    const instruction = remaining ? 'Sacá ' + (remaining === 1 ? 'una blanca.' : remaining + ' blancas, de a una.') : 'Frase completa. Tocá el negro para otra tirada.';
    message = 'Tirada ' + drawCount + ' · ' + instruction;
  }
  $('draw-status').textContent = message;
}

$('draw-black').onclick = async () => {
  if ($('draw-black').disabled) return;
  drawingBlack = true;
  updatePiles();
  try {
    await loadRandomDeck();
    if (current !== 'draw') return;
    cancelDeal();
    blackDraw = take('black');
    whiteDraws = [];
    drawCount++;
    const question = el('article', 'question');
    const label = el('div', 'paper-label');
    label.append(icon('claw'), 'Carta negra');
    const phrase = el('p');
    phrase.id = 'draw-phrase';
    fillPrompt(phrase, blackDraw.text);
    question.append(label, phrase);
    $('draw-cards').replaceChildren(question, el('div', 'draw-whites'));
    animateDeal($('draw-black'), [question]);
    tone(410);
  } catch { toast('No se pudo cargar el mazo. Volvé a intentar.'); }
  finally { drawingBlack = false; updatePiles(); }
};

$('draw-white').onclick = () => {
  if (!blackDraw || whiteDraws.length >= blackDraw.blanks) return;
  whiteDraws.push(take('white'));
  const card = whiteCard(whiteDraws.at(-1), 'Blanca ' + whiteDraws.length + ' de ' + blackDraw.blanks, false);
  $('draw-cards').querySelector('.draw-whites').append(card);
  fillPrompt($('draw-phrase'), blackDraw.text, whiteDraws);
  animateDeal($('draw-white'), [card]);
  tone(520);
  updatePiles();
};

function resetSeat(message) {
  clearTimeout(retryTimer);
  clearInterval(timer);
  session = null; game = null; socket = null;
  selection = []; tableVersion = ''; lastDeal = null;
  store(sessionStorage, 'ogt_seat', null);
  show('menu');
  toast(message);
}

function scheduleRetry(seat) {
  if (session !== seat) return;
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => resumeSeat(seat), retryDelay + Math.random() * 200);
  retryDelay = Math.min(5000, retryDelay * 2);
}

async function resumeSeat(seat) {
  if (session !== seat) return;
  try {
    await requestSeat('/api/rooms/' + encodeURIComponent(seat.code) + '/resume', { token: seat.token });
    if (session === seat) openSocket(seat);
  } catch (e) {
    if (session !== seat) return;
    if (e.status === 403 || e.status === 404) resetSeat(e.message);
    else scheduleRetry(seat);
  }
}

function openSocket(seat) {
  const address = new URL('/api/rooms/' + seat.code + '/socket', location.origin);
  address.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(address.href, 'ogt.' + seat.token);
  socket = ws;
  ws.onmessage = ({ data }) => {
    if (socket !== ws || session !== seat) return;
    const packet = JSON.parse(data);
    if (packet.event === 'notice') return toast(packet.data);
    if (packet.event === 'room_error') return toast(packet.data.message);
    if (packet.event !== 'game_state') return;
    retryDelay = 450;
    game = packet.data;
    clearInterval(timer);
    if (game.phase === 'lobby') renderLobby(game);
    else if (game.phase === 'playing' || game.phase === 'judging') renderTable(game);
    else renderResult(game);
  };
  ws.onclose = ({ code }) => {
    if (socket !== ws || session !== seat) return;
    if (code === 4001) return resetSeat('La mesa está abierta en otra pestaña.');
    if (game) toast('Reconectando con la mesa…');
    scheduleRetry(seat);
  };
}
