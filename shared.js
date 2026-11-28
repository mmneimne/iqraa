// Shared between the controller (phone) and the receiver (Nest Hub).

// Paste the App ID you get from https://cast.google.com/publish after
// registering the receiver URL (…/receiver/). Until then the controller
// runs in "local preview" mode only.
export const CAST_APP_ID = '9D4E78E6';

// Custom Cast message channel used by controller <-> receiver.
export const NAMESPACE = 'urn:x-cast:com.iqraa.quran';

// Per-ayah MP3s: https://everyayah.com/data/<reciter>/<SSS><AAA>.mp3
export const AUDIO_BASE = 'https://everyayah.com/data/';

export const RECITERS = [
  { id: 'Alafasy_128kbps', name: 'Mishary Alafasy' },
  { id: 'Husary_128kbps', name: 'Mahmoud Khalil Al-Husary' },
  { id: 'Abdul_Basit_Murattal_192kbps', name: 'Abdul Basit (Murattal)' },
  { id: 'Minshawy_Murattal_128kbps', name: 'Al-Minshawi (Murattal)' },
  { id: 'Abdurrahmaan_As-Sudais_192kbps', name: 'Abdurrahman As-Sudais' },
  { id: 'Saood_ash-Shuraym_128kbps', name: 'Saud Ash-Shuraim' },
  { id: 'Maher_AlMuaiqly_64kbps', name: 'Maher Al-Muaiqly' },
  { id: 'Yasser_Ad-Dussary_128kbps', name: 'Yasser Ad-Dossari' },
  { id: 'Hudhaify_128kbps', name: 'Ali Al-Hudhaify' },
  { id: 'Ghamadi_40kbps', name: 'Saad Al-Ghamdi' },
];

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
export function audioUrl(reciter, surah, ayah) {
  const [s, a] = ayah === 0 ? [1, 1] : [surah, ayah];
  return `${AUDIO_BASE}${reciter}/${pad3(s)}${pad3(a)}.mp3`;
}

export const pad3 = (n) => String(n).padStart(3, '0');

export const toArabicDigits = (n) =>
  String(n).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);

export const reciterName = (id) =>
  (RECITERS.find((r) => r.id === id) || { name: id }).name;
