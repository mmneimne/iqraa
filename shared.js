// Shared between the controller (phone) and the receiver (Nest Hub).

// Paste the App ID you get from https://cast.google.com/publish after
// registering the receiver URL (…/receiver/). Until then the controller
// runs in "local preview" mode only.
export const CAST_APP_ID = '9D4E78E6';

// Custom Cast message channel used by controller <-> receiver.
export const NAMESPACE = 'urn:x-cast:com.iqraa.quran';

// Per-ayah MP3s: <base><SSS><AAA>.mp3. Default base: everyayah.com/data/<id>/
export const AUDIO_BASE = 'https://everyayah.com/data/';
const QC = 'https://verses.quran.com/';
const MIRROR = 'https://mirrors.quranicaudio.com/everyayah/';

// `qc` = quran.com recitation id with word timings (data/timings/<qc>/<surah>.json).
// Those reciters must use the exact audio files the timings were measured on.
export const RECITERS = [
  { id: 'Alafasy_128kbps', name: 'Mishary Alafasy', qc: 7, base: `${QC}Alafasy/mp3/` },
  { id: 'Husary_128kbps', name: 'Mahmoud Khalil Al-Husary', qc: 6, base: `${MIRROR}Husary_64kbps/` },
  { id: 'Husary_Muallim', name: 'Al-Husary (Muallim, teaching)', qc: 12, base: `${MIRROR}Husary_Muallim_128kbps/` },
  { id: 'Abdul_Basit_Murattal_192kbps', name: 'Abdul Basit (Murattal)', qc: 2, base: `${QC}AbdulBaset/Murattal/mp3/` },
  { id: 'Minshawy_Murattal_128kbps', name: 'Al-Minshawi (Murattal)', qc: 9, base: `${QC}Minshawi/Murattal/mp3/` },
  { id: 'Saood_ash-Shuraym_128kbps', name: 'Saud Ash-Shuraim', qc: 10, base: `${QC}Shuraym/mp3/` },
  { id: 'Shatri', name: 'Abu Bakr Al-Shatri', qc: 4, base: `${QC}Shatri/mp3/` },
  { id: 'Rifai', name: 'Hani Ar-Rifai', qc: 5, base: `${QC}Rifai/mp3/` },
  { id: 'Tablawi', name: 'Mohamed Al-Tablawi', qc: 11, base: `${MIRROR}Mohammad_al_Tablaway_128kbps/` },
  // No word timings for these (audio only):
  { id: 'Abdurrahmaan_As-Sudais_192kbps', name: 'Abdurrahman As-Sudais' },
  { id: 'Maher_AlMuaiqly_64kbps', name: 'Maher Al-Muaiqly' },
  { id: 'Yasser_Ad-Dussary_128kbps', name: 'Yasser Ad-Dossari' },
  { id: 'Hudhaify_128kbps', name: 'Ali Al-Hudhaify' },
  { id: 'Ghamadi_40kbps', name: 'Saad Al-Ghamdi' },
];
export const reciter = (id) => RECITERS.find((r) => r.id === id);

// Split an ayah into words the way quran.com's word timings count them:
// tokens with no Arabic letter (pause marks like ۚ ۖ ۗ, sajda ۩) belong to the
// preceding word; a leading one (the ۞ hizb-quarter mark) to the first word.
const LETTER = /[ء-يٱ-ۓۺ-ۼ]/;
export function splitWords(text) {
  const words = [];
  let lead = '';
  for (const tok of text.trim().split(/\s+/)) {
    if (LETTER.test(tok)) { words.push(lead + tok); lead = ''; }
    else if (words.length) words[words.length - 1] += ` ${tok}`;
    else lead += `${tok} `;
  }
  if (lead) words.push(lead.trim());
  return words;
}

// Commands the controller can send: { type: 'cmd', action }
export const ACTIONS = {
  next: 'Next ayah',
  prev: 'Previous ayah',
  toggle: 'Play / pause',
  nextSurah: 'Next surah',
  prevSurah: 'Previous surah',
  mute: 'Mute / unmute',
  theme: 'Dark / light theme',
  picker: 'Surah picker on Hub',
  faster: 'Faster',
  slower: 'Slower',
};

// Recitation speeds (pitch is preserved by the browser).
export const RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
export const formatRate = (r) => `${r}×`;

// Ayah 0 means the bismillah slide shown before a surah; it uses 1:1 audio.
export function audioUrl(reciterId, surah, ayah) {
  const [s, a] = ayah === 0 ? [1, 1] : [surah, ayah];
  const base = reciter(reciterId)?.base || `${AUDIO_BASE}${reciterId}/`;
  return `${base}${pad3(s)}${pad3(a)}.mp3`;
}

export const pad3 = (n) => String(n).padStart(3, '0');

export const toArabicDigits = (n) =>
  String(n).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);

export const reciterName = (id) =>
  (RECITERS.find((r) => r.id === id) || { name: id }).name;
