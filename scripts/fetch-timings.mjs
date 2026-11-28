// Downloads per-word recitation timings from api.quran.com into
// data/timings/<recitation>/<surah>.json for every reciter in shared.js that
// has a `qc` id.  Each file is an array (one entry per ayah) of flat
// [wordIndex, startMs, endMs, ...] triples, or null where the timings don't
// line up with our text's words.   Usage: node scripts/fetch-timings.mjs
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { RECITERS, splitWords } from '../shared.js';

const API = 'https://api.quran.com/api/v4';
const DATA = new URL('../data/', import.meta.url);
const HEADERS = { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' };

async function getJson(url, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: HEADERS });
      if (!res.ok) throw new Error(`${res.status}`);
      return await res.json();
    } catch (err) {
      if (i >= tries) throw new Error(`${url}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 1500 * i));
    }
  }
}

const chapters = JSON.parse(await readFile(new URL('chapters.json', DATA)));
const texts = await Promise.all(chapters.map(async (c) =>
  JSON.parse(await readFile(new URL(`surah/${c.id}.json`, DATA)))));

const jobs = [];
for (const r of RECITERS.filter((r) => r.qc)) {
  await mkdir(new URL(`timings/${r.qc}/`, DATA), { recursive: true });
  for (const c of chapters) jobs.push({ r, c });
}

const stats = new Map(); // qc -> { ok, bad }
let done = 0;
async function worker() {
  for (let job; (job = jobs.shift()); ) {
    const { r, c } = job;
    const files = [];
    for (let page = 1; page; ) {
      const d = await getJson(`${API}/recitations/${r.qc}/by_chapter/${c.id}?fields=segments&per_page=50&page=${page}`);
      files.push(...d.audio_files);
      page = d.pagination?.next_page || 0;
    }
    const byAyah = new Map(files.map((f) => [Number(f.verse_key.split(':')[1]), f.segments || []]));
    const st = stats.get(r.qc) || { ok: 0, bad: 0 };
    const out = texts[c.id - 1].map((text, i) => {
      const segs = (byAyah.get(i + 1) || [])
        .filter((s) => Array.isArray(s) && s.length >= 4 && s.slice(0, 4).every(Number.isFinite));
      const words = splitWords(text).length;
      const maxWord = Math.max(0, ...segs.map((s) => s[1]));
      if (!segs.length || maxWord !== words) { st.bad++; return null; }
      st.ok++;
      return segs.flatMap(([w, , start, end]) => [w, start, end]);
    });
    stats.set(r.qc, st);
    await writeFile(new URL(`timings/${r.qc}/${c.id}.json`, DATA), JSON.stringify(out));
    process.stdout.write(`\r${++done} files`);
  }
}
await Promise.all(Array.from({ length: 6 }, worker));
console.log();
for (const r of RECITERS.filter((r) => r.qc)) {
  const s = stats.get(r.qc);
  console.log(`${r.name.padEnd(32)} qc=${String(r.qc).padStart(2)}  ayahs with timings: ${s.ok}/${s.ok + s.bad}`);
}
