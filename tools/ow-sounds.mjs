// Какой звук у какого оружия и способности Overwatch — автоматически, по игровым скриптам.
// У звуков в файлах игры нет названий, но у каждой способности есть свой скрипт (statescript graph),
// а скрипт ссылается на эффекты со звуками. Надстройка tools/ow-hook/OwSounds.cs читает это через библиотеки DataTool,
// здесь звуковые группы распределяются по способностям:
//   * группа, которая встречается у нескольких героев, — общая (шаги, попадания), не годится;
//   * группа из скрипта одной способности — её; из общего скрипта (например, винтовка + ракеты) — той способности,
//     рядом с узлами которой она чаще встречается; ничья — основному оружию;
//   * выстрел — группа с наибольшим числом вариаций (стреляют часто, поэтому вариаций много), способность — самая «своя».
// Нужны распакованные звуки героев: node tools/ow-sfx.mjs (tools/cache/ow/sfx/<герой>/).
//
// Запуск: node tools/ow-sounds.mjs  →  tools/cache/ow/sounds_auto.json  ({id: {weapon: {group, files}, abilities: {EN: {group, files}}}})
// Компилятор C# — штатный в Windows (.NET Framework csc.exe), ничего ставить не нужно.

import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, 'tools', 'cache', 'ow');
const DTDIR = join(ROOT, 'tools', 'datatool');
const OW = process.env.OW_DIR || 'C:\\Program Files (x86)\\Overwatch';
const CSC = join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const SFX = join(CACHE, 'sfx');
export const AUTO = join(CACHE, 'sounds_auto.json');
const PER_SOUND = 6; // вариаций одного звука в игре

// 1. Собрать надстройку и выгрузить скрипты героев (≈30 с)
async function dumpGraphs() {
  const out = join(CACHE, 'graphs.json');
  if (existsSync(out) && !process.argv.includes('--refresh')) return out;
  const dir = join(CACHE, 'hook'); await mkdir(dir, { recursive: true });
  const dll = join(dir, 'OwSounds.dll');
  const refs = ['System.Private.CoreLib', 'System.Runtime', 'System.Collections', 'System.Console'].map(n => `/r:${join(DTDIR, n + '.dll')}`);
  await run(CSC, ['/nologo', '/t:library', '/nostdlib', '/noconfig', ...refs, `/out:${dll}`, join(ROOT, 'tools', 'ow-hook', 'OwSounds.cs')]);
  console.log('Скрипты героев (DataTool + надстройка)...');
  await run(join(DTDIR, 'DataTool.exe'), [OW, '--language=enUS', 'list-heroes', '--json', `--out=${join(dir, 'heroes.json')}`],
    { env: { ...process.env, DOTNET_STARTUP_HOOKS: dll, HOOK_OUT: out }, maxBuffer: 1 << 28 });
  if (!existsSync(out)) throw new Error('надстройка ничего не выгрузила');
  return out;
}

// 2. Распределить звуковые группы по способностям
export async function autoSounds() {
  const file = await dumpGraphs();
  const data = JSON.parse(await readFile(file, 'utf8'));
  const refSnd = JSON.parse(await readFile(file + '.refs.json', 'utf8'));
  const en = JSON.parse(await readFile(join(CACHE, 'heroes_enUS.json'), 'utf8'));
  const playable = Object.keys(en).filter(k => en[k].IsHero && en[k].Loadouts?.some(l => l.Category === 'UltimateAbility'));

  const cache = new Map(); // имя героя → {id, groups}
  for (const id of await readdir(SFX)) {
    const p = join(SFX, id, 'index.json'); if (!existsSync(p)) continue;
    const ix = JSON.parse(await readFile(p, 'utf8'));
    cache.set(ix.hero, { id, groups: new Map(ix.groups.map(g => [g.id + '.02C', g])) });
  }
  // Файл, который лежит у нескольких героев, — общий слой (щелчок затвора, эхо выстрела), а не звук героя
  const fileOwners = new Map();
  for (const { id, groups } of cache.values()) for (const g of groups.values())
    for (const n of g.all ? g.all.map(x => x[0]) : g.files.map(f => f.file.split('/').pop())) (fileOwners.get(n) ?? fileOwners.set(n, new Set()).get(n)).add(id);
  const users = new Map(); // группа → герои
  for (const h of data.filter(h => playable.includes(h.guid)))
    for (const s of new Set(h.graphs.flatMap(g => g.sounds))) (users.get(s) ?? users.set(s, new Set()).get(s)).add(h.name);

  const result = {};
  for (const k of playable) {
    const h = data.find(x => x.guid === k), c = cache.get(en[k].Name);
    if (!h || !c) continue;
    const LO = h.loadouts.filter(l => ['Weapon', 'Ability', 'UltimateAbility'].includes(l.category));
    const loSet = new Set(LO.map(l => l.guid));
    const prim = LO.find(l => l.category === 'Weapon');
    const score = new Map();
    const add = (s, lo, w) => { const m = score.get(s) ?? score.set(s, new Map()).get(s); m.set(lo, (m.get(lo) ?? 0) + w); };
    for (const g of h.graphs) {
      const gl = [...new Set(g.refs.filter(r => loSet.has(r)))];
      if (gl.length === 1) for (const s of g.sounds) add(s, gl[0], 3);
      for (const n of g.nodes) {
        const nl = [...new Set(n.tr.filter(r => loSet.has(r)))];
        if (!nl.length) continue;
        for (const e of new Set([...n.tr, ...n.r].filter(r => r.endsWith('.00D'))))
          for (const s of refSnd[e] ?? []) for (const l of nl) add(s, l, 1 / nl.length);
      }
    }
    const info = (s, sc) => {
      const g = c.groups.get(s); if (!g) return null;
      // свои файлы нормальной длины: без коротких «стуков» (< 0,4 с), длинного фона и общих с другими героями
      const all = g.all ?? g.files.map(f => [f.file.split('/').pop(), f.sec]);
      const good = all.filter(([n, sec]) => sec >= 0.15 && sec <= 12 && fileOwners.get(n).size === 1)
        .sort((a, b) => b[1] - a[1]).slice(0, PER_SOUND); // самые длинные из своих: короткие — щелчки
      return { id: g.id, v: g.variants, sec: good.length ? good.reduce((a, x) => a + x[1], 0) / good.length : 0, sc, files: good.map(x => x[0]) };
    };
    const own = new Map(LO.map(l => [l.guid, []]));
    for (const [s, m] of score) {
      if (users.get(s)?.size > 1) continue;
      const best = [...m].sort((a, b) => b[1] - a[1]);
      let lo = best[0][0];
      if (best.length > 1 && best[1][1] >= best[0][1]) {
        if (!prim || !best.filter(b => b[1] >= best[0][1]).some(b => b[0] === prim.guid)) continue;
        lo = prim.guid;
      }
      const i = info(s, best[0][1]); if (i) own.get(lo).push(i);
    }
    // Основное оружие без своих групп — берём из скриптов, где оно упомянуто вместе с другими
    if (prim && !own.get(prim.guid).length) {
      const taken = new Set([...own.values()].flat().map(x => x.id + '.02C'));
      for (const s of new Set(h.graphs.filter(g => g.refs.includes(prim.guid)).flatMap(g => g.sounds))) {
        if (taken.has(s) || users.get(s)?.size > 1) continue;
        const i = info(s, 0); if (i) own.get(prim.guid).push(i);
      }
    }
    const pick = (list, weapon) => {
      // слишком короткий щелчок или длинный фон узнать трудно — только если больше ничего нет
      const l = list.filter(x => x.files.length);
      l.sort(weapon ? (a, b) => b.v - a.v || a.sec - b.sec : (a, b) => b.sc - a.sc || b.sec - a.sec);
      return l[0] ? { group: l[0].id, files: l[0].files } : null;
    };
    const r = { weapon: prim ? pick(own.get(prim.guid), true) : null, abilities: {} };
    for (const l of LO) {
      if (r.abilities[l.name]) continue;
      const g = pick(own.get(l.guid), l.category === 'Weapon');
      if (g) r.abilities[l.name] = g;
    }
    result[c.id] = r;
  }
  await writeFile(AUTO, JSON.stringify(result, null, 1));
  return result;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  autoSounds().then(r => {
    const v = Object.values(r);
    console.log(`Готово: ${v.length} героев, выстрел у ${v.filter(x => x.weapon).length}, звуков способностей ${v.reduce((a, x) => a + Object.keys(x.abilities).length, 0)} → ${AUTO}`);
  }).catch(e => { console.error(e); process.exit(1); });
}
