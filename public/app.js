(() => {
  const socket = io();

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

  let sessionId = localStorage.getItem('blof_session_id');
  if (!sessionId) {
    sessionId = 'p_' + Math.random().toString(36).slice(2, 11) + Date.now().toString(36);
    localStorage.setItem('blof_session_id', sessionId);
  }

  let state = null;
  let selectedCardIds = new Set();
  let selectedDeclaredRank = null;
  let lastShownBluffTimestamp = 0;
  let lastShownPistiTimestamp = 0;
  let lastTurnSessionId = null;
  let lastPileCount = 0;
  let soundEnabled = true;

  // ================= WEB AUDIO SFX =================
  let audioCtx = null;
  function getCtx() {
    if (!soundEnabled) return null;
    try {
      if (!audioCtx) {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      }
      if (audioCtx.state === 'suspended') audioCtx.resume();
      return audioCtx;
    } catch {
      return null;
    }
  }

  function playTone(freq, duration = 0.12, type = 'sine', vol = 0.08, delay = 0) {
    const ctx = getCtx();
    if (!ctx) return;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(vol, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }

  function playCardNoise(duration = 0.08, highpass = 900, vol = 0.1) {
    const ctx = getCtx();
    if (!ctx) return;
    const bufferSize = Math.floor(ctx.sampleRate * duration);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / bufferSize, 1.8);
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = highpass;
    filter.Q.value = 1.2;

    const gain = ctx.createGain();
    gain.gain.value = vol;

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    noise.start();
  }

  const sfx = {
    cardSelect: () => {
      playCardNoise(0.04, 1800, 0.09);
      playTone(620, 0.045, 'triangle', 0.04);
    },
    playCards: () => {
      playCardNoise(0.11, 1200, 0.16);
      playTone(240, 0.07, 'triangle', 0.07);
      playTone(360, 0.08, 'triangle', 0.05, 0.05);
    },
    passTurn: () => {
      playTone(170, 0.06, 'sine', 0.09, 0);
      playTone(140, 0.07, 'sine', 0.08, 0.09);
    },
    yourTurn: () => {
      playTone(587.33, 0.12, 'sine', 0.06, 0);
      playTone(880, 0.18, 'sine', 0.06, 0.08);
    },
    bluffCall: () => {
      playTone(220, 0.18, 'sawtooth', 0.06, 0);
      playTone(277.18, 0.18, 'sawtooth', 0.05, 0.04);
    },
    bluffCaught: () => {
      playTone(440, 0.14, 'sawtooth', 0.08, 0);
      playTone(349, 0.14, 'sawtooth', 0.08, 0.12);
      playTone(261, 0.28, 'sawtooth', 0.08, 0.24);
    },
    bluffTruth: () => {
      playTone(523.25, 0.12, 'triangle', 0.09, 0);
      playTone(659.25, 0.12, 'triangle', 0.09, 0.1);
      playTone(783.99, 0.22, 'triangle', 0.09, 0.2);
    },
    win: () => {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        playTone(f, 0.22, 'triangle', 0.09, i * 0.1);
      });
    },
    pop: () => {
      playTone(740, 0.06, 'sine', 0.05, 0);
    },
  };

  // ================= DOM REFS =================
  const screens = {
    home: document.getElementById('screen-home'),
    lobby: document.getElementById('screen-lobby'),
    game: document.getElementById('screen-game'),
  };

  const inputName = document.getElementById('input-name');
  const inputRoomCode = document.getElementById('input-room-code');
  const inviteBanner = document.getElementById('invite-banner');
  const inviteCodeLabel = document.getElementById('invite-code-label');

  const lobbyRoomCode = document.getElementById('lobby-room-code');
  const lobbyPlayerCount = document.getElementById('lobby-player-count');
  const lobbyPlayersList = document.getElementById('lobby-players-list');
  const btnAddBot = document.getElementById('btn-add-bot');
  const hostOnlyNote = document.getElementById('host-only-note');
  const btnStartGame = document.getElementById('btn-start-game');
  const blofSettingsGroup = document.getElementById('blof-settings-group');
  const pistiSettingsGroup = document.getElementById('pisti-settings-group');
  const topbarBrand = document.querySelector('.topbar-brand');

  const gameRoomPill = document.getElementById('game-room-pill');
  const gameRoundPill = document.getElementById('game-round-pill');
  const gameDirPill = document.getElementById('game-dir-pill');
  const opponentsRow = document.getElementById('opponents-row');
  const turnBanner = document.getElementById('turn-banner');
  const pileStack = document.getElementById('pile-stack');
  const claimBadge = document.getElementById('claim-badge');
  const pileMeta = document.getElementById('pile-meta');
  const lastPlayText = document.getElementById('last-play-text');
  const myLastCardsEl = document.getElementById('my-last-cards');

  const rankSelectorWrap = document.getElementById('rank-selector-wrap');
  const rankButtonsEl = document.getElementById('rank-buttons');
  const btnPlayCards = document.getElementById('btn-play-cards');
  const btnPass = document.getElementById('btn-pass');
  const btnCallBluff = document.getElementById('btn-call-bluff');

  const myAvatar = document.getElementById('my-avatar');
  const myNameLabel = document.getElementById('my-name-label');
  const myScorePill = document.getElementById('my-score-pill');
  const myCardsPill = document.getElementById('my-cards-pill');
  const myHandEl = document.getElementById('my-hand');

  const sideDrawer = document.getElementById('side-drawer');
  const drawerLog = document.getElementById('drawer-log');
  const chatMessages = document.getElementById('chat-messages');
  const chatForm = document.getElementById('chat-form');
  const chatInput = document.getElementById('chat-input');

  const modalBluff = document.getElementById('modal-bluff');
  const bluffVerdictBadge = document.getElementById('bluff-verdict-badge');
  const bluffHeadline = document.getElementById('bluff-headline');
  const bluffSubtext = document.getElementById('bluff-subtext');
  const bluffCardsReveal = document.getElementById('bluff-cards-reveal');
  const bluffPenaltyText = document.getElementById('bluff-penalty-text');

  const modalRoundOver = document.getElementById('modal-round-over');
  const winnerHeadline = document.getElementById('winner-headline');
  const winnerSubtext = document.getElementById('winner-subtext');
  const scoreboardBody = document.getElementById('scoreboard-body');
  const btnNextRound = document.getElementById('btn-next-round');
  const waitHostNext = document.getElementById('wait-host-next');

  const modalRules = document.getElementById('modal-rules');

  // ================= HELPERS =================
  function showScreen(name) {
    Object.values(screens).forEach((s) => s.classList.remove('active'));
    screens[name].classList.add('active');
  }

  function toast(msg, type = 'info') {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = `toast ${type === 'error' ? 'error' : ''}`;
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, 2600);
  }

  function copyInviteLink() {
    if (!state) return;
    const url = `${window.location.origin}/?oda=${state.code}`;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(
        () => toast('🔗 Davet linki kopyalandı! Gönderebilirsin.'),
        () => fallbackCopy(url)
      );
    } else {
      fallbackCopy(url);
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast('🔗 Davet linki kopyalandı!');
  }

  function isRedSuit(suit) {
    return suit === '♥' || suit === '♦';
  }

  // Build rank selector buttons once
  RANKS.forEach((rank) => {
    const btn = document.createElement('button');
    btn.className = 'rank-btn';
    btn.textContent = rank;
    btn.title = RANK_LABELS[rank];
    btn.dataset.rank = rank;
    btn.addEventListener('click', () => {
      selectedDeclaredRank = rank;
      document.querySelectorAll('.rank-btn').forEach((b) => {
        b.classList.toggle('selected', b.dataset.rank === rank);
      });
      updateActionButtons();
    });
    rankButtonsEl.appendChild(btn);
  });

  // Restore saved name & check URL ?oda=XXXXXX
  const savedName = localStorage.getItem('blof_player_name');
  if (savedName) inputName.value = savedName;

  const urlParams = new URLSearchParams(window.location.search);
  const inviteCode = urlParams.get('oda');
  if (inviteCode) {
    const clean = inviteCode.trim().toUpperCase().slice(0, 6);
    inputRoomCode.value = clean;
    inviteCodeLabel.textContent = clean;
    inviteBanner.classList.remove('hidden');
  }

  // ================= EVENT LISTENERS =================
  document.getElementById('btn-create-room').addEventListener('click', () => {
    const name = inputName.value.trim();
    if (!name) return toast('Lütfen önce adını yaz!', 'error');
    localStorage.setItem('blof_player_name', name);
    socket.emit('create_room', { name, sessionId }, (res) => {
      if (res?.error) return toast(res.error, 'error');
      window.history.replaceState({}, '', `/?oda=${res.code}`);
      toast(`Masa oluşturuldu: ${res.code}`);
    });
  });

  document.getElementById('btn-join-room').addEventListener('click', () => {
    const name = inputName.value.trim();
    const code = inputRoomCode.value.trim().toUpperCase();
    if (!name) return toast('Lütfen önce adını yaz!', 'error');
    if (!code) return toast('Oda kodunu gir!', 'error');
    localStorage.setItem('blof_player_name', name);
    socket.emit('join_room', { code, name, sessionId }, (res) => {
      if (res?.error) return toast(res.error, 'error');
      window.history.replaceState({}, '', `/?oda=${res.code}`);
      toast(`Masaya katıldın: ${res.code}`);
    });
  });

  inputRoomCode.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('btn-join-room').click();
  });

  document.getElementById('btn-copy-link').addEventListener('click', copyInviteLink);
  document.getElementById('btn-copy-link-game').addEventListener('click', copyInviteLink);

  function leaveCurrentRoom() {
    socket.emit('leave_room');
    state = null;
    selectedCardIds.clear();
    selectedDeclaredRank = null;
    window.history.replaceState({}, '', '/');
    showScreen('home');
  }

  document.getElementById('btn-leave-lobby').addEventListener('click', leaveCurrentRoom);
  document.getElementById('btn-leave-game').addEventListener('click', () => {
    if (confirm('Masadan ayrılmak istediğine emin misin?')) {
      leaveCurrentRoom();
    }
  });

  // Bot button
  btnAddBot.addEventListener('click', () => {
    socket.emit('add_bot', {}, (res) => {
      if (res?.error) toast(res.error, 'error');
    });
  });

  // Segmented lobby settings
  document.querySelectorAll('.segmented').forEach((group) => {
    const key = group.dataset.setting;
    group.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!state || state.hostSessionId !== state.mySessionId) return;
        const payload = {
          ...state.settings,
          gameType: state.gameType || 'blof',
          [key]: btn.dataset.value,
        };
        socket.emit('update_settings', payload, (res) => {
          if (res?.error) toast(res.error, 'error');
        });
      });
    });
  });

  btnStartGame.addEventListener('click', () => {
    socket.emit('start_game', {}, (res) => {
      if (res?.error) toast(res.error, 'error');
    });
  });

  btnNextRound.addEventListener('click', () => {
    socket.emit('start_game', {}, (res) => {
      if (res?.error) toast(res.error, 'error');
      else modalRoundOver.classList.add('hidden');
    });
  });

  btnPlayCards.addEventListener('click', () => {
    if (!state || selectedCardIds.size === 0) return;

    if (state.gameType === 'pisti') {
      const cardId = Array.from(selectedCardIds)[0];
      socket.emit('play_pisti_card', { cardId }, (res) => {
        if (res?.error) return toast(res.error, 'error');
        sfx.playCards();
        selectedCardIds.clear();
      });
      return;
    }

    const isLocked = state.settings.rankRule === 'locked' && state.currentRank;
    const declaredRank = isLocked ? state.currentRank : selectedDeclaredRank;
    if (!declaredRank) return toast('Lütfen bir kart değeri seç!', 'error');

    socket.emit(
      'play_cards',
      { cardIds: Array.from(selectedCardIds), declaredRank },
      (res) => {
        if (res?.error) return toast(res.error, 'error');
        sfx.playCards();
        selectedCardIds.clear();
        selectedDeclaredRank = null;
        document.querySelectorAll('.rank-btn').forEach((b) => b.classList.remove('selected'));
      }
    );
  });

  btnPass.addEventListener('click', () => {
    socket.emit('pass_turn', {}, (res) => {
      if (res?.error) toast(res.error, 'error');
      else sfx.passTurn();
    });
  });

  btnCallBluff.addEventListener('click', () => {
    sfx.bluffCall();
    socket.emit('call_bluff', {}, (res) => {
      if (res?.error) toast(res.error, 'error');
    });
  });

  document.getElementById('btn-clear-selection').addEventListener('click', () => {
    selectedCardIds.clear();
    renderHand();
    updateActionButtons();
  });

  // Reactions
  document.querySelectorAll('.react-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      socket.emit('send_reaction', {
        emoji: btn.dataset.emoji,
        text: btn.dataset.text,
      });
    });
  });

  // Sound toggle
  const btnSound = document.getElementById('btn-toggle-sound');
  btnSound.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    btnSound.textContent = soundEnabled ? '🔊' : '🔇';
  });

  // Drawer
  document.getElementById('btn-toggle-drawer').addEventListener('click', () => {
    sideDrawer.classList.toggle('open');
  });
  document.getElementById('btn-close-drawer').addEventListener('click', () => {
    sideDrawer.classList.remove('open');
  });

  document.querySelectorAll('.drawer-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.drawer-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.dataset.tab;
      document.getElementById('drawer-log').classList.toggle('active', target === 'log');
      document.getElementById('drawer-chat').classList.toggle('active', target === 'chat');
    });
  });

  chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const message = chatInput.value.trim();
    if (!message) return;
    socket.emit('send_chat', { message });
    chatInput.value = '';
  });

  // Modals
  document.getElementById('btn-close-bluff').addEventListener('click', () => {
    modalBluff.classList.add('hidden');
  });

  ['btn-open-rules-home', 'btn-open-rules-lobby', 'btn-open-rules-game'].forEach((id) => {
    document.getElementById(id).addEventListener('click', () => {
      modalRules.classList.remove('hidden');
    });
  });

  document.getElementById('btn-close-rules').addEventListener('click', () => {
    modalRules.classList.add('hidden');
  });

  modalRules.addEventListener('click', (e) => {
    if (e.target === modalRules) modalRules.classList.add('hidden');
  });

  // ================= RENDERING =================
  function renderLobby() {
    showScreen('lobby');
    lobbyRoomCode.textContent = state.code;
    lobbyPlayerCount.textContent = state.players.length;

    const isHost = state.hostSessionId === state.mySessionId;
    btnAddBot.classList.toggle('hidden', !isHost || state.players.length >= 8);

    lobbyPlayersList.innerHTML = '';
    state.players.forEach((p) => {
      const li = document.createElement('li');
      const left = document.createElement('div');
      left.className = 'player-row-left';

      const avatar = document.createElement('span');
      avatar.className = `player-mini-avatar ${p.isBot ? 'bot' : ''}`;
      avatar.textContent = p.isBot ? '🤖' : p.name.charAt(0).toUpperCase();

      const label = document.createElement('span');
      label.textContent = `${p.name}${p.sessionId === state.mySessionId ? ' (Sen)' : ''}`;

      left.appendChild(avatar);
      left.appendChild(label);
      li.appendChild(left);

      const right = document.createElement('div');
      if (p.isHost) {
        const tag = document.createElement('span');
        tag.className = 'player-tag';
        tag.textContent = 'Kurucu';
        right.appendChild(tag);
      } else if (p.isBot) {
        const tag = document.createElement('span');
        tag.className = 'player-tag bot-tag';
        tag.textContent = 'BOT';
        right.appendChild(tag);

        if (isHost) {
          const rm = document.createElement('button');
          rm.className = 'btn-remove-bot';
          rm.title = 'Botu çıkar';
          rm.textContent = '✕';
          rm.addEventListener('click', () => {
            socket.emit('remove_bot', { botSessionId: p.sessionId });
          });
          right.appendChild(rm);
        }
      }
      li.appendChild(right);
      lobbyPlayersList.appendChild(li);
    });

    // Update segmented buttons active states
    const currentGameType = state.gameType || 'blof';
    blofSettingsGroup.classList.toggle('hidden', currentGameType !== 'blof');
    pistiSettingsGroup.classList.toggle('hidden', currentGameType !== 'pisti');

    document.querySelectorAll('.segmented').forEach((group) => {
      const key = group.dataset.setting;
      const currentVal =
        key === 'gameType' ? currentGameType : String(state.settings[key]);
      group.querySelectorAll('.seg-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.value === currentVal);
        btn.disabled = !isHost;
      });
    });

    hostOnlyNote.classList.toggle('hidden', isHost);

    btnStartGame.classList.toggle('hidden', !isHost);
    btnStartGame.disabled = false;
    btnStartGame.textContent =
      state.players.length === 1 ? '🤖 Tek Başına Dene (Botla Başlat)' : '🃏 Oyunu Başlat';
  }

  function renderGame() {
    if (state.gameType === 'pisti') {
      renderPistiGame();
      return;
    }
    showScreen('game');
    topbarBrand.textContent = 'BLÖF';
    btnPass.classList.remove('hidden');
    btnCallBluff.classList.remove('hidden');

    const me = state.players.find((p) => p.sessionId === state.mySessionId);
    const isMyTurn = state.turnSessionId === state.mySessionId && state.status === 'playing';
    const turnPlayer = state.players.find((p) => p.sessionId === state.turnSessionId);

    // Topbar
    gameRoomPill.textContent = `ODA: ${state.code}`;
    gameRoundPill.textContent = `${state.roundNumber}. EL`;
    gameDirPill.textContent =
      state.settings.direction === 'cw' ? '↻ Saat Yönü' : '↺ Saat Yönü Tersi';

    // Opponents
    opponentsRow.innerHTML = '';
    state.players
      .filter((p) => p.sessionId !== state.mySessionId)
      .forEach((p) => {
        const chip = document.createElement('div');
        chip.className = 'opponent-chip';
        chip.dataset.sessionId = p.sessionId;
        if (p.sessionId === state.turnSessionId && state.status === 'playing') {
          chip.classList.add('active-turn');
        }
        if (!p.connected) chip.classList.add('disconnected');

        const miniCount = Math.min(p.cardCount, 5);
        let miniFanHtml = '';
        for (let i = 0; i < miniCount; i++) {
          const r = (i - (miniCount - 1) / 2) * 7;
          miniFanHtml += `<span class="mini-card-back" style="transform:rotate(${r}deg)"></span>`;
        }

        chip.innerHTML = `
          <div class="opponent-avatar ${p.isBot ? 'bot' : ''}">${
          p.isBot ? '🤖' : escapeHtml(p.name.charAt(0).toUpperCase())
        }</div>
          <div class="opponent-info">
            <span class="opponent-name">${escapeHtml(p.name)}</span>
            <span class="opponent-meta">${p.cardCount} kart · ${p.score}p</span>
          </div>
          <div class="opponent-mini-fan">${miniFanHtml}</div>
        `;

        if (p.sessionId === state.turnSessionId && state.status === 'playing') {
          const b = document.createElement('span');
          b.className = 'opponent-badge';
          b.textContent = 'SIRADA';
          chip.appendChild(b);
        } else if (p.passed) {
          const b = document.createElement('span');
          b.className = 'opponent-badge passed';
          b.textContent = 'PAS';
          chip.appendChild(b);
        }

        opponentsRow.appendChild(chip);
      });

    // Turn banner
    const isLocked = state.settings.rankRule === 'locked' && state.currentRank;
    if (state.status === 'round_over') {
      turnBanner.className = 'turn-banner';
      turnBanner.textContent = `🏆 ${state.roundWinner?.name || ''} eli kazandı!`;
    } else if (isMyTurn) {
      turnBanner.className = 'turn-banner my-turn';
      if (state.pendingWinnerSessionId) {
        const pw = state.players.find((p) => p.sessionId === state.pendingWinnerSessionId);
        turnBanner.textContent = `⚡ ${pw?.name} son kartını attı! BLÖF diyebilir veya Pas geçebilirsin.`;
      } else if (isLocked) {
        turnBanner.textContent = `✨ Sıra SENDE! ${state.currentRankLabel} ekle, Pas geç veya BLÖF de.`;
      } else {
        turnBanner.textContent = '✨ Sıra SENDE! Kartlarını seç, değerini söyle ve masaya at (ya da Pas/BLÖF).';
      }
    } else {
      turnBanner.className = 'turn-banner';
      turnBanner.textContent = `⏳ Sıra ${turnPlayer ? turnPlayer.name : '...'} oyuncusunda`;
    }

    // Pile visual stack
    pileStack.innerHTML = '';
    if (state.pileCount === 0) {
      pileStack.innerHTML = '<div class="pile-empty-ring">Yerde Kart Yok</div>';
    } else {
      const visibleCards = Math.min(state.pileCount, 7);
      for (let i = 0; i < visibleCards; i++) {
        const back = document.createElement('div');
        back.className = 'card-back';
        const rot = (i - visibleCards / 2) * 5.2;
        const offset = i * -1.5;
        back.style.transform = `translate(${offset}px, ${offset}px) rotate(${rot}deg)`;
        pileStack.appendChild(back);
      }
    }

    // Pile text
    if (state.lastPlay) {
      claimBadge.textContent = `🗣️ ${state.lastPlay.count} tane ${state.lastPlay.declaredLabel}`;
    } else if (state.currentRank) {
      claimBadge.textContent = `İddia: ${state.currentRankLabel}`;
    } else {
      claimBadge.textContent = 'Yeni Tur — Serbest Değer';
    }
    pileMeta.textContent = `Ortada toplam ${state.pileCount} kapalı kart var`;

    if (state.lastPlay) {
      lastPlayText.textContent = `${state.lastPlay.name} yere ${state.lastPlay.count} tane ${state.lastPlay.declaredLabel} attığını söyledi.`;
    } else {
      lastPlayText.textContent = 'Masa temiz, ilk hamle bekleniyor.';
    }

    // Show your own actual cards if you made the last play
    if (state.lastPlay && Array.isArray(state.lastPlay.myCards) && state.lastPlay.myCards.length > 0) {
      myLastCardsEl.innerHTML = '<span>Senin attığın:</span>';
      state.lastPlay.myCards.forEach((c) => {
        const pill = document.createElement('span');
        pill.className = `mini-face-pill ${isRedSuit(c.suit) ? 'red' : 'black'}`;
        pill.textContent = `${c.rank}${c.suit}`;
        myLastCardsEl.appendChild(pill);
      });
      myLastCardsEl.classList.remove('hidden');
    } else {
      myLastCardsEl.classList.add('hidden');
      myLastCardsEl.innerHTML = '';
    }

    // Rank selector visibility: show whenever it's your turn (unless locked to currentRank)
    const showRankPicker = isMyTurn && !state.pendingWinnerSessionId && !isLocked;
    rankSelectorWrap.classList.toggle('hidden', !showRankPicker);

    // My status
    if (me) {
      myAvatar.textContent = me.name.charAt(0).toUpperCase();
      myNameLabel.textContent = me.name;
      myScorePill.textContent = `${me.score} Puan`;
      myCardsPill.textContent = `${me.cardCount} Kart`;
    }

    // Clean selected cards that are no longer in hand
    const handIds = new Set(state.myHand.map((c) => c.id));
    for (const id of Array.from(selectedCardIds)) {
      if (!handIds.has(id)) selectedCardIds.delete(id);
    }

    renderHand();
    updateActionButtons();
    renderLogs();

    if (
      state.lastBluffResult &&
      state.lastBluffResult.timestamp !== lastShownBluffTimestamp
    ) {
      lastShownBluffTimestamp = state.lastBluffResult.timestamp;
      showBluffModal(state.lastBluffResult);
    }

    if (state.status === 'round_over' && state.roundWinner) {
      showRoundOverModal();
    } else {
      modalRoundOver.classList.add('hidden');
    }
  }

  function renderPistiGame() {
    showScreen('game');
    const ps = state.pistiState;
    const me = state.players.find((p) => p.sessionId === state.mySessionId);
    const isMyTurn = state.turnSessionId === state.mySessionId && state.status === 'playing';
    const turnPlayer = state.players.find((p) => p.sessionId === state.turnSessionId);

    topbarBrand.textContent = 'PİŞTİ';
    gameRoomPill.textContent = `ODA: ${state.code}`;
    gameRoundPill.textContent = `${state.roundNumber}. EL`;
    gameDirPill.textContent = `Deste: ${ps ? ps.deckCount : 0} kart`;

    btnPass.classList.add('hidden');
    btnCallBluff.classList.add('hidden');
    rankSelectorWrap.classList.add('hidden');
    myLastCardsEl.classList.add('hidden');

    // Opponents
    opponentsRow.innerHTML = '';
    state.players
      .filter((p) => p.sessionId !== state.mySessionId)
      .forEach((p) => {
        const chip = document.createElement('div');
        chip.className = 'opponent-chip';
        chip.dataset.sessionId = p.sessionId;
        if (p.sessionId === state.turnSessionId && state.status === 'playing') {
          chip.classList.add('active-turn');
        }
        if (!p.connected) chip.classList.add('disconnected');

        chip.innerHTML = `
          <div class="opponent-avatar ${p.isBot ? 'bot' : ''}">${
          p.isBot ? '🤖' : escapeHtml(p.name.charAt(0).toUpperCase())
        }</div>
          <div class="opponent-info">
            <span class="opponent-name">${escapeHtml(p.name)}</span>
            <span class="opponent-meta">${p.cardCount} el · ${p.capturedCount} topladı · ${p.score}p</span>
          </div>
        `;
        if (p.sessionId === state.turnSessionId && state.status === 'playing') {
          const b = document.createElement('span');
          b.className = 'opponent-badge';
          b.textContent = 'SIRADA';
          chip.appendChild(b);
        }
        opponentsRow.appendChild(chip);
      });

    // Turn banner
    if (state.status === 'round_over') {
      turnBanner.className = 'turn-banner';
      turnBanner.textContent = `🏆 ${state.roundWinner?.name || ''} eli önde bitirdi!`;
    } else if (isMyTurn) {
      turnBanner.className = 'turn-banner my-turn';
      turnBanner.textContent = ps?.topCard
        ? `✨ Sıra SENDE! ${ps.topCard.rank}${ps.topCard.suit} veya Vale (J) ile al, ya da bir kart at.`
        : '✨ Sıra SENDE! Yere bir kart at.';
    } else {
      turnBanner.className = 'turn-banner';
      turnBanner.textContent = `⏳ Sıra ${turnPlayer ? turnPlayer.name : '...'} oyuncusunda`;
    }

    // Center Pile (show face-down stack underneath + top face-up card)
    pileStack.innerHTML = '';
    if (!ps || ps.pileCount === 0) {
      pileStack.innerHTML = '<div class="pile-empty-ring">Masa Boş</div>';
    } else {
      const underCount = Math.min(ps.pileCount - 1, 4);
      for (let i = 0; i < underCount; i++) {
        const back = document.createElement('div');
        back.className = 'card-back';
        const rot = (i - underCount / 2) * 5;
        back.style.transform = `translate(${i * -2}px, ${i * 1.5}px) rotate(${rot}deg)`;
        pileStack.appendChild(back);
      }
      if (ps.topCard) {
        const top = ps.topCard;
        const cardEl = document.createElement('div');
        cardEl.className = `pile-top-card ${isRedSuit(top.suit) ? 'red' : 'black'}`;
        cardEl.innerHTML = `
          <div class="card-corner">
            <span class="card-rank">${top.rank}</span>
            <span class="card-suit-sm">${top.suit}</span>
          </div>
          <div class="card-suit-center">${top.suit}</div>
          <div class="card-corner bottom">
            <span class="card-rank">${top.rank}</span>
            <span class="card-suit-sm">${top.suit}</span>
          </div>
        `;
        pileStack.appendChild(cardEl);
      }
    }

    claimBadge.textContent = ps?.topCard
      ? `Açık Kart: ${ps.topCard.rank}${ps.topCard.suit}`
      : 'Masa Temiz';
    pileMeta.textContent = `Ortada ${ps ? ps.pileCount : 0} kart · Destede ${ps ? ps.deckCount : 0} kart`;

    if (ps?.lastPlayedCard && ps?.lastPlayedBy) {
      lastPlayText.textContent = `Son hamle: ${ps.lastPlayedBy} (${ps.lastPlayedCard.rank}${ps.lastPlayedCard.suit})`;
    } else {
      lastPlayText.textContent = 'İlk hamle bekleniyor.';
    }

    if (me) {
      myAvatar.textContent = me.name.charAt(0).toUpperCase();
      myNameLabel.textContent = me.name;
      myScorePill.textContent = `${me.score} / ${state.settings.pistiTarget || 101} Puan`;
      myCardsPill.textContent = `${me.capturedCount} Topladın`;
    }

    const handIds = new Set(state.myHand.map((c) => c.id));
    for (const id of Array.from(selectedCardIds)) {
      if (!handIds.has(id)) selectedCardIds.delete(id);
    }

    renderHand();
    updateActionButtons();
    renderLogs();

    // Pişti celebration SFX & toast
    if (ps?.lastPistiEvent && ps.lastPistiEvent.timestamp !== lastShownPistiTimestamp) {
      lastShownPistiTimestamp = ps.lastPistiEvent.timestamp;
      const ev = ps.lastPistiEvent;
      if (ev.type === 'pisti' || ev.type === 'double_pisti') {
        sfx.bluffTruth();
        toast(`🔥 ${ev.type === 'double_pisti' ? 'ÇİFT PİŞTİ' : 'PİŞTİ'}! ${ev.playerName} +${ev.points} puan!`);
      } else if (ev.type === 'capture') {
        sfx.playCards();
      }
    }

    if (state.status === 'round_over' && state.roundWinner) {
      showRoundOverModal();
    } else {
      modalRoundOver.classList.add('hidden');
    }
  }

  function renderHand() {
    myHandEl.innerHTML = '';
    if (!state) return;

    const isMyTurn = state.turnSessionId === state.mySessionId && state.status === 'playing';
    const canSelect = isMyTurn && !state.pendingWinnerSessionId;
    const total = state.myHand.length;
    const mid = (total - 1) / 2;
    const isMobile = window.innerWidth <= 640;
    const overlap = isMobile ? (total > 16 ? -26 : -18) : total > 18 ? -30 : -24;

    state.myHand.forEach((card, idx) => {
      const el = document.createElement('div');
      el.className = `playing-card ${isRedSuit(card.suit) ? 'red' : 'black'}`;
      if (selectedCardIds.has(card.id)) el.classList.add('selected');
      if (idx > 0) el.style.marginLeft = `${overlap}px`;

      // Subtle ergonomic card fan arc
      const norm = total > 1 ? (idx - mid) / Math.max(mid, 1) : 0;
      const rot = (norm * Math.min(total * 0.45, 7)).toFixed(2);
      const arc = (Math.abs(norm) * Math.abs(norm) * 7).toFixed(1);
      el.style.setProperty('--card-rot', `${rot}deg`);
      el.style.setProperty('--card-arc', `${arc}px`);

      el.innerHTML = `
        <div class="card-corner">
          <span class="card-rank">${card.rank}</span>
          <span class="card-suit-sm">${card.suit}</span>
        </div>
        <div class="card-suit-center">${card.suit}</div>
        <div class="card-corner bottom">
          <span class="card-rank">${card.rank}</span>
          <span class="card-suit-sm">${card.suit}</span>
        </div>
      `;

      el.addEventListener('click', () => {
        if (!canSelect) return;
        sfx.cardSelect();
        if (state.gameType === 'pisti') {
          if (selectedCardIds.has(card.id)) {
            // Second tap on same selected card plays it immediately!
            btnPlayCards.click();
            return;
          }
          selectedCardIds.clear();
          selectedCardIds.add(card.id);
          renderHand();
          updateActionButtons();
          return;
        }
        if (selectedCardIds.has(card.id)) {
          selectedCardIds.delete(card.id);
        } else {
          selectedCardIds.add(card.id);
        }
        el.classList.toggle('selected', selectedCardIds.has(card.id));
        updateActionButtons();
      });

      myHandEl.appendChild(el);
    });
  }

  function updateActionButtons() {
    if (!state) return;
    const isMyTurn = state.turnSessionId === state.mySessionId && state.status === 'playing';
    const count = selectedCardIds.size;

    if (state.gameType === 'pisti') {
      btnPlayCards.disabled = !(isMyTurn && count === 1);
      btnPlayCards.textContent = count === 1 ? '🃏 Kartı At (veya Çift Tıkla)' : 'Kart Seç';
      return;
    }

    const isLocked = state.settings.rankRule === 'locked' && state.currentRank;

    const activeRank = isLocked ? state.currentRank : selectedDeclaredRank;
    const hasRank = Boolean(activeRank);
    const canPlay = isMyTurn && !state.pendingWinnerSessionId && count > 0 && hasRank;
    btnPlayCards.disabled = !canPlay;

    if (activeRank) {
      btnPlayCards.textContent = `${count} Tane ${RANK_LABELS[activeRank]} At`;
    } else {
      btnPlayCards.textContent = `Kartları At (${count})`;
    }

    const canPass = isMyTurn && Boolean(state.lastPlay);
    btnPass.disabled = !canPass;

    const canBluff =
      isMyTurn && Boolean(state.lastPlay) && state.lastPlay.sessionId !== state.mySessionId;
    btnCallBluff.disabled = !canBluff;
  }

  function renderLogs() {
    drawerLog.innerHTML = '';
    state.logs.forEach((entry) => {
      const div = document.createElement('div');
      div.className = `log-item ${entry.type}`;
      div.innerHTML = `<span class="log-time">${entry.time}</span>${escapeHtml(entry.text)}`;
      drawerLog.appendChild(div);
    });
  }

  function showBluffModal(res) {
    if (res.isBluff) {
      sfx.bluffCaught();
      bluffVerdictBadge.className = 'verdict-badge caught';
      bluffVerdictBadge.textContent = '🚨 BLÖF YAKALANDI!';
      bluffHeadline.textContent = `${res.accusedName} blöf yaparken yakalandı!`;
    } else {
      sfx.bluffTruth();
      bluffVerdictBadge.className = 'verdict-badge truth';
      bluffVerdictBadge.textContent = '✅ DOĞRU ÇIKTI!';
      bluffHeadline.textContent = `${res.accusedName} doğru söylemiş!`;
    }

    bluffSubtext.textContent = `${res.challengerName}, "${res.declaredLabel}" iddiasına Blöf dedi. Açılan kartlar:`;

    bluffCardsReveal.innerHTML = '';
    res.revealedCards.forEach((card, i) => {
      const isMatch = card.rank === res.declaredRank;
      const el = document.createElement('div');
      el.className = `reveal-card ${isRedSuit(card.suit) ? 'red' : 'black'} ${
        isMatch ? 'match' : 'mismatch'
      }`;
      el.style.animationDelay = `${i * 0.12}s`;
      el.innerHTML = `
        <div class="card-corner">
          <span class="card-rank">${card.rank}</span>
          <span class="card-suit-sm">${card.suit}</span>
        </div>
        <div class="card-suit-center">${card.suit}</div>
        <div class="card-corner bottom">
          <span class="card-rank">${card.rank}</span>
          <span class="card-suit-sm">${card.suit}</span>
        </div>
      `;
      bluffCardsReveal.appendChild(el);
    });

    bluffPenaltyText.textContent = `📦 ${res.loserName}, yerdeki ${res.pileCount} kartı eline aldı!`;
    modalBluff.classList.remove('hidden');
  }

  function showRoundOverModal() {
    sfx.win();
    const w = state.roundWinner;

    if (state.gameType === 'pisti') {
      const breakdown = state.pistiState?.roundBreakdown || [];
      if (w.isMatchWin) {
        winnerHeadline.textContent = `🏆 ${w.name} Pişti Maçını Kazandı!`;
        winnerSubtext.textContent = `${state.settings.pistiTarget || 101} hedef puanına ulaştı!`;
      } else {
        winnerHeadline.textContent = `${state.roundNumber}. El Tamamlandı`;
        winnerSubtext.textContent = `El lideri: ${w.name} (+${w.pointsEarned} puan) · Hedef: ${state.settings.pistiTarget || 101}`;
      }

      scoreboardBody.innerHTML = '';
      const sorted = [...breakdown].sort((a, b) => b.totalScore - a.totalScore);
      sorted.forEach((b) => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td><strong>${escapeHtml(b.name)}</strong>${b.pistiCount > 0 ? ` 🔥×${b.pistiCount}` : ''}</td>
          <td>${b.capturedCount} kart${b.majorityPts ? ' (+3)' : ''}</td>
          <td>+${b.roundTotal}p</td>
          <td><strong>${b.totalScore}</strong></td>
        `;
        scoreboardBody.appendChild(tr);
      });

      const isHost = state.hostSessionId === state.mySessionId;
      btnNextRound.textContent = w.isMatchWin ? '🃏 Yeni Maç Başlat' : '🃏 Yeni El Dağıt';
      btnNextRound.classList.toggle('hidden', !isHost);
      waitHostNext.classList.toggle('hidden', isHost);
      modalRoundOver.classList.remove('hidden');
      return;
    }

    winnerHeadline.textContent = `${w.name} ${state.roundNumber}. Eli Kazandı!`;
    winnerSubtext.textContent = `Bu elden +${w.pointsEarned} puan kazandı.`;

    scoreboardBody.innerHTML = '';
    const sorted = [...state.players].sort((a, b) => b.score - a.score);
    sorted.forEach((p) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><strong>${escapeHtml(p.name)}</strong>${p.sessionId === w.sessionId ? ' 🏆' : ''}</td>
        <td>${p.cardCount}</td>
        <td>${p.wins}</td>
        <td><strong>${p.score}</strong></td>
      `;
      scoreboardBody.appendChild(tr);
    });

    const isHost = state.hostSessionId === state.mySessionId;
    btnNextRound.classList.toggle('hidden', !isHost);
    waitHostNext.classList.toggle('hidden', isHost);
    modalRoundOver.classList.remove('hidden');
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ================= SOCKET EVENTS =================
  socket.on('room_state', (newState) => {
    const prevTurn = lastTurnSessionId;
    const prevPile = lastPileCount;
    state = newState;
    lastTurnSessionId = state.turnSessionId;
    lastPileCount = state.pileCount;

    if (state.status === 'lobby') {
      renderLobby();
    } else {
      if (state.pileCount > prevPile && state.lastPlay?.sessionId !== state.mySessionId) {
        sfx.playCards();
      }
      if (
        state.status === 'playing' &&
        state.turnSessionId === state.mySessionId &&
        prevTurn !== state.mySessionId
      ) {
        sfx.yourTurn();
      }
      renderGame();
    }
  });

  socket.on('player_reaction', ({ sessionId: fromId, name, emoji, text }) => {
    sfx.pop();
    const label = text ? `${emoji} ${text}` : emoji;
    const targetChip = opponentsRow.querySelector(`[data-session-id="${fromId}"]`);
    if (targetChip) {
      const bubble = document.createElement('div');
      bubble.className = 'reaction-bubble';
      bubble.textContent = label;
      targetChip.appendChild(bubble);
      setTimeout(() => bubble.remove(), 2700);
    } else if (fromId === sessionId) {
      toast(`${name}: ${label}`);
    }
  });

  socket.on('chat_message', ({ sessionId: fromId, name, message, time }) => {
    const div = document.createElement('div');
    div.className = `chat-msg ${fromId === sessionId ? 'mine' : ''}`;
    div.innerHTML = `
      <div class="chat-msg-author">${escapeHtml(name)} · ${time}</div>
      <div>${escapeHtml(message)}</div>
    `;
    chatMessages.appendChild(div);
    chatMessages.scrollTop = chatMessages.scrollHeight;

    if (!sideDrawer.classList.contains('open') && fromId !== sessionId) {
      toast(`💬 ${name}: ${message}`);
    }
  });

  socket.on('connect', () => {
    if (state && state.code) {
      socket.emit('join_room', {
        code: state.code,
        name: localStorage.getItem('blof_player_name') || '',
        sessionId,
      });
    }
  });
})();
