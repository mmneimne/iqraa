// Phone-side controller (Android Chrome). Casts the receiver to the Nest Hub
// and relays Bluetooth-ring input to it over a custom Cast message channel.
// Without a Cast session it drives a local preview (receiver/?dev=1) through
// a BroadcastChannel, so the whole thing can be tested on one machine.
import { CAST_APP_ID, NAMESPACE, RECITERS, ACTIONS, RATES, formatRate } from './shared.js';

const $ = (id) => document.getElementById(id);
const MAP_KEY = 'iqraa.inputMap';

let chapters = [];
let remote = null;      // last state reported by the receiver
let castSession = null;
const devChannel = 'BroadcastChannel' in window ? new BroadcastChannel('iqraa-dev') : null;

// ---------- transport ----------
// Laptop relay (server.mjs): reaches a receiver on the Hub without Cast registration.
let relayReceivers = 0;
function startRelay() {
  if (!['localhost', '127.0.0.1'].includes(location.hostname)) return;
  const es = new EventSource('relay/controller');
  let opened = false;
  es.onopen = () => { opened = true; };
  es.onerror = () => {
    if (!opened) es.close(); // plain static server: no relay available
    relayReceivers = 0;
  };
  es.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'log') { logInput(`ring (laptop): ${msg.line}`); return; }
    if (msg.type !== 'relay' || castSession) return;
    relayReceivers = msg.receivers;
    if (relayReceivers > 0) {
      setConn(`Hub connected via laptop relay`, true);
      if (msg.state) onRemoteMessage({ type: 'state', state: msg.state });
    } else {
      setConn('Relay ready, waiting for the Hub');
    }
  };
}

function send(msg) {
  if (castSession) {
    castSession.sendMessage(NAMESPACE, msg).catch((err) => console.warn('send failed', err));
  } else if (relayReceivers > 0) {
    fetch('relay/cmd', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(msg),
    }).catch((err) => console.warn('relay send failed', err));
  } else {
    devChannel?.postMessage(msg);
  }
}
const command = (action) => send({ type: 'cmd', action });

function onRemoteMessage(msg) {
  if (msg?.type === 'state') {
    remote = msg.state;
    renderRemote();
  }
}
devChannel?.addEventListener('message', (e) => {
  if (castSession || relayReceivers > 0) return;
  onRemoteMessage(e.data);
  setConn('Local preview', true);
});

function setConn(text, on) {
  const el = $('conn');
  el.textContent = text;
  el.classList.toggle('on', !!on);
}

// ---------- Cast sender ----------
function initCast() {
  if (!window.__castAvailable) return;
  if (!CAST_APP_ID || CAST_APP_ID === 'REPLACE_ME') {
    setConn('Set CAST_APP_ID in shared.js');
    $('castButton').hidden = true;
    return;
  }
  const { framework } = cast;
  const ctx = framework.CastContext.getInstance();
  ctx.setOptions({
    receiverApplicationId: CAST_APP_ID,
    autoJoinPolicy: chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED,
  });
  ctx.addEventListener(framework.CastContextEventType.SESSION_STATE_CHANGED, (e) => {
    const S = framework.SessionState;
    if (e.sessionState === S.SESSION_STARTED || e.sessionState === S.SESSION_RESUMED) {
      attachSession(ctx.getCurrentSession());
    } else if (e.sessionState === S.SESSION_ENDED) {
      castSession = null;
      setConn('Not connected');
    }
  });
  // Already connected (e.g. page reloaded while casting)?
  if (ctx.getCurrentSession()) attachSession(ctx.getCurrentSession());
}

function attachSession(session) {
  castSession = session;
  setConn(`Casting to ${session.getCastDevice().friendlyName}`, true);
  session.addMessageListener(NAMESPACE, (_ns, raw) => {
    try { onRemoteMessage(JSON.parse(raw)); } catch { /* ignore malformed */ }
  });
  send({ type: 'getState' });
}

if (window.__castAvailable !== undefined) initCast();
else addEventListener('cast-available', initCast, { once: true });

// ---------- UI ----------
function renderRemote() {
  if (!remote) return;
  $('padSurah').textContent = `سورة ${remote.nameAr}`;
  $('padMeta').textContent = remote.ayah === 0
    ? `${remote.nameEn} · Bismillah`
    : `${remote.nameEn} · Ayah ${remote.ayah} / ${remote.verses}`;
  $('padState').textContent = remote.playing ? '▶' : '❚❚';
  $('padState').classList.toggle('playing', remote.playing);
  $('toggleBtn').textContent = remote.playing ? '❚❚' : '▶';
  $('muteBtn').textContent = remote.muted ? '🔊 Unmute' : '🔇 Mute';
  $('muteBtn').setAttribute('aria-pressed', String(!!remote.muted));
  $('padState').textContent += remote.muted ? ' 🔇' : '';
  if (remote.theme) applyTheme(remote.theme);
  $('reciterSelect').value = remote.reciter;
  $('repeatSelect').value = remote.repeat;
  if (remote.rate) $('rateSelect').value = String(remote.rate);
  if (typeof remote.highlight === 'boolean') $('highlightToggle').checked = remote.highlight;
  if (document.activeElement !== $('surahSelect') && document.activeElement !== $('ayahInput')) {
    $('surahSelect').value = String(remote.surah);
    $('ayahInput').max = String(remote.verses);
    $('ayahInput').value = String(Math.max(1, remote.ayah));
  }
  if ('mediaSession' in navigator && mediaAudio) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: `${remote.nameEn} ${remote.surah}:${remote.ayah}`,
      artist: 'Iqraa',
    });
  }
}

// The controller follows the Hub's theme; until connected, the system's.
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $('themeBtn').textContent = theme === 'dark' ? '☀️ Light theme' : '🌙 Dark theme';
  document.querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', theme === 'dark' ? '#0a1310' : '#f5efe1');
}
applyTheme(matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');

async function initUi() {
  chapters = await fetch('data/chapters.json').then((r) => r.json());
  $('surahSelect').append(...chapters.map((c) =>
    new Option(`${c.id}. ${c.name_simple} — ${c.name_arabic}`, String(c.id))));
  $('reciterSelect').append(...RECITERS.map((r) => new Option(r.qc ? `✦ ${r.name}` : r.name, r.id)));
  $('highlightToggle').addEventListener('change', (e) => send({ type: 'settings', highlight: e.target.checked }));
  $('rateSelect').append(...RATES.map((r) => new Option(r === 1 ? '1× (normal)' : formatRate(r), String(r))));
  $('rateSelect').value = '1';
  $('rateSelect').addEventListener('change', (e) => send({ type: 'settings', rate: Number(e.target.value) }));

  // Picking a surah jumps straight to its start (bismillah slide where there is one).
  $('surahSelect').addEventListener('change', () => {
    const c = chapters[Number($('surahSelect').value) - 1];
    $('ayahInput').max = String(c.verses_count);
    $('ayahInput').value = '1';
    send({ type: 'goto', surah: c.id, ayah: c.bismillah_pre ? 0 : 1 });
    $('surahSelect').blur();
  });
  $('gotoBtn').addEventListener('click', () => {
    const surah = Number($('surahSelect').value);
    const ayah = Number($('ayahInput').value) || 1;
    // Ayah 1 of a surah with a bismillah starts on the bismillah slide.
    send({ type: 'goto', surah, ayah: ayah === 1 && chapters[surah - 1].bismillah_pre ? 0 : ayah });
  });
  $('reciterSelect').addEventListener('change', (e) => send({ type: 'settings', reciter: e.target.value }));
  $('repeatSelect').addEventListener('change', (e) => send({ type: 'settings', repeat: e.target.value }));
  document.querySelectorAll('[data-action]').forEach((b) =>
    b.addEventListener('click', () => command(b.dataset.action)));

  $('ringMode').addEventListener('click', enterRingMode);
  $('exitRing').addEventListener('click', (e) => { e.stopPropagation(); exitRingMode(); });
  $('mediaKeys').addEventListener('change', (e) => (e.target.checked ? enableMediaKeys() : disableMediaKeys()));
  $('resetMap').addEventListener('click', () => { inputMap = { ...DEFAULT_MAP }; saveMap(); renderMappings(); });

  renderMappings();
  send({ type: 'getState' }); // pick up a local preview if one is open
}

// ---------- ring input: signatures -> actions ----------
// Every input is reduced to a signature like "key:ArrowRight", "swipe:up",
// "tap", "wheel:down" or "media:nexttrack", then looked up in inputMap.
const DEFAULT_MAP = {
  'key:ArrowRight': 'next', 'key:ArrowDown': 'next', 'key:PageDown': 'next',
  'key:MediaTrackNext': 'next', 'media:nexttrack': 'next', 'media:seekforward': 'next',
  'swipe:up': 'next', 'swipe:right': 'next', 'wheel:down': 'next',
  'key:ArrowLeft': 'prev', 'key:ArrowUp': 'prev', 'key:PageUp': 'prev',
  'key:MediaTrackPrevious': 'prev', 'media:previoustrack': 'prev', 'media:seekbackward': 'prev',
  'swipe:down': 'prev', 'swipe:left': 'prev', 'wheel:up': 'prev',
  'key:Space': 'toggle', 'key:Enter': 'toggle', 'key:MediaPlayPause': 'toggle',
  'media:play': 'toggle', 'media:pause': 'toggle', 'tap': 'toggle', 'doubletap': 'toggle',
  'key:m': 'mute', 'key:AudioVolumeMute': 'mute', 'key:t': 'theme', 'key:s': 'picker',
  'key:+': 'faster', 'key:=': 'faster', 'key:-': 'slower',
};

let inputMap = loadMap();
let learning = null; // action name while waiting for an input to assign

function loadMap() {
  try {
    const saved = JSON.parse(localStorage.getItem(MAP_KEY));
    // Removed entries are stored as null, so new defaults merge in without
    // bringing back ones the user deleted.
    if (saved && typeof saved === 'object') return { ...DEFAULT_MAP, ...saved };
  } catch { /* storage unavailable */ }
  return { ...DEFAULT_MAP };
}
function saveMap() {
  try { localStorage.setItem(MAP_KEY, JSON.stringify(inputMap)); } catch { /* ignore */ }
}

function onInput(sig) {
  let note;
  if (learning) {
    inputMap[sig] = learning;
    saveMap();
    note = `assigned to ${ACTIONS[learning]}`;
    learning = null;
    renderMappings();
  } else if (inputMap[sig]) {
    command(inputMap[sig]);
    note = ACTIONS[inputMap[sig]];
    $('pad').classList.add('flash');
    setTimeout(() => $('pad').classList.remove('flash'), 150);
  } else {
    note = 'not mapped';
  }
  logInput(`${sig} → ${note}`);
}

const logLines = [];
function logInput(line) {
  logLines.unshift(`${new Date().toLocaleTimeString([], { hour12: false })}  ${line}`);
  logLines.length = Math.min(logLines.length, 6);
  $('inputLog').textContent = logLines.join('\n');
  $('inputLog').style.whiteSpace = 'pre-line';
}

function renderMappings() {
  const box = $('mappings');
  box.replaceChildren();
  for (const [action, label] of Object.entries(ACTIONS)) {
    const row = document.createElement('div');
    row.className = 'map-row';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = label;
    const learn = document.createElement('button');
    learn.className = 'learn' + (learning === action ? ' active' : '');
    learn.textContent = learning === action ? 'Press ring…' : 'Learn';
    learn.addEventListener('click', () => {
      learning = learning === action ? null : action;
      renderMappings();
    });
    const chips = document.createElement('div');
    chips.className = 'chips';
    for (const [sig, act] of Object.entries(inputMap)) {
      if (act !== action) continue;
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.textContent = sig;
      const x = document.createElement('button');
      x.textContent = '×';
      x.setAttribute('aria-label', `Remove ${sig}`);
      x.addEventListener('click', () => { inputMap[sig] = null; saveMap(); renderMappings(); });
      chip.append(x);
      chips.append(chip);
    }
    row.append(name, learn, chips);
    box.append(row);
  }
}

// Keyboard-style rings / page turners.
addEventListener('keydown', (e) => {
  if (e.target.matches?.('input, select, textarea') && !learning) return;
  if (e.repeat) return;
  const key = e.key === ' ' ? 'Space' : e.key;
  if (['Tab', 'Shift', 'Control', 'Alt', 'Meta'].includes(key)) return;
  const sig = `key:${key}`;
  if (learning || inputMap[sig]) e.preventDefault();
  onInput(sig);
});

// Scroll-wheel / mouse-mode rings: one signature per burst of wheel events.
let wheelAcc = 0, wheelTimer = null;
addEventListener('wheel', (e) => {
  if (!document.body.classList.contains('ring-mode') && !e.target.closest?.('#pad')) return;
  e.preventDefault();
  wheelAcc += e.deltaY;
  if (wheelTimer) return;
  wheelTimer = setTimeout(() => {
    if (Math.abs(wheelAcc) > 5) onInput(wheelAcc > 0 ? 'wheel:down' : 'wheel:up');
    wheelAcc = 0;
    wheelTimer = null;
  }, 250);
}, { passive: false });

// Swipe/tap rings act like a finger on the screen: read gestures on the pad.
(() => {
  const pad = $('pad');
  let start = null, tapTimer = null;
  pad.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    start = { x: e.clientX, y: e.clientY, t: performance.now() };
  });
  pad.addEventListener('pointercancel', () => { start = null; });
  pad.addEventListener('pointerup', (e) => {
    if (!start) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    const dt = performance.now() - start.t;
    start = null;
    if (Math.hypot(dx, dy) >= 40) {
      const sig = Math.abs(dy) >= Math.abs(dx)
        ? (dy < 0 ? 'swipe:up' : 'swipe:down')
        : (dx > 0 ? 'swipe:right' : 'swipe:left');
      onInput(sig);
    } else if (dt < 600) {
      // Distinguish single vs double tap (ring "like" buttons often double-tap).
      if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; onInput('doubletap'); }
      else tapTimer = setTimeout(() => { tapTimer = null; onInput('tap'); }, 280);
    }
  });
})();

// Media-button rings: Android routes media keys to whichever page owns the
// active media session, so play a silent loop to claim it.
let mediaAudio = null;
function silentWavUrl(seconds = 10, rate = 8000) {
  const n = seconds * rate;
  const buf = new ArrayBuffer(44 + n);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + n, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  str(36, 'data'); v.setUint32(40, n, true);
  new Uint8Array(buf, 44).fill(128); // 8-bit PCM silence
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}
async function enableMediaKeys() {
  if (!('mediaSession' in navigator)) {
    logInput('Media Session API not supported in this browser');
    $('mediaKeys').checked = false;
    return;
  }
  mediaAudio = new Audio(silentWavUrl());
  mediaAudio.loop = true;
  try {
    await mediaAudio.play();
  } catch (err) {
    logInput(`Could not start media capture: ${err.message}`);
    $('mediaKeys').checked = false;
    mediaAudio = null;
    return;
  }
  for (const a of ['play', 'pause', 'nexttrack', 'previoustrack', 'seekforward', 'seekbackward']) {
    try {
      navigator.mediaSession.setActionHandler(a, () => {
        onInput(`media:${a}`);
        mediaAudio?.play().catch(() => {}); // keep owning the session
        navigator.mediaSession.playbackState = 'playing';
      });
    } catch { /* action unsupported */ }
  }
  navigator.mediaSession.playbackState = 'playing';
  renderRemote();
  logInput('Media buttons captured');
}
function disableMediaKeys() {
  mediaAudio?.pause();
  mediaAudio = null;
  for (const a of ['play', 'pause', 'nexttrack', 'previoustrack', 'seekforward', 'seekbackward']) {
    try { navigator.mediaSession.setActionHandler(a, null); } catch { /* ignore */ }
  }
}

// ---------- ring mode: full-screen pad + screen wake lock ----------
let wakeLock = null;
async function requestWakeLock() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* denied */ }
}
async function enterRingMode() {
  document.body.classList.add('ring-mode');
  try { await document.documentElement.requestFullscreen?.(); } catch { /* optional */ }
  requestWakeLock();
}
function exitRingMode() {
  document.body.classList.remove('ring-mode');
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && document.body.classList.contains('ring-mode')) {
    requestWakeLock();
  }
});
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && document.body.classList.contains('ring-mode')) exitRingMode();
});

startRelay();
initUi().catch((err) => setConn(`Failed to load: ${err.message}`));
