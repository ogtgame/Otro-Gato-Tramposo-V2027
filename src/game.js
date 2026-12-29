import { deck, requiredCards } from './cards.js';

const TURN_MS = 60_000;
export const RECONNECT_MS = 90_000;

function shuffle(values) {
  const cards = [...values];
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

function draw(room, color) {
  if (!room.piles[color].length) room.piles[color] = shuffle(deck(room.expansions)[color]);
  return room.piles[color].pop();
}

export function newPlayer(name) {
  return { id: crypto.randomUUID(), token: crypto.randomUUID(), name, hand: [], score: 0,
    connection: null, expires: Date.now() + RECONNECT_MS };
}

export function createRoom(code, data, host) {
  const mode = data.mode === 'duel' ? 'duel' : 'classic';
  const limit = mode === 'duel' ? 2 : [3, 4, 6, 8].includes(data.maxPlayers) ? data.maxPlayers : 6;
  const target = [5, 7, 10].includes(data.targetScore) ? data.targetScore : 5;
  const expansions = [1, 2, 3].filter(id => Array.isArray(data.expansions) && data.expansions.includes(id));
  const room = { code, host: host.id, players: [host], mode, limit, target, expansions };
  reset(room);
  return room;
}
function reset(room) {
  Object.assign(room, { phase: 'lobby', piles: { black: [], white: [] }, round: 0,
    judge: null, black: null, answers: [], winner: null, deadline: null });
  for (const player of room.players) Object.assign(player, { hand: [], score: 0 });
}

function startRound(room) {
  const index = room.players.findIndex(p => p.id === room.judge);
  room.judge = room.players[(index + 1) % room.players.length].id;
  const text = draw(room, 'black');
  Object.assign(room, { phase: 'playing', black: { text, blanks: requiredCards(text) },
    round: room.round + 1, answers: [], winner: null });
  for (const p of room.players) {
    while (p.hand.length < 10) p.hand.push(draw(room, 'white'));
  }
  room.deadline = Date.now() + TURN_MS;
}

function answer(id, cards) {
  return { id: crypto.randomUUID(), author: id, cards };
}

function beginJudging(room) {
  if (room.mode === 'duel') {
    const human = room.answers[0].cards;
    const cards = human.map(() => draw(room, 'white'));
    // Las dos opciones deben poder distinguirse incluso si el mazo contiene duplicados.
    while (cards.every((text, i) => text === human[i])) cards[0] = draw(room, 'white');
    room.answers.push(answer(null, cards));
  }
  room.answers = shuffle(room.answers);
  room.phase = 'judging';
  room.deadline = Date.now() + TURN_MS;
}

function resolveRound(room, picked) {
  room.deadline = null;
  const responder = room.players.find(p => p.id !== room.judge);
  const winnerId = room.mode === 'duel' ? (picked.author ? room.judge : responder.id) : picked.author;
  const player = room.players.find(p => p.id === winnerId);
  player.score++;
  room.winner = { id: picked.id, playerName: player.name, cards: picked.cards, cat: picked.author === null };
  room.phase = player.score >= room.target ? 'game_over' : 'round_result';
}

export function finishTimedTurn(room) {
  if (room.phase === 'playing') {
    for (const p of room.players) {
      if (p.id === room.judge || room.answers.some(a => a.author === p.id)) continue;
      const cards = [];
      while (cards.length < room.black.blanks) {
        cards.push(p.hand.splice(Math.floor(Math.random() * p.hand.length), 1)[0]);
      }
      room.answers.push(answer(p.id, cards));
    }
    beginJudging(room);
  } else if (room.phase === 'judging') {
    resolveRound(room, room.answers[Math.floor(Math.random() * room.answers.length)]);
  }
}
export function stateFor(room, viewer) {
  const revealed = ['round_result', 'game_over'].includes(room.phase);
  const players = room.players.map(p => ({
    id: p.id, name: p.name, score: p.score, connected: !!p.connection,
    isHost: p.id === room.host, isJudge: p.id === room.judge,
    hasSubmitted: room.answers.some(a => a.author === p.id),
  }));
  const visibleAnswers = room.answers.map(a => ({
    id: a.id, cards: a.cards,
    ...(revealed ? { author: players.find(p => p.id === a.author)?.name ?? 'El Gato' } : {}),
  }));
  const ranking = revealed ? [...players].sort((a, b) => b.score - a.score) : [];
  return {
    phase: room.phase, mode: room.mode, code: room.code, players, roundNumber: room.round,
    currentBlackCard: room.black, maxPlayers: room.limit, targetScore: room.target,
    deadline: room.deadline, submissionsCount: room.answers.filter(a => a.author).length,
    playerId: viewer.id, isHost: viewer.id === room.host, isJudge: viewer.id === room.judge, hand: viewer.hand,
    ...(room.phase === 'judging' || revealed ? { shuffledSubmissions: visibleAnswers } : {}),
    ...(revealed ? { roundWinner: room.winner, finalRanking: ranking, winner: ranking[0] } : {}),
  };
}

export function removePlayer(room, player) {
  room.players = room.players.filter(p => p.id !== player.id);
  if (!room.players.length) return;
  if (room.host === player.id) room.host = (room.players.find(p => p.connection) || room.players[0]).id;
  if (room.phase !== 'lobby') reset(room);
}

export function play(room, player, event, data) {
  switch (event) {
    case 'start_game':
      if (room.phase !== 'lobby' || room.host !== player.id) return false;
      if (room.players.length < (room.mode === 'duel' ? 2 : 3) || room.players.some(p => !p.connection)) {
        throw new Error('Faltan jugadores conectados para empezar.');
      }
      startRound(room);
      break;
    case 'submit_cards': {
      if (room.phase !== 'playing' || player.id === room.judge || room.answers.some(a => a.author === player.id)) return false;
      const cards = data?.cards;
      if (!Array.isArray(cards) || cards.length !== room.black.blanks) throw new Error('Revisá la cantidad de cartas.');
      const hand = [...player.hand];
      for (const card of cards) {
        const i = hand.indexOf(card);
        if (i < 0) throw new Error('Esa carta ya no está en tu mano.');
        hand.splice(i, 1);
      }
      player.hand = hand;
      room.answers.push(answer(player.id, cards));
      if (room.answers.length === room.players.length - 1) beginJudging(room);
      break;
    }
    case 'judge_pick': {
      if (room.phase !== 'judging' || room.judge !== player.id) return false;
      const picked = room.answers.find(a => a.id === data?.submissionId);
      if (!picked) return false;
      resolveRound(room, picked);
      break;
    }
    case 'next_round':
      if (room.phase !== 'round_result' || room.host !== player.id) return false;
      startRound(room);
      break;
    case 'restart_game':
      if (room.phase !== 'game_over' || room.host !== player.id) return false;
      reset(room);
      break;
    default: return false;
  }
  return true;
}
