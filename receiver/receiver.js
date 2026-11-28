// Runs on the Nest Hub as a Google Cast Web Receiver.
// Open with ?dev=1 in a desktop browser for a local preview (no Cast SDK):
// it is then driven by keyboard/touch or by the controller page over a
// BroadcastChannel.  Add &autoplay=1 to start reciting immediately.
import {
  NAMESPACE, audioUrl, toArabicDigits, reciterName, RECITERS, RATES, formatRate,
  splitWords, reciter,
} from '../shared.js';

const params = new URLSearchParams(location.search);
const DEV = params.has('dev');
const DATA = '../data/';
const STORE_KEY = 'iqraa.receiver';

const $ = (id) => document.getElementById(id);
const stage = $('stage');
const player = $('player');
const preloader = new Audio();
preloader.preload = 'auto';

let chapters = [];
const surahCache = new Map();
let bismillahText = '';
let currentSlide = null;
let renderToken = 0;

const state = {
  surah: 1,
  ayah: 1,          // 0 = bismillah slide
  reciter: RECITERS[0].id,
  repeat: 'off',    // 'off' | 'ayah' | 'surah'
  playing: false,   // intent: should audio be playing / auto-advancing
  muted: false,     // recitation keeps running silently, so the carousel still advances
  theme: 'dark',    // 'dark' | 'light'
  rate: 1,          // playback speed, one of RATES
  highlight: true,  // highlight the word being recited (reciters with timings)
};
const SAVED_KEYS = ['surah', 'ayah', 'reciter', 'repeat', 'muted', 'theme', 'rate', 'highlight'];

// ---------- persistence ----------
function loadSaved() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
    for (const k of SAVED_KEYS) {
      if (saved[k] !== undefined) state[k] = saved[k];
    }
  } catch { /* storage unavailable */ }
}
function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(
      Object.fromEntries(SAVED_KEYS.map((k) => [k, state[k]]))));
  } catch { /* storage unavailable */ }
}

// Inline SVG icons (the Hub may not have an emoji font).
const svg = (body) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const SPEAKER = '<path d="M4 9h3l5-4v14l-5-4H4z"/>';
const ICONS = {
  soundOn: svg(`${SPEAKER}<path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11"/>`),
  soundOff: svg(`${SPEAKER}<path d="M16 9.5l5 5M21 9.5l-5 5"/>`),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>'),
  moon: svg('<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>'),
};

function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
  // Show what a tap switches to.
  $('themeToggle').innerHTML = state.theme === 'dark' ? ICONS.sun : ICONS.moon;
  $('themeToggle').setAttribute('aria-label', state.theme === 'dark' ? 'Light theme' : 'Dark theme');
}
function applyRate() {
  // defaultPlaybackRate survives src changes; playbackRate covers the current ayah.
  player.defaultPlaybackRate = state.rate;
  player.playbackRate = state.rate;
  $('speedToggle').textContent = formatRate(state.rate);
  $('speedToggle').setAttribute('aria-pressed', String(state.rate !== 1));
}
function setRate(rate, announce = true) {
  if (!RATES.includes(rate) || rate === state.rate) return;
  state.rate = rate;
  applyRate();
  if (announce) toast(`Speed ${formatRate(rate)}`);
  save();
  renderStatus();
  broadcast();
}
function stepRate(dir) {
  const i = RATES.indexOf(state.rate);
  setRate(RATES[Math.min(RATES.length - 1, Math.max(0, (i < 0 ? RATES.indexOf(1) : i) + dir))]);
}
function applyMute() {
  player.muted = state.muted;
  $('muteToggle').innerHTML = state.muted ? ICONS.soundOff : ICONS.soundOn;
  $('muteToggle').setAttribute('aria-pressed', String(state.muted));
  $('muteToggle').setAttribute('aria-label', state.muted ? 'Unmute' : 'Mute');
}

// ---------- data ----------
const chapter = (n) => chapters[n - 1];
const firstAyah = (n) => (chapter(n).bismillah_pre ? 0 : 1);

async function getSurah(n) {
  if (!surahCache.has(n)) {
    surahCache.set(n, fetch(`${DATA}surah/${n}.json`).then((r) => {
      if (!r.ok) throw new Error(`surah ${n}: ${r.status}`);
      return r.json();
    }));
  }
  return surahCache.get(n);
}

function nextPos({ surah, ayah }) {
  if (ayah < chapter(surah).verses_count) return { surah, ayah: ayah + 1 };
  if (surah < 114) return { surah: surah + 1, ayah: firstAyah(surah + 1) };
  return null;
}
function prevPos({ surah, ayah }) {
  if (ayah > firstAyah(surah)) return { surah, ayah: ayah - 1 };
  if (surah > 1) return { surah: surah - 1, ayah: chapter(surah - 1).verses_count };
  return null;
}
function validPos(surah, ayah) {
  surah = Math.min(114, Math.max(1, Math.floor(Number(surah)) || 1));
  const max = chapter(surah).verses_count;
  ayah = Math.floor(Number(ayah));
  if (!(ayah >= firstAyah(surah))) ayah = firstAyah(surah);
  return { surah, ayah: Math.min(ayah, max) };
}

// ---------- rendering ----------
function sizeLimits() {
  const h = stage.clientHeight || innerHeight;
  return { min: Math.max(22, Math.round(h * 0.075)), max: Math.round(h * 0.2) };
}

// Largest font size at which the ayah fits the slide; long ayahs get scrolled.
function fit(slide) {
  const p = slide.querySelector('.ayah');
  const H = Math.floor(slide.clientHeight * 0.92); // keep some air around the text
  const { min, max } = sizeLimits();
  let lo = min, hi = max, best = min;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    p.style.fontSize = `${mid}px`;
    if (p.offsetHeight <= H) { best = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  p.style.fontSize = `${best}px`;
  const long = p.offsetHeight > H;
  slide.classList.toggle('long', long);
  // Re-measure: .long adds padding and top-aligns the text.
  const overflow = long ? p.offsetHeight - slide.clientHeight : 0;
  slide.dataset.overflow = String(Math.max(0, overflow));
  p.style.transform = '';
}

// ---------- word timings (karaoke highlight) ----------
const timingCache = new Map(); // "<qc>/<surah>" -> Promise<array | null>
function getTimings(reciterId, surah) {
  const qc = reciter(reciterId)?.qc;
  if (!qc) return Promise.resolve(null);
  const key = `${qc}/${surah}`;
  if (!timingCache.has(key)) {
    timingCache.set(key, fetch(`${DATA}timings/${key}.json`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null));
  }
  return timingCache.get(key);
}

// What's on screen: word spans + flat [wordIndex, startMs, endMs, ...] for its audio.
let karaoke = null;
let litWord = -1;
let rafId = 0;

function appendWords(p, text) {
  const spans = splitWords(text).map((word) => {
    const s = document.createElement('span');
    s.className = 'w';
    s.textContent = word;
    return s;
  });
  spans.forEach((s, i) => { if (i) p.append(' '); p.append(s); });
  return spans;
}

function startKaraoke() {
  if (!rafId) rafId = requestAnimationFrame(karaokeTick);
}
function karaokeTick() {
  rafId = 0;
  const k = karaoke;
  // Only while the audio belonging to this slide is actually playing.
  if (!k?.times || !state.highlight || player.paused || player.src !== k.url) return;
  const t = player.currentTime * 1000;
  let idx = -1; // last word whose start has passed (stays lit through pauses)
  for (let i = 0; i < k.times.length; i += 3) {
    if (k.times[i + 1] <= t) idx = k.times[i]; else break;
  }
  if (idx !== litWord) lightWord(k, idx);
  rafId = requestAnimationFrame(karaokeTick);
}
function lightWord(k, idx) {
  k.spans[litWord]?.classList.remove('on');
  litWord = idx;
  const span = k.spans[idx];
  if (!span) return;
  span.classList.add('on');
  // Long ayahs: keep the current word in the upper third of the screen.
  const overflow = Number(k.slide.dataset.overflow || 0);
  if (overflow) {
    const y = Math.min(overflow, Math.max(0, span.offsetTop - k.slide.clientHeight * 0.3));
    k.slide.querySelector('.ayah').style.transform = `translateY(${-y}px)`;
  }
}
player.addEventListener('playing', startKaraoke);
player.addEventListener('seeked', startKaraoke);

async function render(dir = 0) {
  const token = ++renderToken;
  const { surah, ayah } = state;
  const ch = chapter(surah);
  // Ayah 0 (bismillah) uses the audio, and so the timings, of 1:1.
  const [verses, timings] = await Promise.all([
    getSurah(surah),
    getTimings(state.reciter, ayah === 0 ? 1 : surah),
  ]);
  if (token !== renderToken) return; // superseded by a newer navigation

  $('surahAr').textContent = `سورة ${ch.name_arabic}`;
  $('meta').textContent = ayah === 0
    ? `${ch.name_simple} · ${ch.verses_count} ayahs`
    : `${ch.name_simple} · ${ayah} / ${ch.verses_count}`;
  $('bar').style.width = `${(ayah / ch.verses_count) * 100}%`;

  const slide = document.createElement('div');
  slide.className = 'slide';
  const p = document.createElement('p');
  p.className = 'ayah';
  p.lang = 'ar';
  let spans;
  if (ayah === 0) {
    slide.classList.add('bismillah');
    spans = appendWords(p, bismillahText);
  } else {
    spans = appendWords(p, verses[ayah - 1]);
    const end = document.createElement('span');
    end.className = 'end';
    end.textContent = `۝${toArabicDigits(ayah)}`;
    p.append(' ', end);
  }
  slide.append(p);

  const enterClass = dir > 0 ? 'off-left' : dir < 0 ? 'off-right' : 'faded';
  const exitClass = dir > 0 ? 'off-right' : dir < 0 ? 'off-left' : 'faded';
  slide.classList.add(enterClass);
  stage.append(slide);
  fit(slide);

  const old = currentSlide;
  currentSlide = slide;
  karaoke = {
    slide,
    spans,
    times: timings?.[(ayah === 0 ? 1 : ayah) - 1] || null,
    url: currentUrl(),
  };
  litWord = -1;
  startKaraoke();
  void slide.offsetWidth; // commit start position before animating
  slide.classList.remove(enterClass);
  if (old) {
    old.classList.add(exitClass);
    setTimeout(() => old.remove(), 600);
  }
  renderStatus();
}

function renderStatus() {
  $('reciter').textContent = reciterName(state.reciter) +
    (state.repeat !== 'off' ? `  ·  repeat ${state.repeat}` : '');
  const el = $('playState');
  const buffering = state.playing && player.paused;
  el.textContent = (!state.playing ? 'Paused' : buffering ? 'Loading…' : 'Reciting') +
    (state.rate !== 1 ? ` · ${formatRate(state.rate)}` : '') +
    (state.muted ? ' · Muted' : '');
  el.classList.toggle('playing', state.playing);
}

// ---------- surah picker (touch) ----------
let pickerTimer;
function buildPicker() {
  $('pickerList').replaceChildren(...chapters.map((c) => {
    const b = document.createElement('button');
    b.className = 'pick';
    b.dataset.surah = String(c.id);
    const num = document.createElement('span');
    num.className = 'pick-num';
    num.textContent = String(c.id);
    const ar = document.createElement('span');
    ar.className = 'pick-ar';
    ar.textContent = c.name_arabic;
    const en = document.createElement('span');
    en.className = 'pick-en';
    en.textContent = `${c.name_simple} · ${c.verses_count}`;
    b.append(num, ar, en);
    return b;
  }));
  $('pickerList').addEventListener('click', (e) => {
    const b = e.target.closest('.pick');
    if (!b) return;
    const surah = Number(b.dataset.surah);
    closePicker();
    go({ surah, ayah: firstAyah(surah) }, 0);
  });
  $('pickerList').addEventListener('scroll', armPickerTimeout, { passive: true });
  $('pickerClose').addEventListener('click', closePicker);
  $('surahAr').addEventListener('click', openPicker);
  $('muteToggle').addEventListener('click', () => handle({ type: 'cmd', action: 'mute' }));
  $('themeToggle').addEventListener('click', () => handle({ type: 'cmd', action: 'theme' }));
  // Tapping the speed pill cycles through the speeds, wrapping back to the slowest.
  $('speedToggle').addEventListener('click', () => {
    const i = RATES.indexOf(state.rate);
    setRate(RATES[(i + 1) % RATES.length]);
  });
}
function armPickerTimeout() {
  clearTimeout(pickerTimer);
  pickerTimer = setTimeout(closePicker, 45000);
}
function openPicker() {
  const picker = $('picker');
  picker.hidden = false;
  for (const b of picker.querySelectorAll('.pick.current')) b.classList.remove('current');
  const cur = picker.querySelector(`.pick[data-surah="${state.surah}"]`);
  cur?.classList.add('current');
  cur?.scrollIntoView({ block: 'center' });
  armPickerTimeout();
}
function closePicker() {
  clearTimeout(pickerTimer);
  $('picker').hidden = true;
}
const pickerOpen = () => !$('picker').hidden;

let toastTimer;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

// Scroll ayahs that overflow in step with the recitation.
player.addEventListener('timeupdate', () => {
  const slide = currentSlide;
  const overflow = Number(slide?.dataset.overflow || 0);
  if (!overflow || !player.duration) return;
  // With word timings the scroll follows the highlighted word instead.
  if (state.highlight && karaoke?.slide === slide && karaoke.times) return;
  const t = player.currentTime / player.duration;
  const frac = Math.min(1, Math.max(0, (t - 0.08) / 0.84));
  slide.querySelector('.ayah').style.transform = `translateY(${-overflow * frac}px)`;
});

// ---------- audio ----------
function currentUrl() {
  return audioUrl(state.reciter, state.surah, state.ayah);
}

function playCurrent() {
  const url = currentUrl();
  if (player.src !== url) player.src = url;
  else player.currentTime = 0;
  player.playbackRate = state.rate; // loading a new src resets the rate
  player.play().catch((err) => {
    if (err.name === 'NotAllowedError') {
      toast('Tap or press a key to allow audio');
      state.playing = false;
      broadcast();
    }
  });
  const n = nextPos(state);
  if (n) preloader.src = audioUrl(state.reciter, n.surah, n.ayah);
  renderStatus();
}

player.addEventListener('playing', renderStatus);
player.addEventListener('waiting', renderStatus);
player.addEventListener('pause', renderStatus);
player.addEventListener('error', () => {
  if (!player.getAttribute('src')) return;
  state.playing = false;
  toast('Could not load recitation audio');
  renderStatus();
  broadcast();
});
player.addEventListener('ended', () => {
  if (!state.playing) return;
  if (state.repeat === 'ayah') { playCurrent(); return; }
  const n = nextPos(state);
  if (state.repeat === 'surah' && (!n || n.surah !== state.surah)) {
    go({ surah: state.surah, ayah: firstAyah(state.surah) }, 1);
    return;
  }
  if (!n) { // end of the Quran
    state.playing = false;
    toast('صدق الله العظيم');
    renderStatus();
    broadcast();
    return;
  }
  go(n, 1);
});

// ---------- state changes ----------
function go(pos, dir = 0) {
  if (!pos) return;
  state.surah = pos.surah;
  state.ayah = pos.ayah;
  save();
  render(dir);
  if (state.playing) playCurrent();
  else player.removeAttribute('src');
  broadcast();
}

function setPlaying(on) {
  state.playing = on;
  if (on) {
    if (player.getAttribute('src') && player.src === currentUrl() && !player.ended) {
      player.play().catch(() => {});
    } else {
      playCurrent();
    }
  } else {
    player.pause();
  }
  renderStatus();
  broadcast();
}

function handle(msg) {
  if (!msg || typeof msg !== 'object') return;
  switch (msg.type) {
    case 'cmd':
      switch (msg.action) {
        case 'next': go(nextPos(state), 1); break;
        case 'prev': go(prevPos(state), -1); break;
        case 'toggle': setPlaying(!state.playing); break;
        case 'play': setPlaying(true); break;
        case 'pause': setPlaying(false); break;
        case 'nextSurah':
          if (state.surah < 114) go({ surah: state.surah + 1, ayah: firstAyah(state.surah + 1) }, 1);
          break;
        case 'prevSurah':
          if (state.surah > 1) go({ surah: state.surah - 1, ayah: firstAyah(state.surah - 1) }, -1);
          break;
        case 'mute':
          state.muted = !state.muted;
          applyMute();
          toast(state.muted ? 'Muted' : 'Sound on');
          save();
          renderStatus();
          broadcast();
          break;
        case 'theme':
          handle({ type: 'settings', theme: state.theme === 'dark' ? 'light' : 'dark' });
          break;
        case 'picker':
          if (pickerOpen()) closePicker(); else openPicker();
          break;
        case 'faster': stepRate(1); break;
        case 'slower': stepRate(-1); break;
      }
      break;
    case 'goto':
      closePicker();
      go(validPos(msg.surah, msg.ayah), 0);
      break;
    case 'settings':
      if (msg.reciter && RECITERS.some((r) => r.id === msg.reciter) && msg.reciter !== state.reciter) {
        state.reciter = msg.reciter;
        toast(reciterName(state.reciter));
        if (state.playing) playCurrent();
        render(0); // new audio files and word timings for the same ayah
      }
      if (typeof msg.highlight === 'boolean' && msg.highlight !== state.highlight) {
        state.highlight = msg.highlight;
        if (!state.highlight && karaoke) {
          karaoke.spans[litWord]?.classList.remove('on');
          litWord = -1;
        }
        startKaraoke();
      }
      if (['off', 'ayah', 'surah'].includes(msg.repeat)) state.repeat = msg.repeat;
      if (typeof msg.muted === 'boolean' && msg.muted !== state.muted) {
        state.muted = msg.muted;
        applyMute();
        toast(state.muted ? 'Muted' : 'Sound on');
      }
      if (msg.rate !== undefined) setRate(Number(msg.rate));
      if (['dark', 'light'].includes(msg.theme)) {
        state.theme = msg.theme;
        applyTheme();
      }
      save();
      renderStatus();
      broadcast();
      break;
    case 'getState':
      broadcast();
      break;
  }
}

// ---------- transport ----------
let castContext = null;
const devChannel = DEV && 'BroadcastChannel' in window ? new BroadcastChannel('iqraa-dev') : null;
// ?relay=<token>: take commands from server.mjs on the laptop (no Cast registration needed).
const RELAY = params.get('relay');

// Long-poll (works through tunnels that buffer streaming responses).
async function startRelay() {
  let since = -1;
  for (;;) {
    try {
      const res = await fetch(`../relay/poll?token=${encodeURIComponent(RELAY)}&since=${since}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`relay ${res.status}`);
      const { seq, cmds } = await res.json();
      if (since < 0) broadcast(); // first contact: tell the controller where we are
      since = seq;
      for (const cmd of cmds) handle(cmd);
    } catch {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

function publicState() {
  const ch = chapter(state.surah);
  return {
    ...state,
    verses: ch.verses_count,
    nameAr: ch.name_arabic,
    nameEn: ch.name_simple,
  };
}

function broadcast() {
  const msg = { type: 'state', state: publicState() };
  devChannel?.postMessage(msg);
  if (RELAY) {
    fetch(`../relay/state?token=${encodeURIComponent(RELAY)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(msg),
    }).catch(() => {});
  }
  if (castContext) {
    try { castContext.sendCustomMessage(NAMESPACE, undefined, msg); } catch { /* no senders */ }
  }
}

function startCast() {
  const framework = window.cast?.framework;
  if (!framework) { toast('Cast receiver SDK failed to load'); return; }
  castContext = framework.CastReceiverContext.getInstance();
  castContext.addCustomMessageListener(NAMESPACE, (e) => handle(e.data));
  castContext.addEventListener(framework.system.EventType.SENDER_CONNECTED, broadcast);
  const options = new framework.CastReceiverOptions();
  options.customNamespaces = { [NAMESPACE]: framework.system.MessageType.JSON };
  options.disableIdleTimeout = true;      // stay on screen while paused
  options.skipPlayersLoad = true;         // we use a plain <audio>, not the media player
  options.touchScreenOptimizedApp = true; // smart-display touch input
  castContext.start(options);
}

// ---------- local input (Hub touchscreen, dev keyboard) ----------
function bindLocalInput() {
  let start = null;
  addEventListener('pointerdown', (e) => {
    // The picker and the surah-name button handle their own taps.
    start = e.target.closest('#picker, #surahAr, .icon-btn') ? null : { x: e.clientX, y: e.clientY };
  });
  addEventListener('pointerup', (e) => {
    if (!start) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    start = null;
    if (Math.hypot(dx, dy) < 30) return handle({ type: 'cmd', action: 'toggle' });
    // RTL page turn: swipe right (or up) = next, swipe left (or down) = previous.
    const next = Math.abs(dx) > Math.abs(dy) ? dx > 0 : dy < 0;
    handle({ type: 'cmd', action: next ? 'next' : 'prev' });
  });
  addEventListener('keydown', (e) => {
    const action = {
      ArrowRight: 'next', ArrowDown: 'next', PageDown: 'next',
      ArrowLeft: 'prev', ArrowUp: 'prev', PageUp: 'prev',
      ' ': 'toggle', Enter: 'toggle', MediaPlayPause: 'toggle',
      MediaTrackNext: 'next', MediaTrackPrevious: 'prev',
      n: 'nextSurah', p: 'prevSurah',
      m: 'mute', AudioVolumeMute: 'mute', t: 'theme', s: 'picker',
      '+': 'faster', '=': 'faster', '-': 'slower',
    }[e.key];
    if (pickerOpen() && action !== 'picker') {
      if (e.key === 'Escape') closePicker();
      return;
    }
    if (action) { e.preventDefault(); handle({ type: 'cmd', action }); }
  });
}

// ---------- boot ----------
async function boot() {
  if (!DEV) startCast(); // start early so the Cast session doesn't time out
  chapters = await fetch(`${DATA}chapters.json`).then((r) => r.json());
  loadSaved();
  if (params.has('s')) { state.surah = params.get('s'); state.ayah = params.get('a') ?? 1; }
  if (['dark', 'light'].includes(params.get('theme'))) state.theme = params.get('theme');
  Object.assign(state, validPos(state.surah, state.ayah));
  if (!RATES.includes(state.rate)) state.rate = 1;
  applyTheme();
  applyMute();
  applyRate();
  buildPicker();
  bismillahText = (await getSurah(1))[0];

  // Wait for the Quran font so the first fit measures the right glyphs.
  await Promise.race([
    document.fonts?.load('48px "Amiri Quran"', 'بسم'),
    new Promise((r) => setTimeout(r, 4000)),
  ]).catch(() => {});

  bindLocalInput();
  devChannel?.addEventListener('message', (e) => handle(e.data));
  if (RELAY) startRelay();
  addEventListener('resize', () => currentSlide && fit(currentSlide));
  // If the Quran font arrives after the first fit, re-measure with the real glyphs.
  document.fonts?.addEventListener('loadingdone', () => currentSlide && fit(currentSlide));

  await render(0);
  broadcast();
  if (params.has('autoplay')) setPlaying(true);
  if (DEV && params.has('picker')) openPicker();
}

boot().catch((err) => {
  console.error(err);
  toast(`Failed to start: ${err.message}`);
});
