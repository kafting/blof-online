const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

const RANK_LABELS = {
  A: 'As',
  '2': "2'li",
  '3': "3'lü",
  '4': "4'lü",
  '5': "5'li",
  '6': "6'lı",
  '7': "7'li",
  '8': "8'li",
  '9': "9'lu",
  '10': "10'lu",
  J: 'Vale',
  Q: 'Kız',
  K: 'Papaz',
};

const RANK_ORDER = {
  A: 1,
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  '10': 10,
  J: 11,
  Q: 12,
  K: 13,
};

function createDeck(deckCount = 1) {
  const deck = [];
  let uid = 1;
  for (let d = 0; d < deckCount; d++) {
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        deck.push({
          id: `${d}-${rank}-${suit}-${uid++}`,
          rank,
          suit,
        });
      }
    }
  }
  return deck;
}

function shuffle(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function sortHand(hand) {
  return [...hand].sort((a, b) => {
    const diff = RANK_ORDER[a.rank] - RANK_ORDER[b.rank];
    if (diff !== 0) return diff;
    return SUITS.indexOf(a.suit) - SUITS.indexOf(b.suit);
  });
}

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function createRoom(code, hostPlayer) {
  return {
    code,
    gameType: 'blof', // 'blof' | 'pisti'
    hostSessionId: hostPlayer.sessionId,
    status: 'lobby', // 'lobby' | 'playing' | 'round_over'
    settings: {
      direction: 'cw', // 'cw' (saat yönü) | 'ccw' (saat yönünün tersi)
      dealMode: 'full', // 'full' (tüm deste eşit) | '13' (kişi başı 13 kart)
      deckCount: 'auto', // 'auto' | 1 | 2
      scoringMode: 'cards', // 'cards' (kalan kartlara göre) | 'round' (el başına +100)
      rankRule: 'free', // 'free' (her tur istenen değer) | 'locked' (aynı değer zorunlu)
      pistiTarget: 101, // 51 | 101 | 151
    },
    players: [hostPlayer],
    roundNumber: 0,
    turnIndex: 0,
    currentRank: null, // null when fresh round, otherwise 'A'..'K'
    pile: [], // face-down cards on table
    lastPlay: null, // { sessionId, name, cards: [...], count, declaredRank }
    passedSessionIds: [],
    pendingWinnerSessionId: null, // set when someone plays their last cards; opponents can still call Blöf
    lastBluffResult: null, // { challengerId, challengerName, accusedId, accusedName, declaredRank, revealedCards, isBluff, loserId, loserName, pileCount, timestamp }
    roundWinner: null, // { sessionId, name, pointsEarned }
    logs: [],
  };
}

function addLog(room, text, type = 'info') {
  room.logs.unshift({
    id: Date.now() + Math.random(),
    text,
    type,
    time: new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }),
  });
  if (room.logs.length > 40) {
    room.logs.length = 40;
  }
}

function getEffectiveDeckCount(room) {
  if (room.settings.deckCount === 1) return 1;
  if (room.settings.deckCount === 2) return 2;
  // auto: 5+ players -> 2 decks, otherwise 1 deck (or if 13-card mode needs >52 cards)
  if (room.players.length >= 5) return 2;
  return 1;
}

function getNextIndex(room, fromIndex) {
  const n = room.players.length;
  if (room.settings.direction === 'ccw') {
    return (fromIndex - 1 + n) % n;
  }
  return (fromIndex + 1) % n;
}

function startRound(room) {
  if (room.players.length < 2) {
    return { error: 'Oyunu başlatmak için en az 2 oyuncu gerekli.' };
  }

  room.roundNumber += 1;
  room.status = 'playing';
  room.currentRank = null;
  room.pile = [];
  room.lastPlay = null;
  room.passedSessionIds = [];
  room.pendingWinnerSessionId = null;
  room.lastBluffResult = null;
  room.roundWinner = null;

  const deckCount = getEffectiveDeckCount(room);
  let deck = shuffle(createDeck(deckCount));

  // Clear all hands
  for (const p of room.players) {
    p.hand = [];
  }

  const playerCount = room.players.length;
  if (room.settings.dealMode === '13') {
    const cardsPerPlayer = Math.min(13, Math.floor(deck.length / playerCount));
    for (let c = 0; c < cardsPerPlayer; c++) {
      for (let i = 0; i < playerCount; i++) {
        room.players[i].hand.push(deck.pop());
      }
    }
  } else {
    // Full deck dealt as equally as possible
    let idx = 0;
    while (deck.length > 0) {
      room.players[idx % playerCount].hand.push(deck.pop());
      idx++;
    }
  }

  for (const p of room.players) {
    p.hand = sortHand(p.hand);
  }

  // Rule: "dağılım eşit değilse elinde en çok kart bulunan kişi oyuna başlar"
  let maxCards = -1;
  const maxIndices = [];
  room.players.forEach((p, idx) => {
    if (p.hand.length > maxCards) {
      maxCards = p.hand.length;
      maxIndices.length = 0;
      maxIndices.push(idx);
    } else if (p.hand.length === maxCards) {
      maxIndices.push(idx);
    }
  });

  if (maxIndices.length === 1) {
    room.turnIndex = maxIndices[0];
  } else {
    room.turnIndex = maxIndices[Math.floor(Math.random() * maxIndices.length)];
  }

  const starter = room.players[room.turnIndex];
  const dirLabel = room.settings.direction === 'cw' ? 'Saat yönünde ↻' : 'Saat yönünün tersine ↺';
  addLog(
    room,
    `${room.roundNumber}. El başladı! (${deckCount} deste, ${dirLabel}) İlk sıra: ${starter.name}`,
    'system'
  );

  return { ok: true };
}

function finalizeWin(room, winnerPlayer) {
  room.status = 'round_over';
  room.pendingWinnerSessionId = null;

  let pointsEarned = 0;
  if (room.settings.scoringMode === 'cards') {
    for (const p of room.players) {
      if (p.sessionId !== winnerPlayer.sessionId) {
        pointsEarned += p.hand.length;
      }
    }
  } else {
    pointsEarned = 100;
  }

  winnerPlayer.score += pointsEarned;
  winnerPlayer.wins += 1;

  room.roundWinner = {
    sessionId: winnerPlayer.sessionId,
    name: winnerPlayer.name,
    pointsEarned,
  };

  addLog(
    room,
    `🏆 ${winnerPlayer.name} elindeki kartları bitirdi ve ${room.roundNumber}. eli kazandı! (+${pointsEarned} puan)`,
    'win'
  );
}

function playCards(room, sessionId, cardIds, declaredRank) {
  if (room.status !== 'playing') {
    return { error: 'Oyun şu an aktif değil.' };
  }

  const currentPlayer = room.players[room.turnIndex];
  if (!currentPlayer || currentPlayer.sessionId !== sessionId) {
    return { error: 'Şu an sıra sende değil.' };
  }

  if (room.pendingWinnerSessionId) {
    return {
      error: 'Önceki oyuncu son kartlarını attı! Sadece "Blöf!" diyebilir veya "Pas Geç" yapabilirsin.',
    };
  }

  if (!Array.isArray(cardIds) || cardIds.length === 0) {
    return { error: 'En az 1 kart seçmelisin.' };
  }

  // Validate cards exist in player's hand
  const uniqueIds = [...new Set(cardIds)];
  const chosenCards = [];
  for (const id of uniqueIds) {
    const found = currentPlayer.hand.find((c) => c.id === id);
    if (!found) {
      return { error: 'Seçilen kart elinde bulunamadı.' };
    }
    chosenCards.push(found);
  }

  // Determine rank
  let finalRank = room.currentRank;
  if (room.settings.rankRule !== 'locked' || !finalRank) {
    if (!declaredRank || !RANKS.includes(declaredRank)) {
      return { error: 'Geçerli bir kart değeri seçmelisin.' };
    }
    finalRank = declaredRank;
    room.currentRank = finalRank;
  }

  // Remove cards from player's hand and put into pile
  currentPlayer.hand = currentPlayer.hand.filter((c) => !uniqueIds.includes(c.id));
  room.pile.push(...chosenCards);
  room.lastPlay = {
    sessionId: currentPlayer.sessionId,
    name: currentPlayer.name,
    cards: chosenCards,
    count: chosenCards.length,
    declaredRank: finalRank,
  };
  room.passedSessionIds = [];
  room.lastBluffResult = null;

  addLog(
    room,
    `${currentPlayer.name}, yere ${chosenCards.length} tane ${RANK_LABELS[finalRank]} attı.`,
    'play'
  );

  // Check if player just emptied their hand
  if (currentPlayer.hand.length === 0) {
    room.pendingWinnerSessionId = currentPlayer.sessionId;
    addLog(
      room,
      `⚡ ${currentPlayer.name} elindeki son kartları attı! Rakipler Blöf diyebilir veya Pas geçebilir.`,
      'warning'
    );
  }

  room.turnIndex = getNextIndex(room, room.turnIndex);
  return { ok: true };
}

function passTurn(room, sessionId) {
  if (room.status !== 'playing') {
    return { error: 'Oyun şu an aktif değil.' };
  }

  const currentPlayer = room.players[room.turnIndex];
  if (!currentPlayer || currentPlayer.sessionId !== sessionId) {
    return { error: 'Şu an sıra sende değil.' };
  }

  if (!room.lastPlay) {
    return { error: 'Yeni turu sen başlatıyorsun, pas geçemezsin. Yere kart atmalısın.' };
  }

  if (!room.passedSessionIds.includes(sessionId)) {
    room.passedSessionIds.push(sessionId);
  }
  room.lastBluffResult = null;

  addLog(room, `${currentPlayer.name} pas geçti.`, 'pass');

  const nextIdx = getNextIndex(room, room.turnIndex);
  const nextPlayer = room.players[nextIdx];

  // If turn circles back to the player who made the last play (everyone else passed)
  if (nextPlayer.sessionId === room.lastPlay.sessionId) {
    if (room.pendingWinnerSessionId === nextPlayer.sessionId) {
      // Everyone passed on the final play -> player wins!
      finalizeWin(room, nextPlayer);
      return { ok: true, won: true };
    }

    // Standard Blöf rule: everyone passed, pile is cleared ("yakıldı"), last player starts fresh
    const clearedCount = room.pile.length;
    room.pile = [];
    room.currentRank = null;
    room.lastPlay = null;
    room.passedSessionIds = [];
    room.turnIndex = nextIdx;
    addLog(
      room,
      `🔥 Herkes pas geçti! Yerdeki ${clearedCount} kart temizlendi. ${nextPlayer.name} yeni değerle başlıyor.`,
      'system'
    );
    return { ok: true, cleared: true };
  }

  room.turnIndex = nextIdx;
  return { ok: true };
}

function callBluff(room, sessionId) {
  if (room.status !== 'playing') {
    return { error: 'Oyun şu an aktif değil.' };
  }

  const challenger = room.players[room.turnIndex];
  if (!challenger || challenger.sessionId !== sessionId) {
    return { error: 'Sadece sırası gelen oyuncu Blöf diyebilir.' };
  }

  if (!room.lastPlay || room.lastPlay.sessionId === sessionId) {
    return { error: 'Şu an Blöf diyebileceğin bir hamle yok.' };
  }

  const accusedIdx = room.players.findIndex((p) => p.sessionId === room.lastPlay.sessionId);
  const accused = room.players[accusedIdx];
  if (!accused) {
    return { error: 'Hedef oyuncu bulunamadı.' };
  }

  const revealedCards = room.lastPlay.cards;
  const declaredRank = room.lastPlay.declaredRank;
  const isBluff = revealedCards.some((c) => c.rank !== declaredRank);
  const pileCount = room.pile.length;

  let loser;
  let nextStarterIdx;

  if (isBluff) {
    // Bluff caught! Accused takes the entire pile.
    loser = accused;
    accused.hand = sortHand([...accused.hand, ...room.pile]);
    nextStarterIdx = room.turnIndex; // challenger starts fresh
    room.pendingWinnerSessionId = null;

    addLog(
      room,
      `🚨 ${challenger.name} "BLÖF!" dedi — YAKALANDI! ${accused.name} yerdeki ${pileCount} kartı aldı.`,
      'bluff_caught'
    );
  } else {
    // Truthful! Challenger takes the entire pile.
    loser = challenger;
    challenger.hand = sortHand([...challenger.hand, ...room.pile]);
    nextStarterIdx = accusedIdx; // accused starts fresh

    addLog(
      room,
      `✅ ${challenger.name} "BLÖF!" dedi — DOĞRU ÇIKTI! ${challenger.name} yerdeki ${pileCount} kartı aldı.`,
      'bluff_truth'
    );
  }

  room.lastBluffResult = {
    challengerId: challenger.sessionId,
    challengerName: challenger.name,
    accusedId: accused.sessionId,
    accusedName: accused.name,
    declaredRank,
    declaredLabel: RANK_LABELS[declaredRank],
    revealedCards,
    isBluff,
    loserId: loser.sessionId,
    loserName: loser.name,
    pileCount,
    timestamp: Date.now(),
  };

  // Clear table for next round
  room.pile = [];
  room.currentRank = null;
  room.lastPlay = null;
  room.passedSessionIds = [];

  // If accused had emptied their hand and was truthful, they win immediately!
  if (!isBluff && room.pendingWinnerSessionId === accused.sessionId) {
    finalizeWin(room, accused);
    return { ok: true, bluffResult: room.lastBluffResult, won: true };
  }

  room.turnIndex = nextStarterIdx;
  return { ok: true, bluffResult: room.lastBluffResult };
}

function getClientState(room, viewerSessionId) {
  const viewer = room.players.find((p) => p.sessionId === viewerSessionId);
  const currentPlayer = room.players[room.turnIndex] || null;

  return {
    gameType: 'blof',
    code: room.code,
    hostSessionId: room.hostSessionId,
    status: room.status,
    settings: room.settings,
    effectiveDeckCount: getEffectiveDeckCount(room),
    roundNumber: room.roundNumber,
    turnSessionId: currentPlayer ? currentPlayer.sessionId : null,
    currentRank: room.currentRank,
    currentRankLabel: room.currentRank ? RANK_LABELS[room.currentRank] : null,
    pileCount: room.pile.length,
    lastPlay: room.lastPlay
      ? {
          sessionId: room.lastPlay.sessionId,
          name: room.lastPlay.name,
          count: room.lastPlay.count,
          declaredRank: room.lastPlay.declaredRank,
          declaredLabel: RANK_LABELS[room.lastPlay.declaredRank],
          // Only reveal the actual cards to the player who threw them
          myCards:
            room.lastPlay.sessionId === viewerSessionId ? room.lastPlay.cards : null,
        }
      : null,
    pendingWinnerSessionId: room.pendingWinnerSessionId,
    lastBluffResult: room.lastBluffResult,
    roundWinner: room.roundWinner,
    players: room.players.map((p) => ({
      sessionId: p.sessionId,
      name: p.name,
      cardCount: p.hand.length,
      score: p.score,
      wins: p.wins,
      connected: p.connected,
      isBot: Boolean(p.isBot),
      isHost: p.sessionId === room.hostSessionId,
      passed: room.passedSessionIds.includes(p.sessionId),
    })),
    myHand: viewer ? viewer.hand : [],
    mySessionId: viewerSessionId,
    logs: room.logs,
  };
}

function decideBotMove(room, botPlayer) {
  // Pending winner check: can only call bluff or pass
  if (room.pendingWinnerSessionId) {
    const bluffChance = room.lastPlay && room.lastPlay.count >= 2 ? 0.55 : 0.4;
    if (Math.random() < bluffChance) {
      return { action: 'bluff' };
    }
    return { action: 'pass' };
  }

  // Fresh round: pick a rank to start with
  if (!room.currentRank) {
    // Group hand by rank
    const byRank = {};
    for (const c of botPlayer.hand) {
      if (!byRank[c.rank]) byRank[c.rank] = [];
      byRank[c.rank].push(c);
    }
    const ranksInHand = Object.keys(byRank);
    // Prefer rank with most copies
    ranksInHand.sort((a, b) => byRank[b].length - byRank[a].length);
    const chosenRank = ranksInHand[0];
    const shouldBluff = Math.random() < 0.22 && botPlayer.hand.length > 2;

    if (shouldBluff) {
      const fakeRank = RANKS[Math.floor(Math.random() * RANKS.length)];
      const card = botPlayer.hand[Math.floor(Math.random() * botPlayer.hand.length)];
      return { action: 'play', cardIds: [card.id], declaredRank: fakeRank };
    }

    const cards = byRank[chosenRank].slice(0, Math.min(3, byRank[chosenRank].length));
    return {
      action: 'play',
      cardIds: cards.map((c) => c.id),
      declaredRank: chosenRank,
    };
  }

  // Ongoing round: evaluate bluff vs truthful play vs bluff play vs pass
  const matching = botPlayer.hand.filter((c) => c.rank === room.currentRank);
  const lastCount = room.lastPlay ? room.lastPlay.count : 0;

  // High suspicion if opponent claimed 3+ cards or bot already holds 2+ of that rank
  const impossibleClaim = lastCount + matching.length > 4 * getEffectiveDeckCount(room);
  if (impossibleClaim) {
    return { action: 'bluff' };
  }

  if (matching.length > 0 && Math.random() < 0.72) {
    const toPlay = matching.slice(0, Math.min(2, matching.length));
    return {
      action: 'play',
      cardIds: toPlay.map((c) => c.id),
      declaredRank: room.currentRank,
    };
  }

  const roll = Math.random();
  const bluffCallThreshold = lastCount >= 3 ? 0.45 : 0.26;
  if (roll < bluffCallThreshold && room.lastPlay && room.lastPlay.sessionId !== botPlayer.sessionId) {
    return { action: 'bluff' };
  }
  if (roll < bluffCallThreshold + 0.36 && botPlayer.hand.length > 0) {
    if (room.settings.rankRule === 'free') {
      // In free rank mode, bot can switch to a rank it actually holds or bluff
      const byRank = {};
      for (const c of botPlayer.hand) {
        if (!byRank[c.rank]) byRank[c.rank] = [];
        byRank[c.rank].push(c);
      }
      const ranksInHand = Object.keys(byRank);
      ranksInHand.sort((a, b) => byRank[b].length - byRank[a].length);
      const chosenRank = ranksInHand[0];
      const cards = byRank[chosenRank].slice(0, Math.min(2, byRank[chosenRank].length));
      return {
        action: 'play',
        cardIds: cards.map((c) => c.id),
        declaredRank: chosenRank,
      };
    }
    const card = botPlayer.hand[Math.floor(Math.random() * botPlayer.hand.length)];
    return { action: 'play', cardIds: [card.id], declaredRank: room.currentRank };
  }
  return { action: 'pass' };
}

module.exports = {
  RANKS,
  RANK_LABELS,
  generateRoomCode,
  createRoom,
  startRound,
  playCards,
  passTurn,
  callBluff,
  getClientState,
  decideBotMove,
  addLog,
};
