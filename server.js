// 더 지니어스 좀비게임 - 서버 (외부 패키지 없음, Node 18+)
// 게임 상태와 타이머는 모두 서버에 있으므로 휴대폰 화면을 꺼도 게임은 계속 진행됩니다.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const MAX_PLAYERS = 10;
const MIN_PLAYERS = 6;
const CURE_WINDOW_MS = 5 * 60 * 1000;

// ───────────────────────── 게임 상태 ─────────────────────────
let game;
function newGame(keepPlayers) {
  const prev = game;
  game = {
    phase: 'lobby', // lobby | round | break | ended
    hostId: prev && keepPlayers ? prev.hostId : null,
    settings: prev ? prev.settings : { zombies: 2, roundMin: 20, rounds: 3, minPlayers: MIN_PLAYERS },
    round: 0,
    roundEndsAt: 0,
    players: [],
    pending: [], // 터치 요청 {id, from, to, at}
    lastRoundResult: null,
    endResult: null,
  };
  if (prev && keepPlayers) {
    game.players = prev.players.map((p) => freshPlayer(p.id, p.token, p.name, p.code));
  }
}
function freshPlayer(id, token, name, code) {
  return {
    id, token, name, code,
    role: 'human', original: false,
    infectedAt: null, cureUsed: false, cureRefAt: null, notouchKnown: false,
    score: 0, touchedWith: [], roundTouches: 0,
    inbox: [],
  };
}
newGame(false);

const rid = (n = 8) => crypto.randomBytes(n).toString('hex');
const byId = (id) => game.players.find((p) => p.id === id);
const byToken = (t) => game.players.find((p) => p.token === t);
const now = () => Date.now();

function notify(p, type, data = {}) {
  p.inbox.push({ id: rid(4), type, data, at: now() });
}

function canCure(p, t = now()) {
  return p.role === 'zombie' && !p.original && !p.cureUsed && p.infectedAt && t <= p.infectedAt + CURE_WINDOW_MS;
}

function infect(p, reason) {
  p.role = 'zombie';
  p.infectedAt = now();
  // 터치로 감염된 경우 본인도 알 수 없음. 라운드 종료 시 미터치로 좀비가 된 경우만 알림(규칙상 본인이 알 수 있음)
  if (reason === 'notouch') {
    p.notouchKnown = true;
    p.cureRefAt = p.infectedAt;
    notify(p, 'notouch', { canCure: !p.cureUsed });
  }
}

function counts() {
  const zombies = game.players.filter((p) => p.role === 'zombie').length;
  return { humans: game.players.length - zombies, zombies };
}

// ───────────────────────── 진행 로직 ─────────────────────────
function startGame() {
  const n = game.players.length;
  const z = Math.max(1, Math.min(game.settings.zombies, n - 1));
  const shuffled = [...game.players].sort(() => Math.random() - 0.5);
  // 더 확실한 섞기 (Fisher-Yates)
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  game.players.forEach((p) => Object.assign(p, freshPlayer(p.id, p.token, p.name, p.code)));
  shuffled.slice(0, z).forEach((p) => { p.role = 'zombie'; p.original = true; });
  game.players.forEach((p) => notify(p, 'role', { role: p.role, original: p.original, zombies: z, total: n }));
  game.endResult = null;
  game.lastRoundResult = null;
  startRound(1);
}

function startRound(r) {
  game.phase = 'round';
  game.round = r;
  game.roundEndsAt = now() + game.settings.roundMin * 60 * 1000;
  game.pending = [];
  game.players.forEach((p) => { p.roundTouches = 0; });
}

function endRound() {
  game.pending = [];
  game.players.forEach((p) => {
    if (p.roundTouches !== 0 || p.original) return;
    if (p.role === 'human') infect(p, 'notouch');
    else {
      // 이미 몰래 감염된 사람도 똑같은 알림을 받아야 감염 사실이 드러나지 않음
      p.notouchKnown = true;
      p.cureRefAt = now();
      notify(p, 'notouch', { canCure: !p.cureUsed });
    }
  });
  const c = counts();
  game.lastRoundResult = { round: game.round, ...c };
  game.players.forEach((p) => notify(p, 'roundEnd', { ...game.lastRoundResult, rounds: game.settings.rounds }));
  if (game.round >= game.settings.rounds) {
    // 마지막 라운드: 바로 결과 공개. 치료 가능 시간이 남아 있어도 지금 좀비면 좀비로 집계
    endGame();
    return;
  }
  game.phase = 'break';
  // 모두 좀비여도 치료제로 탈출할 수 있는 사람이 있으면 끝내지 않음 (tick에서 계속 확인)
  if (c.humans === 0 && !game.players.some((p) => canCure(p))) endGame();
}

function endGame() {
  game.phase = 'ended';
  game.pending = [];
  const allZombie = game.players.every((p) => p.role === 'zombie');
  const scores = game.players.map((p) => p.score);
  const max = Math.max(...scores);
  const min = Math.min(...scores);
  game.endResult = {
    allZombie,
    round: game.round,
    ...counts(),
    players: game.players
      .map((p) => ({
        id: p.id, name: p.name, original: p.original, role: p.role, score: p.score,
        winner: allZombie ? p.original : p.score === max,
        loser: !allZombie && p.score === min,
      }))
      .sort((a, b) => b.score - a.score),
  };
}

// 1초마다 시간 확인 (접속자가 없어도 서버는 계속 진행)
function tick() {
  let changed = false;
  if (game.phase === 'round' && now() >= game.roundEndsAt) {
    endRound();
    changed = true;
  }
  if (game.phase === 'grace' && now() >= game.graceEndsAt) {
    endGame();
    changed = true;
  }
  // 모두 좀비가 됐더라도 5분 안에 치료제를 쓸 수 있는 사람이 남아 있으면 게임을 끝내지 않음
  if ((game.phase === 'round' || game.phase === 'break') && game.players.length) {
    const allZ = game.players.every((p) => p.role === 'zombie');
    if (allZ && !game.players.some((p) => canCure(p))) {
      endGame();
      changed = true;
    }
  }
  if (changed) broadcast();
}
setInterval(tick, 1000);

// ───────────────────────── 액션 처리 ─────────────────────────
function err(msg) { const e = new Error(msg); e.user = true; throw e; }

function handle(body) {
  const { type } = body;
  if (type === 'join') return join(body);
  const me = byToken(body.token);
  if (!me) err('참가 정보가 없습니다. 다시 참가해주세요.');
  const isHost = game.hostId === me.id;

  switch (type) {
    case 'leave': {
      if (game.phase !== 'lobby') err('게임 중에는 나갈 수 없습니다.');
      game.players = game.players.filter((p) => p !== me);
      if (isHost) game.hostId = game.players[0] ? game.players[0].id : null;
      closeConnections(me.token);
      return {};
    }
    case 'kick': {
      if (!isHost) err('방장만 할 수 있습니다.');
      if (game.phase !== 'lobby') err('대기실에서만 내보낼 수 있습니다.');
      const t = byId(body.id);
      if (!t || t === me) err('대상을 찾을 수 없습니다.');
      game.players = game.players.filter((p) => p !== t);
      closeConnections(t.token);
      return {};
    }
    case 'settings': {
      if (!isHost) err('방장만 설정할 수 있습니다.');
      if (game.phase !== 'lobby') err('대기실에서만 설정할 수 있습니다.');
      const s = game.settings;
      const clamp = (v, a, b, d) => { v = parseInt(v, 10); return Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : d; };
      if (body.zombies !== undefined) s.zombies = clamp(body.zombies, 1, MAX_PLAYERS - 1, s.zombies);
      if (body.roundMin !== undefined) s.roundMin = clamp(body.roundMin, 1, 60, s.roundMin);
      if (body.rounds !== undefined) s.rounds = clamp(body.rounds, 1, 5, s.rounds);
      if (body.minPlayers !== undefined) s.minPlayers = clamp(body.minPlayers, 2, MAX_PLAYERS, s.minPlayers);
      return {};
    }
    case 'start': {
      if (!isHost) err('방장만 시작할 수 있습니다.');
      if (game.phase !== 'lobby') err('이미 게임이 진행 중입니다.');
      if (game.players.length < game.settings.minPlayers) err(`최소 ${game.settings.minPlayers}명이 필요합니다.`);
      if (game.settings.zombies >= game.players.length) err('좀비 수가 참가자 수보다 적어야 합니다.');
      startGame();
      return {};
    }
    case 'touchRequest': {
      if (game.phase !== 'round') err('라운드 진행 중에만 터치할 수 있습니다.');
      const to = byId(body.to);
      if (!to || to === me) err('대상을 찾을 수 없습니다.');
      if (me.touchedWith.includes(to.id)) err('이미 터치한 상대입니다.');
      if (game.pending.some((r) => r.from === me.id && r.to === to.id)) err('이미 요청을 보낸 상대입니다.');
      if (game.pending.some((r) => (r.from === to.id && r.to === me.id))) err(`${to.name}님이 이미 요청을 보냈습니다. 수락해주세요.`);
      game.pending.push({ id: rid(4), from: me.id, to: to.id, at: now() });
      return {};
    }
    case 'touchCancel': {
      game.pending = game.pending.filter((r) => !(r.id === body.reqId && r.from === me.id));
      return {};
    }
    case 'touchRespond': {
      const req = game.pending.find((r) => r.id === body.reqId && r.to === me.id);
      if (!req) err('요청이 만료되었습니다.');
      game.pending = game.pending.filter((r) => r !== req);
      const from = byId(req.from);
      if (!from) err('상대를 찾을 수 없습니다.');
      if (!body.accept) {
        notify(from, 'declined', { name: me.name });
        return {};
      }
      if (game.phase !== 'round') err('라운드가 끝났습니다.');
      if (me.touchedWith.includes(from.id)) err('이미 터치한 상대입니다.');
      doTouch(from, me);
      return {};
    }
    case 'useCure': {
      if (game.phase === 'lobby' || game.phase === 'ended') err('게임 중에만 사용할 수 있습니다.');
      if (me.cureUsed) err('치료제를 이미 사용했습니다.');
      // 감염 여부와 효과는 본인에게도 알려주지 않음 (최초 좀비·감염 안 된 인간은 효과 없이 소모)
      const works = canCure(me); // 사용 처리 전에 판정해야 함
      me.cureUsed = true;
      if (works) { me.role = 'human'; me.infectedAt = null; me.notouchKnown = false; }
      return {};
    }
    case 'ack': {
      me.inbox = me.inbox.filter((n) => n.id !== body.id);
      return {};
    }
    case 'nextRound': {
      if (!isHost) err('방장만 할 수 있습니다.');
      if (game.phase !== 'break') err('라운드 대기 중이 아닙니다.');
      startRound(game.round + 1);
      return {};
    }
    case 'endRoundNow': {
      if (!isHost) err('방장만 할 수 있습니다.');
      if (game.phase !== 'round') err('진행 중인 라운드가 없습니다.');
      endRound();
      return {};
    }
    case 'toLobby': {
      if (!isHost) err('방장만 할 수 있습니다.');
      newGame(true);
      game.players.forEach((p) => { p.inbox = []; });
      return {};
    }
    default:
      err('알 수 없는 요청입니다.');
  }
}

function doTouch(a, b) {
  a.roundTouches++; b.roundTouches++;
  a.cureRefAt = b.cureRefAt = now();
  a.touchedWith.push(b.id); b.touchedWith.push(a.id);
  game.pending = game.pending.filter((r) => !((r.from === a.id && r.to === b.id) || (r.from === b.id && r.to === a.id)));
  if (a.role === 'human' && b.role === 'human') {
    a.score++; b.score++;
  } else if (a.role === 'zombie' && b.role === 'human') {
    infect(b, 'touch');
  } else if (b.role === 'zombie' && a.role === 'human') {
    infect(a, 'touch');
  }
  // 결과와 상관없이 두 사람 모두 같은 알림만 받음
  notify(a, 'touched', { name: b.name });
  notify(b, 'touched', { name: a.name });
}

function join({ name, token, code }) {
  if (token) {
    const p = byToken(token);
    if (p) return { token: p.token };
  }
  name = String(name || '').trim().replace(/\s+/g, ' ');
  if (!name) err('닉네임을 입력해주세요.');
  if ([...name].length > 6) err('닉네임은 6자 이하로 입력해주세요.');
  const same = game.players.find((p) => p.name === name);
  if (game.phase !== 'lobby') {
    // 게임 중 재입장: 닉네임 + 재입장 코드
    if (same && String(code || '').trim() === same.code) return { token: same.token };
    if (same) err('재입장 코드가 맞지 않습니다.');
    err('게임이 이미 진행 중입니다. 기존 참가자는 닉네임과 재입장 코드를 입력하세요.');
  }
  if (same) {
    if (String(code || '').trim() === same.code) return { token: same.token };
    err('이미 사용 중인 닉네임입니다.');
  }
  if (game.players.length >= MAX_PLAYERS) err(`최대 ${MAX_PLAYERS}명까지 참가할 수 있습니다.`);
  const p = freshPlayer(rid(6), rid(16), name, String(crypto.randomInt(1000, 10000)));
  game.players.push(p);
  if (!game.hostId) game.hostId = p.id;
  return { token: p.token };
}

// ───────────────────────── 개인별 화면 데이터 ─────────────────────────
function viewFor(token) {
  const me = byToken(token);
  const base = {
    serverNow: now(),
    phase: game.phase,
    playerCount: game.players.length,
    maxPlayers: MAX_PLAYERS, minPlayers: game.settings.minPlayers,
  };
  if (!me) return { ...base, me: null };
  const t = now();
  return {
    ...base,
    settings: game.settings,
    round: game.round,
    roundEndsAt: game.roundEndsAt,
    graceEndsAt: game.graceEndsAt || 0,
    hostId: game.hostId,
    me: {
      id: me.id, name: me.name, code: me.code,
      isHost: game.hostId === me.id,
      // 터치 감염은 본인도 모르므로 '처음 배정된 정체'만 보냄
      role: game.phase === 'lobby' ? null : (me.original ? 'zombie' : 'human'),
      original: game.phase === 'lobby' ? false : me.original,
      knownZombie: game.phase !== 'lobby' && me.role === 'zombie' && me.notouchKnown,
      cureUsed: me.cureUsed,
      // 마지막 터치(또는 미터치로 좀비가 된 시점) 후 5분: 누구에게나 똑같이 보이므로 감염 여부가 드러나지 않음
      cureWindowEnd: !me.cureUsed && me.cureRefAt && t < me.cureRefAt + CURE_WINDOW_MS ? me.cureRefAt + CURE_WINDOW_MS : null,
      roundTouches: me.roundTouches,
      touchedWith: me.touchedWith,
    },
    players: game.players.map((p) => ({
      id: p.id, name: p.name,
      untouched: p.roundTouches === 0,
      online: (conns.get(p.token) || new Set()).size > 0,
    })),
    pendingOut: game.pending.filter((r) => r.from === me.id).map((r) => ({ id: r.id, to: r.to })),
    pendingIn: game.pending.filter((r) => r.to === me.id).map((r) => ({ id: r.id, from: r.from })),
    lastRoundResult: game.lastRoundResult,
    endResult: game.phase === 'ended' ? game.endResult : null,
    notice: me.inbox[0] || null,
  };
}

// ───────────────────────── SSE 실시간 연결 ─────────────────────────
const conns = new Map(); // token -> Set(res)
const anon = new Set();

function send(res, data) {
  try { res.write(`data: ${JSON.stringify(data)}\n\n`); } catch (e) { /* ignore */ }
}
let bTimer = null;
function broadcast() {
  if (bTimer) return;
  bTimer = setImmediate(() => {
    bTimer = null;
    for (const [token, set] of conns) {
      const v = viewFor(token);
      for (const res of set) send(res, v);
    }
    const v = viewFor(null);
    for (const res of anon) send(res, v);
  });
}
function closeConnections(token) {
  const set = conns.get(token);
  if (!set) return;
  for (const res of set) { send(res, viewFor(null)); }
}
setInterval(() => {
  for (const set of conns.values()) for (const res of set) { try { res.write(': ping\n\n'); } catch (e) {} }
  for (const res of anon) { try { res.write(': ping\n\n'); } catch (e) {} }
}, 20000);

// ───────────────────────── HTTP 서버 ─────────────────────────
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.webp': 'image/webp', '.png': 'image/png',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');
    const token = url.searchParams.get('token') || '';
    const known = token && byToken(token);
    if (known) {
      if (!conns.has(token)) conns.set(token, new Set());
      conns.get(token).add(res);
    } else anon.add(res);
    send(res, viewFor(known ? token : null));
    broadcast();
    req.on('close', () => {
      if (known) { const s = conns.get(token); if (s) { s.delete(res); if (!s.size) conns.delete(token); } }
      else anon.delete(res);
      broadcast();
    });
    return;
  }
  if (url.pathname === '/api' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1e5) req.destroy(); });
    req.on('end', () => {
      let out;
      try {
        tick();
        const body = JSON.parse(raw || '{}');
        out = { ok: true, ...handle(body) };
        broadcast();
      } catch (e) {
        if (!e.user) console.error(e);
        out = { ok: false, error: e.user ? e.message : '서버 오류가 발생했습니다.' };
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(out));
    });
    return;
  }
  if (url.pathname === '/ping') { res.writeHead(200); res.end('ok'); return; }

  // 정적 파일
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (e, data) => {
    if (e) { res.writeHead(404); res.end('Not found'); return; }
    const ext = path.extname(file);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.webp' ? 'public, max-age=86400' : 'no-cache',
    });
    res.end(data);
  });
});

server.listen(PORT, () => console.log(`좀비게임 서버 실행 중: http://localhost:${PORT}`));
