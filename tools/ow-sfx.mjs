// Игровые звуки героев Overwatch (выстрелы, удары, способности).
// Распаковываем стандартный облик героя (DataTool extract-unlocks) и раскладываем звуки по группам
// (одна группа .02C = один звук с вариациями). Какой группе какая способность — tools/ow-sounds.mjs.
//
// Запуск: node tools/ow-sfx.mjs [Герой ...]   (без аргументов — все герои; готовые пропускаются)
// Результат: tools/cache/ow/sfx/<id>/<группа>/*.ogg и tools/cache/ow/sfx/<id>/index.json

import { readFile, writeFile, mkdir, readdir, copyFile, rm, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, 'tools', 'cache', 'ow');
const DT = join(ROOT, 'tools', 'datatool', 'DataTool.exe');
const OW = process.env.OW_DIR || 'C:\\Program Files (x86)\\Overwatch';
const SFX = join(CACHE, 'sfx');
const PER_GROUP = 6; // вариаций звука на группу

const slug = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

// Длительность ogg vorbis: позиция последней страницы / частота
export function oggSeconds(buf) {
  const v = buf.indexOf(Buffer.from('\x01vorbis', 'latin1'));
  const rate = v >= 0 ? buf.readUInt32LE(v + 12) : 48000;
  const last = buf.lastIndexOf(Buffer.from('OggS', 'latin1'));
  if (last < 0 || !rate) return 0;
  const g = Number(buf.readBigInt64LE(last + 6));
  return g > 0 ? Math.round(g / rate * 100) / 100 : 0;
}

async function walk(dir, out = []) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await walk(p, out); else out.push(p);
  }
  return out;
}

async function hero(name) {
  const id = slug(name), dst = join(SFX, id);
  if (existsSync(join(dst, 'index.json'))) return console.log(`${name}: уже есть`);
  const tmp = join(CACHE, 'sfx_tmp');
  await rm(tmp, { recursive: true, force: true });
  const t = Date.now();
  await run(DT, [OW, '--language=enUS', 'extract-unlocks', tmp, `${name}|skin=Overwatch`], { maxBuffer: 1 << 28 });
  const oggs = existsSync(tmp) ? (await walk(tmp)).filter(f => f.endsWith('.ogg')) : [];
  // Группа = папка *.02C; откуда она: Effects (эффекты героя), Entities/<имя> (объекты: снаряды, турели), Models (анимации)
  const groups = new Map();
  for (const f of oggs) {
    const parts = relative(tmp, f).split(sep);
    const gi = parts.findIndex(p => /\.02C$/i.test(p));
    if (gi < 0) continue;
    const gid = parts[gi].replace(/\.02C$/i, '');
    const skinAt = parts.indexOf('Skin');
    const where = parts.slice(skinAt + 3, gi).filter(p => !/^[0-9A-F]{12}(\.[0-9A-F]{3})?$/i.test(p) && p !== 'Sounds').join('/');
    const g = groups.get(gid) ?? { id: gid, where: new Set(), files: new Set() };
    g.where.add(where); g.files.add(f);
    groups.set(gid, g);
  }
  await mkdir(dst, { recursive: true });
  const index = [];
  for (const g of groups.values()) {
    // Один и тот же файл лежит в нескольких местах (Effects и Entities) — берём разные по имени
    const byName = new Map();
    for (const f of [...g.files].sort()) byName.set(f.split(sep).pop(), f);
    g.files = new Set(byName.values());
    // В индекс — все вариации (имя и длительность): по ним видно общие для нескольких героев файлы.
    // Копируем до PER_GROUP файлов нормальной длины; короткие «стуки» — только если других нет.
    const all = [...g.files].map(f => ({ f, name: f.split(sep).pop(), sec: oggSeconds(readFileSync(f)) }));
    const normal = all.filter(x => x.sec >= 0.4 && x.sec <= 12);
    const saved = [];
    for (const x of (normal.length ? normal : all).slice(0, PER_GROUP)) {
      await mkdir(join(dst, g.id), { recursive: true });
      await copyFile(x.f, join(dst, g.id, x.name));
      saved.push({ file: `${g.id}/${x.name}`, sec: x.sec });
    }
    index.push({ id: g.id, where: [...g.where].sort(), variants: g.files.size, files: saved, all: all.map(x => [x.name, x.sec]) });
  }
  await writeFile(join(dst, 'index.json'), JSON.stringify({ hero: name, groups: index }));
  await rm(tmp, { recursive: true, force: true });
  console.log(`${name}: групп ${index.length}, ${((Date.now() - t) / 1000) | 0} с`);
}

// Докопировать выбранные файлы (sounds_auto.json от tools/ow-sounds.mjs), которых нет в кэше:
// при первой распаковке ещё не известно, какие вариации свои у героя, а какие общие с другими.
export async function fillMissing(auto) {
  for (const [id, r] of Object.entries(auto)) {
    const want = [r.weapon, ...Object.values(r.abilities)].filter(Boolean)
      .flatMap(s => s.files.map(f => ({ group: s.group, f }))).filter(x => !existsSync(join(SFX, id, x.group, x.f)));
    if (!want.length) continue;
    const name = JSON.parse(await readFile(join(SFX, id, 'index.json'), 'utf8')).hero;
    const tmp = join(CACHE, 'sfx_tmp');
    await rm(tmp, { recursive: true, force: true });
    await run(DT, [OW, '--language=enUS', 'extract-unlocks', tmp, `${name}|skin=Overwatch`], { maxBuffer: 1 << 28 });
    const found = new Map();
    for (const f of existsSync(tmp) ? await walk(tmp) : []) {
      const parts = f.split(sep), gi = parts.findIndex(p => /\.02C$/i.test(p));
      if (gi >= 0) found.set(parts[gi].replace(/\.02C$/i, '') + '/' + parts.at(-1), f);
    }
    let n = 0;
    for (const x of want) {
      const src = found.get(`${x.group}/${x.f}`); if (!src) continue;
      await mkdir(join(SFX, id, x.group), { recursive: true });
      await copyFile(src, join(SFX, id, x.group, x.f)); n++;
    }
    await rm(tmp, { recursive: true, force: true });
    console.log(`${name}: докопировано ${n} из ${want.length}`);
  }
}

async function main() {
  const en = JSON.parse(await readFile(join(CACHE, 'heroes_enUS.json'), 'utf8'));
  const all = Object.values(en).filter(h => h.IsHero && ['Tank', 'Damage', 'Support'].includes(h.Class) && h.Loadouts?.some(l => l.Category === 'UltimateAbility')).map(h => h.Name);
  const want = process.argv.slice(2);
  const list = want.length ? all.filter(n => want.some(w => w.toLowerCase() === n.toLowerCase())) : all;
  for (const n of list) {
    try { await hero(n); } catch (e) { console.warn(`! ${n}: ${e.message.split('\n')[0]}`); }
  }
  // Общие звуки: группа, которая есть у многих героев, — не про способности конкретного героя
  const seen = new Map();
  const dirs = (await readdir(SFX, { withFileTypes: true })).filter(d => d.isDirectory());
  for (const d of dirs) {
    const p = join(SFX, d.name, 'index.json');
    if (!existsSync(p)) continue;
    for (const g of JSON.parse(await readFile(p, 'utf8')).groups) seen.set(g.id, (seen.get(g.id) ?? 0) + 1);
  }
  await writeFile(join(SFX, 'shared.json'), JSON.stringify(Object.fromEntries([...seen].filter(([, n]) => n >= 3))));
  console.log(`Готово. Общих групп (у 3+ героев): ${[...seen.values()].filter(n => n >= 3).length}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch(e => { console.error(e); process.exit(1); });
