const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

function createDeck() {
  const deck = [];
  let uid = 1;
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push({
        id: `p-${rank}-${suit}-${uid++}`,
        rank,
        suit,
      });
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

function addLog(room, text, type = 'info') {
  room.logs.unshift({
    id: Date.now() + Math.random(),
    text,
    type,
    time: new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }),
  });
  if (room.logs.length > 40) room.logs.length = 40;
}

function getNextIndex(room, fromIndex) {
  const n = room.players.length;
  if (room.settings.direction === 'ccw') {
    return (fromIndex - 1 + n) % n;
  }
  return (fromIndex + 1) % n;
}

function startPistiRound(room) {
  if (room.players.length < 2) {
    return { error: 'Pişti için en az 2 oyuncu gerekli.' };
  }
  if (room.players.length > 4) {
    return { error: 'Pişti en fazla 4 oyuncu ile oynanır.' };
  }

  // Reset match scores if previous match ended
  if (room.pistiMatchWinner) {
    for (const p of room.players) {
      p.score = 0;
      p.wins = 0;
    }
    room.roundNumber = 0;
    room.pistiMatchWinner = null;
  }

  room.roundNumber += 1;
  room.status = 'playing';
  room.roundWinner = null;
  room.lastBluffResult = null;
  room.lastPistiEvent = null;

  const deck = shuffle(createDeck());

  // 4 cards to table: first 3 face-down, 4th face-up
  const tablePile = [];
  for (let i = 0; i < 4; i++) {
    tablePile.push(deck.pop());
  }

  for (const p of room.players) {
    p.hand = [];
    p.captured = [];
    p.pistiPoints = 0;
    p.pistiCount = 0;
  }

  // Deal 4 cards to each player
  for (let c = 0; c < 4; c++) {
    for (const p of room.players) {
      p.hand.push(deck.pop());
    }
  }

  room.pisti = {
    deck,
    tablePile, // array of cards; top card is tablePile[tablePile.length - 1]
    lastCapturerSessionId: null,
    lastPlayedCard: null,
    lastPlayedBy: null,
    roundBreakdown: null,
  };

  room.turnIndex = (room.roundNumber - 1) % room.players.length;
  const starter = room.players[room.turnIndex];
  const topCard = tablePile[tablePile.length - 1];

  addLog(
    room,
    `⚡ Pişti ${room.roundNumber}. El başladı! Yerde açık kart: ${topCard.rank}${topCard.suit}. Sıra: ${starter.name}`,
    'system'
  );

  return { ok: true };
}

function calculatePistiRoundScores(room) {
  const breakdown = [];
  let maxCaptured = -1;
  let maxHolders = [];

  for (const p of room.players) {
    if (p.captured.length > maxCaptured) {
      maxCaptured = p.captured.length;
      maxHolders = [p.sessionId];
    } else if (p.captured.length === maxCaptured) {
      maxHolders.push(p.sessionId);
    }
  }

  const majorityWinnerId = maxHolders.length === 1 ? maxHolders[0] : null;

  for (const p of room.players) {
    let cardPts = 0;
    let aces = 0;
    let jacks = 0;
    let has2C = false;
    let has10D = false;

    for (const c of p.captured) {
      if (c.rank === 'A') {
        cardPts += 1;
        aces++;
      } else if (c.rank === 'J') {
        cardPts += 1;
        jacks++;
      } else if (c.rank === '2' && c.suit === '♣') {
        cardPts += 2;
        has2C = true;
      } else if (c.rank === '10' && c.suit === '♦') {
        cardPts += 3;
        has10D = true;
      }
    }

    const majorityPts = p.sessionId === majorityWinnerId ? 3 : 0;
    const roundTotal = cardPts + majorityPts + p.pistiPoints;
    p.score += roundTotal;

    breakdown.push({
      sessionId: p.sessionId,
      name: p.name,
      capturedCount: p.captured.length,
      majorityPts,
      pistiCount: p.pistiCount,
      pistiPts: p.pistiPoints,
      cardPts,
      roundTotal,
      totalScore: p.score,
      aces,
      jacks,
      has2C,
      has10D,
    });
  }

  const target = Number(room.settings.pistiTarget) || 101;
  const sorted = [...room.players].sort((a, b) => b.score - a.score);
  const leader = sorted[0];

  room.pisti.roundBreakdown = breakdown;
  room.status = 'round_over';

  if (leader.score >= target) {
    leader.wins += 1;
    room.pistiMatchWinner = {
      sessionId: leader.sessionId,
      name: leader.name,
      score: leader.score,
    };
    room.roundWinner = {
      sessionId: leader.sessionId,
      name: leader.name,
      pointsEarned: breakdown.find((b) => b.sessionId === leader.sessionId)?.roundTotal || 0,
      isMatchWin: true,
    };
    addLog(room, `🏆 ${leader.name} ${leader.score} puana ulaşarak Pişti maçını kazandı!`, 'win');
  } else {
    const roundTop = [...breakdown].sort((a, b) => b.roundTotal - a.roundTotal)[0];
    room.roundWinner = {
      sessionId: roundTop.sessionId,
      name: roundTop.name,
      pointsEarned: roundTop.roundTotal,
      isMatchWin: false,
    };
    addLog(
      room,
      `📊 ${room.roundNumber}. El bitti! En yüksek el puanı: ${roundTop.name} (+${roundTop.roundTotal}p)`,
      'win'
    );
  }
}

function playPistiCard(room, sessionId, cardId) {
  if (room.status !== 'playing' || room.gameType !== 'pisti') {
    return { error: 'Oyun şu an aktif değil.' };
  }

  const player = room.players[room.turnIndex];
  if (!player || player.sessionId !== sessionId) {
    return { error: 'Şu an sıra sende değil.' };
  }

  const cardIdx = player.hand.findIndex((c) => c.id === cardId);
  if (cardIdx === -1) {
    return { error: 'Kart elinde bulunamadı.' };
  }

  const [card] = player.hand.splice(cardIdx, 1);
  const pile = room.pisti.tablePile;
  const topCard = pile.length > 0 ? pile[pile.length - 1] : null;

  room.pisti.lastPlayedCard = card;
  room.pisti.lastPlayedBy = player.name;
  room.lastPistiEvent = null;

  const isRankMatch = topCard && card.rank === topCard.rank;
  const isJackCapture = topCard && card.rank === 'J';

  if (isRankMatch || isJackCapture) {
    const isPisti = pile.length === 1 && isRankMatch;
    const isDoublePisti = isPisti && card.rank === 'J';
    const capturedCount = pile.length + 1;

    player.captured.push(...pile, card);
    room.pisti.tablePile = [];
    room.pisti.lastCapturerSessionId = player.sessionId;

    if (isPisti) {
      const pts = isDoublePisti ? 20 : 10;
      player.pistiPoints += pts;
      player.pistiCount += 1;
      room.lastPistiEvent = {
        type: isDoublePisti ? 'double_pisti' : 'pisti',
        playerName: player.name,
        card,
        points: pts,
        timestamp: Date.now(),
      };
      addLog(
        room,
        `🔥 ${isDoublePisti ? 'ÇİFT PİŞTİ' : 'PİŞTİ'}! ${player.name}, ${card.rank}${card.suit} ile yerdeki kartı aldı (+${pts} puan)!`,
        'win'
      );
    } else {
      room.lastPistiEvent = {
        type: 'capture',
        playerName: player.name,
        card,
        capturedCount,
        timestamp: Date.now(),
      };
      addLog(
        room,
        `✅ ${player.name}, ${card.rank}${card.suit} ile yerdeki ${capturedCount} kartı topladı.`,
        'bluff_truth'
      );
    }
  } else {
    pile.push(card);
    addLog(room, `${player.name} yere ${card.rank}${card.suit} attı.`, 'play');
  }

  // Check if all hands are empty
  const allEmpty = room.players.every((p) => p.hand.length === 0);
  if (allEmpty) {
    if (room.pisti.deck.length >= room.players.length * 4) {
      // Deal 4 more cards to each player
      for (let c = 0; c < 4; c++) {
        for (const p of room.players) {
          p.hand.push(room.pisti.deck.pop());
        }
      }
      addLog(
        room,
        `🃏 Yeni 4'er kart dağıtıldı (Destede kalan: ${room.pisti.deck.length}).`,
        'system'
      );
      room.turnIndex = getNextIndex(room, room.turnIndex);
    } else {
      // End of round: remaining table cards go to last capturer
      if (room.pisti.tablePile.length > 0 && room.pisti.lastCapturerSessionId) {
        const lastCap = room.players.find(
          (p) => p.sessionId === room.pisti.lastCapturerSessionId
        );
        if (lastCap) {
          const rem = room.pisti.tablePile.length;
          lastCap.captured.push(...room.pisti.tablePile);
          room.pisti.tablePile = [];
          addLog(
            room,
            `📦 Yerde kalan ${rem} kart son toplayan ${lastCap.name} oyuncusuna gitti.`,
            'system'
          );
        }
      }
      calculatePistiRoundScores(room);
    }
  } else {
    room.turnIndex = getNextIndex(room, room.turnIndex);
  }

  return { ok: true };
}

function decidePistiBotMove(room, botPlayer) {
  const pile = room.pisti.tablePile;
  const topCard = pile.length > 0 ? pile[pile.length - 1] : null;

  // 1. Exact rank match (especially Pişti if pile.length === 1!)
  if (topCard) {
    const match = botPlayer.hand.find((c) => c.rank === topCard.rank);
    if (match) return match.id;
  }

  // 2. Play Jack if pile has >= 2 cards or valuable top card
  if (pile.length > 0) {
    const jack = botPlayer.hand.find((c) => c.rank === 'J');
    const valuableTop =
      topCard &&
      (topCard.rank === 'A' ||
        (topCard.rank === '10' && topCard.suit === '♦') ||
        (topCard.rank === '2' && topCard.suit === '♣'));
    if (jack && (pile.length >= 2 || valuableTop)) {
      return jack.id;
    }
  }

  // 3. Otherwise throw a safe non-valuable card (avoid J, 10♦, 2♣, A)
  const safe = botPlayer.hand.find(
    (c) =>
      c.rank !== 'J' &&
      c.rank !== 'A' &&
      !(c.rank === '10' && c.suit === '♦') &&
      !(c.rank === '2' && c.suit === '♣')
  );
  if (safe) return safe.id;

  return botPlayer.hand[0].id;
}

function getPistiClientState(room, viewerSessionId) {
  const viewer = room.players.find((p) => p.sessionId === viewerSessionId);
  const currentPlayer = room.players[room.turnIndex] || null;
  const pile = room.pisti ? room.pisti.tablePile : [];
  const topCard = pile.length > 0 ? pile[pile.length - 1] : null;

  return {
    gameType: 'pisti',
    code: room.code,
    hostSessionId: room.hostSessionId,
    status: room.status,
    settings: room.settings,
    roundNumber: room.roundNumber,
    turnSessionId: currentPlayer ? currentPlayer.sessionId : null,
    pistiState: room.pisti
      ? {
          deckCount: room.pisti.deck.length,
          pileCount: pile.length,
          topCard,
          lastPlayedCard: room.pisti.lastPlayedCard,
          lastPlayedBy: room.pisti.lastPlayedBy,
          lastPistiEvent: room.lastPistiEvent,
          roundBreakdown: room.pisti.roundBreakdown,
          matchWinner: room.pistiMatchWinner,
        }
      : null,
    roundWinner: room.roundWinner,
    players: room.players.map((p) => ({
      sessionId: p.sessionId,
      name: p.name,
      cardCount: p.hand.length,
      capturedCount: p.captured ? p.captured.length : 0,
      pistiCount: p.pistiCount || 0,
      score: p.score,
      wins: p.wins,
      connected: p.connected,
      isBot: Boolean(p.isBot),
      isHost: p.sessionId === room.hostSessionId,
    })),
    myHand: viewer ? viewer.hand : [],
    mySessionId: viewerSessionId,
    logs: room.logs,
  };
}

module.exports = {
  startPistiRound,
  playPistiCard,
  decidePistiBotMove,
  getPistiClientState,
};
