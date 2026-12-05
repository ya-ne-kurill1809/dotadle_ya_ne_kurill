// Сборщик данных Overwatch для «Угадай героя».
//
// Откуда что берётся (всё — из установленной игры, через DataTool из tools/datatool):
//   * список героев, роли, пол, подкласс, способности (RU и EN названия) — list-heroes;
//   * иконки героев и способностей — extract-hero-icons;
//   * озвучка и субтитры (RU и EN) — extract-hero-voice;
//   * музыка меню — extract-music (если распакована);
//   * из tools/ow_heroes.json — прозвища, раса и родина (руками), год выхода — ниже в YEARS.
//
// Запуск из папки проекта:  node tools/collect-ow.mjs
// Распакованное лежит в tools/cache/ow и повторно не распаковывается (--refresh — заново).
// Результат: data/ow.js и assets/ow/ (не в git, как и файлы Доты).

import { readFile, writeFile, mkdir, readdir, copyFile, rm, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { autoSounds } from './ow-sounds.mjs';
import { fillMissing } from './ow-sfx.mjs';

const run = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, 'tools', 'cache', 'ow');
const DT = join(ROOT, 'tools', 'datatool', 'DataTool.exe');
const OUT = join(ROOT, 'assets', 'ow');
const REFRESH = process.argv.includes('--refresh');

const VOICE_LINES = 30; // озвученных реплик на язык
const ULT_LINES = 16;   // реплик ульты на язык
const QUOTES = 40;      // текстовых цитат на язык

// Год выхода героя (дата выхода — по Overwatch Wiki)
const YEARS = {
  2016: ['Reaper', 'Tracer', 'Mercy', 'Hanzo', 'Torbjörn', 'Reinhardt', 'Pharah', 'Winston', 'Widowmaker', 'Bastion', 'Symmetra', 'Zenyatta', 'Genji', 'Roadhog', 'Cassidy', 'Junkrat', 'Zarya', 'Soldier: 76', 'Lúcio', 'D.Va', 'Mei', 'Ana', 'Sombra'],
  2017: ['Orisa', 'Doomfist', 'Moira'],
  2018: ['Brigitte', 'Wrecking Ball', 'Ashe'],
  2019: ['Baptiste', 'Sigma'],
  2020: ['Echo'],
  2022: ['Sojourn', 'Junker Queen', 'Kiriko', 'Ramattra'],
  2023: ['Lifeweaver', 'Illari', 'Mauga'],
  2024: ['Venture', 'Juno', 'Hazard'],
  2025: ['Freja', 'Wuyang', 'Vendetta'],
  2026: ['Domina', 'Emre', 'Anran', 'Mizuki', 'Jetpack Cat', 'Sierra', 'Shion', 'D.Mon', 'Doctrine'],
};
const YEAR = Object.fromEntries(Object.entries(YEARS).flatMap(([y, hs]) => hs.map(h => [h, +y])));

const ROLE = { Tank: 'Танк', Damage: 'Урон', Support: 'Поддержка' };
const GENDER = { Male: 'Мужской', Female: 'Женский' };

// Озвучка: из каких категорий брать реплики
const VOICE_CATS = ['Voicelines', 'HeroSelect', 'Hello', 'Thanks', 'Elimination', 'KillStreak', 'Multikill', 'Respawn', 'Revenge', 'MatchStartTalk', 'MeleeEnemyKilledRemark', 'TeamKill', 'Reward'];
const QUOTE_CATS = ['Voicelines', 'HeroSelect', 'Elimination', 'KillStreak', 'Respawn', 'Revenge', 'MatchStartTalk', 'MatchTalk', 'Multikill'];

const exists = p => existsSync(p);
const fsName = s => s.replace(/[:*?"<>|]/g, '_'); // так DataTool называет папки («Soldier_ 76»)
const norm = s => s.toLowerCase().replace(/ё/g, 'е').replace(/[\s\-'’.,!?…"«»:;()]/g, '');
const slug = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

async function dt(...argv) {
  const { stdout } = await run(DT, [findOw(), ...argv], { maxBuffer: 1 << 28 });
  return stdout;
}
function findOw() {
  if (process.env.OW_DIR) return process.env.OW_DIR;
  for (const p of ['C:\\Program Files (x86)\\Overwatch', 'C:\\Program Files\\Overwatch', 'D:\\Overwatch', 'D:\\Games\\Overwatch'])
    if (exists(join(p, '.build.info'))) return p;
  throw new Error('Не нашёл Overwatch. Укажите папку игры в переменной OW_DIR.');
}

// Размер PNG по заголовку (IHDR)
function pngSize(buf) { return buf.length > 24 && buf.toString('ascii', 1, 4) === 'PNG' ? [buf.readUInt32BE(16), buf.readUInt32BE(20)] : [0, 0]; }

// Строки озвучки: GUID → {file, text, cat, criteria}
async function voiceLines(lang, folder) {
  const base = join(CACHE, `voice_${lang}`, 'HeroVoice', fsName(folder));
  const out = new Map();
  if (!exists(base)) return out;
  for (const cat of await readdir(base)) {
    const dir = join(base, cat);
    if (!(await stat(dir)).isDirectory()) continue;
    for (const f of await readdir(dir)) {
      if (!f.endsWith('.ogg')) continue;
      const guid = f.slice(0, 12);
      const txt = join(dir, f.replace(/\.ogg$/, '.txt'));
      const cr = join(dir, guid + '.0B2-criteria.txt');
      const read = p => exists(p) ? decode(readFileSync(p)).replace(/\s+/g, ' ').trim() : '';
      const text = read(txt) || f.replace(/^[^-]+-/, '').replace(/\.ogg$/, '');
      out.set(guid + ':' + cat, { guid, file: join(dir, f), text, cat, lang, criteria: read(cr) });
    }
  }
  return out;
}

// Субтитры DataTool — UTF-16LE (кириллица: второй байт 0x04, латиница: 0x00), иногда UTF-8
function decode(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.toString('utf16le', 2);
  if (buf[0] === 0xef && buf[1] === 0xbb) return buf.toString('utf8', 3);
  let hi = 0; for (let i = 1; i < buf.length; i += 2) if (buf[i] === 0 || buf[i] === 4) hi++;
  return buf.length % 2 === 0 && hi >= buf.length / 4 ? buf.toString('utf16le') : buf.toString('utf8');
}
// Ремарки в скобках («(Смеется.)») убираем, «_» в конце — это «?» из имени файла
function cleanText(t) { return t.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').replace(/_$/, '?').replace(/^[\s.,!…–-]+/, '').trim(); }
const isStage = t => /^\(.*\)\.?$/.test(t); // «(Смеётся.)» — ремарка, не фраза
const words = t => t.split(' ').filter(w => /[\p{L}\d]/u.test(w)).length;

function seeded(arr, seedStr) {
  let s = [...seedStr].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

async function main() {
  if (!exists(DT)) throw new Error('Нет tools/datatool/DataTool.exe — скачайте toolchain-release.zip с github.com/overtools/OWLib/releases.');
  await mkdir(CACHE, { recursive: true });

  // 1. Список героев
  const heroesJson = {};
  for (const lang of ['enUS', 'ruRU']) {
    const p = join(CACHE, `heroes_${lang}.json`);
    if (REFRESH || !exists(p)) { console.log(`list-heroes ${lang}...`); await dt(`--language=${lang}`, 'list-heroes', '--json', `--out=${p}`); }
    heroesJson[lang] = JSON.parse(await readFile(p, 'utf8'));
  }
  // 2. Иконки и озвучка
  if (REFRESH || !exists(join(CACHE, 'icons', 'HeroIcons'))) { console.log('extract-hero-icons...'); await dt('--language=enUS', 'extract-hero-icons', join(CACHE, 'icons'), 'Tracer'); }
  for (const lang of ['enUS', 'ruRU']) {
    if (REFRESH || !exists(join(CACHE, `voice_${lang}`, 'HeroVoice'))) {
      console.log(`extract-hero-voice ${lang} (несколько минут)...`);
      await dt(`--language=${lang}`, `--speech-language=${lang}`, 'extract-hero-voice', join(CACHE, `voice_${lang}`), '*', '--subtitles-with-sounds');
    }
  }

  const manual = JSON.parse(await readFile(join(ROOT, 'tools', 'ow_heroes.json'), 'utf8'));
  const en = heroesJson.enUS, ru = heroesJson.ruRU;
  const list = Object.keys(en).filter(k => { const h = en[k]; return h.IsHero && ROLE[h.Class] && h.Loadouts?.some(l => l.Category === 'UltimateAbility'); });

  await rm(OUT, { recursive: true, force: true }); // копирование быстрое — собираем начисто, без старых файлов
  await mkdir(OUT, { recursive: true });

  // Иконки способностей, которые встречаются у нескольких героев, — в «Угадай способность» не годятся
  const iconOwners = new Map();
  const heroes = [];
  for (const k of list) {
    const e = en[k], r = ru[k], name = e.Name, ruName = r?.Name || name, id = slug(name);
    const m = manual[name];
    if (!m) console.warn(`! нет ${name} в tools/ow_heroes.json`);
    const dir = join(OUT, id);
    await mkdir(join(dir, 'abilities'), { recursive: true });

    // Иконки героя: квадрат 256 — иконка, 368×500 — портрет
    const idir = join(CACHE, 'icons', 'HeroIcons', fsName(name));
    // Иконка — последний по GUID квадрат 256×256 (нынешний стиль игры, первый — старый крупный план).
    // Портрет — 368×500 (во весь рост), иначе круглый 200×280, иначе 512×512.
    let icon = null, portrait = null;
    if (exists(idir)) {
      const bySize = {};
      for (const f of (await readdir(idir)).sort()) {
        if (!f.endsWith('.png')) continue;
        const [w, h] = pngSize(readFileSync(join(idir, f)));
        (bySize[`${w}x${h}`] ??= []).push(f);
      }
      icon = bySize['256x256']?.at(-1) ?? null;
      portrait = bySize['368x500']?.[0] ?? bySize['200x280']?.[0] ?? bySize['512x512']?.[0] ?? null;
    } else console.warn(`! нет иконок ${name}`);
    if (icon) await copyFile(join(idir, icon), join(dir, 'icon.png'));
    if (portrait) await copyFile(join(idir, portrait), join(dir, 'portrait.png'));

    // Способности: оружие, умения, ульта, пассивки
    const abilities = [], seenNames = new Set();
    e.Loadouts.forEach((l, i) => {
      if (!['Weapon', 'Ability', 'UltimateAbility', 'PassiveAbility'].includes(l.Category)) return;
      if (/^Role:/i.test(l.Name)) return; // общая пассивка роли («Роль: танк») — не способность героя
      if (seenNames.has(l.Name)) return; seenNames.add(l.Name);
      const rl = r?.Loadouts?.[i]?.Category === l.Category ? r.Loadouts[i] : r?.Loadouts?.find(x => x.TextureGUID === l.TextureGUID);
      const tex = l.TextureGUID ? join(idir, 'StatIcons', l.TextureGUID.replace(/\.\w+$/, '') + '.png') : '';
      const byName = join(idir, 'Abilities', l.Name + '.png');
      const src = exists(tex) ? tex : exists(byName) ? byName : null;
      const key = id + '_' + slug(l.Name);
      const ab = { key, name: rl?.Name || l.Name, en: l.Name, ult: l.Category === 'UltimateAbility', kind: { Weapon: 'Оружие', Ability: 'Способность', UltimateAbility: 'Ульта', PassiveAbility: 'Пассивная' }[l.Category], tags: [], src };
      if (src) {
        const hash = createHash('md5').update(readFileSync(src)).digest('hex');
        ab.hash = hash; iconOwners.set(hash, (iconOwners.get(hash) || new Set()).add(id));
      }
      abilities.push(ab);
    });

    // Подкласс
    const sub = r?.Loadouts?.find(l => l.Category === 'Subrole')?.Name?.replace(/^[^:]+:\s*/, '') || '';
    const subrole = sub ? sub[0].toUpperCase() + sub.slice(1) : '';

    // Озвучка: пары RU/EN по GUID (у одной реплики одинаковый GUID в обоих языках)
    const ruLines = await voiceLines('ruRU', ruName), enLines = await voiceLines('enUS', name);
    if (!ruLines.size) console.warn(`! нет русской озвучки ${name} (${ruName})`);
    // Герой называет себя — слишком легко. Слово из одного токена ищем с начала слова («ана» ≠ «банан»).
    const leakWords = [name, ruName, ...(m?.aliases ?? [])].filter(s => norm(s).length >= 3);
    const leak = t => {
      const n = norm(t), ws = t.toLowerCase().replace(/ё/g, 'е').split(/[^\p{L}\d]+/u).filter(Boolean);
      return leakWords.some(a => /\s/.test(a.trim()) ? n.includes(norm(a)) : ws.some(w => w.startsWith(norm(a))));
    };
    const okCrit = c => !c || /^Scripted Event: OverwatchClassic\(\w+\)$/.test(c); // события и праздничные режимы — мимо
    const pick = (map, cats, okText) => {
      const seen = new Set();
      return [...map.values()].filter(l => cats.includes(l.cat) && okCrit(l.criteria)).map(l => ({ ...l, text: cleanText(l.text) }))
        .filter(l => {
          const n = norm(l.text);
          if (!n || seen.has(n) || isStage(l.text) || !okText(l)) return false;
          if (l.lang === 'ruRU' && !/[а-яё]/i.test(l.text)) return false; // в русской озвучке попадаются непереведённые фразы
          seen.add(n); return true;
        });
    };
    const ruText = guid => [...ruLines.values()].find(x => x.guid === guid)?.text;

    const copyVoice = async (lines, lang, sub, max) => {
      const out = [];
      for (const l of seeded(lines, id + lang + sub).slice(0, max)) {
        const fn = `${l.guid}.ogg`;
        await mkdir(join(dir, sub), { recursive: true });
        await copyFile(l.file, join(dir, sub, fn));
        const t = lang === 'en' ? cleanText(ruText(l.guid) || l.text) : l.text;
        out.push({ text: t, textLang: lang === 'en' && ruText(l.guid) ? 'ru' : lang, en: lang === 'en' ? l.text : undefined, file: `assets/ow/${id}/${sub}/${fn}` });
      }
      return out;
    };
    const voiceOk = l => words(l.text) >= 2 && l.text.length <= 140 && !leak(l.text);
    const ultOk = l => words(l.text) >= 1 && l.text.length <= 100;
    const voice = {
      ru: await copyVoice(pick(ruLines, VOICE_CATS, voiceOk), 'ru', 'voice_ru', VOICE_LINES),
      en: await copyVoice(pick(enLines, VOICE_CATS, voiceOk), 'en', 'voice_en', VOICE_LINES),
    };
    const ultLines = {
      ru: await copyVoice(pick(new Map([...ruLines].filter(([, l]) => l.cat === 'Ultimate')), ['Ultimate'], ultOk), 'ru', 'ult_ru', ULT_LINES),
      en: await copyVoice(pick(new Map([...enLines].filter(([, l]) => l.cat === 'Ultimate')), ['Ultimate'], ultOk), 'en', 'ult_en', ULT_LINES),
    };
    const quoteOk = l => words(l.text) >= 3 && l.text.length >= 12 && l.text.length <= 160 && !leak(l.text);
    const quotes = {
      ru: seeded(pick(ruLines, QUOTE_CATS, quoteOk).map(l => l.text), id + 'qru').slice(0, QUOTES),
      en: seeded(pick(enLines, QUOTE_CATS, quoteOk).map(l => l.text), id + 'qen').slice(0, QUOTES),
    };

    heroes.push({
      id, name, ru: ruName, aliases: [...new Set([ruName.toLowerCase(), ...(m?.aliases ?? [])])],
      icon: icon ? `assets/ow/${id}/icon.png` : null, mini: icon ? `assets/ow/${id}/icon.png` : null,
      portrait: portrait ? `assets/ow/${id}/portrait.png` : null,
      abilities, voice, ultLines, quotes, similar: [],
      traits: {
        gender: GENDER[e.Gender] || 'Другое', role: ROLE[e.Class], subrole, race: m?.race || '', home: m?.home || '', year: YEAR[name] ?? null,
      },
    });
    console.log(`${name.padEnd(14)} ${ruName.padEnd(22)} способн. ${abilities.length}  реплик ${voice.ru.length}/${voice.en.length}  ульта ${ultLines.ru.length}/${ultLines.en.length}  цитат ${quotes.ru.length}/${quotes.en.length}${icon ? '' : '  БЕЗ ИКОНКИ'}`);
  }

  // Иконки способностей: копируем уникальные, общие для нескольких героев — без иконки
  for (const h of heroes) {
    for (const a of h.abilities) {
      if (a.src && iconOwners.get(a.hash).size === 1) {
        await copyFile(a.src, join(OUT, h.id, 'abilities', a.key + '.png'));
        a.icon = `assets/ow/${h.id}/abilities/${a.key}.png`;
      }
      delete a.src; delete a.hash;
    }
    // Похожие — тот же подкласс, потом та же роль
    h.similar = heroes.filter(x => x !== h && x.traits.subrole === h.traits.subrole).map(x => x.id);
  }

  // Звуки выстрела/удара и способностей: распаковывает tools/ow-sfx.mjs (tools/cache/ow/sfx/<герой>/<группа>/),
  // какой звук чей — определяет tools/ow-sounds.mjs по игровым скриптам способностей.
  let auto = {};
  if (exists(join(CACHE, 'sfx'))) { auto = await autoSounds(); await fillMissing(auto); }
  else console.warn('! нет tools/cache/ow/sfx — режимы «По выстрелу» и «Способность по звуку» будут пустыми (node tools/ow-sfx.mjs)');
  let nSfx = 0;
  for (const h of heroes) {
    const A = auto[h.id] ?? { abilities: {} };
    const L = { weapon: A.weapon };
    for (const a of h.abilities) L[a.key] = A.abilities[a.en];
    // sel = {group, files}: только отобранные файлы группы (без общих «стуков» и эха)
    const copyGroup = async (key, sel) => {
      if (!sel?.files?.length) return null;
      const src = join(CACHE, 'sfx', h.id, sel.group);
      if (!exists(src)) return null;
      await mkdir(join(OUT, h.id, 'sfx'), { recursive: true });
      const out = [];
      for (const [i, f] of sel.files.filter(f => exists(join(src, f))).sort().entries()) {
        await copyFile(join(src, f), join(OUT, h.id, 'sfx', `${key}_${i}.ogg`));
        out.push(`assets/ow/${h.id}/sfx/${key}_${i}.ogg`); nSfx++;
      }
      return out.length ? out : null;
    };
    const wf = await copyGroup('weapon', L.weapon);
    if (wf) h.weapon = { name: h.abilities.find(a => a.kind === 'Оружие')?.name ?? 'Основная атака', files: wf };
    for (const a of h.abilities) {
      const af = await copyGroup(a.key, L[a.key]);
      if (af) { a.files = af; a.file = af[0]; }
    }
  }
  console.log(`Звуки: выстрел у ${heroes.filter(h => h.weapon).length} героев, способностей со звуком ${heroes.reduce((n, h) => n + h.abilities.filter(a => a.files).length, 0)}, файлов ${nSfx}`);

  // Музыка главного меню (если распакована: DataTool extract-music)
  const music = await copyMenuMusic();
  await gameIcons();

  const data = { generated: new Date().toISOString(), game: 'ow', music, heroes };
  await mkdir(join(ROOT, 'data'), { recursive: true });
  await writeFile(join(ROOT, 'data', 'ow.js'), '// Создано tools/collect-ow.mjs — не править руками\nwindow.QUIZ_DATA_OW=' + JSON.stringify(data) + ';\n');
  const miss = heroes.filter(h => !h.traits.year || !h.traits.race);
  console.log(`\nГотово: ${heroes.length} героев → data/ow.js, файлы → assets/ow/${miss.length ? '\nБез года/расы: ' + miss.map(h => h.name).join(', ') : ''}`);
}

// Музыка меню: берём выбранные треки из распакованной музыки (tools/cache/ow/music), если есть
async function copyMenuMusic() {
  const listFile = join(ROOT, 'tools', 'ow_music.json');
  if (!exists(listFile)) return [];
  const want = JSON.parse(await readFile(listFile, 'utf8'));
  const out = [];
  await mkdir(join(OUT, 'music'), { recursive: true });
  for (const rel of want) {
    const src = join(CACHE, 'music', rel);
    if (!exists(src)) { console.warn(`! нет трека ${rel}`); continue; }
    const fn = rel.split(/[\\/]/).pop();
    await copyFile(src, join(OUT, 'music', fn));
    out.push(`assets/ow/music/${fn}`);
  }
  console.log(`Музыка меню: ${out.length} треков`);
  return out;
}

// Иконки игр для переключателя в меню: из dota2.exe и Overwatch Launcher.exe → assets/games/
async function gameIcons() {
  const dst = join(ROOT, 'assets', 'games');
  await mkdir(dst, { recursive: true });
  const libs = new Set(['C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam']);
  for (const s of [...libs]) {
    const vdf = join(s, 'steamapps', 'libraryfolders.vdf');
    if (exists(vdf)) for (const m of readFileSync(vdf, 'utf8').matchAll(/"path"\s+"([^"]+)"/g)) libs.add(m[1].replace(/\\\\/g, '\\'));
  }
  const dota = [...libs].map(l => join(l, 'steamapps', 'common', 'dota 2 beta', 'game', 'bin', 'win64', 'dota2.exe')).find(exists);
  const exes = { dota, ow: join(findOw(), 'Overwatch Launcher.exe') };
  for (const [k, exe] of Object.entries(exes)) {
    if (!exe || !exists(exe)) { console.warn(`! нет exe для иконки ${k}`); continue; }
    try { await run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(ROOT, 'tools', 'game-icon.ps1'), exe, join(dst, k + '.png')]); }
    catch (e) { console.warn(`! иконка ${k}: ${e.message.split('\n')[0]}`); }
  }
  console.log('Иконки игр → assets/games/');
}

main().catch(e => { console.error(e); process.exit(1); });
