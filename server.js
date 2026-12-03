const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { Server } = require('socket.io');
const {
  generateRoomCode,
  createRoom,
  startRound,
  playCards,
  passTurn,
  callBluff,
  getClientState,
  decideBotMove,
  addLog,
} = require('./gameEngine');
const {
  startPistiRound,
  playPistiCard,
  decidePistiBotMove,
  getPistiClientState,
} = require('./pistiEngine');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
});

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

app.use('/api', (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const NOTES_FILE = path.join(__dirname, 'hatun-notes.json');
let hatunNotes = [];
try {
  if (fs.existsSync(NOTES_FILE)) {
    hatunNotes = JSON.parse(fs.readFileSync(NOTES_FILE, 'utf8')) || [];
  }
} catch {
  hatunNotes = [];
}

function saveHatunNotes() {
  try {
    fs.writeFileSync(NOTES_FILE, JSON.stringify(hatunNotes), 'utf8');
  } catch {
    // ignore disk errors
  }
}

app.get('/api/hatun-notes', (_req, res) => {
  res.json(hatunNotes);
});

app.post('/api/hatun-notes', (req, res) => {
  const w = String(req.body?.w || 'Anonim').trim().slice(0, 24) || 'Anonim';
  const t = String(req.body?.t || '').trim().slice(0, 400);
  if (!t) return res.status(400).json({ error: 'Mesaj boş olamaz.' });

  const note = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    w,
    t,
    d: new Date().toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' }),
  };
  hatunNotes.unshift(note);
  if (hatunNotes.length > 100) hatunNotes.length = 100;
  saveHatunNotes();
  res.status(201).json(hatunNotes);
});

app.get('/health', (_req, res) => {
  res.json({ ok: true, rooms: rooms.size });
});

const rooms = new Map(); // code -> room
const botTimers = new Map(); // code -> timeoutId
const BOT_NAMES = ['Blöf Botu', 'Kurnaz Bot', 'Poker Yüzü', 'As Botu'];

function createBotPlayer(room) {
  const used = new Set(room.players.map((p) => p.name));
  const baseName = BOT_NAMES.find((n) => !used.has(n)) || `Bot ${room.players.length}`;
  return {
    sessionId: 'bot_' + Math.random().toString(36).slice(2, 10),
    socketId: null,
    name: baseName,
    hand: [],
    score: 0,
    wins: 0,
    connected: true,
    isBot: true,
  };
}

function clearBotTimer(code) {
  const t = botTimers.get(code);
  if (t) {
    clearTimeout(t);
    botTimers.delete(code);
  }
}

function scheduleBotTurnIfNeeded(room, extraDelayMs = 0) {
  clearBotTimer(room.code);
  if (room.status !== 'playing') return;

  const current = room.players[room.turnIndex];
  if (!current || !current.isBot) return;

  const delay = 1150 + Math.floor(Math.random() * 550) + extraDelayMs;
  const timer = setTimeout(() => {
    botTimers.delete(room.code);
    const liveRoom = rooms.get(room.code);
    if (!liveRoom || liveRoom.status !== 'playing') return;

    const bot = liveRoom.players[liveRoom.turnIndex];
    if (!bot || !bot.isBot) return;

    if (liveRoom.gameType === 'pisti') {
      const cardId = decidePistiBotMove(liveRoom, bot);
      playPistiCard(liveRoom, bot.sessionId, cardId);
      broadcastRoom(liveRoom);
      return;
    }

    const move = decideBotMove(liveRoom, bot);
    let bluffDelay = 0;

    if (move.action === 'bluff') {
      callBluff(liveRoom, bot.sessionId);
      bluffDelay = 2400;
    } else if (move.action === 'play') {
      playCards(liveRoom, bot.sessionId, move.cardIds, move.declaredRank);
      if (Math.random() < 0.25) {
        io.to(liveRoom.code).emit('player_reaction', {
          sessionId: bot.sessionId,
          name: bot.name,
          emoji: '😏',
          text: 'Kesin doğru!',
          id: Date.now() + Math.random(),
        });
      }
    } else {
      passTurn(liveRoom, bot.sessionId);
    }

    broadcastRoom(liveRoom, bluffDelay);
  }, delay);

  botTimers.set(room.code, timer);
}

function broadcastRoom(room, botExtraDelayMs = 0) {
  for (const player of room.players) {
    if (player.socketId) {
      const payload =
        room.gameType === 'pisti'
          ? getPistiClientState(room, player.sessionId)
          : getClientState(room, player.sessionId);
      io.to(player.socketId).emit('room_state', payload);
    }
  }
  scheduleBotTurnIfNeeded(room, botExtraDelayMs);
}

function findRoomBySocket(socketId) {
  for (const room of rooms.values()) {
    const player = room.players.find((p) => p.socketId === socketId);
    if (player) return { room, player };
  }
  return null;
}

io.on('connection', (socket) => {
  socket.on('create_room', ({ name, sessionId }, cb) => {
    const cleanName = String(name || '').trim().slice(0, 20);
    if (!cleanName) return cb?.({ error: 'Lütfen bir isim gir.' });
    if (!sessionId) return cb?.({ error: 'Oturum kimliği eksik.' });

    let code = generateRoomCode();
    while (rooms.has(code)) {
      code = generateRoomCode();
    }

    const hostPlayer = {
      sessionId,
      socketId: socket.id,
      name: cleanName,
      hand: [],
      score: 0,
      wins: 0,
      connected: true,
      isBot: false,
    };

    const room = createRoom(code, hostPlayer);
    addLog(room, `${cleanName} odayı oluşturdu.`, 'system');
    rooms.set(code, room);
    socket.join(code);

    cb?.({ ok: true, code });
    broadcastRoom(room);
  });

  socket.on('join_room', ({ code, name, sessionId }, cb) => {
    const cleanCode = String(code || '').trim().toUpperCase();
    const cleanName = String(name || '').trim().slice(0, 20);
    if (!cleanCode) return cb?.({ error: 'Oda kodu gerekli.' });
    if (!sessionId) return cb?.({ error: 'Oturum kimliği eksik.' });

    const room = rooms.get(cleanCode);
    if (!room) return cb?.({ error: 'Bu kodla bir oda bulunamadı.' });

    const existing = room.players.find((p) => p.sessionId === sessionId);
    if (existing) {
      existing.socketId = socket.id;
      existing.connected = true;
      if (cleanName) existing.name = cleanName;
      socket.join(cleanCode);
      cb?.({ ok: true, code: cleanCode, reconnected: true });
      broadcastRoom(room);
      return;
    }

    if (!cleanName) return cb?.({ error: 'Lütfen bir isim gir.' });
    if (room.status !== 'lobby') {
      return cb?.({ error: 'Oyun zaten başladı! Yeni el bekleniyor.' });
    }
    if (room.players.length >= 8) {
      return cb?.({ error: 'Oda dolu (en fazla 8 oyuncu).' });
    }

    const newPlayer = {
      sessionId,
      socketId: socket.id,
      name: cleanName,
      hand: [],
      score: 0,
      wins: 0,
      connected: true,
      isBot: false,
    };

    room.players.push(newPlayer);
    addLog(room, `${cleanName} odaya katıldı.`, 'system');
    socket.join(cleanCode);

    cb?.({ ok: true, code: cleanCode });
    broadcastRoom(room);
  });

  socket.on('add_bot', (_payload, cb) => {
    const found = findRoomBySocket(socket.id);
    if (!found) return cb?.({ error: 'Oda bulunamadı.' });
    const { room, player } = found;
    if (room.hostSessionId !== player.sessionId) {
      return cb?.({ error: 'Sadece oda kurucusu bot ekleyebilir.' });
    }
    if (room.status !== 'lobby') {
      return cb?.({ error: 'Oyun devam ederken bot eklenemez.' });
    }
    if (room.players.length >= 8) {
      return cb?.({ error: 'Oda dolu (en fazla 8 oyuncu).' });
    }

    const bot = createBotPlayer(room);
    room.players.push(bot);
    addLog(room, `🤖 ${bot.name} masaya katıldı.`, 'system');
    cb?.({ ok: true });
    broadcastRoom(room);
  });

  socket.on('remove_bot', ({ botSessionId }, cb) => {
    const found = findRoomBySocket(socket.id);
    if (!found) return cb?.({ error: 'Oda bulunamadı.' });
    const { room, player } = found;
    if (room.hostSessionId !== player.sessionId) {
      return cb?.({ error: 'Sadece oda kurucusu bot çıkarabilir.' });
    }
    if (room.status !== 'lobby') {
      return cb?.({ error: 'Oyun devam ederken bot çıkarılamaz.' });
    }
    room.players = room.players.filter((p) => !(p.isBot && p.sessionId === botSessionId));
    cb?.({ ok: true });
    broadcastRoom(room);
  });

  socket.on('update_settings', (newSettings, cb) => {
    const found = findRoomBySocket(socket.id);
    if (!found) return cb?.({ error: 'Oda bulunamadı.' });
    const { room, player } = found;
    if (room.hostSessionId !== player.sessionId) {
      return cb?.({ error: 'Sadece oda kurucusu ayarları değiştirebilir.' });
    }
    if (room.status === 'playing') {
      return cb?.({ error: 'Oyun devam ederken ayarlar değiştirilemez.' });
    }

    if (['cw', 'ccw'].includes(newSettings.direction)) {
      room.settings.direction = newSettings.direction;
    }
    if (['full', '13'].includes(newSettings.dealMode)) {
      room.settings.dealMode = newSettings.dealMode;
    }
    if (['auto', 1, 2, '1', '2'].includes(newSettings.deckCount)) {
      room.settings.deckCount =
        newSettings.deckCount === 'auto' ? 'auto' : Number(newSettings.deckCount);
    }
    if (['cards', 'round'].includes(newSettings.scoringMode)) {
      room.settings.scoringMode = newSettings.scoringMode;
    }
    if (['free', 'locked'].includes(newSettings.rankRule)) {
      room.settings.rankRule = newSettings.rankRule;
    }
    if (['51', '101', '151', 51, 101, 151].includes(newSettings.pistiTarget)) {
      room.settings.pistiTarget = Number(newSettings.pistiTarget);
    }
    if (['blof', 'pisti'].includes(newSettings.gameType)) {
      room.gameType = newSettings.gameType;
    }

    cb?.({ ok: true });
    broadcastRoom(room);
  });

  socket.on('start_game', (_payload, cb) => {
    const found = findRoomBySocket(socket.id);
    if (!found) return cb?.({ error: 'Oda bulunamadı.' });
    const { room, player } = found;
    if (room.hostSessionId !== player.sessionId) {
      return cb?.({ error: 'Sadece oda kurucusu oyunu başlatabilir.' });
    }

    // If solo (1 player), automatically add a Bot so user can test/play solo!
    if (room.players.length === 1) {
      const bot = createBotPlayer(room);
      room.players.push(bot);
      addLog(room, `🤖 Tek kişilik mod için ${bot.name} masaya eklendi.`, 'system');
    }

    const res = room.gameType === 'pisti' ? startPistiRound(room) : startRound(room);
    if (res.error) return cb?.(res);

    cb?.({ ok: true });
    broadcastRoom(room);
  });

  socket.on('play_pisti_card', ({ cardId }, cb) => {
    const found = findRoomBySocket(socket.id);
    if (!found) return cb?.({ error: 'Oda bulunamadı.' });
    const { room, player } = found;

    const res = playPistiCard(room, player.sessionId, cardId);
    if (res.error) return cb?.(res);

    cb?.({ ok: true });
    broadcastRoom(room);
  });

  socket.on('play_cards', ({ cardIds, declaredRank }, cb) => {
    const found = findRoomBySocket(socket.id);
    if (!found) return cb?.({ error: 'Oda bulunamadı.' });
    const { room, player } = found;

    const res = playCards(room, player.sessionId, cardIds, declaredRank);
    if (res.error) return cb?.(res);

    cb?.({ ok: true });
    broadcastRoom(room);
  });

  socket.on('pass_turn', (_payload, cb) => {
    const found = findRoomBySocket(socket.id);
    if (!found) return cb?.({ error: 'Oda bulunamadı.' });
    const { room, player } = found;

    const res = passTurn(room, player.sessionId);
    if (res.error) return cb?.(res);

    cb?.({ ok: true });
    broadcastRoom(room);
  });

  socket.on('call_bluff', (_payload, cb) => {
    const found = findRoomBySocket(socket.id);
    if (!found) return cb?.({ error: 'Oda bulunamadı.' });
    const { room, player } = found;

    const res = callBluff(room, player.sessionId);
    if (res.error) return cb?.(res);

    cb?.({ ok: true });
    broadcastRoom(room, 2400);
  });

  socket.on('send_reaction', ({ emoji, text }) => {
    const found = findRoomBySocket(socket.id);
    if (!found) return;
    const { room, player } = found;
    io.to(room.code).emit('player_reaction', {
      sessionId: player.sessionId,
      name: player.name,
      emoji: String(emoji || '').slice(0, 8),
      text: String(text || '').slice(0, 40),
      id: Date.now() + Math.random(),
    });
  });

  socket.on('send_chat', ({ message }) => {
    const found = findRoomBySocket(socket.id);
    if (!found) return;
    const { room, player } = found;
    const clean = String(message || '').trim().slice(0, 200);
    if (!clean) return;
    io.to(room.code).emit('chat_message', {
      sessionId: player.sessionId,
      name: player.name,
      message: clean,
      time: new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }),
    });
  });

  socket.on('leave_room', () => {
    const found = findRoomBySocket(socket.id);
    if (!found) return;
    const { room, player } = found;
    socket.leave(room.code);

    if (room.status === 'lobby') {
      room.players = room.players.filter((p) => p.sessionId !== player.sessionId);
      addLog(room, `${player.name} odadan ayrıldı.`, 'system');
      const humanPlayers = room.players.filter((p) => !p.isBot);
      if (humanPlayers.length === 0) {
        clearBotTimer(room.code);
        rooms.delete(room.code);
        return;
      }
      if (room.hostSessionId === player.sessionId) {
        room.hostSessionId = humanPlayers[0].sessionId;
      }
    } else {
      player.connected = false;
      player.socketId = null;
      addLog(room, `${player.name} masadan ayrıldı.`, 'system');
    }
    broadcastRoom(room);
  });

  socket.on('disconnect', () => {
    const found = findRoomBySocket(socket.id);
    if (!found) return;
    const { room, player } = found;
    player.connected = false;
    player.socketId = null;
    broadcastRoom(room);

    setTimeout(() => {
      const currentRoom = rooms.get(room.code);
      if (currentRoom && currentRoom.players.filter((p) => !p.isBot).every((p) => !p.connected)) {
        clearBotTimer(room.code);
        rooms.delete(room.code);
      }
    }, 15 * 60 * 1000);
  });
});

const PORT = process.env.PORT || 3456;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Blöf Online sunucusu çalışıyor: http://localhost:${PORT}`);
});
