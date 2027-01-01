(() => {
  'use strict';

  /* ======================================================================
     Дубляж Пати — клиент без сборщика: один IIFE, делегирование событий.
     Разделы: утилиты → состояние/сеть → экраны → запись → общий просмотр.
     ====================================================================== */

  const appEl = document.getElementById('app');
  const toastStack = document.getElementById('toasts');
  const connBanner = document.getElementById('connection-banner');
  const connBannerText = document.getElementById('connection-banner-text');
  const modalRoot = document.getElementById('modal-root');

  const SESSION_KEY = 'dp.session.v1';
  const RECENT_KEY = 'dp.recent.v1';
  const NAME_KEY = 'dp.name.v1';
  const ROLE_COLORS = ['#FF7A59', '#FFD166', '#5CE1E6', '#8AC926', '#70E1F5', '#FF8FB1'];
  const AVATAR_COLORS = ['#FF7A59', '#5CE1E6', '#FFD166', '#8AC926', '#C39BFF', '#FF8FB1', '#6FD6C2', '#FFB86B'];
  const COUNTDOWN_STEP_MS = 800;
  const API_TIMEOUT_MS = 20000;
  const UPLOAD_TIMEOUT_MS = 60000;
  const VOICE_EFFECT_STORAGE_KEY = 'dp.voiceEffect.v1';
  const VOICE_EFFECTS = [
    { id: 'none', label: 'Обычный', icon: '🎙', description: 'Твой голос без изменений.' },
    { id: 'robot', label: 'Робот', icon: '🤖', description: 'Металлический механический голос с лёгким эхом.' },
    { id: 'helium', label: 'Гелий', icon: '🎈', description: 'Высокий смешной голос.' },
    { id: 'demon', label: 'Демон', icon: '😈', description: 'Низкий тяжёлый голос.' },
    { id: 'echo', label: 'Эхо', icon: '🌀', description: 'Голос повторяется с задержкой.' },
    { id: 'telephone', label: 'Телефон', icon: '☎', description: 'Голос из старой телефонной трубки.' },
  ];

  function voiceEffectMeta(effectId) {
    return VOICE_EFFECTS.find((item) => item.id === effectId) || VOICE_EFFECTS[0];
  }

  function loadVoiceEffect() {
    try {
      const saved = localStorage.getItem(VOICE_EFFECT_STORAGE_KEY);
      return VOICE_EFFECTS.some((item) => item.id === saved) ? saved : 'none';
    } catch (_) {
      return 'none';
    }
  }

  function saveVoiceEffect(effectId) {
    try { localStorage.setItem(VOICE_EFFECT_STORAGE_KEY, effectId); } catch (_) { /* не критично */ }
  }

  class ApiError extends Error {
    constructor(message, status = 0, code = 'error') {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.code = code;
    }
  }

  function createClock() {
    return { offset: 0, bestRtt: Infinity, bestSampleAt: 0, now() { return Date.now() + this.offset; } };
  }

  function createRecordStore() {
    return {
      selectedRoleId: null,
      takes: new Map(),
      promptKey: null,
      tabsKey: null,
      controlsKey: null,
      failureKey: null,
      overlayMode: null,
      overlayText: '',
      cueRoleId: null,
      cueIndex: 0,
      cueTake: null,
      cueUrls: new Map(),
      cueVideoKey: null,
      cueTabsKey: null,
      cueSegmentsKey: null,
      cueAudio: null,
      cueAudioRaf: 0,
      effect: loadVoiceEffect(),
    };
  }

  function createStageStore() {
    return {
      token: 0,
      active: false,
      blocked: false,
      startAt: null,
      scheduledStartAt: null,
      rafId: 0,
      startTimer: 0,
      driftTimer: 0,
      endedTimer: 0,
      overlayKey: '',
      endedAt: 0,
      listenersAttached: false,
      userReadyPending: false,
      unlocking: false,
    };
  }

  const ui = {
    view: null,
    session: null,
    state: null,
    clips: [],
    ws: null,
    wsStatus: 'offline',
    allowReconnect: true,
    reconnectAttempt: 0,
    reconnectTimer: null,
    pingInterval: null,
    pingTimeouts: [],
    clock: createClock(),
    entryError: '',
    entryBusy: false,
    videoUploadBusy: false,
    joinCode: '',
    catalogCategory: 'all',
    homeTab: 'home',
    homeSearchOpen: false,
    homeQuery: '',
    cinema: null,
    cinemaCategory: 'comedy',
    cinemaPickerCategory: null,
    cinemaDubbingClip: null,
    cinemaBusy: false,
    preferredClipId: null,
    stats: null,
    manualMode: false,
    manualAssignments: {},
    lobbyClipId: undefined,
    record: createRecordStore(),
    stage: createStageStore(),
    voteBusy: null,
    eventLog: [],
    installPrompt: null,
  };

  window.__DP__ = {
    get state() { return ui.state; },
    get session() { return ui.session ? { ...ui.session, token: undefined } : null; },
    get view() { return ui.view; },
    get events() { return ui.eventLog.slice(); },
    serverNow: () => ui.clock.now(),
    getClock: () => ({ offset: ui.clock.offset, bestRtt: ui.clock.bestRtt, bestSampleAt: ui.clock.bestSampleAt }),
    getVideo: () => {
      const video = document.getElementById('syncVideo');
      if (!video) return null;
      return {
        paused: video.paused,
        currentTime: video.currentTime,
        ended: video.ended,
        readyState: video.readyState,
        controls: video.controls,
        muted: video.muted,
        error: video.error ? video.error.code : null,
      };
    },
    getRecordingVideo: () => {
      const video = document.getElementById('recordVideo');
      if (!video) return null;
      return { paused: video.paused, currentTime: video.currentTime, ended: video.ended, readyState: video.readyState };
    },
  };

  /* ======================================================================
     Утилиты
     ====================================================================== */

  const ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ESCAPE_MAP[char]);
  }

  function plural(count, forms) {
    const n = Math.abs(Number(count)) % 100;
    const n1 = n % 10;
    if (n > 10 && n < 20) return forms[2];
    if (n1 > 1 && n1 < 5) return forms[1];
    if (n1 === 1) return forms[0];
    return forms[2];
  }

  function formatTimecode(seconds) {
    const safe = Math.max(0, Number(seconds) || 0);
    const minutes = Math.floor(safe / 60);
    const rest = safe - minutes * 60;
    return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`;
  }

  function formatDuration(seconds) {
    const total = Math.round(Number(seconds) || 0);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }

  function formatRemaining(ms) {
    if (ms <= 0) return 'срок истёк';
    const totalMinutes = Math.ceil(ms / 60000);
    if (totalMinutes >= 60) {
      const hours = Math.floor(totalMinutes / 60);
      const minutes = totalMinutes % 60;
      return `${hours} ч ${minutes} мин`;
    }
    return `${totalMinutes} мин`;
  }

  function initials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    return parts.slice(0, 2).map((part) => part[0].toUpperCase()).join('');
  }

  function joinNames(names) {
    if (names.length <= 1) return names[0] || '';
    if (names.length === 2) return `${names[0]} и ${names[1]}`;
    return `${names.slice(0, -1).join(', ')} и ${names[names.length - 1]}`;
  }

  function roleAccent(index) {
    return ROLE_COLORS[Math.abs(Number(index) || 0) % ROLE_COLORS.length];
  }

  function scrollTop() {
    try { window.scrollTo({ top: 0, behavior: 'auto' }); } catch (_) { window.scrollTo(0, 0); }
  }

  /* ======================================================================
     Тосты, модальные окна, установка PWA
     ====================================================================== */

  function toast(message, kind = 'info', duration = 3600) {
    if (!toastStack) return;
    const node = document.createElement('div');
    node.className = `toast toast--${kind}`;
    node.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    node.innerHTML = `<span class="toast-icon" aria-hidden="true">${kind === 'error' ? '!' : kind === 'success' ? '✓' : 'i'}</span><span>${esc(message)}</span>`;
    toastStack.appendChild(node);
    requestAnimationFrame(() => node.classList.add('is-visible'));
    const remove = () => {
      node.classList.remove('is-visible');
      window.setTimeout(() => node.remove(), 240);
    };
    window.setTimeout(remove, duration);
    node.addEventListener('click', remove);
  }

  function openModal(html, label = 'Окно') {
    if (!modalRoot) return;
    stopModalVideo();
    modalRoot.innerHTML = `<div class="modal-backdrop" data-modal-backdrop><div class="modal card" role="dialog" aria-modal="true" aria-label="${esc(label)}"><button type="button" class="modal-close" data-action="close-modal" aria-label="Закрыть окно">×</button>${html}</div></div>`;
    document.body.classList.add('has-modal');
    const closeButton = modalRoot.querySelector('.modal-close');
    if (closeButton) closeButton.focus();
  }

  function closeModal() {
    if (!modalRoot) return;
    stopModalVideo();
    modalRoot.innerHTML = '';
    document.body.classList.remove('has-modal');
  }

  function stopModalVideo() {
    if (!modalRoot) return;
    modalRoot.querySelectorAll('video').forEach((video) => {
      try { video.pause(); } catch (_) { /* игнорируем */ }
      video.removeAttribute('src');
      try { video.load(); } catch (_) { /* игнорируем */ }
    });
  }

  function installHelpHtml() {
    return `
      <p class="eyebrow">Установка приложения</p>
      <h2>«Дубляж Пати» на главном экране</h2>
      <p class="modal-lead">Игра уже работает как PWA: открывается на весь экран и хранит оболочку для быстрого запуска. Установка бесплатна и не требует магазина приложений.</p>
      <div class="install-steps">
        <div><strong>Android · Chrome</strong><p>Нажми «Установить» в появившемся окне. Если окна нет: меню <b>⋮</b> → <b>Установить приложение</b> или <b>Добавить на главный экран</b>.</p></div>
        <div><strong>iPhone · Safari</strong><p>Кнопка «Поделиться» → <b>На экран «Домой»</b> → «Добавить».</p></div>
        <div><strong>Компьютер · Chrome / Edge</strong><p>Значок установки в адресной строке или меню браузера → <b>Установить «Дубляж Пати»</b>.</p></div>
      </div>
      <div class="notice notice--yellow"><strong>Важно для телефона в Wi-Fi:</strong> микрофон и установка PWA работают только на доверенном HTTPS (или на localhost). Если адрес начинается с <code>http://192.168…</code>, открой игру по HTTPS-адресу с доверенным сертификатом — как его включить, написано в README.</div>
      <div class="modal-actions"><button type="button" class="btn btn-primary" data-action="close-modal">Понятно</button></div>`;
  }

  function isStandalone() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }

  function syncInstallButtons() {
    const standalone = isStandalone();
    document.querySelectorAll('[data-install-entry]').forEach((button) => { button.hidden = standalone; });
    document.querySelectorAll('[data-install-prompt]').forEach((button) => { button.hidden = standalone || !ui.installPrompt; });
  }

  function initInstallPrompt() {
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      ui.installPrompt = event;
      syncInstallButtons();
    });
    window.addEventListener('appinstalled', () => {
      ui.installPrompt = null;
      syncInstallButtons();
      toast('Приложение установлено. Теперь оно на главном экране!', 'success', 4200);
    });
    window.matchMedia('(display-mode: standalone)').addEventListener?.('change', syncInstallButtons);
  }

  async function promptInstall() {
    if (ui.installPrompt) {
      const promptEvent = ui.installPrompt;
      ui.installPrompt = null;
      try {
        promptEvent.prompt();
        await promptEvent.userChoice;
      } catch (_) { /* пользователь мог закрыть окно */ }
      syncInstallButtons();
      return;
    }
    openModal(installHelpHtml(), 'Как установить приложение');
  }

  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    try {
      await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    } catch (error) {
      console.warn('Service worker не зарегистрирован:', error);
    }
  }

  /* ======================================================================
     Серверные часы
     ====================================================================== */

  function noteServerTime(serverTimeMs) {
    if (!Number.isFinite(Number(serverTimeMs))) return;
    if (ui.clock.bestRtt === Infinity) {
      ui.clock.offset = Number(serverTimeMs) - Date.now();
    }
  }

  function applyPong(message) {
    const serverTime = Number(message.server_time_ms);
    const clientTime = Number(message.client_time_ms);
    if (!Number.isFinite(serverTime) || !Number.isFinite(clientTime)) return;
    const now = Date.now();
    const rtt = Math.max(0, now - clientTime);
    const offset = serverTime + rtt / 2 - now;
    const stale = now - ui.clock.bestSampleAt > 25000;
    if (ui.clock.bestRtt === Infinity || rtt < ui.clock.bestRtt - 1 || (stale && rtt <= ui.clock.bestRtt + 40)) {
      ui.clock.offset = offset;
      ui.clock.bestRtt = rtt;
      ui.clock.bestSampleAt = now;
    }
  }

  function sendPing() {
    if (!ui.ws || ui.ws.readyState !== WebSocket.OPEN) return;
    try { ui.ws.send(JSON.stringify({ type: 'ping', client_time_ms: Date.now() })); } catch (_) { /* сокет закроется сам */ }
  }

  function startPing() {
    stopPing();
    ui.pingTimeouts = [0, 250, 550].map((delay) => window.setTimeout(sendPing, delay));
    ui.pingInterval = window.setInterval(sendPing, 10000);
  }

  function stopPing() {
    if (ui.pingInterval) { window.clearInterval(ui.pingInterval); ui.pingInterval = null; }
    ui.pingTimeouts.forEach((timer) => window.clearTimeout(timer));
    ui.pingTimeouts = [];
  }

  /* ======================================================================
     HTTP API, сессия и последние комнаты
     ====================================================================== */

  async function request(path, options = {}) {
    const { method = 'GET', body = null, auth = true, timeout = API_TIMEOUT_MS } = options;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeout);
    const headers = {};
    let url = path;
    if (auth && ui.session) {
      headers['X-Player-Token'] = ui.session.token;
      url += `${url.includes('?') ? '&' : '?'}player=${encodeURIComponent(ui.session.playerId)}`;
    }
    let payload;
    if (body instanceof FormData) {
      payload = body;
    } else if (body !== null && body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    try {
      const response = await fetch(url, { method, headers, body: payload, signal: controller.signal, cache: 'no-store' });
      const headerTime = Number(response.headers.get('X-Server-Time'));
      if (headerTime) noteServerTime(headerTime);
      const text = await response.text();
      let data = null;
      if (text) { try { data = JSON.parse(text); } catch (_) { data = null; } }
      if (!response.ok) {
        const detail = data && typeof data.detail === 'string' ? data.detail : `Сервер ответил ошибкой ${response.status}. Попробуй ещё раз.`;
        throw new ApiError(detail, response.status, data && data.code);
      }
      return data;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error && error.name === 'AbortError') {
        throw new ApiError('Сервер не ответил вовремя. Проверь соединение и попробуй ещё раз.', 0, 'timeout');
      }
      throw new ApiError('Нет соединения с сервером. Проверь Wi-Fi и попробуй ещё раз.', 0, 'network');
    } finally {
      window.clearTimeout(timer);
    }
  }

  function roomPath(suffix = '') {
    return `/api/rooms/${encodeURIComponent(ui.session.code)}${suffix}`;
  }

  const api = {
    clips: () => request('/api/clips', { auth: false }),
    cinema: () => request('/api/cinema', { auth: false }),
    cinemaDub: (sceneId) => request(`/api/cinema/${encodeURIComponent(sceneId)}/dub`, { method: 'POST', body: {}, auth: false, timeout: 240000 }),
    uploadClip: (formData) => request('/api/custom-clips', { method: 'POST', body: formData, auth: false, timeout: 300000 }),
    stats: () => request('/api/stats', { auth: false }),
    createRoom: (name, clipId = null) => request('/api/rooms', { method: 'POST', body: { name, clip_id: clipId || null }, auth: false }),
    joinRoom: (code, name) => request(`/api/rooms/${encodeURIComponent(code)}/join`, { method: 'POST', body: { name }, auth: false }),
    getRoom: () => request(roomPath()),
    settings: (changes) => request(roomPath('/settings'), { method: 'PATCH', body: changes }),
    assignAuto: () => request(roomPath('/assign'), { method: 'POST', body: { mode: 'auto' } }),
    assignManual: (assignments) => request(roomPath('/assign'), { method: 'POST', body: { mode: 'manual', assignments } }),
    start: () => request(roomPath('/start'), { method: 'POST', timeout: 600000 }),
    mix: () => request(roomPath('/mix'), { method: 'POST' }),
    ready: () => request(roomPath('/ready'), { method: 'POST' }),
    playbackStart: (force) => request(roomPath('/playback/start'), { method: 'POST', body: { force: Boolean(force) } }),
    openVoting: () => request(roomPath('/voting/open'), { method: 'POST' }),
    vote: (targetId) => request(roomPath('/vote'), { method: 'POST', body: { target_player_id: targetId } }),
    finishVoting: () => request(roomPath('/voting/finish'), { method: 'POST' }),
    nextRound: () => request(roomPath('/next-round'), { method: 'POST' }),
    upload: (roleId, blob, filename, cueIndex = null, effect = 'none') => {
      const form = new FormData();
      form.append('role_id', roleId);
      form.append('file', blob, filename);
      if (cueIndex !== null && cueIndex !== undefined) form.append('cue_index', String(cueIndex));
      form.append('effect', effect || 'none');
      return request(roomPath('/upload'), { method: 'POST', body: form, timeout: UPLOAD_TIMEOUT_MS });
    },
  };

  function loadStoredSession() {
    try {
      const parsed = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
      if (parsed && parsed.code && parsed.playerId && parsed.token && parsed.name) return parsed;
    } catch (_) { /* повреждённое хранилище игнорируем */ }
    return null;
  }

  function storeSession(session) {
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch (_) { /* приватный режим */ }
  }

  function clearStoredSession() {
    try { sessionStorage.removeItem(SESSION_KEY); } catch (_) { /* игнорируем */ }
  }

  function loadRecent() {
    try {
      const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((entry) => entry && entry.code && entry.playerId && entry.token && entry.name)
        .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
        .slice(0, 5);
    } catch (_) { return []; }
  }

  function saveRecent(list) {
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 6))); } catch (_) { /* игнорируем */ }
  }

  function rememberSession(session) {
    const list = loadRecent().filter((entry) => !(entry.code === session.code && entry.playerId === session.playerId));
    list.unshift({ code: session.code, name: session.name, playerId: session.playerId, token: session.token, savedAt: Date.now() });
    saveRecent(list);
  }

  function forgetRecent(code, playerId) {
    saveRecent(loadRecent().filter((entry) => !(entry.code === code && entry.playerId === playerId)));
  }

  /* ======================================================================
     WebSocket: подключение, переподключение, события
     ====================================================================== */

  function connLabel(status) {
    if (status === 'online') return 'На связи';
    if (status === 'connecting') return 'Подключаемся…';
    if (status === 'reconnecting') return 'Переподключаемся…';
    return 'Нет связи';
  }

  function updateConnIndicators() {
    document.querySelectorAll('[data-conn-pill]').forEach((pill) => {
      pill.dataset.status = ui.wsStatus;
      const label = pill.querySelector('[data-conn-label]');
      if (label) label.textContent = connLabel(ui.wsStatus);
    });
  }

  function showConnBanner(message) {
    if (!connBanner) return;
    if (connBannerText) connBannerText.textContent = message;
    connBanner.hidden = false;
    document.body.classList.add('has-conn-banner');
  }

  function hideConnBanner() {
    if (!connBanner) return;
    connBanner.hidden = true;
    document.body.classList.remove('has-conn-banner');
  }

  function teardownSocket() {
    if (ui.reconnectTimer) { window.clearTimeout(ui.reconnectTimer); ui.reconnectTimer = null; }
    stopPing();
    const socket = ui.ws;
    ui.ws = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      try { socket.close(); } catch (_) { /* уже закрыт */ }
    }
  }

  function connectWs() {
    teardownSocket();
    ui.allowReconnect = true;
    ui.reconnectAttempt = 0;
    openSocket();
  }

  function openSocket() {
    if (!ui.session) return;
    const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
    const url = `${protocol}://${location.host}/ws/${encodeURIComponent(ui.session.code)}?player=${encodeURIComponent(ui.session.playerId)}&token=${encodeURIComponent(ui.session.token)}`;
    let socket;
    try {
      socket = new WebSocket(url);
    } catch (_) {
      ui.wsStatus = 'reconnecting';
      updateConnIndicators();
      scheduleReconnect();
      return;
    }
    ui.ws = socket;
    ui.wsStatus = 'connecting';
    updateConnIndicators();
    socket.onopen = () => {
      if (ui.ws !== socket) return;
      ui.wsStatus = 'online';
      ui.reconnectAttempt = 0;
      hideConnBanner();
      updateConnIndicators();
      startPing();
    };
    socket.onmessage = (event) => {
      if (ui.ws !== socket) return;
      handleWsMessage(event);
    };
    socket.onclose = (event) => {
      if (ui.ws === socket) ui.ws = null;
      stopPing();
      if (!ui.allowReconnect || !ui.session) { updateConnIndicators(); return; }
      if (event.code === 4401 || event.code === 4404) {
        handleSessionLost(event.code === 4404
          ? 'Комната закрыта: срок её действия истёк. Создай новую комнату или войди по новому коду.'
          : 'Сессия игрока недействительна. Войди в комнату заново.');
        return;
      }
      ui.wsStatus = 'reconnecting';
      updateConnIndicators();
      showConnBanner('Нет соединения. Переподключаемся…');
      cancelActiveRecordings('Связь с комнатой потеряна — запись отменена. После переподключения запиши ещё раз.');
      scheduleReconnect();
    };
    socket.onerror = () => { /* после ошибки браузер пришлёт onclose */ };
  }

  function scheduleReconnect() {
    if (ui.reconnectTimer || !ui.allowReconnect || !ui.session) return;
    const delay = Math.min(5000, 500 * Math.pow(1.7, ui.reconnectAttempt));
    ui.reconnectAttempt += 1;
    ui.reconnectTimer = window.setTimeout(async () => {
      ui.reconnectTimer = null;
      if (!ui.allowReconnect || !ui.session) return;
      try {
        const fresh = await api.getRoom();
        if (fresh) applyState(fresh);
      } catch (error) {
        if (error instanceof ApiError && (error.status === 401 || error.status === 404)) {
          handleSessionLost(error.status === 404
            ? 'Комната закрыта: срок её действия истёк. Создай новую комнату или войди по новому коду.'
            : 'Сессия игрока недействительна. Войди в комнату заново.');
          return;
        }
      }
      if (!ui.ws) openSocket();
    }, delay);
  }

  function handleSessionLost(message) {
    const previous = ui.session;
    ui.allowReconnect = false;
    teardownSocket();
    const oldView = ui.view;
    leaveView(oldView, 'entry');
    if (previous) forgetRecent(previous.code, previous.playerId);
    clearStoredSession();
    hideConnBanner();
    ui.session = null;
    ui.state = null;
    ui.view = null;
    ui.voteBusy = null;
    ui.entryError = message || 'Комната больше недоступна.';
    ui.wsStatus = 'offline';
    render();
    scrollTop();
  }

  function startSession(session, initialState) {
    teardownSocket();
    document.body.classList.remove('has-sheet');
    ui.session = session;
    ui.state = initialState;
    ui.clock = createClock();
    ui.eventLog = [];
    ui.entryError = '';
    ui.joinCode = '';
    ui.preferredClipId = null;
    ui.voteBusy = null;
    ui.view = null;
    storeSession(session);
    rememberSession(session);
    connectWs();
    render();
    scrollTop();
  }

  async function enterRoom(session, explicit = false) {
    ui.allowReconnect = false;
    teardownSocket();
    const oldView = ui.view;
    leaveView(oldView, 'entry');
    ui.view = null;
    ui.session = session;
    ui.state = null;
    ui.entryError = '';
    appEl.innerHTML = `<div class="boot-screen" role="status"><img src="/icons/icon-192.png" width="72" height="72" alt=""><p>Дубляж Пати</p><span>${explicit ? 'Возвращаемся в комнату…' : 'Подключаемся к комнате…'}</span></div>`;
    try {
      const state = await api.getRoom();
      ui.clock = createClock();
      ui.eventLog = [];
      ui.state = state;
      storeSession(session);
      rememberSession(session);
      ui.view = null;
      connectWs();
      render();
      scrollTop();
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 404)) {
        forgetRecent(session.code, session.playerId);
        clearStoredSession();
        ui.session = null;
        ui.state = null;
        ui.entryError = error.status === 404
          ? 'Комната не найдена или уже закрыта. Создай новую или войди по другому коду.'
          : 'Не удалось восстановить вход. Введи имя и войди снова.';
      } else {
        ui.session = null;
        ui.state = null;
        ui.entryError = error.message || 'Не удалось подключиться к серверу.';
      }
      ui.view = null;
      render();
    }
  }

  function handleWsMessage(event) {
    let message;
    try { message = JSON.parse(event.data); } catch (_) { return; }
    if (!message || typeof message.type !== 'string') return;
    if (message.type === 'pong') {
      applyPong(message);
      return;
    }
    noteServerTime(message.server_time_ms);
    ui.eventLog.push(message.type);
    if (ui.eventLog.length > 120) ui.eventLog.shift();
    const previousState = ui.state ? ui.state.state : null;
    if (message.state) applyState(message.state);
    if (message.type === 'player_joined' && message.player_id !== ui.session?.playerId) {
      toast(`${message.name} присоединяется к игре`, 'info', 2600);
    } else if (message.type === 'mix_ready') {
      toast('Микс готов! Занимайте места у экрана.', 'success', 3500);
    } else if (message.type === 'mix_failed') {
      toast(message.error || 'Не удалось собрать микс. Хост может попробовать ещё раз.', 'error', 5200);
    } else if (message.type === 'vote_open' && previousState === 'playing') {
      toast('Голосование открыто!', 'info', 2800);
    }
  }

  function applyState(nextState) {
    if (!nextState) return;
    if (ui.session && Array.isArray(nextState.players) && !nextState.players.some((player) => player.id === ui.session.playerId)) {
      handleSessionLost('Тебя больше нет в этой комнате. Войди заново или создай новую.');
      return;
    }
    ui.state = nextState;
    render();
  }

  /* ======================================================================
     Общие фрагменты разметки
     ====================================================================== */

  function topbarTemplate() {
    const s = ui.state;
    return `
      <header class="topbar">
        <div class="brand">
          <img src="/icons/icon-192.png" width="42" height="42" alt="">
          <span class="brand-name">Дубляж <em>Пати</em></span>
        </div>
        <div class="topbar-right">
          <span class="pill pill--round">Раунд ${s.current_round}</span>
          <span class="conn-pill" data-conn-pill data-status="${esc(ui.wsStatus)}"><i aria-hidden="true"></i><span data-conn-label>${esc(connLabel(ui.wsStatus))}</span></span>
          <button type="button" class="btn btn-ghost btn-sm" data-action="install" data-install-prompt hidden>Установить</button>
        </div>
      </header>`;
  }

  function myPlayer() {
    if (!ui.state || !ui.session) return null;
    return ui.state.players.find((player) => player.id === ui.session.playerId) || null;
  }

  function isHost() {
    return Boolean(ui.state && ui.state.viewer && ui.state.viewer.is_host);
  }

  function myRoles() {
    if (!ui.state || !ui.session) return [];
    return ui.state.roles.filter((role) => role.player_id === ui.session.playerId);
  }

  function roleById(roleId) {
    return ui.state ? ui.state.roles.find((role) => role.id === roleId) || null : null;
  }

  function playerById(playerId) {
    return ui.state ? ui.state.players.find((player) => player.id === playerId) || null : null;
  }

  function avatarColor(playerId) {
    const index = ui.state ? ui.state.players.findIndex((player) => player.id === playerId) : 0;
    return AVATAR_COLORS[Math.max(0, index) % AVATAR_COLORS.length];
  }

  function statusPill(player) {
    if (player.recorded_count > 0 && player.recorded_count < player.roles_count) {
      return `<span class="status-pill status-pill--part">${player.recorded_count} из ${player.roles_count}</span>`;
    }
    return player.has_recorded
      ? '<span class="status-pill status-pill--ok">Записал</span>'
      : '<span class="status-pill">Не записал</span>';
  }

  function roleNamesForPlayer(playerId) {
    if (!ui.state) return [];
    return ui.state.roles.filter((role) => role.player_id === playerId).map((role) => role.role);
  }

  function playerOptionsHtml(selectedId) {
    const s = ui.state;
    return `<option value="" ${!selectedId ? 'selected' : ''}>— не назначен —</option>` + s.players
      .map((player) => `<option value="${esc(player.id)}" ${selectedId === player.id ? 'selected' : ''}>${esc(player.name)}${player.id === ui.session.playerId ? ' (ты)' : ''}</option>`)
      .join('');
  }

  /* ======================================================================
     Экран 1. Вход
     ====================================================================== */

  function recentSessionsHtml() {
    const recent = loadRecent();
    if (!recent.length) return '';
    return `
      <div class="recent-block">
        <h3>Вернуться в комнату</h3>
        <div class="recent-list">
          ${recent.map((entry) => `
            <div class="recent-row">
              <button type="button" class="recent-main" data-action="resume" data-code="${esc(entry.code)}" data-player="${esc(entry.playerId)}">
                <span class="recent-code">${esc(entry.code)}</span>
                <span class="recent-name">${esc(entry.name)}</span>
                <span class="recent-time">${entry.savedAt ? new Date(entry.savedAt).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''}</span>
              </button>
              <button type="button" class="icon-button" data-action="forget-session" data-code="${esc(entry.code)}" data-player="${esc(entry.playerId)}" aria-label="Убрать комнату ${esc(entry.code)} из недавних">×</button>
            </div>`).join('')}
        </div>
        <p class="hint">Это сохраняется только в твоём браузере. Если комната уже закрыта, запись исчезнет после первой попытки входа.</p>
      </div>`;
  }

  /* ======================================================================
     Каталог сцен: главная, категории, featured-карточка и плитки
     ====================================================================== */

  function clipLineCount(clip) {
    return (clip.roles || []).reduce((sum, role) => sum + (Array.isArray(role.lines) ? role.lines.length : 1), 0);
  }

  function clipIsFullScene(clip) {
    return clip.recording_mode === 'cue' || (clip.roles || []).some((role) => (Array.isArray(role.lines) ? role.lines.length : 1) > 1);
  }

  function clipLanguageBadge(clip) {
    const code = String((clip && clip.language) || 'ru').toLowerCase();
    return code === 'ru' ? 'RU' : code.toUpperCase().slice(0, 3);
  }

  function clipLanguageLabel(clip) {
    const code = String((clip && clip.language) || 'ru').toLowerCase();
    if (code === 'ru') return 'Русский';
    if (code === 'en') return 'English';
    return code.toUpperCase();
  }

  function clipMatchesCategory(clip, categoryId) {
    if (!categoryId || categoryId === 'all') return true;
    if (categoryId === 'open') return (clip.categories || []).includes('Открытое кино');
    if (categoryId === 'full') return clipIsFullScene(clip);
    if (categoryId.startsWith('cat:')) return (clip.categories || []).includes(categoryId.slice(4));
    return true;
  }

  function catalogCategories() {
    const base = [
      { id: 'all', label: 'Все сцены' },
      { id: 'full', label: 'Полные сцены' },
    ];
    const known = new Set(['Открытое кино', 'Новинки', 'Демо']);
    for (const clip of ui.clips) {
      for (const category of clip.categories || []) {
        if (known.has(category)) continue;
        const id = `cat:${category}`;
        if (!base.some((item) => item.id === id)) base.push({ id, label: category });
      }
    }
    return base.filter((item) => item.id === 'all' || ui.clips.some((clip) => clipMatchesCategory(clip, item.id)));
  }

  function catalogCategoryLabel(categoryId) {
    const found = catalogCategories().find((item) => item.id === categoryId);
    return found ? found.label : 'Все сцены';
  }

  function catalogFilteredClips() {
    return ui.clips.filter((clip) => clipMatchesCategory(clip, ui.catalogCategory));
  }

  function catalogFeaturedClip() {
    const clips = catalogFilteredClips();
    if (!clips.length) return null;
    const preferred = clips.find((clip) => clip.id === ui.preferredClipId);
    if (preferred) return preferred;
    return clips.find((clip) => clip.is_new) || clips[0];
  }

  function catalogChipsHtml(actionName, activeCategory = ui.catalogCategory) {
    const categories = catalogCategories();
    return `<div class="category-chips" role="tablist" aria-label="Категории сцен">${categories.map((item) => {
      const active = item.id === activeCategory;
      const count = ui.clips.filter((clip) => clipMatchesCategory(clip, item.id)).length;
      return `<button type="button" class="category-chip ${active ? 'is-active' : ''}" role="tab" aria-selected="${active}" data-action="${actionName}" data-category="${esc(item.id)}">${esc(item.label)}<span>${count}</span></button>`;
    }).join('')}</div>`;
  }

  function sceneFallbackArt(clip, index) {
    return `<span class="scene-thumb-fallback scene-thumb-fallback--${index % 4}"><span class="scene-thumb-kicker">${esc(clip.credit ? (clip.credit.title || 'Кино') : (clip.categories || ['Дубляж'])[0] || 'Дубляж')}</span><strong>${esc(clip.title)}</strong></span>`;
  }

  function catalogSceneCardHtml(clip, options = {}) {
    const {
      index = 0,
      selectable = false,
      active = false,
      action = 'entry-scene',
      disabled = false,
    } = options;
    const lines = clipLineCount(clip);
    const roles = (clip.roles || []).length;
    const fullScene = clipIsFullScene(clip);
    const thumb = clip.thumbnail_url
      ? `<img src="${esc(clip.thumbnail_url)}" alt="" loading="lazy" decoding="async">`
      : sceneFallbackArt(clip, index);
    const picked = active
      ? `<span class="scene-picked">✓ ${selectable ? 'Выбран' : 'Для комнаты'}</span>`
      : '';
    const extra = `${fullScene ? 'полная сцена' : 'демо-клип'}${clip.credit ? ` · ${esc(clip.credit.title || '')} · ${esc(clip.credit.license || '')}` : ''}`;
    const label = `${clip.title} — ${roles} ${plural(roles, ['роль', 'роли', 'ролей'])}, ${lines} ${plural(lines, ['реплика', 'реплики', 'реплик'])}, ${formatDuration(clip.duration_s)}`;
    const classes = `scene-card ${selectable ? 'clip-card ' : ''}${active ? 'is-active' : ''}`;
    return `<button type="button" class="${classes}" data-action="${selectable ? 'select-clip' : action}" data-clip-id="${esc(clip.id)}" aria-pressed="${active}" aria-label="${esc(label)}" ${disabled ? 'disabled' : ''}>
      <span class="scene-thumb">
        <span class="scene-thumb-img">${thumb}</span>
        <span class="scene-flag" title="${esc(clipLanguageLabel(clip))}">${esc(clipLanguageBadge(clip))}</span>
        <span class="scene-duration">${esc(formatDuration(clip.duration_s))}</span>
        ${clip.is_new ? '<span class="scene-new">NEW</span>' : ''}
        ${picked}
      </span>
      <span class="scene-title">${esc(clip.title)}</span>
      <span class="scene-meta">${roles} ${plural(roles, ['роль', 'роли', 'ролей'])} · ${lines} ${plural(lines, ['реплика', 'реплики', 'реплик'])}</span>
      <span class="scene-extra">${extra}</span>
    </button>`;
  }

  function catalogGridHtml(clips, options = {}) {
    if (!clips.length) {
      return `<div class="empty scene-empty"><strong>В этой категории пока пусто</strong><p>Выбери «Все сцены» или добавь новый клип в папку <code>clips/</code>.</p></div>`;
    }
    return `<div class="scene-grid">${clips.map((clip, index) => catalogSceneCardHtml(clip, { ...options, index })).join('')}</div>`;
  }

  function catalogFeaturedHtml(item) {
    if (!item) {
      return `<div class="feature-empty empty"><strong>В этой категории пока пусто</strong><p>Выбери другую категорию или измени поиск.</p></div>`;
    }
    const meta = homeItemMeta(item);
    const tags = homeItemTags(item);
    const art = homeItemThumbHtml(item, 0);
    const playAction = item.kind === 'local' ? 'scene-preview' : 'cinema-play';
    const playIdAttr = item.kind === 'local'
      ? `data-clip-id="${esc(item.id)}"`
      : `data-cinema-id="${esc(item.id)}"`;
    const eyebrow = item.kind === 'local'
      ? (item.clip.credit ? (item.clip.credit.title || 'Открытый фильм') : 'Сцена для дубляжа')
      : `${item.scene.original_title || 'Открытое кино'} · ${item.scene.year || ''}`;
    return `<article class="feature-card has-image">
      <div class="feature-bg" aria-hidden="true">${art}</div>
      <div class="feature-shade" aria-hidden="true"></div>
      <div class="feature-content">
        <div class="feature-pills">
          <span class="feature-pill feature-pill--hot">✦ Сцена дня</span>
          ${tags.map((tag) => `<span class="feature-pill">${esc(tag)}</span>`).join('')}
        </div>
        <div class="feature-copy">
          <p class="feature-eyebrow">${esc(eyebrow)}</p>
          <h2 class="feature-title">${esc(item.title)}</h2>
          <p class="feature-meta">${esc(meta.text)}</p>
        </div>
        <div class="feature-actions">
          <button type="button" class="feature-voice-btn" data-action="voice-now" data-kind="${esc(item.kind)}" data-id="${esc(item.id)}"><span aria-hidden="true">🎙</span><span>Озвучить сейчас</span></button>
          <button type="button" class="feature-play-btn" data-action="${playAction}" ${playIdAttr} aria-label="Посмотреть сцену"><span aria-hidden="true">▶</span></button>
        </div>
      </div>
    </article>`;
  }

  function homeDateLabel() {
    try {
      return new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date()).toUpperCase();
    } catch (_) {
      return '';
    }
  }

  function livePillText() {
    const active = ui.stats && Number(ui.stats.active_rooms);
    return active > 0 ? `Сейчас в игре: ${active}` : 'Сервер онлайн';
  }

  function updateLivePills() {
    document.querySelectorAll('[data-live-pill]').forEach((node) => {
      const label = node.querySelector('span[data-live-label]');
      if (label) label.textContent = livePillText();
    });
  }

  function syncEntryPicked() {
    const pickedEl = document.getElementById('entryPicked');
    if (!pickedEl) return;
    const localClip = ui.clips.find((item) => item.id === ui.preferredClipId);
    const cinemaClip = ui.cinemaDubbingClip && ui.cinemaDubbingClip.id === ui.preferredClipId
      ? { id: ui.cinemaDubbingClip.id, title: ui.cinemaDubbingClip.title }
      : null;
    const clip = localClip || cinemaClip;
    if (clip) {
      pickedEl.hidden = false;
      pickedEl.innerHTML = `<span>Выбрана сцена: <strong>${esc(clip.title)}</strong></span><button type="button" class="chip-clear" data-action="clear-preferred">Сбросить</button>`;
    } else {
      pickedEl.hidden = true;
      pickedEl.innerHTML = '';
    }
    const createLabel = document.querySelector('#entryForm [data-mode="create"] > span');
    if (createLabel) createLabel.textContent = clip ? 'Создать комнату с этой сценой' : 'Создать комнату';
  }

  function renderEntryCatalog() {
    const chipsHost = document.getElementById('entryChips');
    if (!chipsHost) return;
    const categories = homeCategories();
    if (!categories.some((item) => item.id === ui.catalogCategory)) ui.catalogCategory = 'all';
    chipsHost.innerHTML = `<div class="category-chips" role="tablist" aria-label="Категории сцен">${categories.map((item) => {
      const active = item.id === ui.catalogCategory;
      return `<button type="button" class="category-chip ${active ? 'is-active' : ''}" role="tab" aria-selected="${active}" data-action="catalog-filter" data-category="${esc(item.id)}">${esc(item.label)}</button>`;
    }).join('')}</div>`;
    const items = homeFilteredItems();
    const featuredHost = document.getElementById('entryFeatured');
    if (featuredHost) featuredHost.innerHTML = catalogFeaturedHtml(homeFeaturedItem());
    const gridHost = document.getElementById('entryCatalog');
    if (gridHost) {
      gridHost.innerHTML = items.length
        ? `<div class="scene-grid">${items.map((item, index) => homeCardHtml(item, index)).join('')}</div>`
        : '<div class="empty scene-empty"><strong>Ничего не нашлось</strong><p>Выбери другую категорию или измени поиск.</p></div>';
    }
    bindHomeMediaFallbacks();
    const countEl = document.getElementById('entryCatalogCount');
    if (countEl) countEl.textContent = `${items.length} ${plural(items.length, ['сцена', 'сцены', 'сцен'])}`;
    const kicker = document.getElementById('entryCatalogKicker');
    if (kicker) kicker.textContent = ui.catalogCategory === 'all' ? 'КАТАЛОГ' : `КАТЕГОРИЯ · ${homeCategoryLabel(ui.catalogCategory).toUpperCase()}`;
    const title = document.getElementById('catalogTitle');
    if (title) title.textContent = ui.catalogCategory === 'all' ? 'Все сцены' : homeCategoryLabel(ui.catalogCategory);
    const quickCount = document.getElementById('quickSceneCount');
    if (quickCount) {
      const total = homeAllItems().length;
      quickCount.textContent = `${total} ${plural(total, ['сцена', 'сцены', 'сцен'])}`;
    }
    updateLivePills();
    syncEntryPicked();
  }

  function pickEntryScene(clipId, options = {}) {
    const clip = ui.clips.find((item) => item.id === clipId);
    if (!clip) return;
    ui.preferredClipId = clipId;
    ui.cinemaDubbingClip = null;
    ui.entryError = '';
    renderEntryCatalog();
    const form = document.getElementById('entryForm');
    const nameInput = document.getElementById('nameInput');
    if (!form || !nameInput) return;
    if (!String(nameInput.value || '').trim()) {
      try { nameInput.value = localStorage.getItem(NAME_KEY) || ''; } catch (_) { /* игнорируем */ }
    }
    if (options.autoCreate && String(nameInput.value || '').trim()) {
      setEntryError('');
      form.requestSubmit();
      return;
    }
    openStartSheet('name');
    toast(options.autoCreate
      ? 'Введи имя — и комната откроется с выбранной сценой.'
      : `Сцена «${clip.title}» будет в новой комнате. Введи имя и нажми «Создать комнату».`, 'info', 3800);
  }

  function pickCinemaDubbingClip(clipId, title, options = {}) {
    if (!clipId) return;
    ui.preferredClipId = clipId;
    ui.cinemaDubbingClip = { id: clipId, title: title || 'Сцена из кинотеки' };
    ui.entryError = '';
    renderEntryCatalog();
    const form = document.getElementById('entryForm');
    const nameInput = document.getElementById('nameInput');
    if (!form || !nameInput) return;
    if (!String(nameInput.value || '').trim()) {
      try { nameInput.value = localStorage.getItem(NAME_KEY) || ''; } catch (_) { /* игнорируем */ }
    }
    if (options.autoCreate && String(nameInput.value || '').trim()) {
      setEntryError('');
      form.requestSubmit();
      return;
    }
    openStartSheet('name');
    toast(`Сцена «${title}» готова к дубляжу. Введи имя и нажми «Создать комнату».`, 'info', 4200);
  }

  function openScenePreview(clipId) {
    const clip = ui.clips.find((item) => item.id === clipId);
    if (!clip) return;
    const lines = clipLineCount(clip);
    const roles = (clip.roles || []).length;
    openModal(`
      <div class="scene-preview-modal">
        <p class="eyebrow">${esc(clip.credit ? (clip.credit.title || 'Открытый фильм') : 'Сцена для дубляжа')}${clip.credit && clip.credit.license ? ` · ${esc(clip.credit.license)}` : ''}</p>
        <h2>${esc(clip.title)}</h2>
        <video class="scene-preview-video" src="${esc(clip.video_url)}" controls playsinline preload="metadata"></video>
        <p class="card-lead">${esc(clip.description || 'Немой клип для озвучки.')}</p>
        <div class="scene-preview-meta"><span>${roles} ${plural(roles, ['роль', 'роли', 'ролей'])}</span><span>${lines} ${plural(lines, ['реплика', 'реплики', 'реплик'])}</span><span>${formatDuration(clip.duration_s)}</span><span>${esc(clipLanguageLabel(clip))}</span></div>
        ${clip.credit ? `<p class="scene-preview-credit">${esc(clip.credit.author || '')}${clip.credit.source_url ? ` · <a href="${esc(clip.credit.source_url)}" target="_blank" rel="noopener noreferrer">источник</a>` : ''}${clip.credit.changes ? ` · ${esc(clip.credit.changes)}` : ''}</p>` : ''}
        <button type="button" class="feature-voice-btn" data-action="feature-voice" data-clip-id="${esc(clip.id)}"><span aria-hidden="true">🎙</span><span>Озвучить сейчас</span></button>
      </div>`, 'Сцена');
  }

  /* ======================================================================
     Онлайн-кинотека: фрагменты открытых фильмов с Internet Archive
     ====================================================================== */

  function cinemaLanguageBadge(scene) {
    if (scene.language === 'silent') return 'НЕМ';
    const code = String(scene.language || 'en').toLowerCase();
    return code === 'ru' ? 'RU' : code.toUpperCase().slice(0, 3);
  }

  function cinemaLanguageLabel(scene) {
    if (scene.language === 'silent') return 'Немое кино';
    const code = String(scene.language || 'en').toLowerCase();
    if (code === 'ru') return 'Русский';
    if (code === 'en') return 'English';
    return code.toUpperCase();
  }

  function cinemaFilteredScenes() {
    const scenes = (ui.cinema && Array.isArray(ui.cinema.scenes)) ? ui.cinema.scenes : [];
    if (!ui.cinemaCategory || ui.cinemaCategory === 'all') return scenes;
    return scenes.filter((scene) => scene.category === ui.cinemaCategory);
  }

  function cinemaChipsHtml() {
    const cinema = ui.cinema;
    if (!cinema || !Array.isArray(cinema.categories)) return '';
    const chips = [{ id: 'all', label: 'Все жанры', count: cinema.scenes.length }, ...cinema.categories];
    return `<div class="category-chips" role="tablist" aria-label="Жанры кинотеки">${chips.map((item) => {
      const active = item.id === ui.cinemaCategory;
      return `<button type="button" class="category-chip ${active ? 'is-active' : ''}" role="tab" aria-selected="${active}" data-action="cinema-filter" data-category="${esc(item.id)}">${esc(item.label)}<span>${item.count}</span></button>`;
    }).join('')}</div>`;
  }

  function cinemaCardHtml(scene, index) {
    const scripted = scene.recording_mode === 'cue' && Array.isArray(scene.roles);
    const metaLine = scripted
      ? `с текстом · ${scene.roles.length} ${plural(scene.roles.length, ['роль', 'роли', 'ролей'])} · ${scene.year}`
      : `${scene.original_title} · ${scene.year}`;
    const label = `${scene.title}, ${scene.year}. ${scene.category_label}. ${scripted ? 'Сценарная сцена с текстом.' : 'Фрагмент для импровизации.'} ${formatDuration(scene.duration_s)}. Открыть видео с Internet Archive`;
    return `<button type="button" class="scene-card cinema-card" data-action="cinema-play" data-cinema-id="${esc(scene.id)}" aria-label="${esc(label)}">
      <span class="scene-thumb">
        <span class="scene-thumb-img">
          <img src="${esc(scene.poster_url)}" alt="" loading="lazy" decoding="async" fetchpriority="low" referrerpolicy="no-referrer">
          <span class="cinema-thumb-fallback cinema-thumb-fallback--${index % 4}"><span>${esc(scene.category_label)}</span><strong>${esc(scene.title)}</strong></span>
        </span>
        <span class="scene-flag" title="${esc(cinemaLanguageLabel(scene))}">${esc(cinemaLanguageBadge(scene))}</span>
        <span class="scene-duration">${esc(formatDuration(scene.duration_s))}</span>
      </span>
      <span class="scene-title">${esc(scene.title)}</span>
      <span class="scene-meta">${esc(metaLine)}</span>
      <span class="scene-extra">${esc(scene.country)} · ${esc(scene.director)}</span>
    </button>`;
  }

  function renderCinema() {
    const gridHost = document.getElementById('cinemaGrid');
    if (!gridHost) return;
    const chipsHost = document.getElementById('cinemaChips');
    const countEl = document.getElementById('cinemaCount');
    const cinema = ui.cinema;
    if (!cinema || !Array.isArray(cinema.scenes) || !Array.isArray(cinema.categories)) {
      if (chipsHost) chipsHost.innerHTML = '';
      if (countEl) countEl.textContent = '';
      if (gridHost.dataset.renderedKey !== 'error') {
        gridHost.dataset.renderedKey = 'error';
        gridHost.innerHTML = '<div class="empty scene-empty"><strong>Кинотека временно недоступна</strong><p>Не удалось получить каталог открытых фильмов. Обнови страницу чуть позже — сцены для дубляжа продолжают работать.</p></div>';
      }
      return;
    }
    if (ui.cinemaCategory !== 'all' && !cinema.categories.some((item) => item.id === ui.cinemaCategory)) {
      ui.cinemaCategory = 'all';
    }
    if (chipsHost) chipsHost.innerHTML = cinemaChipsHtml();
    const scenes = cinemaFilteredScenes();
    if (countEl) countEl.textContent = `${scenes.length} ${plural(scenes.length, ['сцена', 'сцены', 'сцен'])}`;
    const key = `${ui.cinemaCategory}:${cinema.scenes.length}`;
    if (gridHost.dataset.renderedKey === key) return;
    gridHost.dataset.renderedKey = key;
    if (!scenes.length) {
      gridHost.innerHTML = '<div class="empty scene-empty"><strong>В этом жанре пока нет сцен</strong><p>Выбери другой жанр или «Все жанры».</p></div>';
      return;
    }
    gridHost.innerHTML = `<div class="scene-grid cinema-grid">${scenes.map((scene, index) => cinemaCardHtml(scene, index)).join('')}</div>`;
    gridHost.querySelectorAll('.cinema-card img').forEach((img) => {
      img.addEventListener('error', () => {
        const holder = img.closest('.scene-thumb-img');
        if (holder) holder.classList.add('is-fallback');
      }, { once: true });
    });
  }

  function setupCinemaPlayer(scene) {
    const video = document.getElementById('cinemaVideo');
    if (!video) return;
    const status = document.getElementById('cinemaVideoStatus');
    const start = Number(scene.start_s) || 0;
    const end = Number(scene.end_s) || start + Number(scene.duration_s || 0);
    const setStatus = (text, isError = false) => {
      if (!status) return;
      status.textContent = text;
      status.classList.toggle('is-error', isError);
    };
    setStatus('Загружаем фрагмент с Internet Archive…');
    const slowTimer = window.setTimeout(() => {
      if (video.isConnected && video.readyState < 1 && !video.error) {
        setStatus('Площадка отвечает медленно. Можно подождать ещё немного или открыть фильм на Internet Archive по ссылке ниже.');
      }
    }, 12000);
    video.addEventListener('loadedmetadata', () => {
      window.clearTimeout(slowTimer);
      const limit = Number.isFinite(video.duration) ? Math.max(0, video.duration - 1) : start;
      const target = Math.min(start, limit);
      try { video.currentTime = target; } catch (_) { /* дождёмся следующего события */ }
      setStatus(`Фрагмент ${formatTimecode(start)}–${formatTimecode(end)}. Запускаем воспроизведение…`);
      const attempt = video.play();
      if (attempt && typeof attempt.catch === 'function') {
        attempt.catch(() => {
          setStatus(`Видео загружено. Нажми ▶, чтобы включить фрагмент ${formatTimecode(start)}–${formatTimecode(end)}.`);
        });
      }
    });
    video.addEventListener('playing', () => {
      setStatus(`Идёт фрагмент ${formatTimecode(start)}–${formatTimecode(end)} · источник: Internet Archive`);
    });
    video.addEventListener('play', () => {
      if (Number.isFinite(video.duration) && video.currentTime >= end - 0.2) {
        try { video.currentTime = start; } catch (_) { /* пользователь может перемотать вручную */ }
      }
    });
    video.addEventListener('timeupdate', () => {
      if (video.currentTime >= end - 0.05) {
        video.pause();
        setStatus('Фрагмент завершён. Полный фильм можно открыть на Internet Archive по ссылке ниже.');
      }
    });
    video.addEventListener('error', () => {
      window.clearTimeout(slowTimer);
      setStatus('Не удалось загрузить видео с площадки. Проверь соединение или открой фильм на Internet Archive по ссылке ниже.', true);
    });
    video.src = scene.video_url;
    video.load();
  }

  function openCinemaScene(sceneId) {
    const cinema = ui.cinema;
    const scene = cinema && Array.isArray(cinema.scenes) ? cinema.scenes.find((item) => item.id === sceneId) : null;
    if (!scene) {
      toast('Не удалось найти эту сцену в кинотеке. Обнови страницу.', 'error');
      return;
    }
    const inLobby = Boolean(ui.session && ui.state && ui.state.state === 'lobby');
    const canDub = !inLobby || isHost();
    const scripted = scene.recording_mode === 'cue' && Array.isArray(scene.roles);
    const rolesCount = scripted ? scene.roles.length : 3;
    const linesCount = scripted ? scene.roles.reduce((sum, role) => sum + (Array.isArray(role.lines) ? role.lines.length : 0), 0) : 0;
    const dubNote = scripted
      ? `Сценарная сцена: ${rolesCount} ${plural(rolesCount, ['роль', 'роли', 'ролей'])}, ${linesCount} ${plural(linesCount, ['реплика', 'реплики', 'реплик'])}. Текст реплик на языке оригинала (${esc(cinemaLanguageLabel(scene))}); во время записи можно поставить паузу, чтобы прочитать или перевести. Сервер один раз подготовит видеофрагмент.`
      : 'Можно озвучить этот фрагмент: 3 роли, ~2 минуты, свободная импровизация — реплики придумываете сами. Сервер один раз подготовит видеофрагмент для записи.';
    const dubLabel = inLobby ? (canDub ? 'Выбрать для дубляжа' : 'Сцену выбирает хост') : 'Озвучить фрагмент';
    openModal(`
      <div class="scene-preview-modal cinema-modal">
        <p class="eyebrow">Кинотека · ${esc(scene.category_label)} · ${esc(scene.license)}</p>
        <h2>${esc(scene.title)} <span class="cinema-year">${esc(scene.year)}</span></h2>
        <p class="cinema-original">${esc(scene.original_title)} · ${esc(scene.country)} · реж. ${esc(scene.director)}</p>
        <video id="cinemaVideo" class="scene-preview-video" controls playsinline preload="metadata" poster="${esc(scene.poster_url)}" data-start="${esc(scene.start_s)}" data-end="${esc(scene.end_s)}"></video>
        <p class="cinema-video-status" id="cinemaVideoStatus" role="status" aria-live="polite"></p>
        <p class="card-lead">${esc(scene.description)}</p>
        <div class="scene-preview-meta"><span>${esc(cinemaLanguageLabel(scene))}</span><span>${esc(scene.license)}</span><span>${esc(formatTimecode(scene.start_s))}–${esc(formatTimecode(scene.end_s))}</span><span>${esc(formatDuration(scene.duration_s))}</span></div>
        <p class="scene-preview-credit">Фрагмент открытого фильма. Видео загружается напрямую с Internet Archive. · <a href="${esc(scene.source_url)}" target="_blank" rel="noopener noreferrer">Открыть фильм на Internet Archive</a></p>
        <p class="cinema-dub-note">${dubNote}</p>
        <button type="button" class="feature-voice-btn cinema-dub-btn" data-action="cinema-dub" data-cinema-id="${esc(scene.id)}" ${canDub ? '' : 'disabled'}><span aria-hidden="true">🎙</span><span>${dubLabel}</span></button>
        <p class="cinema-dub-status" id="cinemaDubStatus" role="status" aria-live="polite"></p>
      </div>`, 'Кинотека');
    setupCinemaPlayer(scene);
  }

  async function actionCinemaDub(element) {
    if (ui.cinemaBusy) return;
    const sceneId = element.dataset.cinemaId || '';
    const inLobby = Boolean(ui.session && ui.state && ui.state.state === 'lobby');
    if (inLobby && !isHost()) {
      toast('Сцену для дубляжа выбирает хост комнаты.', 'info', 3200);
      return;
    }
    const statusEl = document.getElementById('cinemaDubStatus');
    const originalHtml = element.innerHTML;
    const setStatus = (text, isError = false) => {
      if (!statusEl) return;
      statusEl.textContent = text;
      statusEl.classList.toggle('is-error', isError);
    };
    ui.cinemaBusy = true;
    element.disabled = true;
    element.innerHTML = '<span aria-hidden="true">⏳</span><span>Готовим фрагмент…</span>';
    setStatus('Загружаем двухминутный фрагмент с Internet Archive и готовим видео для записи. Это может занять до минуты…');
    try {
      const prepared = await api.cinemaDub(sceneId);
      if (inLobby) {
        const payload = await api.settings({ clip_id: prepared.clip_id });
        applyResponse(payload);
        closeModal();
        toast(`Сцена «${prepared.title}» выбрана для дубляжа. Это свободная импровизация: текст ролей придумывают игроки.`, 'success', 4600);
      } else {
        closeModal();
        pickCinemaDubbingClip(prepared.clip_id, prepared.title, { autoCreate: true });
      }
    } catch (error) {
      const message = error && error.message ? error.message : 'Не удалось подготовить фрагмент. Попробуй ещё раз.';
      setStatus(message, true);
      element.disabled = false;
      element.innerHTML = originalHtml;
      toast(message, 'error', 5000);
    } finally {
      ui.cinemaBusy = false;
    }
  }

  /* ======================================================================
     Приложение в одном окне: главная, лента, авторы, аккаунт
     ====================================================================== */

  function homeIcon(name) {
    const icons = {
      home: '<path d="M3 11.2 12 4l9 7.2"/><path d="M5.5 9.8V20h13V9.8"/><path d="M9.8 20v-5.2h4.4V20"/>',
      feed: '<circle cx="12" cy="12" r="9"/><path d="m10 8.4 6 3.6-6 3.6z" fill="currentColor" stroke="none"/>',
      mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.2a6.5 6.5 0 0 0 13 0"/><path d="M12 17.7V21"/><path d="M8.5 21h7"/>',
      authors: '<path d="M8 21h8"/><path d="M12 17v4"/><path d="M7 4h10v4.5a5 5 0 0 1-10 0z"/><path d="M7 6H4a3 3 0 0 0 3 3"/><path d="M17 6h3a3 3 0 0 1-3 3"/>',
      account: '<circle cx="12" cy="8" r="4"/><path d="M4.5 21a7.5 7.5 0 0 1 15 0"/>',
      search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/>',
    };
    return `<svg class="nav-svg" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || ''}</svg>`;
  }

  function homeLocalItems() {
    return (ui.clips || []).map((clip) => ({
      kind: 'local',
      id: clip.id,
      title: clip.title,
      clip,
    }));
  }

  function homeCinemaItems() {
    const scenes = ui.cinema && Array.isArray(ui.cinema.scenes) ? ui.cinema.scenes : [];
    return scenes.map((scene) => ({
      kind: 'cinema',
      id: scene.id,
      title: scene.title,
      scene,
    }));
  }

  function homeAllItems() {
    return [...homeLocalItems(), ...homeCinemaItems()];
  }

  function homeItemCategories(item) {
    if (item.kind === 'local') {
      if (item.clip.custom) return ['custom'];
      const list = ['scripted'];
      if (item.clip.is_new) list.push('new');
      return list;
    }
    const scripted = item.scene.recording_mode === 'cue';
    return [scripted ? 'scripted' : 'improv', `genre:${item.scene.category}`];
  }

  function homeCategories() {
    const items = homeAllItems();
    const list = [{ id: 'all', label: 'Все сцены' }];
    if (items.some((item) => item.kind === 'local' && item.clip.is_new)) list.push({ id: 'new', label: 'Новинки' });
    if (items.some((item) => item.kind === 'cinema')) list.push({ id: 'improv', label: 'Импровизации' });
    if (items.some((item) => item.kind === 'local' || (item.kind === 'cinema' && item.scene.recording_mode === 'cue'))) list.push({ id: 'scripted', label: 'С текстом' });
    const genres = ui.cinema && Array.isArray(ui.cinema.categories) ? ui.cinema.categories : [];
    for (const genre of genres) {
      if (items.some((item) => item.kind === 'cinema' && item.scene.category === genre.id)) list.push({ id: `genre:${genre.id}`, label: genre.label });
    }
    if (items.some((item) => item.kind === 'local' && item.clip.custom)) list.push({ id: 'custom', label: 'Мои видео' });
    return list;
  }

  function homeCategoryLabel(categoryId) {
    const found = homeCategories().find((item) => item.id === categoryId);
    return found ? found.label : 'Все сцены';
  }

  function homeItemMatches(item, categoryId) {
    if (!categoryId || categoryId === 'all') return true;
    return homeItemCategories(item).includes(categoryId);
  }

  function homeItemSearchText(item) {
    if (item.kind === 'local') {
      const clip = item.clip;
      return [clip.title, clip.description, clip.credit && clip.credit.title, clip.credit && clip.credit.author, ...(clip.categories || [])]
        .filter(Boolean).join(' ').toLowerCase();
    }
    const scene = item.scene;
    return [scene.title, scene.original_title, scene.description, scene.director, scene.country, scene.category_label, String(scene.year || '')]
      .filter(Boolean).join(' ').toLowerCase();
  }

  function homeFilteredItems() {
    let items = homeAllItems().filter((item) => homeItemMatches(item, ui.catalogCategory));
    const query = String(ui.homeQuery || '').trim().toLowerCase();
    if (query) items = items.filter((item) => homeItemSearchText(item).includes(query));
    return items;
  }

  function homeFeaturedItem() {
    const items = homeFilteredItems();
    if (!items.length) return null;
    const preferred = items.find((item) => {
      if (item.kind === 'local') return item.id === ui.preferredClipId;
      return item.id === ui.preferredClipId || `cinema-${item.id}` === ui.preferredClipId;
    });
    if (preferred) return preferred;
    return items.find((item) => item.kind === 'local' && item.clip.is_new) || items[0];
  }

  function homeItemTags(item) {
    if (item.kind === 'local') {
      if (item.clip.custom) return ['импровизация', 'моё видео'];
      return [clipIsFullScene(item.clip) ? 'полная сцена' : 'клип', item.clip.is_new ? 'новинка' : ''].filter(Boolean);
    }
    const scripted = item.scene.recording_mode === 'cue';
    return [scripted ? 'с текстом' : 'импровизация', item.scene.category_label, item.scene.year ? String(item.scene.year) : ''].filter(Boolean);
  }

  function homeItemThumbHtml(item, index = 0) {
    if (item.kind === 'local') {
      return item.clip.thumbnail_url
        ? `<img src="${esc(item.clip.thumbnail_url)}" alt="" loading="lazy" decoding="async">`
        : sceneFallbackArt(item.clip, index);
    }
    return `<img src="${esc(item.scene.poster_url)}" alt="" loading="lazy" decoding="async" fetchpriority="low" referrerpolicy="no-referrer">
      <span class="cinema-thumb-fallback cinema-thumb-fallback--${index % 4}"><span>${esc(item.scene.category_label)}</span><strong>${esc(item.scene.title)}</strong></span>`;
  }

  function homeItemMeta(item) {
    if (item.kind === 'local') {
      const clip = item.clip;
      const roles = (clip.roles || []).length;
      const lines = clipLineCount(clip);
      return {
        roles,
        lines,
        text: `${roles} ${plural(roles, ['роль', 'роли', 'ролей'])} · ${lines} ${plural(lines, ['реплика', 'реплики', 'реплик'])} · ${formatDuration(clip.duration_s)}`,
        extra: clip.credit ? `${clip.credit.title || ''}${clip.credit.license ? ` · ${clip.credit.license}` : ''}` : '',
        description: clip.description || 'Немой клип для озвучки.',
      };
    }
    const scene = item.scene;
    const scripted = scene.recording_mode === 'cue';
    const roleCount = scripted && Array.isArray(scene.roles) ? scene.roles.length : 3;
    const lineCount = scripted && Array.isArray(scene.roles)
      ? scene.roles.reduce((sum, role) => sum + (Array.isArray(role.lines) ? role.lines.length : 0), 0)
      : 1;
    return {
      roles: roleCount,
      lines: lineCount,
      text: scripted
        ? `${roleCount} ${plural(roleCount, ['роль', 'роли', 'ролей'])} · ${lineCount} ${plural(lineCount, ['реплика', 'реплики', 'реплик'])} · ${formatDuration(scene.duration_s)}`
        : `3 роли · импровизация · ${formatDuration(scene.duration_s)}`,
      extra: `${scene.original_title || ''}${scene.year ? ` · ${scene.year}` : ''}`,
      description: scene.description || '',
    };
  }

  function homeCardHtml(item, index) {
    const meta = homeItemMeta(item);
    const thumb = homeItemThumbHtml(item, index);
    if (item.kind === 'local') {
      return `<button type="button" class="scene-card" data-action="scene-preview" data-clip-id="${esc(item.id)}" aria-label="${esc(`${item.title} — ${meta.text}`)}">
        <span class="scene-thumb"><span class="scene-thumb-img">${thumb}</span><span class="scene-flag">${esc(clipLanguageBadge(item.clip))}</span><span class="scene-duration">${esc(formatDuration(item.clip.duration_s))}</span>${item.clip.is_new ? '<span class="scene-new">NEW</span>' : ''}</span>
        <span class="scene-title">${esc(item.title)}</span>
        <span class="scene-meta">${esc(meta.text)}</span>
        <span class="scene-extra">${esc(meta.extra)}</span>
      </button>`;
    }
    return `<button type="button" class="scene-card cinema-card" data-action="cinema-play" data-cinema-id="${esc(item.id)}" aria-label="${esc(`${item.title} — ${meta.text}`)}">
      <span class="scene-thumb"><span class="scene-thumb-img">${thumb}</span><span class="scene-flag" title="${esc(cinemaLanguageLabel(item.scene))}">${esc(cinemaLanguageBadge(item.scene))}</span><span class="scene-duration">${esc(formatDuration(item.scene.duration_s))}</span></span>
      <span class="scene-title">${esc(item.title)}</span>
      <span class="scene-meta">${esc(meta.extra)}</span>
      <span class="scene-extra">${esc(`${item.scene.country} · ${item.scene.director}`)}</span>
    </button>`;
  }

  function bindHomeMediaFallbacks() {
    document.querySelectorAll('#entryCatalog .scene-thumb-img img, #feedList .scene-thumb-img img').forEach((img) => {
      img.addEventListener('error', () => {
        const holder = img.closest('.scene-thumb-img');
        if (holder) holder.classList.add('is-fallback');
        else img.style.display = 'none';
      }, { once: true });
    });
    document.querySelectorAll('#entryFeatured .feature-bg img').forEach((img) => {
      img.addEventListener('error', () => { img.style.display = 'none'; }, { once: true });
    });
  }

  function homeFeedCardHtml(item, index) {
    const meta = homeItemMeta(item);
    const tags = homeItemTags(item);
    const duration = item.kind === 'local' ? item.clip.duration_s : item.scene.duration_s;
    const openAction = item.kind === 'local'
      ? `data-action="scene-preview" data-clip-id="${esc(item.id)}"`
      : `data-action="cinema-play" data-cinema-id="${esc(item.id)}"`;
    return `<article class="feed-card">
      <button type="button" class="feed-thumb" ${openAction} aria-label="${esc(`Смотреть: ${item.title}`)}">
        <span class="scene-thumb-img">${homeItemThumbHtml(item, index)}</span>
        <span class="scene-duration">${esc(formatDuration(duration))}</span>
        <span class="feed-play" aria-hidden="true">▶</span>
      </button>
      <div class="feed-body">
        <div class="feed-tags">${tags.map((tag) => `<span class="pill">${esc(tag)}</span>`).join('')}</div>
        <h3 class="feed-title">${esc(item.title)}</h3>
        <p class="feed-meta">${esc(meta.text)}${meta.extra ? ` · ${esc(meta.extra)}` : ''}</p>
        <p class="feed-desc">${esc(meta.description)}</p>
        <div class="feed-actions">
          <button type="button" class="feature-voice-btn feed-voice-btn" data-action="voice-now" data-kind="${esc(item.kind)}" data-id="${esc(item.id)}"><span aria-hidden="true">🎙</span><span>Озвучить</span></button>
          <button type="button" class="btn btn-secondary btn-sm feed-watch-btn" ${openAction}>Смотреть</button>
        </div>
      </div>
    </article>`;
  }

  function renderFeedPanel() {
    const host = document.getElementById('feedList');
    if (!host) return;
    const items = homeFilteredItems();
    const count = document.getElementById('feedCount');
    if (count) count.textContent = `${items.length} ${plural(items.length, ['сцена', 'сцены', 'сцен'])}`;
    const title = document.getElementById('feedTitle');
    if (title) title.textContent = ui.catalogCategory === 'all' ? 'Лента сцен' : homeCategoryLabel(ui.catalogCategory);
    host.innerHTML = items.length
      ? items.map((item, index) => homeFeedCardHtml(item, index)).join('')
      : '<div class="empty scene-empty"><strong>В ленте пока пусто</strong><p>Выбери другую категорию или измени поиск.</p></div>';
    bindHomeMediaFallbacks();
  }

  function homeAuthorsData() {
    const map = new Map();
    for (const item of homeAllItems()) {
      let name = '';
      let role = '';
      if (item.kind === 'local') {
        if (item.clip.custom) {
          name = 'Ты';
          role = 'Своё видео';
        } else {
          const full = String((item.clip.credit && item.clip.credit.author) || 'Blender Foundation');
          name = full.split('/')[0].trim() || 'Blender Foundation';
          role = 'Открытая студия';
        }
      } else {
        name = item.scene.director || 'Неизвестный автор';
        role = 'Режиссёр';
      }
      if (!map.has(name)) map.set(name, { name, role, works: [] });
      map.get(name).works.push(item);
    }
    return Array.from(map.values()).sort((a, b) => b.works.length - a.works.length || a.name.localeCompare(b.name, 'ru'));
  }

  function renderAuthorsPanel() {
    const host = document.getElementById('authorsList');
    if (!host) return;
    const authors = homeAuthorsData();
    const count = document.getElementById('authorsCount');
    if (count) count.textContent = `${authors.length} ${plural(authors.length, ['автор', 'автора', 'авторов'])}`;
    if (!authors.length) {
      host.innerHTML = '<div class="empty scene-empty"><strong>Авторов пока нет</strong><p>Добавь сцены в каталог.</p></div>';
      return;
    }
    host.innerHTML = authors.map((author, index) => {
      const color = AVATAR_COLORS[index % AVATAR_COLORS.length];
      const works = author.works.map((item) => {
        const action = item.kind === 'local'
          ? `data-action="scene-preview" data-clip-id="${esc(item.id)}"`
          : `data-action="cinema-play" data-cinema-id="${esc(item.id)}"`;
        const sub = item.kind === 'local'
          ? ((item.clip.credit && item.clip.credit.title) || 'сцена')
          : `${item.scene.year || ''} · ${item.scene.category_label || ''}`;
        return `<button type="button" class="author-work" ${action}><span class="author-work-title">${esc(item.title)}</span><span class="author-work-sub">${esc(sub)}</span></button>`;
      }).join('');
      return `<article class="author-card">
        <div class="author-head">
          <span class="author-avatar" style="--av:${color}" aria-hidden="true">${esc(initials(author.name))}</span>
          <div class="author-info"><h3>${esc(author.name)}</h3><p>${esc(author.role)} · ${author.works.length} ${plural(author.works.length, ['сцена', 'сцены', 'сцен'])}</p></div>
        </div>
        <div class="author-works">${works}</div>
      </article>`;
    }).join('');
  }

  function accountPanelHtml() {
    let name = '';
    try { name = localStorage.getItem(NAME_KEY) || ''; } catch (_) { /* игнорируем */ }
    const safeName = name.trim();
    const unsafe = !window.isSecureContext;
    const total = homeAllItems().length;
    const recent = recentSessionsHtml();
    return `<section class="account-card">
        <span class="account-avatar" aria-hidden="true">${esc(safeName ? initials(safeName) : '♪')}</span>
        <div class="account-info"><p class="section-kicker">АККАУНТ</p><h2>${esc(safeName || 'Гость')}</h2><p class="hint">${safeName ? 'Имя хранится только в этом браузере' : 'Имя появится после первой комнаты'}</p></div>
      </section>
      <div class="account-actions">
        <button type="button" class="btn btn-primary btn-block" data-action="open-start-sheet" data-focus="name">Создать комнату</button>
        <button type="button" class="btn btn-secondary btn-block" data-action="open-start-sheet" data-focus="code">Войти по коду</button>
      </div>
      <div class="account-links">
        <button type="button" class="account-link" data-action="install" data-install-entry><span aria-hidden="true">⬇</span><span>Установить приложение</span><span aria-hidden="true">›</span></button>
        <button type="button" class="account-link" data-action="open-help"><span aria-hidden="true">?</span><span>Как играть</span><span aria-hidden="true">›</span></button>
      </div>
      ${recent || '<p class="hint account-hint">Здесь появятся комнаты, в которые ты заходил.</p>'}
      <p class="secure-note ${unsafe ? 'secure-note--warn' : ''}">${unsafe ? '<strong>Нужен HTTPS.</strong> По адресу вроде <code>http://192.168…</code> телефон не даст микрофон и не предложит установку. Открой игру по HTTPS-адресу.' : '<strong>Микрофон готов к бою.</strong> Разреши браузеру доступ к нему, когда нажмёшь «Записать».'}</p>
      <p class="account-about">Дубляж Пати · вечеринка-дубляж для компании · ${total} ${plural(total, ['сцена', 'сцены', 'сцен'])}</p>`;
  }

  function renderAccountPanel() {
    const host = document.getElementById('accountPanel');
    if (host) host.innerHTML = accountPanelHtml();
  }

  function renderHomeTab() {
    const tab = ['home', 'feed', 'authors', 'account'].includes(ui.homeTab) ? ui.homeTab : 'home';
    const root = document.querySelector('.home-screen.home-app');
    if (!root) return;
    root.dataset.tab = tab;
    root.querySelectorAll('.app-tab-panel').forEach((panel) => { panel.hidden = panel.dataset.panel !== tab; });
    root.querySelectorAll('.bottom-nav__item').forEach((button) => {
      const active = button.dataset.tab === tab;
      button.classList.toggle('is-active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    const chips = document.getElementById('entryChips');
    if (chips) chips.hidden = !(tab === 'home' || tab === 'feed');
    const search = document.getElementById('homeSearch');
    if (search) search.hidden = !(ui.homeSearchOpen && (tab === 'home' || tab === 'feed'));
    const toggle = root.querySelector('[data-action="home-search-toggle"]');
    if (toggle) toggle.setAttribute('aria-expanded', ui.homeSearchOpen ? 'true' : 'false');
  }

  function setHomeTab(tab) {
    if (!['home', 'feed', 'authors', 'account'].includes(tab)) return;
    ui.homeTab = tab;
    renderHomeTab();
    renderFeedPanel();
    renderAuthorsPanel();
    renderAccountPanel();
    syncInstallButtons();
    const scroll = document.getElementById('appScroll');
    if (scroll) scroll.scrollTop = 0;
  }

  function openStartSheet(focus = 'name') {
    const sheet = document.getElementById('startSheet');
    if (!sheet) return;
    sheet.hidden = false;
    document.body.classList.add('has-sheet');
    const input = document.getElementById(focus === 'code' ? 'codeInput' : 'nameInput');
    if (input) window.setTimeout(() => { try { input.focus({ preventScroll: true }); } catch (_) { /* игнорируем */ } }, 80);
  }

  function closeStartSheet() {
    const sheet = document.getElementById('startSheet');
    if (sheet) sheet.hidden = true;
    document.body.classList.remove('has-sheet');
  }

  function helpHtml() {
    return `
      <p class="eyebrow">Как играть</p>
      <h2>Озвучь сцену с друзьями</h2>
      <p class="modal-lead">Выбери сцену в каталоге, позови друзей по коду комнаты — и запишите свои реплики. Сервер соберёт общий микс.</p>
      <div class="install-steps">
        <div><strong>1. Создай комнату</strong><p>Нажми «Озвучить сейчас» на сцене или «Создать комнату». Друзья заходят по четырёхзначному коду.</p></div>
        <div><strong>2. Разбери роли</strong><p>Хост раздаёт роли. В шпаргалке видно, кто что говорит; в импровизации текст придумываете сами.</p></div>
        <div><strong>3. Запиши реплики</strong><p>На экране записи идёт отсчёт 3–2–1, а затем записывается твоя роль. Можно выбрать эффект голоса.</p></div>
        <div><strong>4. Смотри и голосуй</strong><p>Когда все запишут, сервер склеит видео и голоса. Смотрите общий микс и выбирайте лучшего.</p></div>
      </div>
      <div class="modal-actions"><button type="button" class="btn btn-primary" data-action="close-modal">Понятно</button></div>`;
  }

  function videoUploadModalHtml() {
    return `
      <div class="video-upload-modal">
        <p class="eyebrow">Своё видео</p>
        <h2>Добавь видео для дубляжа</h2>
        <p class="modal-lead">Выбери скачанный видеофайл (MP4, WebM, MOV, MKV) до 100 МБ и до 3 минут. Сервер уберёт звук, приведёт видео к совместимому формату и добавит сцену в категорию «Мои видео». Файл хранится до перезапуска сервера.</p>
        <form id="videoUploadForm" data-form="video-upload" novalidate>
          <label class="field">
            <span>Название сцены</span>
            <input id="videoTitleInput" name="title" type="text" maxlength="80" autocomplete="off" placeholder="Например, сцена из сериала">
          </label>
          <label class="video-file-pick" for="videoFileInput">
            <input id="videoFileInput" name="file" type="file" accept="video/*,.mp4,.m4v,.mov,.mkv,.webm,.avi" required>
            <span class="video-file-btn">Выбрать видео</span>
            <span id="videoFileName" class="video-file-name">Файл не выбран</span>
          </label>
          <div id="videoUploadError" class="alert alert--error" role="alert" hidden></div>
          <p id="videoUploadStatus" class="hint" role="status" aria-live="polite"></p>
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" data-action="close-modal">Отмена</button>
            <button type="submit" class="btn btn-primary" id="videoUploadSubmit">Загрузить и играть</button>
          </div>
        </form>
      </div>`;
  }

  function openVideoUploadModal() {
    openModal(videoUploadModalHtml(), 'Добавить своё видео');
  }

  function setVideoUploadError(message) {
    const box = document.getElementById('videoUploadError');
    if (!box) return;
    box.hidden = !message;
    box.textContent = message || '';
  }

  async function submitVideoUpload(form, submitter) {
    if (ui.videoUploadBusy) return;
    const fileInput = form.elements.file;
    const file = fileInput && fileInput.files && fileInput.files[0];
    if (!file) {
      setVideoUploadError('Выбери видеофайл: MP4, WebM, MOV или MKV до 100 МБ.');
      return;
    }
    const limitMb = 100;
    if (file.size > limitMb * 1024 * 1024) {
      setVideoUploadError(`Файл больше ${limitMb} МБ. Выбери видео поменьше или обрежь его до 3 минут.`);
      return;
    }
    const titleInput = form.elements.title;
    const title = String((titleInput && titleInput.value) || '').trim();
    const button = submitter || document.getElementById('videoUploadSubmit');
    const status = document.getElementById('videoUploadStatus');
    setVideoUploadError('');
    ui.videoUploadBusy = true;
    if (button) {
      button.disabled = true;
      button.textContent = 'Загружаем и обрабатываем…';
    }
    if (status) status.textContent = 'Загружаем видео на сервер и готовим сцену. Это может занять до минуты…';
    try {
      const fd = new FormData();
      fd.append('file', file, file.name);
      if (title) fd.append('title', title);
      const payload = await api.uploadClip(fd);
      const clipsPayload = await api.clips();
      ui.clips = Array.isArray(clipsPayload.clips) ? clipsPayload.clips : ui.clips;
      ui.catalogCategory = 'custom';
      ui.homeQuery = '';
      ui.homeSearchOpen = false;
      ui.homeTab = 'home';
      closeModal();
      renderEntryCatalog();
      renderFeedPanel();
      renderAuthorsPanel();
      renderHomeTab();
      const clip = payload && payload.clip;
      const minutes = Math.max(1, Math.round(Number(payload && payload.max_seconds) || 180) / 60 * 10) / 10;
      toast(payload && payload.trimmed
        ? `Видео готово: взяли первые ${minutes} мин. Сцена — в категории «Мои видео».`
        : 'Видео добавлено в категорию «Мои видео».', 'success', 5200);
      if (clip && clip.id) {
        window.setTimeout(() => {
          if (ui.view === 'entry' && ui.clips.some((item) => item.id === clip.id)) openScenePreview(clip.id);
        }, 140);
      }
    } catch (error) {
      const message = error && error.message ? error.message : 'Не удалось загрузить видео. Попробуй ещё раз.';
      setVideoUploadError(message);
      if (status) status.textContent = '';
      if (button) {
        button.disabled = false;
        button.textContent = 'Загрузить и играть';
      }
      toast(message, 'error', 5200);
    } finally {
      ui.videoUploadBusy = false;
    }
  }

  function bottomNavHtml() {
    const tab = ui.homeTab || 'home';
    const item = (id, label) => `<button type="button" class="bottom-nav__item ${tab === id ? 'is-active' : ''}" data-action="home-tab" data-tab="${id}" ${tab === id ? 'aria-current="page"' : ''}>${homeIcon(id)}<span>${label}</span></button>`;
    return `<nav class="bottom-nav" aria-label="Навигация приложения">
      ${item('home', 'Главная')}
      ${item('feed', 'Лента')}
      <button type="button" class="bottom-nav__mic" data-action="voice-now" data-kind="featured" aria-label="Озвучить сцену">${homeIcon('mic')}</button>
      ${item('authors', 'Авторы')}
      ${item('account', 'Аккаунт')}
    </nav>`;
  }

  function appHomeTemplate() {
    const name = localStorage.getItem(NAME_KEY) || '';
    const unsafe = !window.isSecureContext;
    return `
      <section class="screen entry-screen home-screen home-app" data-tab="${esc(ui.homeTab || 'home')}">
        <header class="home-top app-bar">
          <div class="brand brand--home">
            <img src="/icons/icon-192.png" width="42" height="42" alt="">
            <span class="brand-name">Дубляж <em>Пати</em></span>
          </div>
          <div class="home-top-actions app-bar-actions">
            <button type="button" class="app-pill-btn app-plus-btn" data-action="open-video-upload" aria-label="Добавить своё видео" title="Добавить своё видео"><span aria-hidden="true">＋</span> Видео</button>
            <button type="button" class="app-round-btn" data-action="home-search-toggle" aria-label="Поиск сцены" aria-expanded="${ui.homeSearchOpen ? 'true' : 'false'}">${homeIcon('search')}</button>
            <button type="button" class="app-avatar" data-action="home-tab" data-tab="account" aria-label="Аккаунт">${esc(name.trim() ? initials(name) : '♪')}</button>
          </div>
        </header>
        <div class="home-search" id="homeSearch" hidden>
          <input id="homeSearchInput" type="search" autocomplete="off" placeholder="Поиск сцены, фильма или режиссёра" value="${esc(ui.homeQuery || '')}" aria-label="Поиск сцены">
          <button type="button" class="home-search-clear" data-action="home-search-clear" aria-label="Очистить поиск">×</button>
        </div>
        <nav id="entryChips" class="home-chips" aria-label="Категории сцен"></nav>
        <div class="app-scroll" id="appScroll">
          <div class="app-tab-panel" data-panel="home" id="tabHome">
            <section class="home-intro" aria-labelledby="homeHeadline">
              <div class="home-intro-meta"><span class="home-date">${esc(homeDateLabel())}</span><span class="live-pill" data-live-pill><i aria-hidden="true"></i><span data-live-label>${esc(livePillText())}</span></span></div>
              <h1 id="homeHeadline" class="home-headline">Сегодня есть<br><em>новая сцена.</em></h1>
              <p class="home-lead">Выбери сцену, позови друзей по коду — и озвучьте её по репликам. В импровизациях текст придумываете сами.</p>
            </section>
            <div id="entryFeatured" class="home-featured"></div>
            <section class="home-quick" aria-label="Быстрые действия">
              <button type="button" class="quick-tile" data-action="open-start-sheet" data-focus="name"><span class="quick-icon quick-icon--coral" aria-hidden="true">＋</span><strong>Создать</strong><small>своя комната</small></button>
              <button type="button" class="quick-tile" data-action="open-start-sheet" data-focus="code"><span class="quick-icon quick-icon--cyan" aria-hidden="true">#</span><strong>По коду</strong><small>войти к друзьям</small></button>
              <button type="button" class="quick-tile" data-action="focus-catalog"><span class="quick-icon quick-icon--yellow" aria-hidden="true">▶</span><strong>Сцены</strong><small id="quickSceneCount"></small></button>
              <button type="button" class="quick-tile" data-action="open-help"><span class="quick-icon quick-icon--pink" aria-hidden="true">🎙</span><strong>Как играть</strong><small>3–2–1 и в эфир</small></button>
            </section>
            <section class="home-section" aria-labelledby="catalogTitle">
              <div class="home-section-head">
                <div><p class="section-kicker" id="entryCatalogKicker">КАТАЛОГ</p><h2 id="catalogTitle">Все сцены</h2></div>
                <span class="pill" id="entryCatalogCount"></span>
              </div>
              <div id="entryCatalog"></div>
            </section>
          </div>
          <div class="app-tab-panel" data-panel="feed" id="tabFeed" hidden>
            <section class="home-intro">
              <div class="home-intro-meta"><span class="home-date">ЛЕНТА</span><span class="pill" id="feedCount"></span></div>
              <h1 class="home-headline" id="feedTitle">Лента сцен</h1>
              <p class="home-lead">Листай сцены и включай те, которые хочется озвучить.</p>
            </section>
            <div id="feedList" class="feed-list"></div>
          </div>
          <div class="app-tab-panel" data-panel="authors" id="tabAuthors" hidden>
            <section class="home-intro">
              <div class="home-intro-meta"><span class="home-date">АВТОРЫ</span><span class="pill" id="authorsCount"></span></div>
              <h1 class="home-headline">Авторы <em>сцен.</em></h1>
              <p class="home-lead">Режиссёры и студии, чьи фильмы и сцены есть в приложении. Нажми на сцену, чтобы открыть её.</p>
            </section>
            <div id="authorsList" class="authors-list"></div>
          </div>
          <div class="app-tab-panel" data-panel="account" id="tabAccount" hidden>
            <div id="accountPanel"></div>
          </div>
        </div>
        ${bottomNavHtml()}
        <div class="start-sheet" id="startSheet" hidden>
          <div class="start-sheet__backdrop" data-action="close-start-sheet"></div>
          <div class="start-sheet__card" role="dialog" aria-modal="true" aria-labelledby="startTitle">
            <button type="button" class="sheet-close" data-action="close-start-sheet" aria-label="Закрыть">×</button>
            <p class="eyebrow">Начнём вечеринку</p>
            <h2 id="startTitle">Залетай в игру</h2>
            <div id="entryPicked" class="entry-picked" hidden></div>
            <div id="entryError" class="alert alert--error" role="alert" hidden></div>
            <form id="entryForm" class="entry-form" data-form="entry" novalidate>
              <label class="field"><span>Твоё имя</span><input id="nameInput" name="name" type="text" maxlength="24" autocomplete="nickname" placeholder="Например, Аня" value="${esc(name)}" required></label>
              <button type="submit" class="btn btn-primary btn-xl btn-block" data-mode="create"><span>Создать комнату</span><small>получишь код и позовёшь друзей</small></button>
              <div class="entry-divider"><span>или войти по коду</span></div>
              <div class="join-row">
                <label class="field field--code"><span>Код комнаты</span><input id="codeInput" name="code" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off" placeholder="4 цифры" value="${esc(ui.joinCode)}"></label>
                <button type="submit" class="btn btn-cyan btn-join" data-mode="join">Войти</button>
              </div>
            </form>
            <p class="secure-note ${unsafe ? 'secure-note--warn' : ''}">${unsafe ? '<strong>Нужен HTTPS.</strong> По адресу вроде <code>http://192.168…</code> телефон не даст микрофон и не предложит установку. Открой игру по HTTPS-адресу.' : '<strong>Микрофон готов к бою.</strong> Разреши браузеру доступ к нему, когда нажмёшь «Записать».'}</p>
          </div>
        </div>
      </section>`;
  }

  async function prepareCinemaForVoice(sceneId, button) {
    if (ui.cinemaBusy || !sceneId) return;
    ui.cinemaBusy = true;
    let original = null;
    if (button) {
      original = button.innerHTML;
      button.disabled = true;
      button.innerHTML = '<span aria-hidden="true">⏳</span><span>Готовим…</span>';
    }
    try {
      const prepared = await api.cinemaDub(sceneId);
      pickCinemaDubbingClip(prepared.clip_id, prepared.title, { autoCreate: true });
    } catch (error) {
      const message = error && error.message ? error.message : 'Не удалось подготовить фрагмент. Попробуй ещё раз.';
      toast(message, 'error', 5000);
      if (button && original !== null) {
        button.disabled = false;
        button.innerHTML = original;
      }
    } finally {
      ui.cinemaBusy = false;
    }
  }

  function actionVoiceNow(element) {
    const kind = element.dataset.kind || '';
    const id = element.dataset.id || '';
    if (kind === 'featured') {
      const item = homeFeaturedItem();
      if (!item) { openStartSheet('name'); return; }
      if (item.kind === 'cinema') prepareCinemaForVoice(item.id, element);
      else pickEntryScene(item.id, { autoCreate: true });
      return;
    }
    if (kind === 'cinema') { prepareCinemaForVoice(id, element); return; }
    if (kind === 'local') pickEntryScene(id, { autoCreate: true });
  }

  function buildEntryView() {
    appEl.innerHTML = appHomeTemplate();
    document.body.classList.remove('has-sheet');
    syncInstallButtons();
  }

  function patchEntryView() {
    const errorBox = document.getElementById('entryError');
    if (errorBox) {
      errorBox.hidden = !ui.entryError;
      errorBox.textContent = ui.entryError || '';
    }
    renderEntryCatalog();
    renderFeedPanel();
    renderAuthorsPanel();
    renderAccountPanel();
    renderHomeTab();
    syncInstallButtons();
  }

  function setEntryError(message) {
    ui.entryError = message || '';
    patchEntryView();
  }

  function setEntryBusy(form, busy) {
    ui.entryBusy = busy;
    if (!form) return;
    form.classList.toggle('is-busy', busy);
    form.querySelectorAll('button, input').forEach((control) => { control.disabled = busy; });
  }

  async function submitEntry(form, submitter) {
    if (ui.entryBusy) return;
    const mode = submitter && submitter.dataset.mode === 'join' ? 'join' : 'create';
    const nameInput = form.elements.name;
    const codeInput = form.elements.code;
    const name = String(nameInput.value || '').trim().replace(/\s+/g, ' ');
    const code = String(codeInput.value || '').replace(/\D/g, '').slice(0, 4);
    if (!name) {
      setEntryError('Введи имя — оно нужно для комнаты.');
      nameInput.focus();
      return;
    }
    if (mode === 'join' && !/^\d{4}$/.test(code)) {
      setEntryError('Код комнаты состоит из четырёх цифр. Проверь код у хоста.');
      codeInput.focus();
      return;
    }
    setEntryError('');
    try { localStorage.setItem(NAME_KEY, name); } catch (_) { /* не критично */ }
    setEntryBusy(form, true);
    try {
      const payload = mode === 'create'
        ? await api.createRoom(name, ui.preferredClipId)
        : await api.joinRoom(code, name);
      const session = { code: payload.code, playerId: payload.player_id, token: payload.token, name: payload.name };
      startSession(session, payload.state);
    } catch (error) {
      setEntryBusy(form, false);
      setEntryError(error.message || 'Не удалось войти. Попробуй ещё раз.');
      openStartSheet('name');
    }
  }

  /* ======================================================================
     Рендеринг: какой экран показать и как его обновить
     ====================================================================== */

  function computeView() {
    if (!ui.session || !ui.state) return 'entry';
    switch (ui.state.state) {
      case 'lobby': return 'lobby';
      case 'recording': return 'recording';
      case 'mixing': return 'mixing';
      case 'playback':
      case 'playing':
      case 'voting':
      case 'results': return 'result';
      default: return 'loading';
    }
  }

  function render() {
    const view = computeView();
    if (view !== ui.view) {
      const previous = ui.view;
      leaveView(previous, view);
      ui.view = view;
      buildView(view);
    }
    patchView(view);
    updateConnIndicators();
    syncInstallButtons();
  }

  function leaveView(previous, next) {
    if (!previous || previous === next) return;
    if (previous === 'entry') {
      document.body.classList.remove('has-sheet');
      closeStartSheet();
    }
    if (previous === 'recording') cleanupRecordingView();
    if (previous === 'result') cleanupStageView();
    if (previous === 'lobby') { ui.manualMode = false; ui.manualAssignments = {}; }
  }

  function buildView(view) {
    if (view === 'entry') {
      buildEntryView();
    } else if (view === 'lobby') {
      resetLobbyUi();
      appEl.innerHTML = '';
    } else if (view === 'recording') {
      buildRecordingView();
    } else if (view === 'mixing') {
      buildMixingView();
    } else if (view === 'result') {
      buildResultView();
    } else {
      appEl.innerHTML = `<div class="boot-screen" role="status"><img src="/icons/icon-192.png" width="72" height="72" alt=""><p>Дубляж Пати</p><span>Обновляем комнату…</span></div>`;
    }
  }

  function patchView(view) {
    if (view === 'entry') patchEntryView();
    else if (view === 'lobby') patchLobbyView();
    else if (view === 'recording') patchRecordingView();
    else if (view === 'result') patchResultView();
  }

  function updateLiveLabels() {
    if (!ui.state) return;
    document.querySelectorAll('[data-expires-at]').forEach((node) => {
      const expiresAt = Number(node.dataset.expiresAt);
      if (!Number.isFinite(expiresAt)) return;
      node.textContent = `Комната живёт ещё ${formatRemaining(expiresAt - ui.clock.now())}`;
    });
  }

  async function refreshRoomState() {
    if (!ui.session) return;
    try {
      const fresh = await api.getRoom();
      if (fresh) applyState(fresh);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 404)) {
        handleSessionLost(error.status === 404
          ? 'Комната закрыта: срок её действия истёк. Создай новую комнату или войди по новому коду.'
          : 'Сессия игрока недействительна. Войди в комнату заново.');
      }
    }
  }

  function applyResponse(payload) {
    if (payload && payload.state) applyState(payload.state);
    else refreshRoomState();
  }

  /* ======================================================================
     Экран 2. Лобби
     ====================================================================== */

  function resetLobbyUi() {
    ui.manualMode = false;
    ui.manualAssignments = {};
    ui.lobbyClipId = undefined;
  }

  function manualAssignmentsReady(s) {
    if (!s.clip || !Array.isArray(s.clip.roles) || !s.clip.roles.length) return false;
    return s.clip.roles.every((role) => Boolean(ui.manualAssignments[role.index]));
  }

  function roleLines(role) {
    if (role && Array.isArray(role.lines) && role.lines.length) return role.lines;
    return [{ start_s: role ? role.start_s : 0, end_s: role ? role.end_s : 0, text: role ? role.text : '' }];
  }

  function hasReel(role) {
    return Boolean(role && role.reel && Array.isArray(role.reel.lines) && role.reel.lines.length && role.reel.url);
  }

  // В полноценной сцене у каждого своя нарезка: на экране записи время идёт
  // по ней, а не по общему таймлайну. Тексты берём из уже отфильтрованных lines.
  function recordLines(role) {
    if (hasReel(role)) {
      const source = Array.isArray(role.lines) ? role.lines : [];
      return role.reel.lines.map((line, index) => ({
        start_s: Number(line.start_s) || 0,
        end_s: Number(line.end_s) || 0,
        text: source[index] ? source[index].text : '',
      }));
    }
    return roleLines(role);
  }

  function recordDuration(role) {
    if (hasReel(role)) return Number(role.reel.duration_s) || 0;
    return role ? Number(role.end_s) || 0 : 0;
  }

  function recordVideoSource(role) {
    if (hasReel(role)) return role.reel.url;
    return ui.state && ui.state.clip ? ui.state.clip.video_url : '';
  }

  function syncRecordVideoSource(role) {
    const video = document.getElementById('recordVideo');
    if (!video) return;
    const source = recordVideoSource(role) || '';
    if (video.dataset.sourceKey === source) return;
    video.dataset.sourceKey = source;
    video.src = source;
    try { video.load(); } catch (_) { /* игнорируем */ }
  }

  function lobbyClipCardsHtml() {
    const s = ui.state;
    const host = isHost();
    if (!ui.clips.length) {
      return `<div class="empty"><strong>Библиотека пуста</strong><p>${host ? 'Добавь MP4 и JSON с тем же именем в папку <code>clips/</code> и обнови страницу.' : 'Хост ещё не добавил клипы. Подожди немного.'}</p></div>`;
    }
    const clips = catalogFilteredClips();
    if (!clips.length) {
      return `<div class="empty scene-empty"><strong>В этой категории пока пусто</strong><p>${host ? 'Выбери другую категорию или «Все сцены».' : 'Хост может выбрать другую категорию.'}</p></div>`;
    }
    return `<div class="scene-grid scene-grid--library">${clips.map((clip, index) => catalogSceneCardHtml(clip, {
      index,
      selectable: true,
      disabled: !host,
      active: clip.id === s.clip_id,
    })).join('')}</div>`;
  }

  function lobbyCheatItemsHtml() {
    const s = ui.state;
    const clip = s.clip;
    if (!clip) return '';
    if (s.roles.length) {
      return s.roles.map((role) => {
        const hidden = Boolean(role.text_hidden);
        const linesHtml = hidden
          ? '<p class="cheat-line is-hidden">Реплика скрыта — импровизация</p>'
          : roleLines(role).map((line) => `<p class="cheat-line"><span class="cheat-time">${formatTimecode(line.start_s)}</span>${esc(line.text || '')}</p>`).join('');
        return `
          <li class="cheat-item" style="--role-accent:${roleAccent(role.index)}">
            <div class="cheat-role">
              <span class="role-dot" aria-hidden="true"></span>
              <div><strong>${esc(role.role)}</strong><span>${formatTimecode(role.start_s)} — ${formatTimecode(role.end_s)} · ${role.player_name ? esc(role.player_name) : 'игрок не назначен'}</span></div>
            </div>
            <div class="cheat-lines">${linesHtml}</div>
          </li>`;
      }).join('');
    }
    return clip.roles.map((role) => {
      const hidden = Boolean(s.improv);
      const linesHtml = hidden
        ? '<p class="cheat-line is-hidden">Реплика скрыта — импровизация</p>'
        : roleLines(role).map((line) => `<p class="cheat-line"><span class="cheat-time">${formatTimecode(line.start_s)}</span>${esc(line.text || '')}</p>`).join('');
      return `
        <li class="cheat-item" style="--role-accent:${roleAccent(role.index)}">
          <div class="cheat-role">
            <span class="role-dot" aria-hidden="true"></span>
            <div><strong>${esc(role.role)}</strong><span>${formatTimecode(role.start_s)} — ${formatTimecode(role.end_s)} · роль свободна</span></div>
          </div>
          <div class="cheat-lines">${linesHtml}</div>
        </li>`;
    }).join('');
  }

  function lobbyCheatSheetHtml() {
    const s = ui.state;
    const host = isHost();
    const clip = s.clip;
    if (!clip) {
      return `
        <div class="cheat-head"><div><p class="eyebrow">Шпаргалка</p><h2>Роли и реплики</h2></div></div>
        <div class="empty"><strong>Пока пусто</strong><p>${host ? 'Выбери клип — здесь появятся все роли, реплики и таймкоды, чтобы компания могла посмеяться заранее.' : 'Хост выбирает клип. Как только он это сделает, здесь появится шпаргалка с ролями и репликами.'}</p></div>`;
    }
    let manualBox = '';
    if (host && ui.manualMode) {
      const rows = clip.roles.map((clipRole) => {
        const index = clipRole.index;
        const current = s.roles.find((role) => role.index === index) || null;
        const selected = ui.manualAssignments[index] || '';
        const roleName = current ? current.role : clipRole.role;
        const currentOwner = current && current.player_name ? `сейчас: ${current.player_name}` : 'роль свободна';
        return `
          <label class="manual-row">
            <span class="manual-role" style="--role-accent:${roleAccent(index)}"><i aria-hidden="true"></i><span>${esc(roleName)}<small>${esc(currentOwner)}</small></span></span>
            <select class="select" data-change="manual-assign" data-role-index="${index}" aria-label="Игрок для роли ${esc(roleName)}">${playerOptionsHtml(selected)}</select>
          </label>`;
      }).join('');
      manualBox = `
        <div class="manual-box">
          <div class="manual-head"><strong>Распределение вручную</strong><span>Выбери игрока для каждой роли. Один игрок может озвучить несколько ролей.</span></div>
          <div class="manual-list">${rows}</div>
          <button type="button" class="btn btn-cyan btn-block" data-action="apply-manual" ${manualAssignmentsReady(s) ? '' : 'disabled'}>Применить распределение</button>
          ${manualAssignmentsReady(s) ? '' : '<p class="hint hint--center">Назначь игрока на каждую роль, чтобы применить.</p>'}
        </div>`;
    }
    return `
      <div class="cheat-head">
        <div><p class="eyebrow">Шпаргалка</p><h2>${s.roles.length ? 'Кто кого озвучивает' : 'Роли и реплики'}</h2></div>
        <span class="pill ${s.improv ? 'pill--yellow' : ''}">${s.improv ? 'Без текста — импровизация' : 'Текст по сценарию'}</span>
      </div>
      ${s.improv ? '<div class="notice notice--yellow">Режим импровизации: реплики скрыты. На записи игроки увидят только свою роль и таймкод, а текст придумают сами.</div>' : ''}
      <ul class="cheat-list">${lobbyCheatItemsHtml()}</ul>
      ${manualBox}`;
  }

  function lobbyStartHint(s) {
    if (!s.clip) return 'Сначала выбери клип из библиотеки.';
    if (!s.roles.length) return 'Раздай роли — автоматически или вручную.';
    if (!s.all_assigned) return 'Назначь игроков на все роли, чтобы начать запись.';
    if (s.improv) return 'Импровизация: на записи каждый увидит только свою роль и таймкод.';
    return 'На записи каждый увидит только свою реплику. Шпаргалка останется здесь, в лобби.';
  }

  function lobbyHostCardHtml() {
    const s = ui.state;
    const subtitlesOn = Boolean(s.subtitles) && !s.improv;
    const improvOnly = Boolean(s.clip && s.clip.improv_only);
    const startAllowed = Boolean(s.all_assigned && s.roles.length);
    return `
      <section class="card host-card" aria-labelledby="hostTitle">
        <div class="section-head"><div><p class="eyebrow">Пульт хоста</p><h2 id="hostTitle">Управляй вечером</h2></div><span class="pill pill--hot">Ты хост</span></div>
        <div class="switch-list">
          <button type="button" class="switch-row ${subtitlesOn ? 'is-on' : ''}" role="switch" aria-checked="${subtitlesOn}" data-action="toggle-subtitles" ${s.improv ? 'disabled' : ''}>
            <span class="switch-copy"><strong>Вшить субтитры в микс</strong><small>${s.improv ? 'В импровизации субтитры не вшиваются — сначала выключи её.' : 'На финальном видео появится текст, который должен был звучать, по таймкоду.'}</small></span>
            <span class="switch-ui" aria-hidden="true"><i></i></span>
          </button>
          <button type="button" class="switch-row ${s.improv ? 'is-on' : ''}" role="switch" aria-checked="${Boolean(s.improv)}" data-action="toggle-improv" ${improvOnly ? 'disabled' : ''}>
            <span class="switch-copy"><strong>${improvOnly ? 'Свободная импровизация' : 'Без текста (импровизация)'}</strong><small>${improvOnly ? 'Для сцены из кинотеки готового сценария нет: реплики придумываются сами.' : 'Игроки увидят только «кто ты» и когда говорить. Реплики придумывают сами.'}</small></span>
            <span class="switch-ui" aria-hidden="true"><i></i></span>
          </button>
        </div>
        <div class="host-block">
          <h3>Роли</h3>
          <div class="segmented" role="group" aria-label="Способ раздачи ролей">
            <button type="button" class="segmented-btn ${ui.manualMode ? '' : 'is-active'}" data-action="auto-mode" aria-pressed="${!ui.manualMode}">Автоматически</button>
            <button type="button" class="segmented-btn ${ui.manualMode ? 'is-active' : ''}" data-action="manual-mode" aria-pressed="${ui.manualMode}">Вручную</button>
          </div>
          ${ui.manualMode
            ? '<p class="hint">Назначь игроков в шпаргалке и нажми там «Применить распределение».</p>'
            : `<p class="hint">Сервер раздаст роли по кругу между игроками. Если ролей больше, чем друзей, кто-то озвучит несколько.</p>
               <button type="button" class="btn btn-secondary btn-block" data-action="assign-auto" ${s.clip ? '' : 'disabled'}>${s.roles.length ? 'Перераспределить роли' : 'Раздать роли автоматически'}</button>`}
        </div>
        <div class="host-start">
          <button type="button" class="btn btn-primary btn-xl btn-block" data-action="start-recording" ${startAllowed ? '' : 'disabled'}><span>▶ Начать запись</span></button>
          <p class="hint hint--center">${esc(lobbyStartHint(s))}</p>
        </div>
      </section>`;
  }

  function lobbyWaitCardHtml() {
    const s = ui.state;
    const own = myRoles();
    const modeText = s.improv
      ? 'Импровизация: реплики скрыты, текст придумываете сами.'
      : s.subtitles
        ? 'После записи в микс вшьют субтитры с правильными репликами.'
        : 'Субтитры в микс вшивать не будут — будет смешно от того, что получилось.';
    let ownHtml = '';
    if (s.clip && own.length) {
      ownHtml = `<div class="own-roles"><span class="eyebrow">Твои роли</span>${own.map((role) => `<div class="own-role" style="--role-accent:${roleAccent(role.index)}"><i aria-hidden="true"></i><div><strong>${esc(role.role)}</strong><span>${formatTimecode(role.start_s)} — ${formatTimecode(role.end_s)}${s.improv ? ' · без текста' : ''}</span></div></div>`).join('')}</div>`;
    } else if (s.clip) {
      ownHtml = '<p class="hint">Тебе пока не назначена роль — хост может распределить роли иначе. Даже без роли ты сможешь болеть и голосовать.</p>';
    }
    let message;
    if (!s.clip) message = 'Хост выбирает клип. Как только он это сделает, здесь появится шпаргалка, а затем можно будет начать запись.';
    else if (!s.roles.length) message = 'Хост раздаёт роли. Загляни в шпаргалку: все реплики уже видны, можно готовиться и шутить.';
    else if (!s.all_assigned) message = 'Хост распределяет роли вручную. Совсем скоро можно будет записывать.';
    else message = 'Роли розданы. Хост нажмёт «Начать запись» — и ты увидишь свой клип, таймкод и большую кнопку записи.';
    return `
      <section class="card wait-card" aria-labelledby="waitTitle">
        <div class="section-head"><div><p class="eyebrow">Ты в игре</p><h2 id="waitTitle">${own.length ? 'Твоя роль ждёт' : 'Ждём хоста'}</h2></div><span class="pill">${esc(myPlayer()?.name || '')}</span></div>
        <p class="card-lead">${message}</p>
        <div class="mode-chips">
          <span class="pill ${s.improv ? 'pill--yellow' : ''}">${s.improv ? 'Без текста' : 'Текст по сценарию'}</span>
          <span class="pill ${s.subtitles && !s.improv ? 'pill--ok' : ''}">${s.subtitles && !s.improv ? 'Субтитры в миксе' : 'Без субтитров'}</span>
        </div>
        <p class="hint">${esc(modeText)}</p>
        ${ownHtml}
      </section>`;
  }

  function lobbyTemplate() {
    const s = ui.state;
    const host = isHost();
    return `
      <section class="screen lobby-screen">
        ${topbarTemplate()}
        <div class="lobby-grid">
          <div class="lobby-main">
            <section class="room-hero card">
              <div class="room-hero-main">
                <p class="eyebrow">Комната · раунд ${s.current_round}</p>
                <div class="room-code" aria-label="Код комнаты ${esc(s.code)}">${String(s.code).split('').map((digit) => `<span>${esc(digit)}</span>`).join('')}</div>
                <p class="room-sub">Скажи друзьям код или отправь ссылку. Они зайдут с телефона по тому же адресу.</p>
              </div>
              <div class="room-actions">
                <button type="button" class="btn btn-primary" data-action="copy-code">Скопировать код</button>
                <button type="button" class="btn btn-secondary" data-action="share-room">Поделиться</button>
                <span class="room-timer" data-expires-at="${s.expires_at_ms}">Комната живёт ещё ${esc(formatRemaining(s.expires_at_ms - ui.clock.now()))}</span>
              </div>
            </section>

            <section class="card players-card" aria-labelledby="playersTitle">
              <div class="section-head">
                <div><p class="eyebrow">Компания</p><h2 id="playersTitle">${s.players.length} ${plural(s.players.length, ['игрок', 'игрока', 'игроков'])} в комнате</h2></div>
                <span class="pill" title="Максимум 8 игроков">до 8</span>
              </div>
              <ul class="player-grid">
                ${s.players.map((player) => `
                  <li class="player-tile ${player.is_me ? 'is-me' : ''}">
                    <span class="avatar" style="--av:${avatarColor(player.id)}" aria-hidden="true">${esc(initials(player.name))}</span>
                    <div class="player-info">
                      <strong>${esc(player.name)}${player.is_host ? ' <span class="crown" title="Хост">★</span>' : ''}</strong>
                      <small>${player.role_ids.length ? `${player.role_ids.length} ${plural(player.role_ids.length, ['роль', 'роли', 'ролей'])}` : 'роль не назначена'}${player.is_me ? ' · ты' : ''}</small>
                    </div>
                    ${statusPill(player)}
                  </li>`).join('')}
              </ul>
            </section>

            <section class="card library-card" aria-labelledby="libraryTitle">
              <div class="section-head">
                <div><p class="eyebrow">Библиотека</p><h2 id="libraryTitle">${host ? 'Выбери клип' : 'Клип раунда'}</h2></div>
                <span class="pill">${catalogFilteredClips().length} из ${ui.clips.length}</span>
              </div>
              ${host ? '<div class="library-cinema-row"><button type="button" class="btn btn-secondary btn-sm" data-action="open-cinema-picker"><span aria-hidden="true">🎬</span> Выбрать из кинотеки</button><span class="hint">10 фрагментов-импровизаций · свободный дубляж</span></div>' : ''}
              ${s.clip && s.clip.improv_only ? `<div class="cinema-selected-note"><strong>Выбрана сцена из кинотеки:</strong> ${esc(s.clip.title)} · роли озвучивают сцену свободно, без готового текста.</div>` : ''}
              <div class="library-filter">${catalogChipsHtml('lobby-catalog-filter')}</div>
              ${lobbyClipCardsHtml()}
              <p class="hint">${host ? 'Клип можно сменить до старта записи — назначенные роли при этом сбросятся.' : 'Хост может сменить клип, пока запись не началась.'}</p>
            </section>

            <section class="card cheat-card" aria-labelledby="cheatTitle">
              ${lobbyCheatSheetHtml()}
            </section>
          </div>

          <aside class="lobby-side">
            ${host ? lobbyHostCardHtml() : lobbyWaitCardHtml()}
            <section class="card tips-card">
              <p class="eyebrow">Чтобы было смешнее</p>
              <ul class="tips-list">
                <li>В шпаргалке видны все реплики. На записи каждый увидит только свою — так честнее.</li>
                <li>Говори громко и попадай в таймкод: слова подсвечиваются прямо на экране.</li>
                <li>Субтитры в миксе по умолчанию выключены. Включи их, если хотите сравнить «как надо» и «как вышло».</li>
                <li>Комната живёт 2 часа, потом сервер сам удалит записи и миксы.</li>
              </ul>
            </section>
          </aside>
        </div>
      </section>`;
  }

  function patchLobbyView() {
    const s = ui.state;
    if (!s || s.state !== 'lobby') return;
    if (ui.lobbyClipId !== s.clip_id) {
      ui.lobbyClipId = s.clip_id;
      ui.manualAssignments = {};
    }
    appEl.innerHTML = lobbyTemplate();
    updateConnIndicators();
    syncInstallButtons();
  }

  function cinemaPickerChipsHtml() {
    const cinema = ui.cinema;
    if (!cinema || !Array.isArray(cinema.categories)) return '';
    return `<div class="category-chips" role="tablist" aria-label="Жанры кинотеки">${cinema.categories.map((item) => {
      const active = item.id === ui.cinemaPickerCategory;
      return `<button type="button" class="category-chip ${active ? 'is-active' : ''}" role="tab" aria-selected="${active}" data-action="cinema-picker-filter" data-category="${esc(item.id)}">${esc(item.label)}<span>${item.count}</span></button>`;
    }).join('')}</div>`;
  }

  function renderCinemaPicker() {
    const grid = document.getElementById('cinemaPickerGrid');
    if (!grid) return;
    const chips = document.getElementById('cinemaPickerChips');
    const count = document.getElementById('cinemaPickerCount');
    if (!ui.cinema || !Array.isArray(ui.cinema.scenes)) {
      if (chips) chips.innerHTML = '';
      if (count) count.textContent = '';
      grid.innerHTML = '<div class="empty scene-empty"><strong>Кинотека недоступна</strong><p>Обнови страницу и попробуй ещё раз.</p></div>';
      return;
    }
    if (!ui.cinema.categories.some((item) => item.id === ui.cinemaPickerCategory)) {
      ui.cinemaPickerCategory = ui.cinema.categories[0]?.id || 'comedy';
    }
    if (chips) chips.innerHTML = cinemaPickerChipsHtml();
    const scenes = ui.cinema.scenes.filter((scene) => scene.category === ui.cinemaPickerCategory);
    if (count) count.textContent = `${scenes.length} ${plural(scenes.length, ['сцена', 'сцены', 'сцен'])}`;
    grid.innerHTML = scenes.length
      ? `<div class="scene-grid cinema-grid">${scenes.map((scene, index) => cinemaCardHtml(scene, index)).join('')}</div>`
      : '<div class="empty scene-empty"><strong>В этом жанре пока нет сцен</strong><p>Выбери другой жанр.</p></div>';
    grid.querySelectorAll('.cinema-card img').forEach((img) => {
      img.addEventListener('error', () => {
        const holder = img.closest('.scene-thumb-img');
        if (holder) holder.classList.add('is-fallback');
      }, { once: true });
    });
  }

  function openCinemaPicker() {
    if (!isHost() || !ui.state || ui.state.state !== 'lobby') return;
    openModal(`
      <div class="cinema-picker">
        <p class="eyebrow">Кинотека · свободный дубляж</p>
        <h2>Выбери фрагмент для озвучки</h2>
        <p class="modal-lead">Нажми на карточку, затем «Выбрать для дубляжа». Сервер вырежет двухминутный фрагмент, у сцены будет 3 роли и свободная импровизация без готового текста.</p>
        <div class="cinema-picker-head"><div id="cinemaPickerChips" class="library-filter"></div><span class="pill" id="cinemaPickerCount"></span></div>
        <div id="cinemaPickerGrid"></div>
        <p class="hint">Фрагмент сохранится на сервере до перезапуска Render. Видео и звук исходного фильма в миксе не используются — только ваши голоса.</p>
      </div>`, 'Кинотека для дубляжа');
    renderCinemaPicker();
  }

  async function actionSelectClip(element) {
    if (!isHost() || ui.state.state !== 'lobby') return;
    const clipId = element.dataset.clipId;
    if (!clipId || clipId === ui.state.clip_id) return;
    element.disabled = true;
    try {
      const payload = await api.settings({ clip_id: clipId });
      ui.manualAssignments = {};
      applyResponse(payload);
    } catch (error) {
      toast(error.message || 'Не удалось выбрать клип.', 'error');
      patchLobbyView();
    }
  }

  async function actionAssignAuto(element) {
    if (!isHost()) return;
    element.disabled = true;
    try {
      const payload = await api.assignAuto();
      applyResponse(payload);
      toast('Роли розданы. Проверь шпаргалку!', 'success', 2400);
    } catch (error) {
      toast(error.message || 'Не удалось раздать роли.', 'error');
      patchLobbyView();
    }
  }

  async function actionApplyManual(element) {
    if (!isHost() || !ui.state.clip || !manualAssignmentsReady(ui.state)) return;
    const assignments = ui.state.clip.roles.map((role) => ({
      role_index: role.index,
      player_id: ui.manualAssignments[role.index] || null,
    }));
    element.disabled = true;
    try {
      const payload = await api.assignManual(assignments);
      applyResponse(payload);
      toast('Распределение ролей сохранено.', 'success', 2400);
    } catch (error) {
      toast(error.message || 'Не удалось распределить роли.', 'error');
      patchLobbyView();
    }
  }

  async function actionToggleSetting(key, element) {
    if (!isHost() || ui.state.state !== 'lobby') return;
    if (key === 'subtitles' && ui.state.improv) return;
    element.disabled = true;
    try {
      const payload = await api.settings({ [key]: !ui.state[key] });
      applyResponse(payload);
    } catch (error) {
      toast(error.message || 'Не удалось изменить настройку.', 'error');
      patchLobbyView();
    }
  }

  async function actionStartRecording(element) {
    if (!isHost() || !ui.state.all_assigned) return;
    element.disabled = true;
    element.innerHTML = '<span aria-hidden="true">⏳</span><span>Готовим сцену…</span>';
    try {
      const payload = await api.start();
      applyResponse(payload);
    } catch (error) {
      toast(error.message || 'Не удалось начать запись.', 'error');
      if (ui.view === 'lobby') patchLobbyView();
    }
  }

  async function actionRetryMix(element) {
    if (!isHost()) return;
    element.disabled = true;
    try {
      const payload = await api.mix();
      applyResponse(payload);
    } catch (error) {
      toast(error.message || 'Не удалось запустить сборку микса.', 'error');
      if (ui.view === 'lobby') patchLobbyView();
    }
  }

  function copyTextFallback(text) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch (_) { copied = false; }
    area.remove();
    return copied;
  }

  async function copyText(text, successMessage) {
    let copied = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch (_) { copied = false; }
    if (!copied) copied = copyTextFallback(text);
    if (copied) toast(successMessage || 'Скопировано', 'success', 2200);
    else toast('Не удалось скопировать автоматически. Выдели и скопируй вручную.', 'error', 4200);
  }

  async function actionShareRoom() {
    const text = `Залетай в «Дубляж Пати»! Комната ${ui.state.code}. Открой ${location.origin} и войди по коду.`;
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Дубляж Пати', text });
        return;
      } catch (error) {
        if (error && error.name === 'AbortError') return;
      }
    }
    await copyText(text, 'Текст приглашения скопирован — отправь его друзьям.');
  }

  /* ======================================================================
     Экран 3. Запись реплик
     ====================================================================== */

  let audioContext = null;

  function ensureAudioContext() {
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return null;
    if (!audioContext) {
      try { audioContext = new AudioCtor(); } catch (_) { audioContext = null; }
    }
    if (audioContext && audioContext.state === 'suspended') {
      audioContext.resume().catch(() => {});
    }
    return audioContext;
  }

  function playBeep(frequency = 660, duration = 0.12, volume = 0.16) {
    const context = ensureAudioContext();
    if (!context) return;
    try {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      const now = context.currentTime;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(volume, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(now);
      oscillator.stop(now + duration + 0.03);
    } catch (_) { /* звук отсчёта — не критичная функция */ }
  }

  function wait(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  function captureBusy() {
    for (const take of ui.record.takes.values()) {
      if (['requesting', 'countdown', 'recording', 'stopping'].includes(take.phase)) return true;
    }
    return false;
  }

  function myTake(roleId) {
    return ui.record.takes.get(roleId) || null;
  }

  function selectedRole() {
    return roleById(ui.record.selectedRoleId);
  }

  function currentTake() {
    return myTake(ui.record.selectedRoleId);
  }

  function sortedMyRoles() {
    return myRoles().slice().sort((a, b) => a.index - b.index);
  }

  function preferredRoleId() {
    const roles = sortedMyRoles();
    const unrecorded = roles.find((role) => !role.recorded);
    return (unrecorded || roles[0] || { id: null }).id;
  }

  /* ======================================================================
     Порепличная студия (recording_mode === 'cue')
     ====================================================================== */

  function isCueMode() {
    return Boolean(ui.state && ui.state.clip && ui.state.clip.recording_mode === 'cue');
  }

  function cueLines(role) {
    return role && Array.isArray(role.lines) ? role.lines : [];
  }

  function cueOwnRoles() {
    return sortedMyRoles();
  }

  function cueLineKey(roleId, index) {
    return `${roleId}:${index}`;
  }

  function cueTakeBusy(take) {
    return Boolean(take && ['requesting', 'countdown', 'recording', 'stopping', 'uploading'].includes(take.phase));
  }

  function cueTakeActive(take) {
    return Boolean(
      take && !take.cancelled && ui.record.cueTake === take && ui.view === 'recording'
      && ui.state && ui.state.state === 'recording'
    );
  }

  function ensureCueSelection() {
    const roles = cueOwnRoles();
    if (!roles.length) {
      ui.record.cueRoleId = null;
      ui.record.cueIndex = 0;
      return;
    }
    let role = roles.find((item) => item.id === ui.record.cueRoleId);
    if (!role) {
      role = roles.find((item) => cueLines(item).some((line) => !line.recorded)) || roles[0];
      ui.record.cueRoleId = role.id;
      const firstUnrecorded = cueLines(role).findIndex((line) => !line.recorded);
      ui.record.cueIndex = firstUnrecorded >= 0 ? firstUnrecorded : 0;
    }
    const count = cueLines(role).length;
    ui.record.cueIndex = Math.max(0, Math.min(ui.record.cueIndex || 0, Math.max(0, count - 1)));
  }

  function cueRole() {
    return roleById(ui.record.cueRoleId);
  }

  function cueLine() {
    const role = cueRole();
    return role ? cueLines(role)[ui.record.cueIndex] || null : null;
  }

  function cueCurrentTake() {
    const take = ui.record.cueTake;
    if (!take) return null;
    return take.roleId === ui.record.cueRoleId && take.cueIndex === ui.record.cueIndex ? take : null;
  }

  function cueRoleProgress(role) {
    const lines = cueLines(role);
    return { done: lines.filter((line) => line.recorded).length, total: lines.length };
  }

  function cueWaveMarkup() {
    const pattern = [24, 36, 52, 40, 64, 48, 72, 58, 44, 66, 80, 54, 70, 46, 62, 76, 50, 68, 84, 56, 72, 60, 88, 64, 74, 52, 68, 80, 58, 70, 48, 62, 76, 54, 66, 84, 60, 72, 50, 64, 78, 56, 68, 46, 58, 72, 52, 40, 30, 22];
    return pattern.map((height) => `<i style="height:${height}%"></i>`).join('');
  }

  function cueStudioTemplate() {
    const s = ui.state;
    const clip = s.clip;
    const totalCues = (s.roles || []).reduce((sum, role) => sum + cueLines(role).length, 0);
    return `
      <section class="screen cue-studio-screen">
        <header class="cue-topline">
          <div class="cue-title-block">
            <p class="cue-round">Раунд ${s.current_round} · Дубляж по репликам</p>
            <h1 class="cue-clip-title">${esc(clip.title)}</h1>
            <p class="cue-clip-sub">Ролей: ${(s.roles || []).length} · ${totalCues} ${plural(totalCues, ['реплика', 'реплики', 'реплик'])}</p>
          </div>
          <span class="conn-pill" data-conn-pill data-status="${esc(ui.wsStatus)}"><i aria-hidden="true"></i><span data-conn-label>${esc(connLabel(ui.wsStatus))}</span></span>
        </header>
        <div id="cueRoleTabs" class="cue-role-tabs"></div>
        <div id="cueNoRole" class="cue-no-role card" hidden></div>
        <div id="cueBody" class="cue-body">
          <div class="cue-video-frame">
            <video id="recordVideo" muted playsinline preload="auto"></video>
            <div id="countdownOverlay" class="countdown-overlay" aria-live="assertive" hidden></div>
            <div id="recordBadge" class="rec-badge" hidden><i aria-hidden="true"></i> Идёт запись</div>
          </div>
          <div class="cue-meta-row">
            <span class="cue-counter" id="cueCounter"></span>
            <span class="cue-sep">·</span>
            <span class="cue-brand">Дубляж Пати</span>
          </div>
          <div class="cue-role-name" id="cueRoleName"></div>
          <div class="cue-line" id="cueLineText"></div>
          <div class="cue-time-row"><span id="cueTimeInfo"></span><span id="cueStatus" class="cue-status"></span></div>
          <div class="cue-wave-panel">
            <div class="cue-wave" id="cueWave">
              <div class="cue-wave-bars" aria-hidden="true">${cueWaveMarkup()}</div>
              <div class="cue-wave-bars cue-wave-bars--played" aria-hidden="true">${cueWaveMarkup()}</div>
            </div>
            <div class="cue-wave-labels" id="cueWaveLabels"><span>0</span><span></span><span></span></div>
          </div>
          <div id="cueMessage" class="cue-message" hidden></div>
        </div>
        <div id="cueBottom" class="cue-bottom">
          <div class="cue-progress-row">
            <span id="cueProgressText" class="cue-progress-text"></span>
            <div class="cue-segments" id="cueSegments"></div>
          </div>
          <div class="cue-effect-row">
            <button type="button" class="voice-effect-btn" data-action="open-voice-effects" id="voiceEffectBtn" aria-haspopup="dialog" aria-label="Выбрать эффект голоса">
              <span class="voice-effect-spark" aria-hidden="true">✨</span>
              <span>Эффект голоса</span>
              <strong id="voiceEffectLabel">Обычный</strong>
              <span class="voice-effect-chevron" aria-hidden="true">⌄</span>
            </button>
            <button type="button" class="cue-pause-btn" data-action="cue-pause" id="cuePauseBtn" hidden><span aria-hidden="true">⏸</span><span id="cuePauseLabel">Пауза</span></button>
          </div>
          <div class="cue-controls">
            <button type="button" class="cue-ctl" data-action="cue-prev" id="cuePrevBtn"><span class="cue-ctl-icon" aria-hidden="true">⏮</span><span>Назад</span></button>
            <button type="button" class="cue-ctl" data-action="cue-play-video" id="cueVideoBtn"><span class="cue-ctl-icon" aria-hidden="true">▶</span><span>Видео</span></button>
            <button type="button" class="cue-rec-btn" data-action="cue-record" id="cueRecBtn" aria-label="Записать реплику"><span class="cue-rec-ring"><span class="cue-rec-core" aria-hidden="true">🎙</span></span><span class="cue-rec-label">Запись</span></button>
            <button type="button" class="cue-ctl" data-action="cue-play-take" id="cueTakeBtn"><span class="cue-ctl-icon" aria-hidden="true">🎧</span><span>Дубль</span></button>
            <button type="button" class="cue-ctl" data-action="cue-next" id="cueNextBtn"><span class="cue-ctl-icon" aria-hidden="true">⏭</span><span>Пропустить</span></button>
          </div>
          <p class="cue-hint" id="cueHint">Нажми «Запись» — после отсчёта 3–2–1 говори в любой момент. Запись остановится сама в конце реплики.</p>
        </div>
      </section>`;
  }

  function buildCueStudio() {
    ensureCueSelection();
    appEl.innerHTML = cueStudioTemplate();
    const video = document.getElementById('recordVideo');
    if (video) {
      video.addEventListener('timeupdate', () => {
        if (ui.record.cueTake) return;
        const duration = Number(video.duration) || 0;
        if (duration > 0.05) updateCueWaveProgress(video.currentTime / duration);
      });
      video.addEventListener('ended', () => {
        const btn = document.getElementById('cueVideoBtn');
        if (btn) btn.classList.remove('is-playing');
      });
    }
    patchCueStudio();
  }

  function updateCueWaveProgress(progress) {
    const wave = document.getElementById('cueWave');
    if (!wave) return;
    const value = Math.max(0, Math.min(1, Number(progress) || 0));
    wave.style.setProperty('--cue-progress', `${value * 100}%`);
  }

  function stopCueAudioPlayback() {
    if (!ui.record) return;
    if (ui.record.cueAudioRaf) {
      window.cancelAnimationFrame(ui.record.cueAudioRaf);
      ui.record.cueAudioRaf = 0;
    }
    const audio = ui.record.cueAudio;
    ui.record.cueAudio = null;
    if (audio) {
      try { audio.pause(); } catch (_) { /* игнорируем */ }
    }
  }

  function stopCueVideoPreview() {
    const video = document.getElementById('recordVideo');
    if (video) {
      try { video.pause(); } catch (_) { /* игнорируем */ }
    }
    const btn = document.getElementById('cueVideoBtn');
    if (btn) btn.classList.remove('is-playing');
  }

  function syncCueVideo(role, index, line) {
    const video = document.getElementById('recordVideo');
    if (!video || !role || !line) return;
    const key = `${role.id}:${index}:${line.clip_url || ''}`;
    if (ui.record.cueVideoKey === key) return;
    ui.record.cueVideoKey = key;
    stopCueAudioPlayback();
    try { video.pause(); } catch (_) { /* игнорируем */ }
    updateCueWaveProgress(0);
    if (!line.clip_url) {
      video.removeAttribute('src');
      try { video.load(); } catch (_) { /* игнорируем */ }
      return;
    }
    video.muted = true;
    const seekTarget = Number(line.clip_line_start_s) || 0;
    video.addEventListener('loadedmetadata', () => {
      try { video.currentTime = Math.min(seekTarget, Math.max(0, (video.duration || seekTarget) - 0.05)); } catch (_) { /* игнорируем */ }
    }, { once: true });
    video.src = line.clip_url;
    try { video.load(); } catch (_) { /* игнорируем */ }
  }

  function cleanupCueTake(take) {
    if (!take || take.cleaned) return;
    take.cleaned = true;
    take.cancelled = true;
    releaseWakeLock(take);
    window.clearTimeout(take.fallbackTimer);
    window.clearTimeout(take.goTimer);
    if (take.rafId) window.cancelAnimationFrame(take.rafId);
    take.fallbackTimer = 0;
    take.goTimer = 0;
    take.rafId = 0;
    const recorder = take.recorder;
    take.recorder = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      if (recorder.state !== 'inactive') {
        try { recorder.stop(); } catch (_) { /* уже остановлен */ }
      }
    }
    stopStream(take.stream);
    take.stream = null;
    if (take.url) {
      try { URL.revokeObjectURL(take.url); } catch (_) { /* игнорируем */ }
      take.url = null;
    }
    take.chunks = [];
  }

  function discardIdleCueTake() {
    const take = ui.record.cueTake;
    if (take && !cueTakeBusy(take)) {
      cleanupCueTake(take);
      ui.record.cueTake = null;
      return true;
    }
    return false;
  }

  function setCueTakeError(take, message) {
    if (!take) return;
    stopStream(take.stream);
    take.stream = null;
    if (take.recorder) {
      take.recorder.ondataavailable = null;
      take.recorder.onstop = null;
      take.recorder.onerror = null;
      if (take.recorder.state !== 'inactive') {
        try { take.recorder.stop(); } catch (_) { /* игнорируем */ }
      }
      take.recorder = null;
    }
    window.clearTimeout(take.fallbackTimer);
    window.clearTimeout(take.goTimer);
    if (take.rafId) window.cancelAnimationFrame(take.rafId);
    take.rafId = 0;
    releaseWakeLock(take);
    take.phase = 'capture_error';
    take.error = message;
    if (ui.view === 'recording') patchCueStudio();
  }

  function cueTakeElapsed(take) {
    const video = document.getElementById('recordVideo');
    if (take.videoFailed || !video) return takeWallElapsed(take);
    return video.currentTime || 0;
  }

  async function startCueTake() {
    if (cueTakeBusy(ui.record.cueTake)) return;
    const role = cueRole();
    const index = ui.record.cueIndex;
    const line = cueLine();
    if (!role || !line || !line.clip_url) {
      toast('Кусок видео для этой реплики ещё не готов. Обнови состояние или начни запись заново.', 'error', 4200);
      return;
    }
    if (ui.record.cueTake) cleanupCueTake(ui.record.cueTake);
    discardIdleCueTake();
    stopCueVideoPreview();
    stopCueAudioPlayback();
    ensureAudioContext();
    const take = {
      token: Symbol('cue-take'),
      roleId: role.id,
      cueIndex: index,
      effect: ui.record.effect || 'none',
      phase: 'requesting',
      error: null,
      chunks: [],
      blob: null,
      url: null,
      mime: '',
      recorder: null,
      stream: null,
      countdown: 3,
      cancelled: false,
      cleaned: false,
      fallbackTimer: 0,
      goTimer: 0,
      rafId: 0,
      wakeLock: null,
      startedPerf: 0,
      videoFailed: false,
      paused: false,
      pausedAt: 0,
      pausedMs: 0,
    };
    ui.record.cueTake = take;
    patchCueStudio();
    if (!window.isSecureContext) {
      setCueTakeError(take, 'Микрофон доступен только на HTTPS или localhost. Открой игру по защищённому адресу — инструкция в README.');
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof window.MediaRecorder === 'undefined') {
      setCueTakeError(take, 'Этот браузер не умеет записывать звук. Открой игру в свежем Chrome, Edge, Firefox или Safari.');
      return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
    } catch (error) {
      if (ui.record.cueTake !== take) return;
      setCueTakeError(take, micErrorMessage(error));
      return;
    }
    if (take.cancelled || ui.record.cueTake !== take || ui.view !== 'recording' || !ui.state || ui.state.state !== 'recording') {
      stopStream(stream);
      return;
    }
    take.stream = stream;
    const preferredMime = pickRecorderMime();
    let recorder = null;
    try {
      recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime, audioBitsPerSecond: 96000 })
        : new MediaRecorder(stream, { audioBitsPerSecond: 96000 });
    } catch (firstError) {
      try { recorder = new MediaRecorder(stream); } catch (secondError) {
        stopStream(stream);
        take.stream = null;
        setCueTakeError(take, 'Не удалось запустить запись звука в этом браузере. Попробуй другой браузер.');
        return;
      }
    }
    take.recorder = recorder;
    take.mime = recorder.mimeType || preferredMime || 'audio/webm';
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) take.chunks.push(event.data);
    };
    recorder.onstop = () => finalizeCueTake(take);
    recorder.onerror = () => {
      if (take.phase === 'recording' || take.phase === 'stopping') {
        setCueTakeError(take, 'Запись прервалась из-за ошибки микрофона. Попробуй записать ещё раз.');
      }
    };
    await runCueCountdown(take);
  }

  async function runCueCountdown(take) {
    take.phase = 'countdown';
    take.countdown = 3;
    patchCueStudio();
    for (const number of [3, 2, 1]) {
      if (!cueTakeActive(take)) return;
      take.countdown = number;
      setCountdownVisual(number);
      playBeep(number === 1 ? 760 : 660, 0.12, 0.16);
      await wait(COUNTDOWN_STEP_MS);
    }
    if (!cueTakeActive(take)) return;
    beginCueCapture(take);
  }

  function beginCueCapture(take) {
    const role = roleById(take.roleId);
    const line = role ? cueLines(role)[take.cueIndex] : null;
    const video = document.getElementById('recordVideo');
    if (!role || !line || !video || !cueTakeActive(take)) {
      cleanupCueTake(take);
      if (ui.record.cueTake === take) ui.record.cueTake = null;
      if (ui.view === 'recording') patchCueStudio();
      return;
    }
    take.phase = 'recording';
    take.startedPerf = performance.now();
    take.videoFailed = false;
    take.paused = false;
    take.pausedAt = 0;
    take.pausedMs = 0;
    video.muted = true;
    try { video.pause(); } catch (_) { /* игнорируем */ }
    try { video.currentTime = 0; } catch (_) { /* игнорируем */ }
    try {
      take.recorder.start(200);
    } catch (error) {
      setCueTakeError(take, 'Не удалось запустить запись звука. Попробуй ещё раз.');
      return;
    }
    let playResult = null;
    try { playResult = video.play(); } catch (_) { take.videoFailed = true; }
    if (playResult && typeof playResult.catch === 'function') {
      playResult.catch(() => { take.videoFailed = true; });
    }
    playBeep(988, 0.16, 0.2);
    requestWakeLock(take);
    const duration = Math.max(0.2, Number(line.clip_duration_s) || 0);
    take.fallbackTimer = window.setTimeout(() => stopCueTake(take), (duration + 0.35) * 1000);
    const overlay = document.getElementById('countdownOverlay');
    if (overlay) overlay.hidden = true;
    patchCueStudio();
    runCueTick(take);
  }

  function runCueTick(take) {
    if (!take || take.cancelled || take.phase !== 'recording' || ui.record.cueTake !== take) return;
    if (take.paused) return;
    const role = roleById(take.roleId);
    const line = role ? cueLines(role)[take.cueIndex] : null;
    if (!line) { stopCueTake(take); return; }
    const duration = Math.max(0.2, Number(line.clip_duration_s) || 0);
    const time = cueTakeElapsed(take);
    const wallElapsed = takeWallElapsed(take);
    updateCueWaveProgress(time / duration);
    if (time >= duration - 0.02 || wallElapsed >= duration + 0.25) {
      stopCueTake(take);
      return;
    }
    take.rafId = window.requestAnimationFrame(() => runCueTick(take));
  }

  function stopCueTake(take) {
    if (!take || take.cancelled || take.phase !== 'recording') return;
    take.paused = false;
    take.phase = 'stopping';
    releaseWakeLock(take);
    window.clearTimeout(take.fallbackTimer);
    window.clearTimeout(take.goTimer);
    if (take.rafId) window.cancelAnimationFrame(take.rafId);
    take.rafId = 0;
    const video = document.getElementById('recordVideo');
    if (video) { try { video.pause(); } catch (_) { /* игнорируем */ } }
    if (ui.view === 'recording') patchCueStudio();
    const recorder = take.recorder;
    if (recorder && recorder.state !== 'inactive') {
      if (recorder.state === 'paused' && typeof recorder.resume === 'function') {
        try { recorder.resume(); } catch (_) { /* попробуем остановить как есть */ }
      }
      try { recorder.stop(); } catch (_) { finalizeCueTake(take); }
    } else {
      finalizeCueTake(take);
    }
  }

  function finalizeCueTake(take) {
    if (!take || take.cancelled || ui.record.cueTake !== take) return;
    releaseWakeLock(take);
    window.clearTimeout(take.fallbackTimer);
    window.clearTimeout(take.goTimer);
    if (take.rafId) window.cancelAnimationFrame(take.rafId);
    take.rafId = 0;
    stopStream(take.stream);
    take.stream = null;
    take.recorder = null;
    let blob;
    try {
      blob = new Blob(take.chunks, { type: baseMime(take.mime) });
    } catch (_) {
      setCueTakeError(take, 'Не удалось сохранить запись. Попробуй записать ещё раз.');
      return;
    }
    if (!blob || blob.size === 0) {
      setCueTakeError(take, 'Запись получилась пустой. Попробуй записать реплику ещё раз.');
      return;
    }
    take.blob = blob;
    if (take.url) {
      try { URL.revokeObjectURL(take.url); } catch (_) { /* игнорируем */ }
    }
    take.url = URL.createObjectURL(blob);
    uploadCueTake(take);
  }

  function chooseNextCueAfterUpload(roleId, doneCue, nextState) {
    const state = nextState || ui.state;
    const own = (state && state.roles ? state.roles : [])
      .filter((role) => ui.session && role.player_id === ui.session.playerId)
      .slice()
      .sort((a, b) => a.index - b.index);
    if (!own.length) return;
    const role = own.find((item) => item.id === roleId) || own[0];
    const lines = cueLines(role);
    const nextIndex = lines.findIndex((line) => !line.recorded);
    if (nextIndex >= 0) {
      ui.record.cueRoleId = role.id;
      ui.record.cueIndex = nextIndex;
      return;
    }
    const other = own.find((item) => item.id !== role.id && cueLines(item).some((line) => !line.recorded));
    if (other) {
      ui.record.cueRoleId = other.id;
      ui.record.cueIndex = Math.max(0, cueLines(other).findIndex((line) => !line.recorded));
      return;
    }
    ui.record.cueRoleId = role.id;
    ui.record.cueIndex = Math.min(doneCue, Math.max(0, lines.length - 1));
  }

  async function uploadCueTake(take) {
    if (!take || take.cancelled || ui.record.cueTake !== take) return;
    take.phase = 'uploading';
    take.error = null;
    patchCueStudio();
    try {
      const payload = await api.upload(take.roleId, take.blob, uploadFilename(take.mime), take.cueIndex, take.effect);
      if (ui.record.cueTake !== take || take.cancelled) return;
      const key = cueLineKey(take.roleId, take.cueIndex);
      const oldUrl = ui.record.cueUrls.get(key);
      if (take.url) ui.record.cueUrls.set(key, take.url);
      if (oldUrl && oldUrl !== take.url) {
        try { URL.revokeObjectURL(oldUrl); } catch (_) { /* игнорируем */ }
      }
      take.phase = 'done';
      take.blob = null;
      take.chunks = [];
      if (take.manualStop) {
        toast('Запись остановлена и сохранена. Нажми «Запись», чтобы переписать реплику.', 'info', 3600);
      } else {
        chooseNextCueAfterUpload(take.roleId, take.cueIndex, payload && payload.state);
      }
      ui.record.cueTake = null;
      applyResponse(payload);
      if (ui.view === 'recording') {
        const video = document.getElementById('recordVideo');
        const line = cueLine();
        if (video && line) {
          try { video.pause(); video.currentTime = Math.min(Number(line.clip_line_start_s) || 0, Math.max(0, (video.duration || 0) - 0.05)); } catch (_) { /* игнорируем */ }
        }
        updateCueWaveProgress(0);
      }
    } catch (error) {
      if (!take || take.cancelled || ui.record.cueTake !== take) return;
      take.phase = 'upload_error';
      take.error = error && error.message ? error.message : 'Не удалось отправить запись. Попробуй ещё раз.';
      patchCueStudio();
    }
  }

  function updateCueControls(role, line, take) {
    const lines = cueLines(role);
    const index = ui.record.cueIndex;
    const ownRoles = cueOwnRoles();
    const rolePos = ownRoles.findIndex((item) => item.id === role.id);
    const busy = cueTakeBusy(take);
    const key = cueLineKey(role.id, index);
    const hasTakeUrl = ui.record.cueUrls.has(key);
    const statusEl = document.getElementById('cueStatus');
    const hintEl = document.getElementById('cueHint');
    const messageEl = document.getElementById('cueMessage');
    const recBtn = document.getElementById('cueRecBtn');
    const prevBtn = document.getElementById('cuePrevBtn');
    const nextBtn = document.getElementById('cueNextBtn');
    const videoBtn = document.getElementById('cueVideoBtn');
    const takeBtn = document.getElementById('cueTakeBtn');
    const effectBtn = document.getElementById('voiceEffectBtn');
    const effectLabel = document.getElementById('voiceEffectLabel');
    const pauseBtn = document.getElementById('cuePauseBtn');
    const pauseLabel = document.getElementById('cuePauseLabel');
    const overlay = document.getElementById('countdownOverlay');
    const badge = document.getElementById('recordBadge');
    const video = document.getElementById('recordVideo');
    let status = line.recorded ? 'записано ✓' : 'не записано';
    let hint = 'Нажми «Запись» — после отсчёта 3–2–1 говори в любой момент. Запись остановится сама в конце реплики.';
    let message = '';
    if (take) {
      if (take.phase === 'requesting') {
        status = 'включаем микрофон…';
        hint = 'Разреши доступ к микрофону в браузере.';
      } else if (take.phase === 'countdown') {
        status = `отсчёт ${take.countdown}…`;
        hint = 'Приготовься: запись начнётся после отсчёта 3–2–1. Кнопка «Стоп» отменит запись.';
      } else if (take.phase === 'recording') {
        if (take.paused) {
          status = 'пауза';
          hint = 'Пауза. Можно прочитать или перевести текст, затем нажми «Продолжить» или «Стоп».';
        } else {
          status = 'идёт запись';
          hint = 'Говори! Нажми «Пауза», чтобы прочитать или перевести текст, или «Стоп», чтобы остановиться и переписать.';
        }
      } else if (take.phase === 'stopping') {
        status = 'обрабатываем…';
        hint = 'Секунду, собираем дубль.';
      } else if (take.phase === 'uploading') {
        status = 'отправляем…';
        hint = 'Не закрывай страницу, пока запись отправляется.';
      } else if (take.phase === 'upload_error') {
        status = 'не отправлено';
        hint = 'Проверь соединение и попробуй отправить запись ещё раз.';
        message = take.error || 'Не удалось отправить запись.';
      } else if (take.phase === 'capture_error') {
        status = 'ошибка записи';
        hint = 'Проверь разрешение на микрофон и попробуй записать ещё раз.';
        message = take.error || 'Не удалось записать звук.';
      }
    } else if (line.recorded) {
      const recordedEffect = voiceEffectMeta(line.effect);
      hint = recordedEffect.id !== 'none'
        ? `Реплика записана с эффектом «${recordedEffect.label}». Можно перезаписать её или перейти к следующей.`
        : 'Реплика записана. Можно перезаписать её или перейти к следующей.';
    }
    const nextEffect = voiceEffectMeta(ui.record.effect);
    if (effectLabel) effectLabel.textContent = nextEffect.label;
    if (effectBtn) {
      effectBtn.disabled = Boolean(take);
      effectBtn.classList.toggle('is-active', nextEffect.id !== 'none');
      effectBtn.setAttribute('aria-label', `Эффект голоса для следующей записи: ${nextEffect.label}`);
    }
    if (statusEl) {
      statusEl.textContent = status;
      statusEl.classList.toggle('is-recorded', Boolean(line.recorded && !take));
      statusEl.classList.toggle('is-recording', Boolean(take && take.phase === 'recording'));
    }
    if (hintEl) hintEl.textContent = hint;
    if (messageEl) {
      if (message) {
        messageEl.hidden = false;
        const retry = take && take.phase === 'upload_error' && take.blob
          ? ' <button type="button" class="btn btn-ghost btn-sm" data-action="cue-retry-upload">Отправить ещё раз</button>'
          : '';
        messageEl.innerHTML = `<span>${esc(message)}</span>${retry}`;
      } else {
        messageEl.hidden = true;
        messageEl.innerHTML = '';
      }
    }
    const canGoPrev = index > 0 || rolePos > 0;
    const canGoNext = index < lines.length - 1 || rolePos < ownRoles.length - 1;
    if (prevBtn) prevBtn.disabled = busy || !canGoPrev;
    if (nextBtn) nextBtn.disabled = busy || !canGoNext;
    if (videoBtn) videoBtn.disabled = busy || !line.clip_url;
    if (videoBtn) videoBtn.classList.toggle('is-playing', Boolean(video && !video.paused && !busy));
    if (takeBtn) takeBtn.disabled = busy || !hasTakeUrl;
    if (recBtn) {
      const stopMode = Boolean(take && ['requesting', 'countdown', 'recording'].includes(take.phase));
      recBtn.disabled = stopMode ? false : (busy || !line.clip_url);
      recBtn.dataset.action = stopMode ? 'cue-stop' : 'cue-record';
      recBtn.classList.toggle('is-stop', stopMode);
      recBtn.classList.toggle('is-busy', busy && !stopMode);
      recBtn.classList.toggle('is-recording', Boolean(take && take.phase === 'recording'));
      recBtn.classList.toggle('is-counting', Boolean(take && (take.phase === 'countdown' || take.phase === 'requesting')));
      const core = recBtn.querySelector('.cue-rec-core');
      if (core) core.textContent = stopMode ? '■' : '🎙';
      const label = recBtn.querySelector('.cue-rec-label');
      if (label) label.textContent = stopMode ? 'Стоп' : 'Запись';
      recBtn.setAttribute('aria-label', stopMode ? 'Остановить запись' : 'Записать реплику');
    }
    if (pauseBtn) {
      const showPause = Boolean(take && take.phase === 'recording');
      pauseBtn.hidden = !showPause;
      pauseBtn.disabled = !showPause;
      pauseBtn.classList.toggle('is-paused', Boolean(take && take.paused));
      if (pauseLabel) pauseLabel.textContent = take && take.paused ? 'Продолжить' : 'Пауза';
      pauseBtn.setAttribute('aria-label', take && take.paused ? 'Продолжить запись' : 'Поставить запись на паузу');
      const pauseIcon = pauseBtn.querySelector('span[aria-hidden]');
      if (pauseIcon) pauseIcon.textContent = take && take.paused ? '▶' : '⏸';
    }
    if (badge) {
      badge.hidden = !(take && (take.phase === 'recording' || take.phase === 'stopping'));
      if (take && take.phase === 'recording') {
        badge.innerHTML = take.paused ? '<i aria-hidden="true"></i> Пауза' : '<i aria-hidden="true"></i> Идёт запись';
      }
    }
    if (overlay) {
      if (take && take.phase === 'countdown') {
        setCountdownVisual(take.countdown);
      } else {
        overlay.hidden = true;
      }
    }
  }

  function patchCueStudio() {
    if (!isCueMode() || ui.view !== 'recording') return;
    ensureCueSelection();
    const role = cueRole();
    const lines = cueLines(role);
    const line = cueLine();
    const ownRoles = cueOwnRoles();
    const tabsHost = document.getElementById('cueRoleTabs');
    const noRoleEl = document.getElementById('cueNoRole');
    const body = document.getElementById('cueBody');
    const bottom = document.getElementById('cueBottom');
    if (!tabsHost || !noRoleEl || !body || !bottom) return;
    if (!ownRoles.length || !role || !line) {
      tabsHost.innerHTML = '';
      noRoleEl.hidden = false;
      body.hidden = true;
      bottom.hidden = true;
      noRoleEl.innerHTML = `
        <span class="cue-no-role-icon" aria-hidden="true">✦</span>
        <h2>Тебе не досталось роли</h2>
        <p>В этом раунде у тебя нет роли — смотри, как записывают другие, и готовься голосовать. Когда все реплики будут записаны, микс появится автоматически.</p>`;
      return;
    }
    noRoleEl.hidden = true;
    body.hidden = false;
    bottom.hidden = false;
    const tabsHtml = ownRoles.length > 1
      ? `<div class="cue-role-chips">${ownRoles.map((item) => {
        const progress = cueRoleProgress(item);
        const active = item.id === role.id;
        return `<button type="button" class="cue-role-chip ${active ? 'is-active' : ''}" data-action="cue-role" data-role-id="${esc(item.id)}" style="--role-accent:${roleAccent(item.index)}">
          <strong>${esc(item.role)}</strong><span>${progress.done} из ${progress.total}</span>
        </button>`;
      }).join('')}</div>`
      : '';
    if (ui.record.cueTabsKey !== tabsHtml) {
      ui.record.cueTabsKey = tabsHtml;
      tabsHost.innerHTML = tabsHtml;
    }
    const index = ui.record.cueIndex;
    const progress = cueRoleProgress(role);
    const take = cueCurrentTake();
    const counterEl = document.getElementById('cueCounter');
    const roleNameEl = document.getElementById('cueRoleName');
    const lineEl = document.getElementById('cueLineText');
    const timeEl = document.getElementById('cueTimeInfo');
    const labelsEl = document.getElementById('cueWaveLabels');
    const progressEl = document.getElementById('cueProgressText');
    const segmentsEl = document.getElementById('cueSegments');
    if (counterEl) counterEl.textContent = `РЕПЛИКА ${index + 1} ИЗ ${lines.length}`;
    if (roleNameEl) roleNameEl.textContent = role.role;
    if (lineEl) lineEl.textContent = line.text ? line.text : 'Импровизация: придумай реплику к этому куску';
    if (timeEl) {
      const length = Math.max(0.1, (Number(line.end_s) || 0) - (Number(line.start_s) || 0));
      timeEl.textContent = `${formatTimecode(line.start_s || 0)} · ${length.toFixed(1)} с`;
    }
    if (labelsEl) {
      const duration = Number(line.clip_duration_s) || 0;
      labelsEl.innerHTML = `<span>0</span><span>+${(duration / 2).toFixed(1)} с</span><span>+${duration.toFixed(1)} с</span>`;
    }
    if (progressEl) progressEl.textContent = `${progress.done} из ${progress.total}`;
    const segmentsKey = `${role.id}|${index}|${lines.map((item) => (item.recorded ? '1' : '0')).join('')}`;
    if (segmentsEl && ui.record.cueSegmentsKey !== segmentsKey) {
      ui.record.cueSegmentsKey = segmentsKey;
      segmentsEl.innerHTML = lines.map((item, itemIndex) => {
        const cls = item.recorded ? 'is-done' : (itemIndex === index ? 'is-current' : '');
        return `<span class="${cls}"></span>`;
      }).join('');
    }
    syncCueVideo(role, index, line);
    updateCueControls(role, line, take);
  }

  function actionCueRecord() {
    if (ui.record.cueTake && ui.record.cueTake.phase === 'upload_error' && ui.record.cueTake.blob) {
      uploadCueTake(ui.record.cueTake);
      return;
    }
    startCueTake();
  }

  function actionCueStop() {
    const take = ui.record.cueTake;
    if (!take) return;
    if (take.phase === 'recording') {
      take.manualStop = true;
      stopCueTake(take);
      return;
    }
    if (take.phase === 'requesting' || take.phase === 'countdown') {
      cleanupCueTake(take);
      ui.record.cueTake = null;
      stopCueVideoPreview();
      const overlay = document.getElementById('countdownOverlay');
      if (overlay) overlay.hidden = true;
      if (ui.view === 'recording') patchCueStudio();
      toast('Запись отменена. Можно записать реплику заново.', 'info', 2600);
    }
  }

  function pauseCueTake(take) {
    if (!take || take.phase !== 'recording' || take.paused) return;
    const recorder = take.recorder;
    if (!takeSupportsPause(take) || !recorder || recorder.state !== 'recording') {
      toast('Пауза записи не поддерживается этим браузером. Попробуй Chrome, Edge или Firefox.', 'error', 4200);
      return;
    }
    try {
      recorder.pause();
    } catch (_) {
      toast('Не удалось поставить запись на паузу. Попробуй ещё раз.', 'error', 3200);
      return;
    }
    take.paused = true;
    take.pausedAt = performance.now();
    releaseWakeLock(take);
    window.clearTimeout(take.fallbackTimer);
    take.fallbackTimer = 0;
    if (take.rafId) window.cancelAnimationFrame(take.rafId);
    take.rafId = 0;
    const video = document.getElementById('recordVideo');
    if (video) { try { video.pause(); } catch (_) { /* игнорируем */ } }
    if (ui.view === 'recording') patchCueStudio();
    toast('Пауза. Можно прочитать или перевести текст, затем нажми «Продолжить».', 'info', 2600);
  }

  function resumeCueTake(take) {
    if (!take || take.phase !== 'recording' || !take.paused) return;
    const recorder = take.recorder;
    if (recorder && typeof recorder.resume === 'function') {
      try {
        recorder.resume();
      } catch (_) {
        toast('Не удалось продолжить запись. Попробуй ещё раз.', 'error', 3200);
        return;
      }
    }
    take.paused = false;
    take.pausedMs = (take.pausedMs || 0) + (performance.now() - (take.pausedAt || performance.now()));
    take.pausedAt = 0;
    const video = document.getElementById('recordVideo');
    if (video) {
      try {
        const attempt = video.play();
        if (attempt && typeof attempt.catch === 'function') attempt.catch(() => { take.videoFailed = true; });
      } catch (_) { take.videoFailed = true; }
    }
    const role = roleById(take.roleId);
    const line = role ? cueLines(role)[take.cueIndex] : null;
    const duration = Math.max(0.2, Number(line && line.clip_duration_s) || 0);
    const elapsed = cueTakeElapsed(take);
    const remaining = Math.max(0.05, duration - elapsed);
    window.clearTimeout(take.fallbackTimer);
    take.fallbackTimer = window.setTimeout(() => stopCueTake(take), (remaining + 0.35) * 1000);
    requestWakeLock(take);
    if (ui.view === 'recording') patchCueStudio();
    runCueTick(take);
  }

  function actionCuePause() {
    const take = ui.record.cueTake;
    if (!take || take.phase !== 'recording') return;
    if (take.paused) resumeCueTake(take);
    else pauseCueTake(take);
  }

  function actionCueRetryUpload() {
    const take = ui.record.cueTake;
    if (take && take.phase === 'upload_error' && take.blob) uploadCueTake(take);
  }

  function actionCuePrev() {
    if (cueTakeBusy(ui.record.cueTake)) return;
    discardIdleCueTake();
    const roles = cueOwnRoles();
    if (!roles.length) return;
    const rolePos = roles.findIndex((item) => item.id === ui.record.cueRoleId);
    if (ui.record.cueIndex > 0) {
      ui.record.cueIndex -= 1;
    } else if (rolePos > 0) {
      const previous = roles[rolePos - 1];
      ui.record.cueRoleId = previous.id;
      ui.record.cueIndex = Math.max(0, cueLines(previous).length - 1);
    } else {
      return;
    }
    stopCueVideoPreview();
    stopCueAudioPlayback();
    patchCueStudio();
  }

  function actionCueNext() {
    if (cueTakeBusy(ui.record.cueTake)) return;
    discardIdleCueTake();
    const roles = cueOwnRoles();
    const role = cueRole();
    if (!role || !roles.length) return;
    const rolePos = roles.findIndex((item) => item.id === role.id);
    const lines = cueLines(role);
    if (ui.record.cueIndex < lines.length - 1) {
      ui.record.cueIndex += 1;
    } else if (rolePos >= 0 && rolePos < roles.length - 1) {
      const next = roles[rolePos + 1];
      ui.record.cueRoleId = next.id;
      ui.record.cueIndex = 0;
    } else {
      return;
    }
    stopCueVideoPreview();
    stopCueAudioPlayback();
    patchCueStudio();
  }

  function actionCueRole(element) {
    if (cueTakeBusy(ui.record.cueTake)) return;
    const roleId = element.dataset.roleId;
    if (!roleId || roleId === ui.record.cueRoleId) return;
    const role = cueOwnRoles().find((item) => item.id === roleId);
    if (!role) return;
    discardIdleCueTake();
    ui.record.cueRoleId = role.id;
    const firstUnrecorded = cueLines(role).findIndex((line) => !line.recorded);
    ui.record.cueIndex = Math.max(0, firstUnrecorded);
    stopCueVideoPreview();
    stopCueAudioPlayback();
    patchCueStudio();
  }

  function actionCuePlayVideo() {
    if (cueTakeBusy(ui.record.cueTake)) return;
    const video = document.getElementById('recordVideo');
    const line = cueLine();
    if (!video || !line) return;
    stopCueAudioPlayback();
    const btn = document.getElementById('cueVideoBtn');
    if (!video.paused) {
      try { video.pause(); } catch (_) { /* игнорируем */ }
      if (btn) btn.classList.remove('is-playing');
      return;
    }
    try { video.currentTime = 0; } catch (_) { /* игнорируем */ }
    video.muted = true;
    let result = null;
    try { result = video.play(); } catch (_) { result = null; }
    if (btn) btn.classList.add('is-playing');
    if (result && typeof result.catch === 'function') {
      result.catch(() => { if (btn) btn.classList.remove('is-playing'); });
    }
  }

  function actionCuePlayTake() {
    if (cueTakeBusy(ui.record.cueTake)) return;
    const role = cueRole();
    if (!role) return;
    const index = ui.record.cueIndex;
    const url = ui.record.cueUrls.get(cueLineKey(role.id, index));
    if (!url) {
      toast('Дубль можно прослушать сразу после записи. Нажми «Запись», чтобы записать или перезаписать реплику.', 'info', 4200);
      return;
    }
    if (ui.record.cueAudio && !ui.record.cueAudio.paused && !ui.record.cueAudio.ended) {
      stopCueAudioPlayback();
      updateCueWaveProgress(0);
      return;
    }
    stopCueAudioPlayback();
    stopCueVideoPreview();
    const audio = new Audio(url);
    ui.record.cueAudio = audio;
    const tick = () => {
      if (ui.record.cueAudio !== audio) return;
      const fallback = Number((cueLine() || {}).clip_duration_s) || 1;
      const duration = Number.isFinite(audio.duration) && audio.duration > 0.05 ? audio.duration : fallback;
      updateCueWaveProgress(audio.currentTime / duration);
      if (!audio.paused && !audio.ended) ui.record.cueAudioRaf = window.requestAnimationFrame(tick);
    };
    audio.addEventListener('ended', () => {
      if (ui.record.cueAudio !== audio) return;
      ui.record.cueAudioRaf = 0;
      updateCueWaveProgress(1);
    });
    audio.addEventListener('error', () => {
      if (ui.record.cueAudio === audio) ui.record.cueAudio = null;
      toast('Не удалось проиграть дубль. Запиши реплику ещё раз.', 'error');
    });
    let result = null;
    try { result = audio.play(); } catch (_) { result = null; }
    tick();
    if (result && typeof result.catch === 'function') {
      result.catch(() => {
        if (ui.record.cueAudio === audio) ui.record.cueAudio = null;
        toast('Не удалось проиграть дубль. Запиши реплику ещё раз.', 'error');
      });
    }
  }

  function recordingTemplate() {
    const s = ui.state;
    const clip = s.clip;
    const ratio = clip && clip.width && clip.height ? clip.width / clip.height : 16 / 9;
    return `
      <section class="screen recording-screen" style="--clip-ratio:${ratio}">
        ${topbarTemplate()}
        <div class="record-head">
          <div>
            <p class="eyebrow">Раунд ${s.current_round} · ${esc(clip.title)}</p>
            <h1>Твоя секунда славы</h1>
          </div>
          <div id="recordProgress" class="record-progress"></div>
        </div>
        <div class="record-layout">
          <div class="record-stage">
            <div class="video-frame" id="recordVideoFrame">
              <video id="recordVideo" src="${esc(clip.video_url)}" muted playsinline preload="auto"></video>
              <div id="videoHint" class="video-hint">Клип запустится после отсчёта 3–2–1</div>
              <div id="countdownOverlay" class="countdown-overlay" aria-live="assertive" hidden></div>
              <div id="recordBadge" class="rec-badge" hidden><i aria-hidden="true"></i> Идёт запись</div>
            </div>
            <div class="role-window" aria-hidden="true"><div class="role-window-fill" id="roleWindowFill"></div></div>
            <div class="record-cue" id="recordCue" role="status" aria-live="polite"></div>
          </div>
          <div class="record-panel card" id="recordPanel">
            <div id="roleTabs"></div>
            <div id="rolePrompt"></div>
            <div id="voiceEffectBar" class="voice-effect-bar"></div>
            <div id="recordControls"></div>
          </div>
        </div>
        <div class="card record-roster" id="recordRoster"></div>
        <div id="mixFailure" class="mix-failure" hidden></div>
      </section>`;
  }

  function buildRecordingView() {
    ui.record = createRecordStore();
    const s = ui.state;
    if (!s.clip) {
      ui.record.broken = true;
      appEl.innerHTML = `
        <section class="screen recording-screen">
          ${topbarTemplate()}
          <section class="card centered-card">
            <p class="eyebrow">Раунд ${s.current_round}</p>
            <h1>Клип недоступен</h1>
            <p class="card-lead">Файл клипа не найден на сервере. Хост может вернуть клип в библиотеку; если он уже был записан — попробуй обновить состояние.</p>
            <button type="button" class="btn btn-primary" data-action="refresh-state">Обновить состояние</button>
          </section>
        </section>`;
      return;
    }
    ui.record.broken = false;
    if (ui.state.clip.recording_mode === 'cue') {
      buildCueStudio();
      return;
    }
    appEl.innerHTML = recordingTemplate();
    ui.record.selectedRoleId = preferredRoleId();
  }

  function cleanupTakeResources(take) {
    take.cancelled = true;
    releaseWakeLock(take);
    window.clearTimeout(take.fallbackTimer);
    window.clearTimeout(take.goTimer);
    if (take.rafId) window.cancelAnimationFrame(take.rafId);
    take.fallbackTimer = 0;
    take.goTimer = 0;
    take.rafId = 0;
    const recorder = take.recorder;
    take.recorder = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      if (recorder.state !== 'inactive') {
        try { recorder.stop(); } catch (_) { /* уже остановлен */ }
      }
    }
    stopStream(take.stream);
    take.stream = null;
    if (take.url) {
      try { URL.revokeObjectURL(take.url); } catch (_) { /* игнорируем */ }
      take.url = null;
    }
    take.chunks = [];
  }

  function stopStream(stream) {
    if (!stream) return;
    try { stream.getTracks().forEach((track) => track.stop()); } catch (_) { /* игнорируем */ }
  }

  function releaseWakeLock(take) {
    const lock = take && take.wakeLock;
    if (!lock) return;
    take.wakeLock = null;
    try { lock.release(); } catch (_) { /* игнорируем */ }
  }

  function requestWakeLock(take) {
    if (!navigator.wakeLock || !navigator.wakeLock.request) return;
    try {
      navigator.wakeLock.request('screen').then((sentinel) => {
        if (take.phase === 'recording' && !take.cancelled) take.wakeLock = sentinel;
        else { try { sentinel.release(); } catch (_) { /* игнорируем */ } }
      }).catch(() => {});
    } catch (_) { /* не поддерживается */ }
  }

  function cleanupRecordingView() {
    for (const take of Array.from(ui.record.takes.values())) cleanupTakeResources(take);
    if (ui.record.cueTake) cleanupCueTake(ui.record.cueTake);
    stopCueAudioPlayback();
    for (const url of ui.record.cueUrls.values()) {
      try { URL.revokeObjectURL(url); } catch (_) { /* игнорируем */ }
    }
    ui.record = createRecordStore();
  }

  function cancelActiveRecordingsSilently() {
    if (!ui.record || !ui.record.takes) return;
    for (const take of Array.from(ui.record.takes.values())) {
      if (['requesting', 'countdown', 'recording', 'stopping'].includes(take.phase)) cleanupTakeResources(take);
    }
  }

  function cancelActiveRecordings(reason, notify = true) {
    if (!ui.record || !ui.record.takes) return false;
    let cancelled = false;
    for (const [roleId, take] of Array.from(ui.record.takes.entries())) {
      if (['requesting', 'countdown', 'recording', 'stopping'].includes(take.phase)) {
        cleanupTakeResources(take);
        ui.record.takes.delete(roleId);
        cancelled = true;
      }
    }
    if (!cancelled) return false;
    if (ui.view === 'recording' && ui.state && ui.state.state === 'recording') {
      resetRecordVideo();
      ui.record.controlsKey = null;
      ui.record.tabsKey = null;
      patchRecordingView();
    }
    if (notify && reason) toast(reason, 'info', 4200);
    return true;
  }

  function setCaptureError(take, message) {
    stopStream(take.stream);
    take.stream = null;
    take.recorder = null;
    take.phase = 'capture_error';
    take.error = message;
    ui.record.controlsKey = null;
    ui.record.tabsKey = null;
    if (ui.view === 'recording') {
      resetRecordVideo();
      patchRecordingView();
    }
  }

  function micErrorMessage(error) {
    const name = error && error.name ? error.name : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
      return 'Доступ к микрофону запрещён. Разреши его в настройках браузера для этого сайта и попробуй снова.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'Микрофон не найден. Подключи гарнитуру или проверь настройки устройства.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'Микрофон занят другим приложением. Закрой его и попробуй снова.';
    }
    if (name === 'OverconstrainedError') {
      return 'Не удалось подобрать параметры микрофона. Попробуй ещё раз.';
    }
    return 'Не удалось включить микрофон. Проверь разрешение в браузере и попробуй снова.';
  }

  function pickRecorderMime() {
    if (typeof window.MediaRecorder === 'undefined' || !window.MediaRecorder.isTypeSupported) return '';
    const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
    return candidates.find((candidate) => {
      try { return window.MediaRecorder.isTypeSupported(candidate); } catch (_) { return false; }
    }) || '';
  }

  function baseMime(mime) {
    return String(mime || 'audio/webm').split(';')[0].trim().toLowerCase() || 'audio/webm';
  }

  function takeSupportsPause(take) {
    const recorder = take && take.recorder;
    return Boolean(recorder && typeof recorder.pause === 'function' && typeof recorder.resume === 'function');
  }

  function takeWallElapsed(take) {
    if (!take || !take.startedPerf) return 0;
    const now = performance.now();
    const pausedExtra = take.paused && take.pausedAt ? (now - take.pausedAt) : 0;
    return Math.max(0, ((now - take.startedPerf) - (take.pausedMs || 0) - pausedExtra) / 1000);
  }

  function uploadFilename(mime) {
    const base = baseMime(mime);
    if (base.includes('ogg')) return 'take.ogg';
    if (base.includes('mp4') || base.includes('m4a')) return 'take.m4a';
    return 'take.webm';
  }

  function resetRecordVideo() {
    const video = document.getElementById('recordVideo');
    if (!video) return;
    try { video.pause(); } catch (_) { /* игнорируем */ }
    try { video.currentTime = 0; } catch (_) { /* метаданные ещё не загрузились */ }
  }

  function recordElapsed(take) {
    const video = document.getElementById('recordVideo');
    if (take.videoFailed || !video) return takeWallElapsed(take);
    return video.currentTime || 0;
  }

  function wordsActiveIndex(line, time, wordCount) {
    if (time < line.start_s) return -1;
    const span = Math.max(0.05, line.end_s - line.start_s);
    const progress = Math.min(1, Math.max(0, (time - line.start_s) / span));
    return Math.min(wordCount - 1, Math.floor(progress * wordCount));
  }

  function paintRoleCues(role, time, allSpoken, idle) {
    const cueElements = Array.from(document.querySelectorAll('#roleWords .role-cue'));
    if (!cueElements.length) return;
    const lines = recordLines(role);
    cueElements.forEach((cueElement, cueIndex) => {
      const line = lines[cueIndex] || { start_s: 0, end_s: 0 };
      const words = Array.from(cueElement.querySelectorAll('.word'));
      const cueDone = Boolean(allSpoken) || (!idle && time >= line.end_s);
      const cueActive = !cueDone && !idle && time >= line.start_s;
      const activeIndex = cueActive ? wordsActiveIndex(line, time, words.length) : -1;
      words.forEach((word, wordIndex) => {
        word.classList.toggle('is-spoken', cueDone || wordIndex <= activeIndex);
        word.classList.toggle('is-current', cueActive && wordIndex === activeIndex);
      });
      cueElement.classList.toggle('is-active', cueActive);
      cueElement.classList.toggle('is-done', cueDone && !idle);
      cueElement.classList.toggle('is-upcoming', !idle && !cueDone && !cueActive);
    });
  }

  function paintCurrentRoleCues() {
    const role = selectedRole();
    if (!role || !document.querySelector('#roleWords .role-cue')) return;
    const take = myTake(role.id);
    const finished = Boolean(take && ['preview', 'uploading', 'upload_error'].includes(take.phase)) || (!take && role.recorded);
    if (finished) {
      paintRoleCues(role, 0, true, false);
    } else if (take && take.phase === 'recording') {
      paintRoleCues(role, recordElapsed(take), false, false);
    } else {
      paintRoleCues(role, 0, false, true);
    }
  }

  function setCountdownVisual(number) {
    const overlay = document.getElementById('countdownOverlay');
    if (!overlay) return;
    overlay.hidden = false;
    overlay.innerHTML = `<div class="countdown-kicker">Приготовься…</div><div class="countdown-number">${esc(number)}</div><div class="countdown-sub">Отсчёт перед записью</div>`;
  }

  function setGoVisual() {
    const overlay = document.getElementById('countdownOverlay');
    if (!overlay) return;
    overlay.hidden = false;
    overlay.innerHTML = '<div class="countdown-go">Поехали!</div>';
  }

  function syncVideoOverlays() {
    const hint = document.getElementById('videoHint');
    const overlay = document.getElementById('countdownOverlay');
    const badge = document.getElementById('recordBadge');
    if (!hint || !overlay || !badge) return;
    const take = currentTake();
    const role = selectedRole();
    if (take && take.phase === 'countdown') {
      hint.hidden = true;
      badge.hidden = true;
      overlay.hidden = false;
      const currentNumber = overlay.querySelector('.countdown-number');
      if (!currentNumber || currentNumber.textContent !== String(take.countdown)) {
        overlay.innerHTML = `<div class="countdown-kicker">Приготовься…</div><div class="countdown-number">${esc(take.countdown)}</div><div class="countdown-sub">Отсчёт перед записью</div>`;
      }
    } else if (take && take.phase === 'recording') {
      hint.hidden = true;
      badge.hidden = false;
      if (take.paused) {
        overlay.hidden = true;
        badge.innerHTML = '<i aria-hidden="true"></i> Пауза';
      } else if (take.playingStarted) {
        overlay.hidden = true;
        badge.innerHTML = '<i aria-hidden="true"></i> Идёт запись';
      } else {
        setGoVisual();
      }
    } else if (take && take.phase === 'stopping') {
      hint.hidden = true;
      badge.hidden = false;
      overlay.hidden = true;
      badge.innerHTML = '<i aria-hidden="true"></i> Идёт запись';
    } else if (take && ['preview', 'uploading', 'upload_error'].includes(take.phase)) {
      overlay.hidden = true;
      badge.hidden = true;
      hint.hidden = false;
      hint.textContent = hasReel(role) ? 'Твой фрагмент остановлен. Прослушай дубль.' : 'Кадр остановлен. Прослушай дубль.';
    } else {
      overlay.hidden = true;
      badge.hidden = true;
      hint.hidden = false;
      if (!role) hint.textContent = 'Смотри за игрой и болей за своих.';
      else if (take && take.phase === 'requesting') hint.textContent = 'Включаем микрофон…';
      else if (role.recorded) hint.textContent = 'Реплика уже отправлена. Можно записать другой дубль.';
      else hint.textContent = hasReel(role) ? 'Твой фрагмент запустится после отсчёта 3–2–1' : 'Клип запустится после отсчёта 3–2–1';
    }
  }

  function ensureSelectedRole() {
    const roles = sortedMyRoles();
    if (!roles.length) { ui.record.selectedRoleId = null; return; }
    if (!ui.record.selectedRoleId || !roles.some((role) => role.id === ui.record.selectedRoleId)) {
      ui.record.selectedRoleId = preferredRoleId();
      ui.record.promptKey = null;
      ui.record.tabsKey = null;
      ui.record.controlsKey = null;
    }
  }

  function roleTabStatus(role) {
    const take = myTake(role.id);
    if (take) {
      if (['requesting', 'countdown', 'recording', 'stopping'].includes(take.phase)) return 'запись…';
      if (take.phase === 'uploading') return 'отправляем…';
      if (take.phase === 'upload_error' || take.phase === 'capture_error') return 'нужна попытка';
      if (take.phase === 'preview') return 'не отправлено';
    }
    if (role.recorded) return 'готово';
    return 'не записано';
  }

  function ensureRoleTabs() {
    const host = document.getElementById('roleTabs');
    if (!host) return;
    const roles = sortedMyRoles();
    const locked = captureBusy();
    const key = JSON.stringify({
      roles: roles.map((role) => [role.id, role.role, role.index, role.recorded, roleTabStatus(role)]),
      selected: ui.record.selectedRoleId,
      locked,
    });
    if (key === ui.record.tabsKey) return;
    ui.record.tabsKey = key;
    if (!roles.length) {
      host.innerHTML = '<div class="role-tabs-empty">Твоя роль — болеть за команду</div>';
      return;
    }
    if (roles.length === 1) {
      const role = roles[0];
      const status = roleTabStatus(role);
      const statusClass = role.recorded && !myTake(role.id) ? 'is-done' : myTake(role.id) ? 'is-wip' : '';
      host.innerHTML = `<div class="role-single" style="--role-accent:${roleAccent(role.index)}"><span class="role-single-label"><i aria-hidden="true"></i>Роль ${role.index + 1} · ${esc(role.role)}</span><span class="role-tab-status ${statusClass}">${esc(status)}</span></div>`;
      return;
    }
    host.innerHTML = `<div class="role-tabs" role="tablist" aria-label="Твои роли">${roles.map((role) => {
      const active = role.id === ui.record.selectedRoleId;
      const status = roleTabStatus(role);
      const statusClass = role.recorded && !myTake(role.id) ? 'is-done' : myTake(role.id) ? 'is-wip' : '';
      return `<button type="button" class="role-tab ${active ? 'is-active' : ''}" role="tab" aria-selected="${active}" data-action="select-role" data-role-id="${esc(role.id)}" ${locked ? 'disabled' : ''} style="--role-accent:${roleAccent(role.index)}">
        <span class="role-tab-top"><i aria-hidden="true"></i>Роль ${role.index + 1}</span>
        <strong>${esc(role.role)}</strong>
        <span class="role-tab-status ${statusClass}">${esc(status)}</span>
      </button>`;
    }).join('')}</div>`;
  }

  function ensurePrompt() {
    const host = document.getElementById('rolePrompt');
    if (!host) return;
    const role = selectedRole();
    const s = ui.state;
    if (!role) {
      if (ui.record.promptKey !== 'no-role') {
        ui.record.promptKey = 'no-role';
        host.innerHTML = `
          <div class="no-role-card">
            <span class="no-role-icon" aria-hidden="true">✦</span>
            <h2>Тебе не досталось роли</h2>
            <p>В этом раунде тебя не назначили на роль — это не беда. Смотри, как записывают другие, подбадривай и готовься голосовать за лучший голос. Когда все запишут, микс появится у всех автоматически.</p>
          </div>`;
      }
      return;
    }
    const cues = recordLines(role);
    const reel = hasReel(role);
    const key = `${role.id}|${s.improv ? 1 : 0}|${role.index}|${reel ? role.reel.version : 'classic'}|${cues.map((line) => `${line.start_s}-${line.end_s}:${line.text || ''}`).join('|')}`;
    if (ui.record.promptKey === key) return;
    ui.record.promptKey = key;
    const timecode = `${formatTimecode(cues[0].start_s)} — ${formatTimecode(cues[cues.length - 1].end_s)}`;
    let body;
    if (s.improv) {
      const cueItems = cues.map((line, index) => `<li><b>${formatTimecode(line.start_s)}–${formatTimecode(line.end_s)}</b>${cues.length > 1 ? ` · реплика ${index + 1}` : ''}</li>`).join('');
      body = `
        <div class="improv-box">
          <span class="improv-badge">Без текста</span>
          <strong>Импровизация!</strong>
          <p>${cues.length > 1 ? 'Придумай реплики сам.' : 'Придумай реплику сам.'} Говори только в свои окна:</p>
          <ul class="improv-cues">${cueItems}</ul>
        </div>`;
    } else if (cues.some((line) => !line.text)) {
      body = '<p class="prompt-hint">Текст реплики сейчас недоступен. Обнови страницу или попроси хоста проверить клип.</p>';
    } else {
      const cueHtml = cues.map((line, index) => {
        const words = String(line.text).split(/\s+/).filter(Boolean);
        const label = cues.length > 1
          ? `<span class="cue-label">Реплика ${index + 1} · ${formatTimecode(line.start_s)}–${formatTimecode(line.end_s)}</span>`
          : '';
        return `<div class="role-cue" data-cue-index="${index}">${label}<span class="cue-words">${words.map((word) => `<span class="word">${esc(word)}</span>`).join(' ')}</span></div>`;
      }).join('');
      const fullText = cues.map((line) => line.text).join(' ');
      const scriptHint = reel
        ? (cues.length > 1
          ? 'Это твоя персональная нарезка: только твои реплики и их куски видео. Записывай сразу — ждать чужие сцены не нужно.'
          : 'Это твоя персональная нарезка: только твоя реплика и её кусок видео. Записывай сразу — ждать чужие сцены не нужно.')
        : (cues.length > 1
          ? 'У тебя несколько реплик. Слова подсвечиваются по таймкоду, а между репликами просто слушай сцену.'
          : 'Слова подсвечиваются по таймкоду. Говори в микрофон, когда начнётся твоя роль.');
      body = `
        <div class="role-words" id="roleWords" aria-label="${esc(fullText)}">${cueHtml}</div>
        <p class="prompt-hint">${scriptHint}</p>`;
    }
    const caption = s.improv ? 'Твоя роль' : (reel ? 'Твоя нарезка' : (cues.length > 1 ? 'Твои реплики' : 'Твоя реплика'));
    host.innerHTML = `
      <div class="prompt-head">
        <div>
          <p class="eyebrow">${caption} · роль ${role.index + 1}</p>
          <h2 class="prompt-role">${esc(role.role)}</h2>
        </div>
        <span class="timecode-pill">${timecode}</span>
      </div>
      ${body}`;
  }

  function recordControlsTemplate() {
    const s = ui.state;
    const role = selectedRole();
    const take = currentTake();
    const reel = hasReel(role);
    if (!role) {
      return '<p class="hint hint--center">Записывать нечего, но твой голос на выборах лучшего важен. Когда все будут готовы, экран сам сменится на общий просмотр.</p>';
    }
    if (!take && role.recorded) {
      const recordedEffect = voiceEffectMeta(role.effect);
      return `
        <div class="take-success">
          <span class="take-success-icon" aria-hidden="true">✓</span>
          <div><strong>Реплика отправлена</strong><p>${recordedEffect.id !== 'none' ? `Голос сохранён с эффектом «${esc(recordedEffect.label)}». ` : ''}Голос уже у сервера. Если хочешь — запиши другой дубль, пока раунд не ушёл в сборку.</p></div>
        </div>
        <button type="button" class="btn btn-secondary btn-block" data-action="record-retake" data-role-id="${esc(role.id)}">↻ Записать другой дубль</button>`;
    }
    if (!take) {
      return `
        <button type="button" class="record-button" data-action="record-start" data-role-id="${esc(role.id)}"><span class="record-dot" aria-hidden="true">●</span><span>Записать</span></button>
        <p class="record-tip">${reel ? 'Отсчёт 3–2–1 со звуком, затем твоя нарезка и запись. В ней только твои реплики.' : 'Отсчёт 3–2–1 со звуком, затем клип и запись. Не сворачивай приложение до конца реплики.'}</p>`;
    }
    if (take.phase === 'requesting') {
      return `
        <button type="button" class="record-button is-counting" disabled><span class="record-dot" aria-hidden="true">●</span><span>Включаем микрофон…</span></button>
        <p class="record-tip">Разреши доступ к микрофону во всплывающем окне браузера.</p>
        <button type="button" class="btn btn-ghost btn-sm btn-block" data-action="record-cancel">Отменить</button>`;
    }
    if (take.phase === 'countdown') {
      return `
        <button type="button" class="record-button is-counting" disabled><span class="record-dot" aria-hidden="true">●</span><span>Приготовься…</span></button>
        <p class="record-tip">Смотри на экран и слушай сигналы. Запись начнётся после «Поехали!».</p>
        <button type="button" class="btn btn-ghost btn-sm btn-block" data-action="record-cancel">Отменить</button>`;
    }
    if (take.phase === 'recording') {
      const paused = Boolean(take.paused);
      return `
        <div class="record-live-actions">
          <button type="button" class="record-button is-recording record-stop-button" data-action="record-stop" data-role-id="${esc(role.id)}"><span class="record-stop-square" aria-hidden="true">■</span><span>Стоп</span></button>
          <button type="button" class="btn ${paused ? 'btn-primary' : 'btn-secondary'} record-pause-btn ${paused ? 'is-paused' : ''}" data-action="record-pause" data-role-id="${esc(role.id)}"><span aria-hidden="true">${paused ? '▶' : '⏸'}</span><span>${paused ? 'Продолжить' : 'Пауза'}</span></button>
        </div>
        <p class="record-tip">${paused ? 'Пауза. Видео и голос остановлены — можно прочитать или перевести текст. Нажми «Продолжить» или «Стоп».' : `${reel ? 'Говори! Запись остановится сама в конце твоей нарезки.' : 'Говори! Запись остановится сама в конце роли.'} Нажми «Пауза», чтобы прочитать текст, или «Стоп», чтобы остановиться и переписать.`}</p>`;
    }
    if (take.phase === 'stopping') {
      return `
        <button type="button" class="record-button is-recording" disabled><span class="record-dot" aria-hidden="true">●</span><span>Обрабатываем…</span></button>
        <p class="record-tip">Секунду, собираем дубль.</p>`;
    }
    if (take.phase === 'preview' || take.phase === 'upload_error') {
      const error = take.phase === 'upload_error' && take.error ? `<div class="alert alert--error" role="alert">${esc(take.error)}</div>` : '';
      const previewEffect = voiceEffectMeta(take.effect);
      return `
        ${error}
        <div class="preview-player">
          <button type="button" class="preview-toggle" data-action="preview-toggle" aria-label="Прослушать дубль" aria-pressed="false"><span class="preview-icon" aria-hidden="true">▶</span></button>
          <div class="preview-main">
            <span class="preview-label">Твой дубль</span>
            <div class="bar preview-bar" aria-hidden="true"><i class="preview-fill"></i></div>
          </div>
          <span class="preview-time">0:00 / ${formatDuration(recordDuration(role))}</span>
          <audio id="previewAudio" class="take-audio-src" preload="metadata" src="${esc(take.url || '')}"></audio>
        </div>
        <p class="record-tip">${previewEffect.id !== 'none' ? `Эффект «${esc(previewEffect.label)}» применится в миксе. ` : ''}Прослушай дубль: «Переписать» или «Отправить».</p>
        <div class="take-actions">
          <button type="button" class="btn btn-secondary" data-action="record-again" data-role-id="${esc(role.id)}">↻ Переписать</button>
          <button type="button" class="btn btn-primary" data-action="record-submit" data-role-id="${esc(role.id)}">${take.phase === 'upload_error' ? 'Отправить ещё раз' : 'Отправить'}</button>
        </div>`;
    }
    if (take.phase === 'uploading') {
      return `
        <div class="uploading-state"><span class="spinner" aria-hidden="true"></span><div><strong>Отправляем реплику…</strong><p>Не закрывай страницу. Если связь оборвётся, запись останется в памяти — её можно будет отправить ещё раз.</p></div></div>`;
    }
    if (take.phase === 'capture_error') {
      return `
        <div class="alert alert--error" role="alert">${esc(take.error || 'Не удалось записать звук. Попробуй ещё раз.')}</div>
        <button type="button" class="record-button" data-action="record-start" data-role-id="${esc(role.id)}"><span class="record-dot" aria-hidden="true">●</span><span>Попробовать снова</span></button>
        <p class="record-tip">Проверь разрешение на микрофон в настройках браузера. Запись не начнётся, пока браузер не даст доступ к звуку.</p>`;
    }
    return '';
  }

  function ensureVoiceEffectBar() {
    const host = document.getElementById('voiceEffectBar');
    if (!host) return;
    const take = currentTake();
    const effect = voiceEffectMeta(ui.record.effect);
    const key = `${effect.id}|${take ? 'locked' : 'free'}`;
    if (host.dataset.key === key) return;
    host.dataset.key = key;
    host.innerHTML = `<button type="button" class="voice-effect-btn" data-action="open-voice-effects" aria-haspopup="dialog" ${take ? 'disabled' : ''} aria-label="Эффект голоса для следующей записи: ${esc(effect.label)}">
      <span class="voice-effect-spark" aria-hidden="true">✨</span>
      <span>Эффект голоса</span>
      <strong>${esc(effect.label)}</strong>
      <span class="voice-effect-chevron" aria-hidden="true">⌄</span>
    </button>`;
    host.querySelector('.voice-effect-btn')?.classList.toggle('is-active', effect.id !== 'none');
  }

  function openVoiceEffectsModal() {
    const blocked = captureBusy() || (isCueMode() ? Boolean(ui.record.cueTake) : Boolean(currentTake()));
    if (blocked) {
      toast('Сначала заверши или отмени текущую запись, затем выбирай эффект голоса.', 'info', 3600);
      return;
    }
    const active = voiceEffectMeta(ui.record.effect).id;
    openModal(`
      <div class="voice-effects-modal">
        <p class="eyebrow">Голос</p>
        <h2>Эффект голоса</h2>
        <p class="modal-lead">Выбери эффект для следующей записи. Он применится к твоему голосу в итоговом миксе.</p>
        <div class="voice-effects-list" role="radiogroup" aria-label="Эффект голоса">
          ${VOICE_EFFECTS.map((item) => `<button type="button" class="voice-effect-option ${item.id === active ? 'is-active' : ''}" role="radio" aria-checked="${item.id === active}" data-action="voice-effect-select" data-effect="${esc(item.id)}">
            <span class="voice-effect-icon" aria-hidden="true">${esc(item.icon)}</span>
            <span class="voice-effect-copy"><strong>${esc(item.label)}</strong><small>${esc(item.description)}</small></span>
            <span class="voice-effect-check" aria-hidden="true">${item.id === active ? '✓' : ''}</span>
          </button>`).join('')}
        </div>
        <p class="voice-effects-note">Эффект слышен в итоговом миксе. Пока идёт запись или дубль ждёт отправки, менять его нельзя.</p>
        <button type="button" class="btn btn-primary btn-block" data-action="close-modal">Готово</button>
      </div>`, 'Эффект голоса');
  }

  function actionSelectVoiceEffect(element) {
    const effectId = element.dataset.effect || '';
    if (!VOICE_EFFECTS.some((item) => item.id === effectId)) return;
    if (captureBusy()) return;
    if ((isCueMode() ? ui.record.cueTake : currentTake())) return;
    ui.record.effect = effectId;
    saveVoiceEffect(effectId);
    closeModal();
    if (isCueMode()) patchCueStudio();
    else patchRecordingView();
    toast(`Эффект голоса: ${voiceEffectMeta(effectId).label}`, 'success', 2400);
  }

  function ensureRecordControls() {
    const host = document.getElementById('recordControls');
    if (!host) return;
    const s = ui.state;
    const role = selectedRole();
    const take = currentTake();
    const key = JSON.stringify({
      roleId: role ? role.id : null,
      recorded: role ? role.recorded : null,
      phase: take ? take.phase : null,
      error: take ? take.error : null,
      url: take ? take.url : null,
      reel: role && role.reel ? role.reel.version : null,
      duration: recordDuration(role),
      rolesTotal: s.roles_total,
    });
    if (key === ui.record.controlsKey) return;
    ui.record.controlsKey = key;
    host.innerHTML = recordControlsTemplate();
    bindPreviewPlayer(selectedRole());
  }

  function bindPreviewPlayer(role) {
    const audio = document.getElementById('previewAudio');
    if (!audio) return;
    const button = document.querySelector('[data-action="preview-toggle"]');
    const icon = button ? button.querySelector('.preview-icon') : null;
    const fill = document.querySelector('.preview-fill');
    const timeLabel = document.querySelector('.preview-time');
    if (!button || !icon || !fill || !timeLabel) return;
    let total = Math.max(0.2, Number(recordDuration(role)) || 1);
    const refresh = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0.05) total = audio.duration;
      const current = Math.max(0, Math.min(audio.currentTime || 0, total));
      const playing = !audio.paused && !audio.ended;
      icon.textContent = playing ? '❚❚' : '▶';
      button.setAttribute('aria-pressed', String(playing));
      button.setAttribute('aria-label', playing ? 'Пауза' : 'Прослушать дубль');
      fill.style.width = `${(current / total) * 100}%`;
      timeLabel.textContent = `${formatDuration(current)} / ${formatDuration(total)}`;
    };
    audio.addEventListener('loadedmetadata', refresh);
    audio.addEventListener('timeupdate', refresh);
    audio.addEventListener('play', refresh);
    audio.addEventListener('pause', refresh);
    audio.addEventListener('ended', () => { try { audio.currentTime = 0; } catch (_) { /* игнорируем */ } refresh(); });
    audio.addEventListener('error', () => { icon.textContent = '▶'; fill.style.width = '0%'; timeLabel.textContent = 'ошибка'; });
    refresh();
  }

  function actionPreviewToggle() {
    const audio = document.getElementById('previewAudio');
    if (!audio) return;
    if (audio.paused) {
      let playResult = null;
      try { playResult = audio.play(); } catch (_) { playResult = null; }
      if (playResult && typeof playResult.catch === 'function') {
        playResult.catch(() => toast('Не удалось проиграть дубль. Попробуй ещё раз или перепиши реплику.', 'error', 3600));
      }
    } else {
      audio.pause();
    }
  }

  function updateRecordProgress() {
    const host = document.getElementById('recordProgress');
    if (!host) return;
    const s = ui.state;
    const total = Math.max(0, s.roles_total || 0);
    const recorded = Math.min(total, Math.max(0, s.roles_recorded || 0));
    const percent = total ? Math.round((recorded / total) * 100) : 0;
    host.innerHTML = `
      <div class="record-progress-top"><span>Записано ${recorded} из ${total} ${plural(total, ['реплики', 'реплик', 'реплик'])}</span><strong>${percent}%</strong></div>
      <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${recorded}" aria-label="Прогресс записи реплик"><i style="width:${percent}%"></i></div>`;
  }

  function ensureRecordRoster() {
    const host = document.getElementById('recordRoster');
    if (!host) return;
    const s = ui.state;
    const key = JSON.stringify({
      recorded: s.roles_recorded,
      players: s.players.map((player) => [player.id, player.name, player.role_ids.length, player.recorded_count, player.has_recorded, player.is_me]),
      roles: s.roles.map((role) => [role.player_id, role.role, role.recorded, role.index]),
    });
    if (key === ui.record.rosterKey) return;
    ui.record.rosterKey = key;
    host.innerHTML = `
      <div class="section-head">
        <div><p class="eyebrow">Команда</p><h2>Кто уже записал</h2></div>
        <span class="pill">${s.roles_recorded} из ${s.roles_total}</span>
      </div>
      <ul class="roster-grid">
        ${s.players.map((player) => {
          const roles = s.roles.filter((role) => role.player_id === player.id);
          const roleText = roles.length
            ? roles.map((role) => `${esc(role.role)}${role.recorded ? ' ✓' : ''}`).join(' · ')
            : 'без роли';
          return `<li class="roster-person ${player.is_me ? 'is-me' : ''}">
            <span class="avatar" style="--av:${avatarColor(player.id)}" aria-hidden="true">${esc(initials(player.name))}</span>
            <div class="roster-info"><strong>${esc(player.name)}${player.is_host ? ' <span class="crown" title="Хост">★</span>' : ''}${player.is_me ? ' · ты' : ''}</strong><small>${roleText}</small></div>
            ${statusPill(player)}
          </li>`;
        }).join('')}
      </ul>`;
  }

  function ensureMixFailure() {
    const host = document.getElementById('mixFailure');
    if (!host) return;
    const s = ui.state;
    const failed = s.mix && s.mix.status === 'failed';
    if (!failed) {
      host.hidden = true;
      ui.record.failureKey = null;
      host.innerHTML = '';
      return;
    }
    const key = `${s.mix.error || ''}|${isHost()}|${s.current_round}`;
    if (key === ui.record.failureKey) { host.hidden = false; return; }
    ui.record.failureKey = key;
    host.hidden = false;
    host.innerHTML = `
      <div class="mix-failure-card">
        <div>
          <p class="eyebrow">Микс не собрался</p>
          <h3>${esc(s.mix.error || 'Не удалось собрать микс.')}</h3>
          <p>Записи сохранены. ${isHost() ? 'Нажми «Повторить сборку» — сервер попробует склеить микс заново.' : 'Хост может пересобрать микс, а ты пока можешь записать другой дубль своей роли.'}</p>
        </div>
        ${isHost() ? '<button type="button" class="btn btn-primary" data-action="retry-mix">Повторить сборку</button>' : ''}
      </div>`;
  }

  function updateCueIdle(role, take) {
    const cue = document.getElementById('recordCue');
    const fill = document.getElementById('roleWindowFill');
    if (!cue || !fill) return;
    if (!role) {
      cue.textContent = 'У тебя нет роли — смотри, как записывают другие, и готовься голосовать.';
      fill.style.width = '0%';
      return;
    }
    if (take && (take.phase === 'recording' || take.phase === 'stopping')) return;
    if (take && take.phase === 'countdown') {
      cue.textContent = 'Слушай отсчёт: 3… 2… 1…';
      fill.style.width = '0%';
    } else if (take && ['preview', 'uploading', 'upload_error'].includes(take.phase)) {
      cue.textContent = take.phase === 'uploading' ? 'Отправляем реплику на сервер…' : 'Дубль записан. Прослушай его и реши: отправить или переписать?';
      fill.style.width = '100%';
    } else if (take && (take.phase === 'capture_error' || take.phase === 'requesting')) {
      cue.textContent = take.phase === 'requesting' ? 'Включаем микрофон и готовим запись…' : 'Запись не удалась — проверь подсказку и попробуй ещё раз.';
      fill.style.width = '0%';
    } else if (role.recorded) {
      cue.textContent = 'Реплика уже отправлена. Можно записать другой дубль, пока идёт раунд.';
      fill.style.width = '100%';
    } else if (hasReel(role)) {
      const lines = recordLines(role);
      cue.textContent = lines.length > 1
        ? `Твоя нарезка готова: ${formatDuration(recordDuration(role))}, реплик — ${lines.length}. Жми «Записать»!`
        : `Твоя нарезка готова: ${formatDuration(recordDuration(role))}, только твоя реплика. Жми «Записать»!`;
      fill.style.width = '0%';
    } else {
      const lines = roleLines(role);
      cue.textContent = lines.length > 1
        ? `Твои реплики начнутся на ${formatTimecode(lines[0].start_s)}. Жми «Записать»!`
        : `Твоя роль начнётся на ${formatTimecode(lines[0].start_s)}. Жми «Записать»!`;
      fill.style.width = '0%';
    }
  }

  function updateRecordCueForRole(role, time) {
    const cue = document.getElementById('recordCue');
    const fill = document.getElementById('roleWindowFill');
    if (!cue || !fill) return;
    const lines = recordLines(role);
    const reel = hasReel(role);
    const activeLine = lines.find((line) => time >= line.start_s && time < line.end_s) || null;
    const nextLine = lines.find((line) => time < line.start_s) || null;
    let text;
    if (time < lines[0].start_s) text = `Приготовься… старт через ${Math.max(0, lines[0].start_s - time).toFixed(1)} с`;
    else if (activeLine) text = `Говори! Осталось ${Math.max(0, activeLine.end_s - time).toFixed(1)} с`;
    else if (nextLine) text = reel
      ? `Приготовься… следующая реплика через ${Math.max(0, nextLine.start_s - time).toFixed(1)} с`
      : `Слушай сцену… следующая реплика через ${Math.max(0, nextLine.start_s - time).toFixed(1)} с`;
    else text = 'Реплика завершена';
    if (cue.textContent !== text) cue.textContent = text;
    const progress = Math.min(1, Math.max(0, time / Math.max(0.05, recordDuration(role))));
    fill.style.width = `${progress * 100}%`;
  }

  function patchRecordingView() {
    if (ui.record.broken || !ui.state || ui.state.state !== 'recording') return;
    if (isCueMode()) {
      patchCueStudio();
      return;
    }
    ensureSelectedRole();
    const role = selectedRole();
    const take = currentTake();
    syncRecordVideoSource(role);
    const screen = appEl.querySelector('.recording-screen');
    if (screen && role) screen.style.setProperty('--role-accent', roleAccent(role.index));
    updateRecordProgress();
    ensureRoleTabs();
    ensureVoiceEffectBar();
    ensurePrompt();
    ensureRecordControls();
    ensureRecordRoster();
    ensureMixFailure();
    syncVideoOverlays();
    paintCurrentRoleCues();
    updateCueIdle(role, take);
  }

  function actionSelectRole(element) {
    if (captureBusy()) return;
    const roleId = element.dataset.roleId;
    if (!roleId || roleId === ui.record.selectedRoleId) return;
    const role = roleById(roleId);
    if (!role || role.player_id !== ui.session.playerId) return;
    ui.record.selectedRoleId = roleId;
    ui.record.promptKey = null;
    ui.record.tabsKey = null;
    ui.record.controlsKey = null;
    resetRecordVideo();
    patchRecordingView();
  }

  async function startTake(roleId) {
    if (!ui.state || ui.state.state !== 'recording') {
      toast('Запись уже недоступна: раунд перешёл на следующий этап.', 'info', 3200);
      return;
    }
    if (captureBusy()) return;
    const role = roleById(roleId);
    if (!role || role.player_id !== ui.session.playerId) return;
    const existing = myTake(roleId);
    if (existing) {
      if (existing.phase === 'uploading') return;
      cleanupTakeResources(existing);
      ui.record.takes.delete(roleId);
    }
    ensureAudioContext();
    ui.record.selectedRoleId = roleId;
    ui.record.promptKey = null;
    ui.record.tabsKey = null;
    ui.record.controlsKey = null;
    const take = {
      token: Symbol('take'),
      roleId,
      effect: ui.record.effect || 'none',
      phase: 'requesting',
      error: null,
      chunks: [],
      blob: null,
      url: null,
      mime: '',
      recorder: null,
      stream: null,
      countdown: 3,
      cancelled: false,
      fallbackTimer: 0,
      goTimer: 0,
      rafId: 0,
      wakeLock: null,
      startedPerf: 0,
      videoFailed: false,
      paused: false,
      pausedAt: 0,
      pausedMs: 0,
      playingStarted: false,
      started: false,
    };
    ui.record.takes.set(roleId, take);
    resetRecordVideo();
    patchRecordingView();
    if (!window.isSecureContext) {
      setCaptureError(take, 'Микрофон доступен только на HTTPS или localhost. Открой игру по защищённому адресу — инструкция в README.');
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof window.MediaRecorder === 'undefined') {
      setCaptureError(take, 'Этот браузер не умеет записывать звук. Открой игру в свежем Chrome, Edge, Firefox или Safari.');
      return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
    } catch (error) {
      if (ui.record.takes.get(roleId) !== take) return;
      setCaptureError(take, micErrorMessage(error));
      return;
    }
    if (take.cancelled || ui.record.takes.get(roleId) !== take || ui.view !== 'recording') {
      stopStream(stream);
      return;
    }
    take.stream = stream;
    const preferredMime = pickRecorderMime();
    let recorder = null;
    try {
      recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime, audioBitsPerSecond: 96000 })
        : new MediaRecorder(stream, { audioBitsPerSecond: 96000 });
    } catch (firstError) {
      try { recorder = new MediaRecorder(stream); } catch (secondError) {
        stopStream(stream);
        setCaptureError(take, 'Не удалось запустить запись звука в этом браузере. Попробуй другой браузер.');
        return;
      }
    }
    take.recorder = recorder;
    take.mime = recorder.mimeType || preferredMime || 'audio/webm';
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) take.chunks.push(event.data);
    };
    recorder.onstop = () => finalizeTake(take);
    recorder.onerror = () => {
      if (take.phase === 'recording' || take.phase === 'stopping') {
        stopStream(take.stream);
        take.stream = null;
        take.recorder = null;
        take.phase = 'capture_error';
        take.error = 'Запись прервалась из-за ошибки микрофона. Попробуй записать ещё раз.';
        take.cancelled = true;
        releaseWakeLock(take);
        window.clearTimeout(take.fallbackTimer);
        window.clearTimeout(take.goTimer);
        if (take.rafId) window.cancelAnimationFrame(take.rafId);
        ui.record.controlsKey = null;
        ui.record.tabsKey = null;
        if (ui.view === 'recording') { resetRecordVideo(); patchRecordingView(); }
      }
    };
    await runCountdown(take);
  }

  async function runCountdown(take) {
    take.phase = 'countdown';
    take.countdown = 3;
    ui.record.controlsKey = null;
    ui.record.tabsKey = null;
    patchRecordingView();
    for (const number of [3, 2, 1]) {
      if (take.cancelled || ui.record.takes.get(take.roleId) !== take || ui.view !== 'recording') return;
      take.countdown = number;
      syncVideoOverlays();
      playBeep(number === 1 ? 760 : 660, 0.12, 0.16);
      await wait(COUNTDOWN_STEP_MS);
    }
    if (take.cancelled || ui.record.takes.get(take.roleId) !== take || ui.view !== 'recording') return;
    beginCapture(take);
  }

  function beginCapture(take) {
    const role = roleById(take.roleId);
    const video = document.getElementById('recordVideo');
    if (!role || !video || !ui.state || ui.state.state !== 'recording' || take.cancelled) {
      cancelTake(take, { notify: false });
      return;
    }
    take.phase = 'recording';
    take.startedPerf = performance.now();
    take.started = true;
    take.videoFailed = false;
    take.paused = false;
    take.pausedAt = 0;
    take.pausedMs = 0;
    take.playingStarted = false;
    video.muted = true;
    try { video.currentTime = 0; } catch (_) { /* игнорируем */ }
    try {
      take.recorder.start(200);
    } catch (error) {
      take.phase = 'capture_error';
      take.error = 'Не удалось запустить запись звука. Попробуй ещё раз.';
      stopStream(take.stream);
      take.stream = null;
      take.recorder = null;
      ui.record.controlsKey = null;
      ui.record.tabsKey = null;
      resetRecordVideo();
      patchRecordingView();
      return;
    }
    let playResult = null;
    try { playResult = video.play(); } catch (_) { take.videoFailed = true; }
    if (playResult && typeof playResult.catch === 'function') {
      playResult.catch(() => { take.videoFailed = true; });
    }
    playBeep(988, 0.16, 0.2);
    requestWakeLock(take);
    ui.record.controlsKey = null;
    ui.record.tabsKey = null;
    patchRecordingView();
    take.goTimer = window.setTimeout(() => {
      take.playingStarted = true;
      if (take.phase === 'recording') syncVideoOverlays();
    }, 600);
    take.fallbackTimer = window.setTimeout(() => stopTake(take), (recordDuration(role) + 0.35) * 1000);
    runRecordTick(take);
  }

  function runRecordTick(take) {
    if (!take || take.cancelled || take.phase !== 'recording') return;
    if (take.paused) return;
    if (ui.record.takes.get(take.roleId) !== take) return;
    const role = roleById(take.roleId);
    if (!role) { stopTake(take); return; }
    const time = recordElapsed(take);
    if (ui.record.selectedRoleId === take.roleId) {
      updateRecordCueForRole(role, time);
      if (document.querySelector('#roleWords .role-cue')) paintRoleCues(role, time, false, false);
    }
    if (time >= recordDuration(role)) {
      stopTake(take);
      return;
    }
    take.rafId = window.requestAnimationFrame(() => runRecordTick(take));
  }

  function stopTake(take) {
    if (!take || take.cancelled || take.phase !== 'recording') return;
    take.paused = false;
    take.phase = 'stopping';
    releaseWakeLock(take);
    window.clearTimeout(take.fallbackTimer);
    window.clearTimeout(take.goTimer);
    if (take.rafId) window.cancelAnimationFrame(take.rafId);
    take.rafId = 0;
    const video = document.getElementById('recordVideo');
    if (video) { try { video.pause(); } catch (_) { /* игнорируем */ } }
    const role = roleById(take.roleId);
    if (role) updateRecordCueForRole(role, recordDuration(role));
    window.clearTimeout(take.goTimer);
    take.playingStarted = true;
    ui.record.controlsKey = null;
    ui.record.tabsKey = null;
    if (ui.view === 'recording') patchRecordingView();
    const recorder = take.recorder;
    if (recorder && recorder.state !== 'inactive') {
      if (recorder.state === 'paused' && typeof recorder.resume === 'function') {
        try { recorder.resume(); } catch (_) { /* попробуем остановить как есть */ }
      }
      try { recorder.stop(); } catch (_) { finalizeTake(take); }
    } else {
      finalizeTake(take);
    }
  }

  function finalizeTake(take) {
    if (!take || take.cancelled || ui.record.takes.get(take.roleId) !== take) return;
    releaseWakeLock(take);
    window.clearTimeout(take.fallbackTimer);
    window.clearTimeout(take.goTimer);
    if (take.rafId) window.cancelAnimationFrame(take.rafId);
    take.rafId = 0;
    stopStream(take.stream);
    take.stream = null;
    take.recorder = null;
    let blob;
    try {
      blob = new Blob(take.chunks, { type: baseMime(take.mime) });
    } catch (_) {
      take.phase = 'capture_error';
      take.error = 'Не удалось сохранить запись. Попробуй записать ещё раз.';
      ui.record.controlsKey = null;
      if (ui.view === 'recording') patchRecordingView();
      return;
    }
    take.chunks = [];
    if (!blob || blob.size < 400) {
      take.phase = 'capture_error';
      take.error = 'Запись получилась пустой. Проверь микрофон и попробуй ещё раз.';
      ui.record.controlsKey = null;
      ui.record.tabsKey = null;
      if (ui.view === 'recording') patchRecordingView();
      return;
    }
    if (take.url) { try { URL.revokeObjectURL(take.url); } catch (_) { /* игнорируем */ } }
    take.blob = blob;
    take.url = URL.createObjectURL(blob);
    take.phase = 'preview';
    take.error = null;
    ui.record.controlsKey = null;
    ui.record.tabsKey = null;
    if (ui.view === 'recording') patchRecordingView();
  }

  function cancelTake(take, { notify = true } = {}) {
    if (!take) return;
    cleanupTakeResources(take);
    if (ui.record.takes.get(take.roleId) === take) ui.record.takes.delete(take.roleId);
    ui.record.controlsKey = null;
    ui.record.tabsKey = null;
    if (ui.view === 'recording' && ui.state && ui.state.state === 'recording') {
      resetRecordVideo();
      patchRecordingView();
    }
    if (notify) toast('Запись отменена. Можно начать заново.', 'info', 2600);
  }

  function actionRecordCancel() {
    const take = currentTake();
    if (take && ['requesting', 'countdown', 'recording', 'stopping'].includes(take.phase)) cancelTake(take);
  }

  function actionRecordStop() {
    const take = currentTake();
    if (take && take.phase === 'recording') stopTake(take);
  }

  function pauseClassicTake(take) {
    if (!take || take.phase !== 'recording' || take.paused) return;
    const recorder = take.recorder;
    if (!takeSupportsPause(take) || !recorder || recorder.state !== 'recording') {
      toast('Пауза записи не поддерживается этим браузером. Попробуй Chrome, Edge или Firefox.', 'error', 4200);
      return;
    }
    try {
      recorder.pause();
    } catch (_) {
      toast('Не удалось поставить запись на паузу. Попробуй ещё раз.', 'error', 3200);
      return;
    }
    take.paused = true;
    take.pausedAt = performance.now();
    releaseWakeLock(take);
    window.clearTimeout(take.fallbackTimer);
    window.clearTimeout(take.goTimer);
    take.fallbackTimer = 0;
    take.goTimer = 0;
    if (take.rafId) window.cancelAnimationFrame(take.rafId);
    take.rafId = 0;
    const video = document.getElementById('recordVideo');
    if (video) { try { video.pause(); } catch (_) { /* игнорируем */ } }
    ui.record.controlsKey = null;
    ui.record.tabsKey = null;
    if (ui.view === 'recording') patchRecordingView();
    toast('Пауза. Можно прочитать или перевести текст, затем нажми «Продолжить».', 'info', 2600);
  }

  function resumeClassicTake(take) {
    if (!take || take.phase !== 'recording' || !take.paused) return;
    const recorder = take.recorder;
    if (recorder && typeof recorder.resume === 'function') {
      try {
        recorder.resume();
      } catch (_) {
        toast('Не удалось продолжить запись. Попробуй ещё раз.', 'error', 3200);
        return;
      }
    }
    take.paused = false;
    take.pausedMs = (take.pausedMs || 0) + (performance.now() - (take.pausedAt || performance.now()));
    take.pausedAt = 0;
    const role = roleById(take.roleId);
    const video = document.getElementById('recordVideo');
    if (video) {
      try {
        const attempt = video.play();
        if (attempt && typeof attempt.catch === 'function') attempt.catch(() => { take.videoFailed = true; });
      } catch (_) { take.videoFailed = true; }
    }
    if (!role) return;
    const elapsed = recordElapsed(take);
    const remaining = Math.max(0.05, recordDuration(role) - elapsed);
    window.clearTimeout(take.fallbackTimer);
    take.fallbackTimer = window.setTimeout(() => stopTake(take), (remaining + 0.35) * 1000);
    requestWakeLock(take);
    take.playingStarted = true;
    ui.record.controlsKey = null;
    ui.record.tabsKey = null;
    if (ui.view === 'recording') patchRecordingView();
    runRecordTick(take);
  }

  function actionRecordPause() {
    const take = currentTake();
    if (!take || take.phase !== 'recording') return;
    if (take.paused) resumeClassicTake(take);
    else pauseClassicTake(take);
  }

  function actionRecordAgain() {
    const role = selectedRole();
    if (!role) return;
    const take = currentTake();
    if (take) {
      if (take.phase === 'uploading' || take.phase === 'recording' || take.phase === 'countdown' || take.phase === 'stopping' || take.phase === 'requesting') return;
      cleanupTakeResources(take);
      ui.record.takes.delete(role.id);
    }
    ui.record.controlsKey = null;
    ui.record.tabsKey = null;
    resetRecordVideo();
    patchRecordingView();
  }

  async function uploadTake(roleId) {
    const take = myTake(roleId);
    const role = roleById(roleId);
    if (!take || !take.blob || !role) return;
    if (take.phase !== 'preview' && take.phase !== 'upload_error') return;
    take.phase = 'uploading';
    take.error = null;
    ui.record.controlsKey = null;
    ui.record.tabsKey = null;
    patchRecordingView();
    try {
      const payload = await api.upload(roleId, take.blob, uploadFilename(take.mime), null, take.effect);
      if (ui.record.takes.get(roleId) === take) {
        cleanupTakeResources(take);
        ui.record.takes.delete(roleId);
      }
      const nextState = payload && payload.state;
      if (nextState && nextState.state === 'recording') {
        const nextRole = nextState.roles
          .filter((item) => item.player_id === ui.session.playerId && !item.recorded)
          .sort((a, b) => a.index - b.index)[0];
        if (nextRole) {
          ui.record.selectedRoleId = nextRole.id;
          ui.record.promptKey = null;
          ui.record.tabsKey = null;
          ui.record.controlsKey = null;
          resetRecordVideo();
        }
      }
      applyResponse(payload);
    } catch (error) {
      if (ui.record.takes.get(roleId) !== take || ui.view !== 'recording') {
        if (error instanceof ApiError && [401, 404, 409].includes(error.status)) refreshRoomState();
        return;
      }
      take.phase = 'upload_error';
      take.error = error.message || 'Не удалось отправить запись. Проверь соединение и попробуй ещё раз.';
      ui.record.controlsKey = null;
      ui.record.tabsKey = null;
      patchRecordingView();
      if (error instanceof ApiError && [401, 404, 409].includes(error.status)) refreshRoomState();
    }
  }

  /* ======================================================================
     Экран 4. Сборка микса
     ====================================================================== */

  function buildMixingView() {
    const s = ui.state;
    const clip = s.clip;
    appEl.innerHTML = `
      <section class="screen mixing-screen">
        ${topbarTemplate()}
        <div class="mixing-wrap card">
          <div class="mix-visual" aria-hidden="true">
            <span class="mix-disc"></span>
            <span class="mix-play">▶</span>
            <span class="mix-bars"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>
          </div>
          <p class="eyebrow">Раунд ${s.current_round}${clip ? ` · ${esc(clip.title)}` : ''}</p>
          <h1>Собираем ваш шедевр…</h1>
          <p class="card-lead">Сервер склеивает видео и дорожки: голоса встают точно в свои таймкоды. Обычно это занимает несколько секунд.</p>
          <ul class="mixing-roles">
            ${s.roles.map((role) => `<li style="--role-accent:${roleAccent(role.index)}"><i aria-hidden="true"></i><span><strong>${esc(role.role)}</strong><small>${role.player_name ? esc(role.player_name) : 'игрок'}</small></span><em>${formatTimecode(role.start_s)}</em></li>`).join('')}
          </ul>
          <p class="hint hint--center">Не закрывай страницу — как только микс будет готов, экран сменится сам.</p>
        </div>
      </section>`;
  }

  /* ======================================================================
     Экран 5. Общий просмотр, голосование и итоги
     ====================================================================== */

  function stageOverlayElement() {
    return document.getElementById('syncOverlay');
  }

  function stageHideOverlay() {
    const overlay = stageOverlayElement();
    ui.stage.overlayKey = '';
    if (!overlay) return;
    overlay.hidden = true;
    overlay.innerHTML = '';
  }

  function stageShowOverlay(html, key) {
    if (key === ui.stage.overlayKey) return;
    const overlay = stageOverlayElement();
    if (!overlay) return;
    ui.stage.overlayKey = key;
    overlay.innerHTML = html;
    overlay.hidden = false;
  }

  function stageShowCountdown(number) {
    stageShowOverlay(
      `<div class="stage-countdown"><span>Общий старт</span><strong>${esc(number)}</strong><small>Приготовься смотреть</small></div>`,
      `countdown-${number}`,
    );
  }

  function stageShowBlockedOverlay() {
    stageShowOverlay(
      '<div class="sync-blocked"><strong>Звук заблокирован браузером</strong><p>Нажми кнопку — и видео догонит общий эфир.</p><button type="button" class="btn btn-primary" data-action="resume-sync">Смотреть вместе</button></div>',
      'blocked',
    );
  }

  function stageCancelSchedule() {
    ui.stage.token += 1;
    if (ui.stage.rafId) window.cancelAnimationFrame(ui.stage.rafId);
    ui.stage.rafId = 0;
    if (ui.stage.startTimer) window.clearTimeout(ui.stage.startTimer);
    ui.stage.startTimer = 0;
    if (ui.stage.driftTimer) window.clearInterval(ui.stage.driftTimer);
    ui.stage.driftTimer = 0;
    if (ui.stage.endedTimer) window.clearTimeout(ui.stage.endedTimer);
    ui.stage.endedTimer = 0;
    ui.stage.active = false;
    ui.stage.blocked = false;
    ui.stage.startAt = null;
    const badge = document.getElementById('syncBadge');
    if (badge) badge.hidden = true;
  }

  function cleanupStageView() {
    stageCancelSchedule();
    ui.stage.token += 1;
    const video = document.getElementById('syncVideo');
    if (video) { try { video.pause(); } catch (_) { /* игнорируем */ } }
    ui.stage = createStageStore();
    ui.voteBusy = null;
  }

  function attachStageListeners(video) {
    if (!video) return;
    video.addEventListener('playing', () => {
      if (!ui.state || ui.state.state !== 'playing' || !ui.stage.active) return;
      if (ui.stage.unlocking) return;
      ui.stage.blocked = false;
      stageHideOverlay();
      const badge = document.getElementById('syncBadge');
      if (badge) badge.hidden = false;
    });
    video.addEventListener('ended', () => {
      const badge = document.getElementById('syncBadge');
      if (badge) badge.hidden = true;
      if (!ui.state || ui.state.state !== 'playing') return;
      stageHideOverlay();
      if (isHost()) {
        if (ui.stage.endedTimer) window.clearTimeout(ui.stage.endedTimer);
        ui.stage.endedTimer = window.setTimeout(() => {
          if (ui.state && ui.state.state === 'playing') patchResultSide();
        }, 1500);
      }
    });
    video.addEventListener('error', () => {
      if (ui.state && (ui.state.state === 'playing' || ui.state.state === 'playback')) {
        stageShowOverlay(
          '<div class="sync-blocked"><strong>Видео не загрузилось</strong><p>Проверь соединение и обнови состояние комнаты.</p><button type="button" class="btn btn-primary" data-action="refresh-state">Обновить</button></div>',
          'error',
        );
      }
    });
    ui.stage.listenersAttached = true;
  }

  function resultTemplate(ratio) {
    const s = ui.state;
    return `
      <section class="screen result-screen">
        ${topbarTemplate()}
        <div class="result-layout">
          <div class="result-main">
            <div class="stage-frame" id="stageFrame" style="--clip-ratio:${ratio}">
              <video id="syncVideo" src="${esc(s.mix.url)}" playsinline preload="auto"></video>
              <div class="sync-overlay" id="syncOverlay" hidden></div>
              <div class="sync-badge" id="syncBadge" hidden><i aria-hidden="true"></i> Смотрим вместе</div>
            </div>
            <div class="sync-bar" id="syncBar"></div>
          </div>
          <aside class="result-side card" id="resultSide" aria-label="Пульт раунда"></aside>
        </div>
      </section>`;
  }

  function buildResultView() {
    ui.stage = createStageStore();
    ui.voteBusy = null;
    const s = ui.state;
    const clip = s.clip;
    if (!s.mix || !s.mix.ready || !s.mix.url) {
      appEl.innerHTML = `
        <section class="screen result-screen">
          ${topbarTemplate()}
          <section class="card centered-card">
            <p class="eyebrow">Раунд ${s.current_round}</p>
            <h1>Микс пока недоступен</h1>
            <p class="card-lead">Файл микса ещё не готов или не найден. Обнови состояние комнаты — если сборка идёт, экран сменится сам.</p>
            <button type="button" class="btn btn-primary" data-action="refresh-state">Обновить состояние</button>
          </section>
        </section>`;
      return;
    }
    const ratio = clip && clip.width && clip.height ? clip.width / clip.height : 16 / 9;
    appEl.innerHTML = resultTemplate(ratio);
    attachStageListeners(document.getElementById('syncVideo'));
  }

  function stageCaptionHtml() {
    const s = ui.state;
    const clip = s.clip;
    const headlines = {
      playback: 'Премьера уже близко',
      playing: 'Смотрим вместе',
      voting: 'Кто озвучил ярче всех?',
      results: 'Итоги раунда',
    };
    const roleCount = clip ? clip.roles.length : s.roles.length;
    return `
      <div class="stage-caption">
        <div>
          <p class="eyebrow">Раунд ${s.current_round}${clip ? ` · ${esc(clip.title)}` : ''}</p>
          <h1>${esc(headlines[s.state] || 'Общий просмотр')}</h1>
        </div>
        <div class="stage-tags">
          ${clip ? `<span class="pill">${formatDuration(clip.duration_s)}</span><span class="pill">${roleCount} ${plural(roleCount, ['роль', 'роли', 'ролей'])}</span>` : ''}
          ${s.subtitles && !s.improv ? '<span class="pill pill--ok">С субтитрами</span>' : '<span class="pill">Без субтитров</span>'}
          ${s.improv ? '<span class="pill pill--yellow">Импровизация</span>' : ''}
        </div>
      </div>`;
  }

  function sidePlaybackHtml() {
    const s = ui.state;
    const me = myPlayer();
    const host = isHost();
    const notReady = s.players.filter((player) => !player.ready);
    return `
      <p class="eyebrow">Микс готов</p>
      <h2>Премьера раунда</h2>
      <p class="card-lead">Нажми «Я готов смотреть» — браузер разблокирует звук, а хост увидит, что ты на месте.</p>
      <ul class="ready-list">
        ${s.players.map((player) => `
          <li class="${player.ready ? 'is-ready' : ''}">
            <span class="avatar avatar--sm" style="--av:${avatarColor(player.id)}" aria-hidden="true">${esc(initials(player.name))}</span>
            <span class="ready-name">${esc(player.name)}${player.is_me ? ' · ты' : ''}</span>
            <span class="ready-mark">${player.ready ? '✓ Готов' : 'Ждём…'}</span>
          </li>`).join('')}
      </ul>
      <div class="side-actions">
        ${me && !me.ready
          ? '<button type="button" class="btn btn-primary btn-xl btn-block" data-action="playback-ready"><span>Я готов смотреть</span></button>'
          : `<div class="status-box status-box--ok">✓ Ты готов. ${host && !notReady.length ? 'Все на месте — можно запускать!' : 'Ждём остальных.'}</div>`}
        ${host
          ? `<button type="button" class="btn btn-cyan btn-block" data-action="playback-start" ${s.all_ready ? '' : 'disabled'}>▶ Запустить для всех</button>
             ${s.all_ready
               ? '<p class="hint hint--center">Старт через 3 секунды — одновременно у всех.</p>'
               : `<p class="hint hint--center">${notReady.length ? `Ещё не готовы: ${esc(joinNames(notReady.map((player) => player.name)))}.` : 'Отметься готовым, чтобы запустить просмотр.'}</p>
                  <button type="button" class="btn btn-ghost btn-sm btn-block" data-action="playback-start-force">Запустить, не дожидаясь всех</button>`}`
          : '<div class="status-box">Хост запустит общий просмотр, когда все будут готовы. Если он начнёт раньше — просто нажми «Смотреть вместе» на видео.</div>'}
      </div>`;
  }

  function sidePlayingHtml(video) {
    const s = ui.state;
    const clip = s.clip;
    let canFinishEarly = false;
    if (isHost() && video && ui.state.playback_start_ms) {
      const durationMs = clip ? Number(clip.duration_s) * 1000 : 0;
      canFinishEarly = video.ended || ui.clock.now() > ui.state.playback_start_ms + durationMs + 1400;
    }
    return `
      <p class="eyebrow">Общий просмотр</p>
      <h2>Смотрим вместе</h2>
      <p class="card-lead">Видео запустилось по серверному времени у всех. После окончания клипа голосование откроется автоматически.</p>
      <div class="status-box status-box--live"><span class="live-dot" aria-hidden="true"></span><span>Эфир идёт · раунд ${s.current_round}</span></div>
      <div class="side-roster">
        <span class="eyebrow">В этом раунде</span>
        ${s.roles.map((role) => `<div class="side-role" style="--role-accent:${roleAccent(role.index)}"><i aria-hidden="true"></i><span><strong>${esc(role.role)}</strong><small>${role.player_name ? esc(role.player_name) : 'игрок'}</small></span><em>${formatTimecode(role.start_s)}</em></div>`).join('')}
      </div>
      <p class="hint">Не перематывай видео во время эфира. Если звук не запустился сам — нажми кнопку на видео.</p>
      ${canFinishEarly ? '<button type="button" class="btn btn-secondary btn-block" data-action="open-voting">Открыть голосование</button>' : ''}`;
  }

  function sideVotingHtml() {
    const s = ui.state;
    const voting = s.voting;
    const targets = voting.targets || [];
    const myVote = voting.my_vote;
    const busy = ui.voteBusy;
    const percent = voting.players_count ? Math.round((voting.voted_count / voting.players_count) * 100) : 0;
    return `
      <p class="eyebrow">Голосование · раунд ${s.current_round}</p>
      <h2>Лучший голос раунда</h2>
      <p class="card-lead">Выбери, кто озвучил ярче всех. Голос можно изменить, пока не проголосовали все.</p>
      ${myVote ? '<div class="notice notice--ok">Твой голос учтён. Можно выбрать другого, пока голосование идёт.</div>' : ''}
      <div class="vote-list" role="group" aria-label="За кого голосовать">
        ${targets.map((target) => {
          const selected = myVote === target.player_id;
          return `<button type="button" class="vote-option ${selected ? 'is-selected' : ''}" data-action="vote" data-target="${esc(target.player_id)}" aria-pressed="${selected}" ${busy ? 'disabled' : ''}>
            <span class="avatar avatar--sm" style="--av:${avatarColor(target.player_id)}" aria-hidden="true">${esc(initials(target.name))}</span>
            <span class="vote-info"><strong>${esc(target.name)}${target.is_self ? ' · это ты' : ''}</strong><small>${target.role_names && target.role_names.length ? esc(target.role_names.join(' · ')) : 'без роли'}</small></span>
            <span class="vote-mark" aria-hidden="true">${selected ? '✓' : ''}</span>
          </button>`;
        }).join('')}
      </div>
      ${!targets.length ? '<p class="hint">Пока некого выбрать — подожди, пока сервер обновит комнату.</p>' : ''}
      <div class="vote-progress">
        <div class="vote-progress-top"><span>Проголосовало</span><strong>${voting.voted_count} из ${voting.players_count}</strong></div>
        <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="${voting.players_count}" aria-valuenow="${voting.voted_count}" aria-label="Прогресс голосования"><i style="width:${percent}%"></i></div>
      </div>
      ${isHost()
        ? `<button type="button" class="btn btn-secondary btn-block" data-action="finish-voting" ${voting.voted_count > 0 ? '' : 'disabled'}>Подвести итоги</button>
           <p class="hint hint--center">${voting.voted_count > 0 ? 'Можно подвести итоги, не дожидаясь всех.' : 'Кнопка станет активной после первого голоса.'}</p>`
        : '<p class="hint hint--center">Итоги появятся автоматически, когда проголосуют все. Хост также может завершить голосование раньше.</p>'}
    `;
  }

  function sideResultsHtml() {
    const s = ui.state;
    const voting = s.voting;
    const results = Array.isArray(voting.results) ? voting.results : [];
    const winners = Array.isArray(voting.winners) ? voting.winners : [];
    const winnerNames = winners.map((winner) => winner.name);
    const maxVotes = Math.max(1, ...results.map((item) => item.votes || 0));
    const winnerIds = new Set(winners.map((winner) => winner.player_id));
    let bannerTitle;
    let bannerText;
    if (!winners.length) {
      bannerTitle = 'Победителя нет';
      bannerText = 'В этом раунде никто не получил голосов.';
    } else if (winners.length > 1) {
      bannerTitle = joinNames(winnerNames);
      bannerText = 'Голоса разделились поровну — оба голоса хороши!';
    } else {
      bannerTitle = winnerNames[0];
      bannerText = winners[0].role_names && winners[0].role_names.length
        ? `Роль: ${winners[0].role_names.join(' · ')}`
        : 'Лучший голос по мнению компании';
    }
    return `
      <p class="eyebrow">Итоги · раунд ${s.current_round}</p>
      <div class="winner-banner ${winners.length > 1 ? 'is-tie' : ''} ${!winners.length ? 'is-empty' : ''}">
        <span class="winner-crown" aria-hidden="true">★</span>
        <p class="eyebrow">${winners.length > 1 ? 'Ничья в раунде' : 'Победитель раунда'}</p>
        <h2>${esc(bannerTitle)}</h2>
        <p>${esc(bannerText)}</p>
      </div>
      <ul class="tally">
        ${results.map((item) => `
          <li class="tally-row ${winnerIds.has(item.player_id) ? 'is-winner' : ''}">
            <div class="tally-head"><strong>${esc(item.name)}${winnerIds.has(item.player_id) ? ' <span class="tally-crown" aria-hidden="true">★</span>' : ''}</strong><span>${item.votes} ${plural(item.votes, ['голос', 'голоса', 'голосов'])}</span></div>
            <div class="bar"><i style="width:${(item.votes / maxVotes) * 100}%"></i></div>
            <small>${item.role_names && item.role_names.length ? esc(item.role_names.join(' · ')) : 'без роли'}</small>
          </li>`).join('')}
      </ul>
      <p class="hint">Всего голосов: ${voting.total_votes || 0} из ${voting.players_count} игроков.${s.subtitles && !s.improv ? ' Субтитры были вшиты в микс.' : ''}</p>
      ${isHost()
        ? '<button type="button" class="btn btn-primary btn-xl btn-block" data-action="next-round"><span>Следующий раунд →</span></button><p class="hint hint--center">Вернёшься в лобби: можно выбрать новый клип и раздать роли.</p>'
        : '<div class="status-box">Ждём хоста — он запустит следующий раунд. Можно ещё раз пересмотреть микс в плеере.</div>'}
    `;
  }

  function patchResultSide() {
    const side = document.getElementById('resultSide');
    const bar = document.getElementById('syncBar');
    if (!side || !bar || !ui.state) return;
    bar.innerHTML = stageCaptionHtml();
    const video = document.getElementById('syncVideo');
    const s = ui.state;
    if (s.state === 'playback') side.innerHTML = sidePlaybackHtml();
    else if (s.state === 'playing') side.innerHTML = sidePlayingHtml(video);
    else if (s.state === 'voting') side.innerHTML = sideVotingHtml();
    else side.innerHTML = sideResultsHtml();
  }

  function startStageDrift(token) {
    if (ui.stage.driftTimer) window.clearInterval(ui.stage.driftTimer);
    ui.stage.driftTimer = window.setInterval(() => {
      if (token !== ui.stage.token) return;
      const s = ui.state;
      if (!s || s.state !== 'playing') return;
      if (s.playback_start_ms !== ui.stage.scheduledStartAt) return;
      const video = document.getElementById('syncVideo');
      if (!video || video.paused || video.ended) return;
      const expected = (ui.clock.now() - ui.stage.startAt) / 1000;
      const duration = s.clip ? Number(s.clip.duration_s) : Number(video.duration) || 0;
      if (expected < 0 || expected > duration + 0.25) return;
      if (Math.abs(video.currentTime - expected) > 0.22) {
        try { video.currentTime = expected; } catch (_) { /* перемотка может быть недоступна до загрузки */ }
      }
    }, 500);
  }

  function scheduleStagePlayback(video, startAt) {
    stageCancelSchedule();
    const token = ui.stage.token;
    ui.stage.active = true;
    ui.stage.blocked = false;
    ui.stage.startAt = startAt;
    ui.stage.endedAt = 0;
    video.controls = false;
    try { video.pause(); } catch (_) { /* игнорируем */ }
    try { video.currentTime = 0; } catch (_) { /* метаданные ещё не загрузились */ }
    let begun = false;
    const durationMs = ui.state.clip ? Number(ui.state.clip.duration_s) * 1000 : 0;
    const begin = () => {
      if (begun || token !== ui.stage.token) return;
      const now = ui.clock.now();
      if (now < startAt) {
        ui.stage.startTimer = window.setTimeout(begin, Math.max(1, startAt - now));
        return;
      }
      begun = true;
      if (ui.stage.rafId) window.cancelAnimationFrame(ui.stage.rafId);
      ui.stage.rafId = 0;
      if (ui.stage.startTimer) window.clearTimeout(ui.stage.startTimer);
      ui.stage.startTimer = 0;
      if (now - startAt > durationMs + 750) {
        ui.stage.active = false;
        stageShowOverlay(
          '<div class="stage-countdown"><span>Общий просмотр</span><strong>…</strong><small>Трансляция уже закончилась. Ждём итоги голосования.</small></div>',
          'late-ended',
        );
        return;
      }
      stageHideOverlay();
      try { video.currentTime = Math.max(0, (now - startAt) / 1000); } catch (_) { /* сможем догнать после загрузки */ }
      let playResult = null;
      try { playResult = video.play(); } catch (_) { playResult = null; }
      if (playResult && typeof playResult.catch === 'function') {
        playResult.catch(() => {
          if (token !== ui.stage.token) return;
          ui.stage.blocked = true;
          stageShowBlockedOverlay();
        });
      }
      startStageDrift(token);
    };
    const tick = () => {
      if (token !== ui.stage.token) return;
      const now = ui.clock.now();
      const remaining = startAt - now;
      if (remaining <= 0) { begin(); return; }
      stageShowCountdown(Math.max(1, Math.ceil(remaining / 1000)));
      ui.stage.rafId = window.requestAnimationFrame(tick);
    };
    ui.stage.rafId = window.requestAnimationFrame(tick);
    ui.stage.startTimer = window.setTimeout(begin, Math.max(0, startAt - ui.clock.now()));
    if (ui.clock.now() >= startAt) begin();
  }

  function stageResumePlayback() {
    const s = ui.state;
    const video = document.getElementById('syncVideo');
    if (!s || s.state !== 'playing' || !video || !ui.stage.startAt) return;
    const elapsed = (ui.clock.now() - ui.stage.startAt) / 1000;
    const duration = s.clip ? Number(s.clip.duration_s) : Number(video.duration) || 0;
    if (elapsed > duration + 1) {
      ui.stage.active = false;
      stageShowOverlay('<div class="stage-countdown"><span>Общий просмотр</span><strong>…</strong><small>Трансляция уже закончилась. Ждём итоги голосования.</small></div>', 'late-ended');
      return;
    }
    ui.stage.blocked = false;
    stageHideOverlay();
    try { video.currentTime = Math.max(0, elapsed); } catch (_) { /* догоним после загрузки */ }
    let playResult = null;
    try { playResult = video.play(); } catch (_) { playResult = null; }
    if (playResult && typeof playResult.catch === 'function') {
      playResult.catch(() => {
        ui.stage.blocked = true;
        stageShowBlockedOverlay();
      });
    }
    const token = ui.stage.token;
    startStageDrift(token);
  }

  function unlockStageVideo(video) {
    if (!video) return;
    ui.stage.unlocking = true;
    try {
      video.muted = true;
      const playResult = video.play();
      if (playResult && typeof playResult.catch === 'function') playResult.catch(() => {});
      video.pause();
      try { video.currentTime = 0; } catch (_) { /* игнорируем */ }
      video.muted = false;
    } catch (_) { /* разблокировка — best effort */ }
    window.setTimeout(() => { ui.stage.unlocking = false; }, 500);
  }

  function patchResultView() {
    const s = ui.state;
    const video = document.getElementById('syncVideo');
    if (!s || ui.view !== 'result') return;
    if (!video) {
      patchResultSide();
      return;
    }
    const previousState = ui.stage.lastState;
    ui.stage.lastState = s.state;
    if (s.state === 'playing' && s.playback_start_ms) {
      if (ui.stage.scheduledStartAt !== s.playback_start_ms) {
        ui.stage.scheduledStartAt = s.playback_start_ms;
        scheduleStagePlayback(video, s.playback_start_ms);
      } else {
        video.controls = false;
      }
    } else {
      if (previousState === 'playing' || ui.stage.scheduledStartAt !== null) {
        stageCancelSchedule();
        ui.stage.scheduledStartAt = null;
        if (previousState === 'playing' && !video.ended) {
          try { video.pause(); } catch (_) { /* игнорируем */ }
        }
      }
      if (s.state === 'playback') {
        video.controls = false;
        const me = myPlayer();
        let hint;
        if (isHost()) {
          hint = s.all_ready ? 'Все готовы — жми «Запустить для всех»' : 'Нажми «Я готов смотреть», затем запусти просмотр';
        } else {
          hint = me && me.ready ? 'Ты готов. Ждём хоста и остальных.' : 'Нажми «Я готов смотреть» — это разблокирует звук.';
        }
        if (ui.stage.overlayKey !== 'error') stageShowOverlay(`<div class="stage-ready-hint">${esc(hint)}</div>`, `ready-hint|${hint}`);
      } else {
        video.controls = true;
        stageHideOverlay();
        const badge = document.getElementById('syncBadge');
        if (badge) badge.hidden = true;
      }
    }
    patchResultSide();
  }

  async function actionPlaybackReady(element) {
    const video = document.getElementById('syncVideo');
    unlockStageVideo(video);
    element.disabled = true;
    try {
      const payload = await api.ready();
      applyResponse(payload);
    } catch (error) {
      toast(error.message || 'Не удалось отметить готовность. Попробуй ещё раз.', 'error');
      patchResultView();
    }
  }

  async function actionPlaybackStart(force, element) {
    if (!isHost()) return;
    element.disabled = true;
    try {
      const payload = await api.playbackStart(Boolean(force));
      applyResponse(payload);
    } catch (error) {
      toast(error.message || 'Не удалось запустить общий просмотр.', 'error');
      patchResultView();
    }
  }

  async function actionVote(element) {
    if (!ui.state || ui.state.state !== 'voting' || ui.voteBusy) return;
    const targetId = element.dataset.target;
    if (!targetId) return;
    ui.voteBusy = targetId;
    patchResultView();
    try {
      const payload = await api.vote(targetId);
      ui.voteBusy = null;
      applyResponse(payload);
    } catch (error) {
      ui.voteBusy = null;
      toast(error.message || 'Не удалось отправить голос. Попробуй ещё раз.', 'error');
      patchResultView();
    }
  }

  async function actionFinishVoting(element) {
    if (!isHost()) return;
    element.disabled = true;
    try {
      const payload = await api.finishVoting();
      applyResponse(payload);
    } catch (error) {
      toast(error.message || 'Не удалось подвести итоги.', 'error');
      patchResultView();
    }
  }

  async function actionNextRound(element) {
    if (!isHost()) return;
    element.disabled = true;
    try {
      const payload = await api.nextRound();
      applyResponse(payload);
    } catch (error) {
      toast(error.message || 'Не удалось начать следующий раунд.', 'error');
      patchResultView();
    }
  }

  async function actionOpenVoting(element) {
    if (!isHost()) return;
    element.disabled = true;
    try {
      const payload = await api.openVoting();
      applyResponse(payload);
    } catch (error) {
      toast(error.message || 'Не удалось открыть голосование.', 'error');
      patchResultView();
    }
  }

  /* ======================================================================
     Делегирование событий
     ====================================================================== */

  function handleClick(event) {
    if (event.target && event.target.matches && event.target.matches('[data-modal-backdrop]')) {
      closeModal();
      return;
    }
    const element = event.target.closest ? event.target.closest('[data-action]') : null;
    if (!element || element.disabled) return;
    const action = element.dataset.action;
    switch (action) {
      case 'install': promptInstall(); break;
      case 'close-modal': closeModal(); break;
      case 'resume': {
        if (ui.entryBusy) break;
        const recent = loadRecent().find((entry) => entry.code === element.dataset.code && entry.playerId === element.dataset.player);
        if (!recent) { toast('Запись о комнате не найдена. Введи код вручную.', 'error'); break; }
        enterRoom({ code: recent.code, playerId: recent.playerId, token: recent.token, name: recent.name }, true);
        break;
      }
      case 'forget-session':
        forgetRecent(element.dataset.code, element.dataset.player);
        if (ui.view === 'entry') { buildEntryView(); patchEntryView(); }
        break;
      case 'copy-code':
        if (ui.state) copyText(ui.state.code, `Код ${ui.state.code} скопирован`);
        break;
      case 'share-room': actionShareRoom(); break;
      case 'catalog-filter':
        ui.catalogCategory = element.dataset.category || 'all';
        renderEntryCatalog();
        renderFeedPanel();
        break;
      case 'cinema-filter':
        ui.cinemaCategory = element.dataset.category || 'all';
        renderCinema();
        break;
      case 'cinema-play':
        openCinemaScene(element.dataset.cinemaId || '');
        break;
      case 'cinema-dub':
        actionCinemaDub(element);
        break;
      case 'open-cinema-picker':
        openCinemaPicker();
        break;
      case 'cinema-picker-filter':
        ui.cinemaPickerCategory = element.dataset.category || 'comedy';
        renderCinemaPicker();
        break;
      case 'lobby-catalog-filter':
        ui.catalogCategory = element.dataset.category || 'all';
        patchLobbyView();
        break;
      case 'entry-scene':
        pickEntryScene(element.dataset.clipId || '', { autoCreate: false });
        break;
      case 'feature-voice':
        closeModal();
        pickEntryScene(element.dataset.clipId || '', { autoCreate: true });
        break;
      case 'scene-preview':
        openScenePreview(element.dataset.clipId || '');
        break;
      case 'clear-preferred':
        ui.preferredClipId = null;
        ui.cinemaDubbingClip = null;
        renderEntryCatalog();
        break;
      case 'home-tab':
        setHomeTab(element.dataset.tab || 'home');
        break;
      case 'home-search-toggle': {
        ui.homeSearchOpen = !ui.homeSearchOpen;
        if (ui.homeSearchOpen) {
          ui.homeTab = 'home';
          renderHomeTab();
          const input = document.getElementById('homeSearchInput');
          if (input) window.setTimeout(() => { try { input.focus({ preventScroll: true }); } catch (_) { /* игнорируем */ } }, 40);
        } else {
          ui.homeQuery = '';
          const input = document.getElementById('homeSearchInput');
          if (input) input.value = '';
          renderEntryCatalog();
          renderFeedPanel();
          renderHomeTab();
        }
        break;
      }
      case 'home-search-clear': {
        ui.homeQuery = '';
        const input = document.getElementById('homeSearchInput');
        if (input) {
          input.value = '';
          try { input.focus({ preventScroll: true }); } catch (_) { /* игнорируем */ }
        }
        renderEntryCatalog();
        renderFeedPanel();
        break;
      }
      case 'open-start-sheet':
        openStartSheet(element.dataset.focus || 'name');
        break;
      case 'open-video-upload':
        openVideoUploadModal();
        break;
      case 'close-start-sheet':
        closeStartSheet();
        break;
      case 'voice-now':
        actionVoiceNow(element);
        break;
      case 'focus-create': {
        openStartSheet('name');
        break;
      }
      case 'focus-join': {
        openStartSheet('code');
        break;
      }
      case 'focus-catalog': {
        const catalog = document.getElementById('entryCatalog');
        if (catalog) catalog.scrollIntoView({ behavior: 'smooth', block: 'start' });
        break;
      }
      case 'open-help': {
        openModal(helpHtml(), 'Как играть');
        break;
      }
      case 'select-clip': actionSelectClip(element); break;
      case 'open-voice-effects': openVoiceEffectsModal(); break;
      case 'voice-effect-select': actionSelectVoiceEffect(element); break;
      case 'auto-mode':
        if (isHost() && ui.state.state === 'lobby') { ui.manualMode = false; patchLobbyView(); }
        break;
      case 'manual-mode':
        if (isHost() && ui.state.state === 'lobby') {
          ui.manualMode = true;
          const assignments = {};
          if (ui.state.clip) {
            for (const clipRole of ui.state.clip.roles) {
              const current = ui.state.roles.find((role) => role.index === clipRole.index);
              assignments[clipRole.index] = current && current.player_id ? current.player_id : '';
            }
          }
          ui.manualAssignments = assignments;
          patchLobbyView();
        }
        break;
      case 'apply-manual': actionApplyManual(element); break;
      case 'assign-auto': actionAssignAuto(element); break;
      case 'toggle-subtitles': actionToggleSetting('subtitles', element); break;
      case 'toggle-improv': actionToggleSetting('improv', element); break;
      case 'start-recording': actionStartRecording(element); break;
      case 'retry-mix': actionRetryMix(element); break;
      case 'refresh-state':
        element.disabled = true;
        refreshRoomState().finally(() => {
          if (ui.view === 'recording') patchRecordingView();
          else if (ui.view === 'result') patchResultView();
          else if (ui.view === 'lobby') patchLobbyView();
        });
        break;
      case 'select-role': actionSelectRole(element); break;
      case 'cue-prev': actionCuePrev(); break;
      case 'cue-next': actionCueNext(); break;
      case 'cue-role': actionCueRole(element); break;
      case 'cue-record': actionCueRecord(); break;
      case 'cue-stop': actionCueStop(); break;
      case 'cue-pause': actionCuePause(); break;
      case 'cue-retry-upload': actionCueRetryUpload(); break;
      case 'cue-play-video': actionCuePlayVideo(); break;
      case 'cue-play-take': actionCuePlayTake(); break;
      case 'record-start':
      case 'record-retake':
        startTake(element.dataset.roleId || ui.record.selectedRoleId);
        break;
      case 'record-cancel': actionRecordCancel(); break;
      case 'record-stop': actionRecordStop(); break;
      case 'record-pause': actionRecordPause(); break;
      case 'record-again': actionRecordAgain(); break;
      case 'record-submit': uploadTake(element.dataset.roleId || ui.record.selectedRoleId); break;
      case 'preview-toggle': actionPreviewToggle(); break;
      case 'playback-ready': actionPlaybackReady(element); break;
      case 'playback-start': actionPlaybackStart(false, element); break;
      case 'playback-start-force': actionPlaybackStart(true, element); break;
      case 'resume-sync': stageResumePlayback(); break;
      case 'vote': actionVote(element); break;
      case 'finish-voting': actionFinishVoting(element); break;
      case 'open-voting': actionOpenVoting(element); break;
      case 'next-round': actionNextRound(element); break;
      default: break;
    }
  }

  function handleSubmit(event) {
    const form = event.target.closest ? event.target.closest('[data-form]') : null;
    if (!form) return;
    event.preventDefault();
    if (form.dataset.form === 'entry') submitEntry(form, event.submitter || form.querySelector('[data-mode="create"]'));
    else if (form.dataset.form === 'video-upload') submitVideoUpload(form, event.submitter || document.getElementById('videoUploadSubmit'));
  }

  function handleChange(event) {
    const target = event.target;
    if (!target || !target.matches) return;
    if (target.id === 'videoFileInput') {
      const file = target.files && target.files[0];
      const nameEl = document.getElementById('videoFileName');
      setVideoUploadError('');
      if (file) {
        const sizeMb = (file.size / 1048576).toFixed(1);
        if (nameEl) nameEl.textContent = `${file.name} · ${sizeMb} МБ`;
        const titleInput = document.getElementById('videoTitleInput');
        if (titleInput && !titleInput.value.trim()) {
          titleInput.value = file.name.replace(/\.[^.]+$/, '').replace(/[_.]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
        }
      } else if (nameEl) {
        nameEl.textContent = 'Файл не выбран';
      }
    } else if (target.matches('[data-change="manual-assign"]')) {
      const index = Number(target.dataset.roleIndex);
      if (!Number.isFinite(index)) return;
      ui.manualAssignments[index] = target.value || '';
      if (ui.view === 'lobby') patchLobbyView();
    }
  }

  function handleInput(event) {
    const target = event.target;
    if (!target) return;
    if (target.id === 'codeInput') {
      const cleaned = String(target.value || '').replace(/\D/g, '').slice(0, 4);
      if (target.value !== cleaned) target.value = cleaned;
      ui.joinCode = cleaned;
      if (ui.entryError) setEntryError('');
    } else if (target.id === 'nameInput') {
      if (ui.entryError) setEntryError('');
    } else if (target.id === 'homeSearchInput') {
      ui.homeQuery = target.value || '';
      renderEntryCatalog();
      renderFeedPanel();
    }
  }

  function handleKeydown(event) {
    if (event.key === 'Escape') {
      if (modalRoot && modalRoot.innerHTML) closeModal();
      return;
    }
    if (event.key === 'Enter' && event.target && event.target.id === 'codeInput') {
      const form = event.target.closest('form');
      if (form && ui.view === 'entry') {
        event.preventDefault();
        submitEntry(form, form.querySelector('[data-mode="join"]'));
      }
    }
  }

  /* ======================================================================
     Запуск
     ====================================================================== */

  function handleGlobalError(event) {
    console.error('Необработанная ошибка клиента:', event.error || event.message);
  }

  async function boot() {
    window.addEventListener('error', handleGlobalError);
    window.addEventListener('unhandledrejection', (event) => console.error('Необработанный промис:', event.reason));
    document.addEventListener('click', handleClick);
    document.addEventListener('submit', handleSubmit);
    document.addEventListener('change', handleChange);
    document.addEventListener('input', handleInput);
    document.addEventListener('keydown', handleKeydown);
    window.addEventListener('pagehide', () => {
      ui.allowReconnect = false;
      teardownSocket();
      cancelActiveRecordingsSilently();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        cancelActiveRecordings('Запись отменена: приложение было свёрнуто. Вернись в игру и попробуй снова.');
      }
    });
    window.addEventListener('online', () => {
      if (ui.session && !ui.ws && ui.allowReconnect) {
        if (ui.reconnectTimer) { window.clearTimeout(ui.reconnectTimer); ui.reconnectTimer = null; }
        openSocket();
      }
    });
    window.setInterval(updateLiveLabels, 20000);
    initInstallPrompt();
    registerServiceWorker();
    try {
      const [clipsPayload, statsPayload, cinemaPayload] = await Promise.all([
        api.clips(),
        api.stats().catch(() => null),
        api.cinema().catch(() => null),
      ]);
      ui.clips = Array.isArray(clipsPayload.clips) ? clipsPayload.clips : [];
      ui.stats = statsPayload || null;
      ui.cinema = cinemaPayload && Array.isArray(cinemaPayload.scenes) ? cinemaPayload : null;
    } catch (error) {
      ui.entryError = 'Не удалось загрузить библиотеку клипов. Проверь, что сервер запущен, и обнови страницу.';
    }
    const stored = loadStoredSession();
    if (stored) {
      await enterRoom(stored, false);
      if (!ui.session && ui.view !== 'entry') render();
    } else {
      ui.view = null;
      render();
    }
  }

  window.addEventListener('DOMContentLoaded', boot);
})();
