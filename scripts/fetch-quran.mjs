// Downloads the Uthmani Quran text from api.quran.com into data/ so the
// app is fully static at runtime.  Usage: node scripts/fetch-quran.mjs
import { mkdir, writeFile } from 'node:fs/promises';

const API = 'https://api.quran.com/api/v4';
const OUT = new URL('../data/', import.meta.url);

async function getJson(url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return await res.json();
    } catch (err) {
      if (i >= tries) throw new Error(`${url}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 1000 * i));
    }
  }
}

await mkdir(new URL('surah/', OUT), { recursive: true });

const { chapters } = await getJson(`${API}/chapters?language=en`);
const slim = chapters.map((c) => ({
  id: c.id,
  name_arabic: c.name_arabic,
  name_simple: c.name_simple,
  translated: c.translated_name.name,
  verses_count: c.verses_count,
  bismillah_pre: c.bismillah_pre,
  revelation_place: c.revelation_place,
}));
await writeFile(new URL('chapters.json', OUT), JSON.stringify(slim));

let done = 0;
const queue = [...slim];
async function worker() {
  for (let c; (c = queue.shift()); ) {
    const { verses } = await getJson(
      `${API}/quran/verses/uthmani?chapter_number=${c.id}`,
    );
    if (verses.length !== c.verses_count) {
      throw new Error(`Surah ${c.id}: got ${verses.length}, expected ${c.verses_count}`);
    }
    verses.sort((a, b) => Number(a.verse_key.split(':')[1]) - Number(b.verse_key.split(':')[1]));
    await writeFile(
      new URL(`surah/${c.id}.json`, OUT),
      JSON.stringify(verses.map((v) => v.text_uthmani)),
    );
    process.stdout.write(`\r${++done}/114 surahs`);
  }
}
await Promise.all(Array.from({ length: 6 }, worker));
console.log(`\nWrote ${new URL('.', OUT).pathname}`);
