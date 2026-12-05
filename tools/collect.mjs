// Сборщик данных для викторины «Угадай героя».
//
// Откуда что берётся:
//   * из установленной Dota 2 (через Source 2 Viewer CLI в tools/s2v):
//     список героев, способности, пометка ульта, похожие герои, звуки способностей,
//     озвучка реплик (EN и RU), иконки;
//   * с вики dota2.fandom.com (только тексты, через API):
//     тексты реплик и то, какой файл озвучки какой реплике соответствует;
//   * из tools/heroes.json: сленговые прозвища героев (руками).
//
// Запуск из папки проекта:
//   node tools/collect.mjs                 — все герои
//   node tools/collect.mjs Pudge "Zeus"    — только эти (по имени или id)
//   node tools/collect.mjs --refresh       — заново распаковать скрипты игры и перекачать тексты с вики
// Уже распакованные файлы повторно не трогаются, перезапуск быстрый.

import { readFile, writeFile, mkdir, access, readdir, copyFile, rm } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS = join(ROOT, 'tools');
const CACHE = join(TOOLS, 'cache');
const S2V = join(TOOLS, 's2v', 'Source2Viewer-CLI.exe');
const UA = 'hero-sound-quiz/0.3 (fan project; personal use)';

const VOICE_LINES = 20;   // озвученных реплик на героя (больше — меньше повторов)
const QUOTES = 40;        // текстовых цитат на язык

const args = process.argv.slice(2);
const REFRESH = args.includes('--refresh');
const ONLY = args.filter(a => !a.startsWith('--')).map(s => s.toLowerCase());

const sleep = ms => new Promise(r => setTimeout(r, ms));
const exists = p => access(p).then(() => true, () => false);
const norm = s => s.toLowerCase().replace(/ё/g, 'е').replace(/[\s\-'’.,!?…"«»:;()]/g, '');

// ---------------------------------------------------------------- игра и s2v

function findDota() {
  if (process.env.DOTA_DIR) return process.env.DOTA_DIR;
  const steamRoots = ['C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam'];
  const libs = new Set();
  for (const s of steamRoots) {
    libs.add(s);
    const vdf = join(s, 'steamapps', 'libraryfolders.vdf');
    if (existsSync(vdf)) for (const m of readFileSync(vdf, 'utf8').matchAll(/"path"\s+"([^"]+)"/g)) libs.add(m[1].replace(/\\\\/g, '\\'));
  }
  for (const l of libs) {
    const g = join(l, 'steamapps', 'common', 'dota 2 beta', 'game');
    if (existsSync(join(g, 'dota', 'pak01_dir.vpk'))) return g;
  }
  throw new Error('Не нашёл Dota 2. Укажите путь к папке game в переменной DOTA_DIR.');
}
const GAME = findDota();
const VPK = { en: join(GAME, 'dota', 'pak01_dir.vpk'), ru: join(GAME, 'dota_russian', 'pak01_dir.vpk') };

// Фирменные шрифты Доты (Reaver — заголовки, Radiance — текст) лежат в игре открытыми файлами.
// Копируем в assets/game-fonts/ (не в git, как и звуки). Без них игра берёт Montserrat/Nunito.
async function copyGameFonts() {
  const src = join(GAME, 'dota', 'panorama', 'fonts'), dst = join(ROOT, 'assets', 'game-fonts');
  await mkdir(dst, { recursive: true });
  let n = 0;
  for (const f of ['reaver-semibold', 'reaver-bold', 'reaver-black', 'radiance-regular', 'radiance-semibold', 'radiance-bold']) {
    const p = join(src, f + '.otf');
    if (existsSync(p)) { await copyFile(p, join(dst, f + '.otf')); n++; }
  }
  console.log(`Шрифты Доты: ${n} файлов → assets/game-fonts/`);
}

async function s2v(argv) {
  const { stdout } = await run(S2V, argv, { maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  return stdout;
}

async function listVpk(which, filter, name = which) {
  const cache = join(CACHE, `list_${name}.txt`);
  if (!REFRESH && await exists(cache)) return (await readFile(cache, 'utf8')).split('\n').filter(Boolean);
  const out = (await s2v(['-i', VPK[which], '-l', '-f', filter])).split(/\r?\n/).map(l => l.split(' CRC:')[0].trim()).filter(Boolean);
  await mkdir(CACHE, { recursive: true });
  await writeFile(cache, out.join('\n'));
  return out;
}

async function extractScripts() {
  const dir = join(CACHE, 'game');
  if (!REFRESH && await exists(join(dir, 'scripts', 'npc', 'npc_heroes.txt')) && await exists(join(dir, 'scripts', 'chat_wheel_heroes.txt'))
    && await exists(join(dir, 'scripts', 'npc', 'items.txt')) && await exists(join(dir, 'soundevents', 'game_sounds_items.vsndevts'))) return dir;
  console.log('Распаковываю скрипты игры...');
  await s2v(['-i', VPK.en, '-f', [
    'scripts/npc/npc_heroes.txt', 'scripts/npc/heroes/', 'soundevents/game_sounds_heroes/',
    'resource/localization/abilities_english.txt',
    'resource/localization/abilities_russian.txt', // пол героя: «#|f|#Lina»
    // Колесо чата: фразы героев с официальным русским переводом и звуком
    'scripts/chat_wheel_heroes.txt', 'resource/localization/hero_chat_wheel_russian.txt',
    // Предметы: описания и звуки (режим «Угадай предмет»)
    'scripts/npc/items.txt', 'soundevents/game_sounds_items.vsndevts_c',
  ].join(','), '-d', '-o', dir, '-q']);
  return dir;
}

// Распаковка набора файлов из VPK. Возвращает Map: путь_в_vpk -> путь к распакованному файлу
async function extractFiles(which, paths) {
  const outDir = join(CACHE, 'extract', which);
  const result = new Map();
  const todo = [];
  const located = async p => {
    const dir = join(outDir, dirname(p));
    const stem = basename(p).replace(/\.v(snd|tex)_c$/, '');
    try {
      const f = (await readdir(dir)).find(n => n.startsWith(stem + '.') && /\.(mp3|wav|png)$/i.test(n) && n.slice(stem.length + 1).indexOf('.') < 0);
      return f ? join(dir, f) : null;
    } catch { return null; }
  };
  for (const p of paths) { const f = await located(p); if (f) result.set(p, f); else todo.push(p); }
  // Командная строка Windows ограничена ~32 тыс. символов — режем на пачки
  for (let i = 0; i < todo.length;) {
    const batch = [];
    let len = 0;
    while (i < todo.length && len + todo[i].length < 20000) { len += todo[i].length + 1; batch.push(todo[i++]); }
    await s2v(['-i', VPK[which], '-f', batch.join(','), '-d', '-o', outDir, '-q', '--threads', '4']);
  }
  for (const p of todo) { const f = await located(p); if (f) result.set(p, f); }
  return result;
}

// ---------------------------------------------------------------- KeyValues

function kvTokens(src) {
  const t = [];
  for (let i = 0; i < src.length;) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '{' || c === '}') { t.push(c); i++; continue; }
    if (c === '"') {
      let s = ''; i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\' && i + 1 < src.length) { const n = src[i + 1]; s += n === 'n' ? '\n' : n === 't' ? '\t' : n; i += 2; }
        else s += src[i++];
      }
      i++; t.push({ s }); continue;
    }
    let s = '';
    while (i < src.length && !/[\s{}"]/.test(src[i])) s += src[i++];
    t.push({ s });
  }
  return t;
}
// Объект; при повторе ключа выигрывает первый (так устроены файлы Доты)
function kvParse(src) {
  const t = kvTokens(src);
  let i = 0;
  const block = () => {
    const o = {};
    while (i < t.length && t[i] !== '}') {
      const k = t[i++];
      if (typeof k !== 'object') continue;
      if (k.s.startsWith('#')) { i++; continue; }           // #base "..."
      const v = t[i++];
      if (t[i] && typeof t[i] === 'object' && /^\[.*\]$/.test(t[i].s)) i++; // [$WIN32]
      const val = v === '{' ? (() => { const r = block(); i++; return r; })() : v?.s;
      if (!(k.s in o)) o[k.s] = val;
    }
    return o;
  };
  return block();
}

// Текстовый KV3 из .vsndevts: только то, что нужно
function parseSoundEvents(src) {
  const ev = {};
  for (const m of src.matchAll(/^\t([\w.\-]+) = \r?\n\t\{([\s\S]*?)^\t\}/gm)) {
    const body = m[2];
    // vsnd_files бывает списком [ "a.vsnd", ... ] или одной строкой "a.vsnd"
    const fm = body.match(/vsnd_files = (?:\r?\n\t*\[([\s\S]*?)\]|"([^"]+)")/);
    const files = !fm ? [] : fm[2] ? [fm[2]] : [...fm[1].matchAll(/"([^"]+\.vsnd)"/g)].map(x => x[1]);
    ev[m[1]] = {
      files: files.filter(f => f.endsWith('.vsnd')),
      duration: +(body.match(/vsnd_duration = ([\d.]+)/) || [])[1] || 0,
    };
  }
  return ev;
}

// ---------------------------------------------------------------- вики

async function getJson(url, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) {
      if (i >= tries) throw new Error(`${url}: ${e.message}`);
      await sleep(1000 * i);
    }
  }
}
async function wikiParse(base, page) {
  const j = await getJson(`${base}/api.php?action=parse&page=${encodeURIComponent(page)}&prop=text&format=json&formatversion=2&redirects=1`);
  await sleep(300);
  return j?.parse?.text ?? null; // нет страницы — null
}

// Карточки героев с вики (дата выхода в Dota 2): по 40 героев за запрос, с кэшем
async function wikiHeroInfo(heroes) {
  const cache = join(CACHE, 'wiki_info.json');
  const info = (!REFRESH && await exists(cache)) ? JSON.parse(await readFile(cache, 'utf8')) : {};
  const todo = heroes.filter(h => info[h.id]?.v !== 2); // v2: + прозвища, имя и титул героя
  for (let i = 0; i < todo.length; i += 40) {
    const part = todo.slice(i, i + 40);
    const j = await getJson(`https://dota2.fandom.com/api.php?action=query&prop=revisions&rvprop=content&rvslots=main&format=json&formatversion=2&redirects=1&titles=${encodeURIComponent(part.map(h => h.name).join('|'))}`);
    await sleep(300);
    const alias = new Map();
    for (const n of [...(j?.query?.normalized ?? []), ...(j?.query?.redirects ?? [])]) alias.set(n.to, n.from);
    for (const p of j?.query?.pages ?? []) {
      let t = p.title; while (alias.has(t)) t = alias.get(t);
      const h = part.find(x => x.name === t);
      const c = p.revisions?.[0]?.slots?.main?.content ?? '';
      const rel = c.match(/\|\s*releasedate\s*=\s*(\d{4})-(\d\d)-(\d\d)/);
      // Первые поля карточки героя: alias (CM, Rylai, Wolf), name (настоящее имя), title (Butcher)
      const field = k => (c.match(new RegExp(`\\|\\s*${k}\\s*=\\s*([^\\n|]*)`)) ?? [])[1]?.trim() ?? '';
      const clean = s => s.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/<[^>]+>|\{\{[^}]*\}\}|''+/g, '').trim();
      const aliases = [...field('alias').split(','), field('name'), field('title')].map(clean).filter(s => s && s.length >= 2 && s.length <= 30);
      if (h) info[h.id] = { v: 2, release: rel ? `${rel[1]}-${rel[2]}-${rel[3]}` : null, aliases };
    }
  }
  await mkdir(CACHE, { recursive: true });
  await writeFile(cache, JSON.stringify(info, null, 1));
  return info;
}

const decode = s => s
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
// Текст без разметки. Вторая запись в той же строке (у Dragon Knight — человек и дракон)
// оставляла в тексте «Link ▶️» от кнопки воспроизведения — вырезаем аудио и кнопки.
const cleanText = s => s.replace(/(^|\s)Link\s*▶️?/g, ' ').replace(/▶️/g, ' ').replace(/\s+/g, ' ').trim();
const htmlText = h => cleanText(decode(h
  .replace(/<span class="tooltip"[\s\S]*?<\/span>/g, '')
  .replace(/<audio[\s\S]*?<\/audio>/g, '')
  .replace(/<a class="ext-audiobutton"[\s\S]*?<\/a>/g, '')
  .replace(/<[^>]+>/g, ' ')));

// Реплики со страницы: [{file, text, section, unused}]
function responseItems(html) {
  const out = [];
  let section = '';
  for (const part of html.split(/(?=<h[23])/)) {
    const h = part.match(/^<h[23][^>]*>[\s\S]*?class="mw-headline"[^>]*>([\s\S]*?)<\/span>/);
    if (h) section = htmlText(h[1]);
    const re = /<source src="[^"]*\/([^/"]+?\.mp3)\/revision\/latest[^"]*"[\s\S]*?<\/audio>[\s\S]*?<\/span>([\s\S]*?)(?=<\/li>|<ul|<li)/g;
    for (const m of part.matchAll(re)) {
      out.push({ file: decodeURIComponent(m[1]), text: htmlText(m[2]), section, unused: /title="(Unused|Неиспользуем)/i.test(m[2]) });
    }
  }
  return out;
}

async function wikiResponses(hero) {
  const cache = join(CACHE, 'wiki', hero.id + '.json');
  if (!REFRESH && await exists(cache)) return JSON.parse(await readFile(cache, 'utf8'));
  const [en, ru] = await Promise.all([
    wikiParse('https://dota2.fandom.com', `${hero.name}/Responses`),
    wikiParse('https://dota2.fandom.com/ru', `${hero.name}/Реплики`),
  ]);
  const res = { en: en ? responseItems(en) : [], ru: ru ? responseItems(ru) : [] };
  await mkdir(dirname(cache), { recursive: true });
  await writeFile(cache, JSON.stringify(res));
  return res;
}

// Служебные разделы: предметы, руны, нет маны, перезарядка, «враг пропал с линии», смех
const BAD_SECTION = /item|предмет|rune|рун|purchas|покуп|shop|лавк|cooldown|перезаряд|mana|ман[аы]|missing|пропа|laugh|смех|ready|готов/i;
const LAUGH = /^(х[аеиоу]|h[aeiou]|[хh]м+|м+|ah|ах|oh|ох|uh|ух|ugh|гр+|gr+|[аоеуэ]+)+$/i;
const tnorm = s => s.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\d]/gu, '');

function goodLines(items, leaks, needCyr, common) {
  const seen = new Set();
  return items.map(i => ({ ...i, text: cleanText(i.text || '') })).filter(i => {
    if (i.unused || !i.text || BAD_SECTION.test(i.section)) return false;
    const words = i.text.split(' ').filter(w => /[\p{L}\d]/u.test(w)).length;
    if (words < 3 || i.text.length > 140) return false;
    if (needCyr && !/[а-яё]/i.test(i.text)) return false;
    const n = norm(i.text), t = tnorm(i.text);
    if (LAUGH.test(t)) return false;
    if (common.has(t)) return false;                  // такая же фраза есть у другого героя — нечестный вопрос
    if (leaks.some(l => n.includes(l))) return false; // герой называет себя — слишком легко
    if (seen.has(n)) return false;
    seen.add(n);
    return true;
  });
}

// Грубая транслитерация английского имени в русское написание: Tinker → тинкер, Magnus → магнус
function translit(word) {
  let s = word.toLowerCase();
  for (const [a, b] of [['sh', 'ш'], ['ch', 'ч'], ['th', 'т'], ['ph', 'ф'], ['ck', 'к'], ['qu', 'кв'], ['oo', 'у'], ['ee', 'и'], ['ea', 'и'], ['ou', 'ау'], ['ai', 'ей'], ['ay', 'ей'], ['ow', 'оу'], ['kh', 'х'], ['zh', 'ж'], ['ts', 'ц'], ['wr', 'р']])
    s = s.split(a).join(b);
  const map = { a: 'а', b: 'б', c: 'к', d: 'д', e: 'е', f: 'ф', g: 'г', h: 'х', i: 'и', j: 'дж', k: 'к', l: 'л', m: 'м', n: 'н', o: 'о', p: 'п', q: 'к', r: 'р', s: 'с', t: 'т', u: 'у', v: 'в', w: 'в', x: 'кс', y: 'и', z: 'з' };
  return [...s].map(c => map[c] ?? c).join('').replace(/[^а-яё]/g, '');
}

function seeded(arr, seedStr) {
  let s = [...seedStr].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// ---------------------------------------------------------------- способности

// Явно не то: косметика, служебные события
const SKIP_EVENT = /persona|arcana|immortal|\.arc\.|\.arc$|crimson|ti\d|taunt|stop|\.end|tick|deny|pick|ban|footstep|attack$|preattack|death|spawn|levelup|respawn|idle/i;
// Скорее не то: попадание, урон, хвосты
const WEAK_EVENT = /target|damage|impact|debuff|buff|loop|end|precast|projectile|hit/i;

function pickAbilitySound(heroKey, soundSet, abName, def, events, overrides) {
  const ov = overrides[abName];
  const usable = name => events[name]?.files?.length ? name : null;
  if (ov) return usable(ov);
  // AbilitySound берём сразу, если он свой (Hero_<этот герой>.*) или общий Ability.*;
  // ссылку на чужого героя (Hero_Enchantress.* у Пуджа) — только если своего не нашлось
  const as = def?.AbilitySound;
  if (as && usable(as) && (as.toLowerCase().startsWith(soundSet.toLowerCase() + '.') || !/^Hero_/i.test(as))) return as;
  const heroTokens = new Set(heroKey.split('_'));
  const tokens = abName.split('_').map(w => w.replace(/\d+$/, '')).filter((w, i) => !(i < 2 && heroTokens.has(w)) && w.length >= 3);
  if (!tokens.length) return null;
  const variants = [...new Set([...tokens, tokens.join('')])].sort((a, b) => b.length - a.length);
  const prefix = soundSet.toLowerCase() + '.';
  let best = null, bestScore = 0;
  for (const [name, ev] of Object.entries(events)) {
    const low = name.toLowerCase();
    if (!low.startsWith(prefix) || !ev.files.length) continue;
    const tail = low.slice(prefix.length);
    const flat = tail.replace(/[._\-]/g, '');
    // Сколько букв хвоста события покрыто словами из названия способности
    let rest = flat, matched = 0;
    for (const v of variants) if (rest.includes(v)) { matched += v.length; rest = rest.replace(v, ''); }
    if (!matched) continue;
    let score = matched / flat.length + Math.min(matched, 12) / 24; // покрытие + длина совпадения
    if (SKIP_EVENT.test(tail)) score -= 100;
    else if (WEAK_EVENT.test(tail.replace(/^[^.]*/, ''))) score -= 0.3;
    score += Math.min(ev.duration, 6) / 100; // при равенстве — более длинный звук
    if (score > bestScore) { best = name; bestScore = score; }
  }
  if (best && bestScore > 0) return best;
  return def?.AbilitySound && usable(def.AbilitySound) ? def.AbilitySound : null;
}

// ---------------------------------------------------------------- main

// Музыка главного меню (стандартный музыкальный набор Доты) → assets/music/ (не в git)
const MENU_MUSIC = ['ui_main_01', 'ui_main_02', 'ui_startup_01', 'ui_startup_02', 'ui_startup_03'];
async function copyMenuMusic() {
  const dst = join(ROOT, 'assets', 'music');
  await mkdir(dst, { recursive: true });
  const files = await extractFiles('en', MENU_MUSIC.map(n => `sounds/music/valve_dota_001/music/${n}.vsnd_c`));
  for (const [p, f] of files) await copyFile(f, join(dst, basename(p).replace('.vsnd_c', extname(f))));
  console.log(`Музыка меню: ${files.size} треков → assets/music/`);
}

async function main() {
  await copyGameFonts();
  await copyMenuMusic();
  const gameDir = await extractScripts();
  const loc = kvParse(await readFile(join(gameDir, 'resource/localization/abilities_english.txt'), 'utf8')).lang?.Tokens ?? {};
  const aliasCfg = JSON.parse(await readFile(join(TOOLS, 'heroes.json'), 'utf8'));
  const overrides = JSON.parse(await readFile(join(TOOLS, 'ability_sounds.json'), 'utf8').catch(() => '{}'));

  const events = {};
  const evDir = join(gameDir, 'soundevents/game_sounds_heroes');
  for (const f of await readdir(evDir)) Object.assign(events, parseSoundEvents(await readFile(join(evDir, f), 'utf8')));

  // Герои в порядке npc_heroes.txt
  const order = [...(await readFile(join(gameDir, 'scripts/npc/npc_heroes.txt'), 'utf8')).matchAll(/#base "heroes\/(npc_dota_hero_\w+)\.txt"/g)].map(m => m[1]).filter(k => k !== 'npc_dota_hero_base');
  const all = [];
  for (const key of order) {
    const p = join(gameDir, 'scripts/npc/heroes', key + '.txt');
    if (!await exists(p)) continue;
    const root = kvParse(await readFile(p, 'utf8')).DOTAHeroes ?? {};
    const h = root[key];
    if (!h || h.Enabled === '0') continue;
    all.push({ key, id: key.replace('npc_dota_hero_', ''), name: loc[key + ':n'] || key, def: h });
  }
  const byHeroId = new Map(all.map(h => [h.def.HeroID, h.id]));
  const heroes = ONLY.length ? all.filter(h => ONLY.includes(h.name.toLowerCase()) || ONLY.includes(h.id)) : all;
  console.log(`Dota 2: ${GAME}\nГероев в игре: ${all.length}, собираю: ${heroes.length}`);

  // Признаки для режима «как в Dotadle»
  const locRu = kvParse(await readFile(join(gameDir, 'resource/localization/abilities_russian.txt'), 'utf8')).lang?.Tokens ?? {};
  const races = JSON.parse(await readFile(join(TOOLS, 'races.json'), 'utf8').catch(() => '{}'));
  const positions = JSON.parse(await readFile(join(TOOLS, 'positions.json'), 'utf8').catch(() => '{}'));
  const POS = { 1: 'Керри', 2: 'Мидер', 3: 'Хардлейн', 4: 'Саппорт', 5: 'Хард саппорт' };
  const wikiInfo = await wikiHeroInfo(heroes);
  const yearFix = JSON.parse(await readFile(join(TOOLS, 'hero_years.json'), 'utf8').catch(() => '{}'));
  const ATTR = { DOTA_ATTRIBUTE_STRENGTH: 'Сила', DOTA_ATTRIBUTE_AGILITY: 'Ловкость', DOTA_ATTRIBUTE_INTELLECT: 'Интеллект', DOTA_ATTRIBUTE_ALL: 'Универсал' };
  const ROLE = { Carry: 'Керри', Support: 'Саппорт', Nuker: 'Нюкер', Disabler: 'Контроль', Durable: 'Танк', Escape: 'Побег', Pusher: 'Пушер', Initiator: 'Инициатор', Jungler: 'Лесник' };
  const GENDER = { m: 'Мужской', f: 'Женский', n: 'Группа' };
  const traitsOf = h => {
    const g = (locRu[h.key + ':n'] ?? '').match(/^#\|(\w)\|#/)?.[1];
    const year = +(wikiInfo[h.id]?.release ?? '').slice(0, 4) || +yearFix[h.id] || null;
    return {
      gender: GENDER[g] ?? 'Мужской',
      race: races[h.id] ?? null,
      attr: ATTR[h.def.AttributePrimary] ?? null,
      attack: /RANGED/.test(h.def.AttackCapabilities ?? '') ? 'Дальний' : 'Ближний',
      // Позиции 1–5 (по возрастанию номера), а не роли игры вроде «Нюкер»
      positions: (positions[h.id] ?? []).slice().sort((a, b) => a - b).map(p => POS[p]).filter(Boolean),
      complexity: +h.def.Complexity || null,
      year,
    };
  };

  const [listEn, listRu, listIcons] = await Promise.all([
    listVpk('en', 'sounds/vo/'), listVpk('ru', 'sounds/vo/'),
    listVpk('en', 'panorama/images/spellicons/', 'spellicons'),
  ]);
  const spellIcons = new Set(listIcons);
  const itemIcons = new Set(await listVpk('en', 'panorama/images/items/', 'itemicons'));
  // Индекс озвучки: язык -> папка -> имя файла -> путь в vpk
  const voIdx = { en: new Map(), ru: new Map() };
  for (const [lang, list] of [['en', listEn], ['ru', listRu]]) {
    for (const p of list) {
      const m = p.match(/^sounds\/vo\/([^/]+)\/([^/]+)\.vsnd_c$/);
      if (!m) continue;
      if (!voIdx[lang].has(m[1])) voIdx[lang].set(m[1], new Map());
      voIdx[lang].get(m[1]).set(m[2], p);
    }
  }
  const voFolders = [...voIdx.en.keys()].sort((a, b) => b.length - a.length);
  // Папка озвучки героя: PickSound "pudge_pud_spawn_10" -> "pudge"
  const voFolderOf = def => voFolders.find(f => (def.PickSound ?? '').toLowerCase().startsWith(f + '_')) ?? null;
  // Имя файла с вики -> путь в vpk. На вики бывают опечатки (Brooo_spawn_01_ru)
  // и пропущенные префиксы (Vo_muerta_respawn_06 при файле muerta/muerta_respawn_06).
  function resolveVo(lang, folder, wikiFile) {
    const bases = voIdx[lang].get(folder);
    if (!bases) return null;
    const w = wikiFile.toLowerCase().replace(/\.mp3$/, '').replace(/_ru$/, '').replace(/^vo_/, '');
    const w1 = w.startsWith(folder + '_') ? w.slice(folder.length + 1) : w;
    for (const c of [w1, w, `${folder}_${w1}`]) if (bases.has(c)) return bases.get(c);
    const tail = w1.split('_').slice(1).join('_');
    if (tail.length >= 4) {
      const hits = [...bases.keys()].filter(b => b.endsWith('_' + tail));
      if (hits.length === 1) return bases.get(hits[0]);
    }
    return null;
  }

  const report = { warn: [], info: [] };

  // Тексты с вики (кэшируются в tools/cache/wiki). Сначала все, чтобы найти общие фразы
  const wikiOf = new Map();
  for (const h of heroes) {
    try { wikiOf.set(h.id, await wikiResponses(h)); }
    catch (e) { wikiOf.set(h.id, { en: [], ru: [] }); report.warn.push(`${h.name}: вики недоступна (${e.message})`); }
  }
  // Колесо чата: у каждого героя ~8 фраз с официальным русским переводом и звуком.
  // Это русский текст и для героев, у которых озвучка только английская.
  const cwRoot = kvParse(await readFile(join(gameDir, 'resource/localization/hero_chat_wheel_russian.txt'), 'utf8'));
  const cwLoc = cwRoot.lang?.Tokens ?? cwRoot.hero_chat_wheel ?? Object.values(cwRoot)[0] ?? {};
  const heroByFolder = new Map(all.map(h => [voFolderOf(h.def), h.id]).filter(([f]) => f));
  const chatWheel = new Map(); // id героя -> [{file, text}] (file = имя файла озвучки, как у вики)
  const walkCw = o => {
    if (!o || typeof o !== 'object') return;
    if (typeof o.sound === 'string' && typeof o.message === 'string') {
      const snd = o.sound.toLowerCase();
      const folder = voFolders.find(f => snd.startsWith(f + '_'));
      const text = cwLoc[o.message.replace(/^#/, '')];
      const id = folder && heroByFolder.get(folder);
      if (id && text && !/^смех$/i.test(text.trim())) {
        if (!chatWheel.has(id)) chatWheel.set(id, []);
        chatWheel.get(id).push({ file: snd.slice(folder.length + 1), text: text.trim(), section: 'chat wheel', unused: false });
      }
      return;
    }
    for (const v of Object.values(o)) walkCw(v);
  };
  walkCw(kvParse(await readFile(join(gameDir, 'scripts/chat_wheel_heroes.txt'), 'utf8')));
  console.log(`Фраз колеса чата с русским текстом: ${[...chatWheel.values()].reduce((s, l) => s + l.length, 0)} у ${chatWheel.size} героев`);

  // Фразы, которые встречаются больше чем у одного героя (по всем героям в кэше, не только текущим)
  const owners = new Map();
  const addOwner = (id, text) => {
    const t = tnorm(text || '');
    if (!t) return;
    if (!owners.has(t)) owners.set(t, new Set());
    owners.get(t).add(id);
  };
  for (const f of await readdir(join(CACHE, 'wiki'))) {
    const w = JSON.parse(await readFile(join(CACHE, 'wiki', f), 'utf8'));
    const id = f.replace(/\.json$/, '');
    for (const i of [...w.en, ...w.ru]) addOwner(id, i.text);
  }
  for (const [id, list] of chatWheel) for (const i of list) addOwner(id, i.text);
  const common = new Set([...owners].filter(([, s]) => s.size > 1).map(([t]) => t));
  console.log(`Общих для нескольких героев фраз (выкидываем): ${common.size}`);

  const want = { en: new Map(), ru: new Map() };   // путь в vpk -> путь в assets
  const need = (which, vpkPath, asset) => {
    if (!want[which].has(vpkPath)) want[which].set(vpkPath, asset);
    return want[which].get(vpkPath); // один и тот же файл может понадобиться дважды
  };
  const out = [];

  // Описание способности для режима «Угадай способность»: иконка, тип цели, урон, эффекты.
  // Эффекты — по ключевым словам английского описания из локализации игры.
  const EFFECTS = [
    ['Оглушение', /\bstun/], ['Замедление', /\bslow/], ['Безмолвие', /\bsilenc/], ['Обездвиживание', /\broot|\bensnare|\bentangle/],
    ['Обезоруживание', /\bdisarm/], ['Превращение', /\bhex\b|\btransform/], ['Страх', /\bfear|\bterrif/], ['Провокация', /\btaunt/],
    ['Сон', /\bsleep|\bnightmare/], ['Невидимость', /\binvisib/], ['Иллюзии', /\billusion/], ['Призыв', /\bsummon|\bspawn|\bcreates? (an? )?(unit|ward|creature|spirit)/],
    ['Перемещение', /\bteleport|\bblink|\bleap|\bjump|\bdash|\bcharge|\brush/], ['Лечение', /\bheal|\brestor|\bregenerat/],
    ['Щит', /\bshield|\bbarrier|\babsorb|\bblock/], ['Урон со временем', /\bper second|\bover time|\bburn|\bpoison|\bdamage over/],
    ['Притягивание / отталкивание', /\bknock|\bpush|\bpull|\bdrag/], ['Усиление', /\battack speed|\bbonus damage|\bmovement speed bonus|\bincreas/],
    ['Броня', /\barmor/], ['Мана', /\bmana\b/], ['Вампиризм', /\blifesteal|\blife steal|\bdrain/],
  ];
  const DMG = { DAMAGE_TYPE_MAGICAL: 'Магический', DAMAGE_TYPE_PHYSICAL: 'Физический', DAMAGE_TYPE_PURE: 'Чистый' };
  function skillInfo(key, d) {
    const beh = d.AbilityBehavior ?? '';
    const target = /PASSIVE/.test(beh) ? 'Пассивная' : /UNIT_TARGET/.test(beh) ? 'На цель' : /POINT/.test(beh) ? 'В точку' : /TOGGLE/.test(beh) ? 'Переключаемая' : 'Без цели';
    const desc = String(loc[`DOTA_Tooltip_ability_${key}_Description`] ?? '').toLowerCase().replace(/<[^>]+>/g, ' ');
    const iconName = d.AbilityTextureName || key;
    const iconPath = [`panorama/images/spellicons/${iconName}_png.vtex_c`, `panorama/images/spellicons/${key}_png.vtex_c`].find(p => spellIcons.has(p)) ?? null;
    return {
      target,
      channel: /CHANNELLED/.test(beh),
      aoe: /AOE/.test(beh),
      dmg: DMG[(d.AbilityUnitDamageType ?? '').trim()] ?? null,
      tags: EFFECTS.filter(([, re]) => re.test(desc)).map(([t]) => t),
      iconSrc: iconPath,
    };
  }

  // Звуки способностей подбираем сразу для ВСЕХ героев: Valve переиспользует звуки
  // (Torrent Кунки = Gorgon's Grasp Медузы), и вопрос с таким звуком нечестный.
  const abilitiesOf = new Map();
  const missingSound = [];
  for (const h of all) {
    const defs = h.def.AbilityDefinitions ?? {};
    const list = [];
    for (let i = 1; i <= 9; i++) {
      const ab = h.def['Ability' + i];
      if (!ab || /^(generic_hidden|special_bonus)/.test(ab)) continue;
      const d = defs[ab] ?? {};
      if (d.Innate === '1' || /HIDDEN/.test(d.AbilityBehavior ?? '')) continue;
      const ev = pickAbilitySound(h.id, h.def.SoundSet ?? '', ab, d, events, overrides);
      if (!ev) { if (!/PASSIVE/.test(d.AbilityBehavior ?? '')) missingSound.push([h.id, `${h.name}: у «${loc['DOTA_Tooltip_ability_' + ab] || ab}» не нашёл звук`]); continue; }
      const src = events[ev].files[0] + '_c';
      if (list.some(a => a.src === src)) continue; // Shadowraze ×3, Arc Lightning = Lightning Hands и т. п.
      list.push({ key: ab, name: loc['DOTA_Tooltip_ability_' + ab] || ab, ult: d.AbilityType === 'ABILITY_TYPE_ULTIMATE', event: ev, src, ...skillInfo(ab, d) });
    }
    abilitiesOf.set(h.id, list);
  }
  // Хозяин общего файла: 1) чья папка в пути файла (hero/kunkka/...), 2) чей префикс события,
  // 3) в чьём событии есть слова из названия способности. Остальные эту способность теряют.
  const users = new Map();
  for (const h of all) for (const a of abilitiesOf.get(h.id)) {
    if (!users.has(a.src)) users.set(a.src, []);
    users.get(a.src).push({ h, a });
  }
  const shared = [];
  for (const [src, us] of users) {
    if (us.length < 2) continue;
    const setName = u => (u.h.def.SoundSet ?? '').toLowerCase().replace(/^hero_/, '');
    const tests = [
      u => src.toLowerCase().includes(`/${u.h.id}/`) || src.toLowerCase().includes(`/${setName(u)}/`),
      u => u.a.event.toLowerCase().startsWith((u.h.def.SoundSet ?? '').toLowerCase() + '.'),
      u => u.a.key.split('_').slice(1).some(w => w.length >= 4 && u.a.event.toLowerCase().includes(w)),
    ];
    let owner = null;
    for (const t of tests) { const hit = us.filter(t); if (hit.length === 1) { owner = hit[0]; break; } }
    for (const u of us) if (u !== owner) {
      abilitiesOf.set(u.h.id, abilitiesOf.get(u.h.id).filter(a => a !== u.a));
      shared.push(`${u.h.name}: «${u.a.name}» звучит как ${owner ? `«${owner.a.name}» (${owner.h.name})` : 'у других героев'}`);
    }
  }
  for (const [id, msg] of missingSound) if (heroes.some(h => h.id === id)) report.info.push(msg);
  if (shared.length) report.info.push(`Убраны способности с чужим звуком (${shared.length}):\n    ` + shared.join('\n    '));

  // Прозвища: ручные (tools/heroes.json: русское название + сленг) и с вики (alias, настоящее имя, титул).
  // Прозвище с вики, которое совпадает с именем или прозвищем другого героя, выкидываем.
  const cfgOf = h => aliasCfg.find(a => a.name.toLowerCase() === h.name.toLowerCase()) ?? {};
  const aliasOwners = new Map();
  const addAlias = (id, a) => { const k = norm(a); if (!k) return; if (!aliasOwners.has(k)) aliasOwners.set(k, new Set()); aliasOwners.get(k).add(id); };
  for (const h of all) { const c = cfgOf(h); [h.name, h.id, c.ru, ...(c.aliases ?? []), ...(wikiInfo[h.id]?.aliases ?? [])].filter(Boolean).forEach(a => addAlias(h.id, a)); }
  const wikiAliases = h => (wikiInfo[h.id]?.aliases ?? []).filter(a => aliasOwners.get(norm(a))?.size === 1 && norm(a) !== norm(h.name));

  for (const [n, h] of heroes.entries()) {
    process.stdout.write(`[${n + 1}/${heroes.length}] ${h.name}... `);
    const dir = `assets/heroes/${h.id}`;
    const cfg = cfgOf(h);
    const manual = [cfg.ru, ...(cfg.aliases ?? [])].filter(Boolean);
    const aliases = [...new Map([...manual, ...wikiAliases(h)].map(a => [norm(a), a])).values()];
    // Слова, которые выдают героя: имя, id, русская транслитерация имени и прозвища.
    // Прозвища — только от 4 букв: короткие («маг») вырезали бы все фразы со словом «магия».
    // («Tinker» → «тинке», ловит и «Тинкер», и «Тинкера»)
    const ruStems = h.name.split(/[\s\-']+/).filter(w => w.length >= 4).map(w => translit(w)).map(w => w.length > 5 ? w.slice(0, -1) : w);
    const leaks = [...h.name.split(' '), h.name, h.id, ...ruStems].map(norm).filter(s => s.length >= 3)
      .concat(aliases.map(norm).filter(s => s.length >= 4));

    const abilities = abilitiesOf.get(h.id).map(({ src, iconSrc, ...a }) => ({
      ...a,
      file: need('en', src, `${dir}/abilities/${a.key}`),
      icon: iconSrc ? need('en', iconSrc, `${dir}/skills/${a.key}`) : null,
    }));

    // Реплики
    const wiki = wikiOf.get(h.id);
    const enAll = goodLines(wiki.en, leaks, false, common);
    const ruAll = goodLines(wiki.ru, leaks, true, common);
    const cwAll = goodLines(chatWheel.get(h.id) ?? [], leaks, true, common); // русский текст колеса чата
    const folder = voFolderOf(h.def);
    if (!folder) report.warn.push(`${h.name}: не понял, где лежит озвучка (PickSound=${h.def.PickSound})`);
    const voiced = (list, audio, textLang) => list.map(l => ({ text: l.text, textLang, audio, src: resolveVo(audio, folder, l.file) })).filter(l => l.src);
    const enVoiced = voiced(enAll, 'en', 'en');
    // Русская озвучка — только файлы *_ru.mp3 с русской вики (иначе там английские записи)
    const ruVoiced = voiced(ruAll.filter(l => /_ru\.mp3$/i.test(l.file)), 'ru', 'ru');
    const lost = { en: enAll.length - enVoiced.length, ru: ruAll.filter(l => /_ru\.mp3$/i.test(l.file)).length - ruVoiced.length };
    if (lost.en > 5 || lost.ru > 5) report.info.push(`${h.name}: не сопоставлено с файлами игры реплик EN ${lost.en}/${enAll.length}, RU ${lost.ru}`);
    const uniq = list => list.filter((l, i) => list.findIndex(x => x.src === l.src) === i);
    // Реплики собираем на обоих языках (в игре — переключатель Русский / English / Мульти).
    // RU-озвучка: реплики с вики + колесо чата в русской озвучке (есть не у всех героев).
    // EN-озвучка: сначала колесо чата (английский голос, русский перевод), потом остальные английские.
    const ruPool = ruVoiced.length >= 3 ? uniq(seeded([...ruVoiced, ...voiced(cwAll, 'ru', 'ru')], h.name)) : [];
    const enPool = uniq([...seeded(voiced(cwAll, 'en', 'ru'), h.name), ...seeded(enVoiced, h.name)]);
    if (!ruPool.length) report.info.push(`${h.name}: русской озвучки нет`);
    if (!ruPool.length && !enPool.length) report.warn.push(`${h.name}: нет подходящих озвученных реплик`);
    const voiceLines = pool => pool.slice(0, VOICE_LINES).map(l => ({
      text: l.text,
      textLang: l.textLang,
      file: need(l.audio, l.src, `${dir}/voice_${l.audio}/${basename(l.src, '.vsnd_c')}`),
    }));
    // Цитаты — только на русском: вики + колесо чата
    const ruQuotes = [...new Map([...cwAll, ...seeded(ruAll, h.name + 'q')].map(l => [tnorm(l.text), l.text])).values()];

    const hero = {
      id: h.id,
      name: h.name,
      ru: cfg.ru ?? null, // русское название, как героя называют в комьюнити
      aliases,
      similar: (h.def.SimilarHeroes ?? '').split(',').map(x => byHeroId.get(x.trim())).filter(Boolean),
      icon: need('en', `panorama/images/heroes/${h.key}_png.vtex_c`, `${dir}/icon`),
      mini: need('en', `panorama/images/heroes/icons/${h.key}_png.vtex_c`, `${dir}/mini`),
      portrait: need('en', `panorama/images/heroes/selection/${h.key}_png.vtex_c`, `${dir}/portrait`),
      abilities,
      // Реплики по языку озвучки; у каждой textLang — язык текста (у EN-голоса бывает русский перевод)
      voice: { ru: voiceLines(ruPool), en: voiceLines(enPool) },
      // Цитаты на двух языках (в игре — переключатель); меньше 2 фраз — обычно это не речь, а описания звуков
      quotes: {
        ru: ruQuotes.length < 2 ? [] : ruQuotes.slice(0, QUOTES),
        en: enAll.length < 2 ? [] : seeded(enAll, h.name + 'q').slice(0, QUOTES).map(l => l.text),
      },
      traits: traitsOf(h),
    };
    if (!hero.traits.year) report.warn.push(`${h.name}: нет года выхода на вики`);
    if (!hero.traits.race) report.warn.push(`${h.name}: нет расы в tools/races.json`);
    if (!hero.traits.positions.length) report.warn.push(`${h.name}: нет позиций в tools/positions.json`);
    out.push(hero);
    console.log(`способностей: ${abilities.length} (ульт: ${abilities.filter(a => a.ult).map(a => a.name).join(', ') || '—'}), реплик ru ${hero.voice.ru.length} / en ${hero.voice.en.length}, цитат: ${hero.quotes.ru.length} ru / ${hero.quotes.en.length} en`);
  }

  // ---------- Предметы со своим звуком (режим «Угадай предмет»)
  // Звук подбираем по названию события (DOTA_Item.BlinkDagger.Activate ↔ item_blink / «Blink Dagger»),
  // ручные исправления — в tools/items.json → "_sounds". Там же русские названия и сленг.
  const itemsRoot = kvParse(await readFile(join(gameDir, 'scripts/npc/items.txt'), 'utf8'));
  const itemDefs = itemsRoot.DOTAAbilities ?? Object.values(itemsRoot)[0] ?? {};
  const itemEvents = parseSoundEvents(await readFile(join(gameDir, 'soundevents/game_sounds_items.vsndevts'), 'utf8'));
  const itemCfg = JSON.parse(await readFile(join(TOOLS, 'items.json'), 'utf8').catch(() => '{}'));
  const itemSoundFix = itemCfg._sounds ?? {};
  const locAny = k => loc[k] ?? loc[k.replace('_Ability_', '_ability_')] ?? loc[k.replace('_ability_', '_Ability_')];
  const ITEM_BAD_EVENT = /layer|\.end$|deactivate|\.loop|nailedit|secondary|deaths|\.bow|\.kill/i;
  const ITEM_WEAK_EVENT = /target|damage|ally|enemy|jump/i;
  const itemCands = [];
  for (const [key, d] of Object.entries(itemDefs)) {
    if (!key.startsWith('item_') || key.startsWith('item_recipe_') || !d || typeof d !== 'object') continue;
    if (d.ItemIsNeutralDrop === '1' || d.IsObsolete === '1' || (itemCfg._skip ?? []).includes(key)) continue;
    if (d.ItemPurchasable === '0' && !itemCfg[key]) continue; // непокупаемые — только если явно описаны в items.json
    const name = locAny(`DOTA_Tooltip_Ability_${key}`);
    if (!name) continue;
    let ev = itemSoundFix[key] && itemEvents[itemSoundFix[key]]?.files.length ? itemSoundFix[key] : null, cover = ev ? 1 : 0;
    if (!ev && d.AbilitySound && itemEvents[d.AbilitySound]?.files.length) { ev = d.AbilitySound; cover = 1; }
    if (!ev) {
      const short = key.slice(5);
      const words = [...short.split('_'), ...name.toLowerCase().split(/[^a-z0-9]+/)].map(w => w.replace(/\d+$/, '')).filter(w => w.length >= 3);
      const variants = [...new Set([...words, short.replace(/_/g, ''), name.toLowerCase().replace(/[^a-z0-9]/g, '')])].sort((a, b) => b.length - a.length);
      for (const [en, e] of Object.entries(itemEvents)) {
        if (!e.files.length) continue;
        const flat = en.toLowerCase().replace(/^(dota_item\.|item\.|item_)/, '').replace(/\.(activate|cast)$/, '').replace(/[._\-]/g, '');
        if (!flat) continue;
        let rest = flat, matched = 0;
        for (const v of variants) if (rest.includes(v)) { matched += v.length; rest = rest.replace(v, ''); }
        let c = matched / flat.length;
        if (ITEM_BAD_EVENT.test(en)) c -= 1; else if (ITEM_WEAK_EVENT.test(en)) c -= 0.2;
        if (c > cover) { cover = c; ev = en; }
      }
      if (cover < 0.6) ev = null; // слабое совпадение — не рискуем дать чужой звук
    }
    if (!ev) continue;
    const short = key.slice(5);
    const iconPath = [`panorama/images/items/${(d.AbilityTextureName || key).replace(/^item_/, '')}_png.vtex_c`, `panorama/images/items/${short}_png.vtex_c`].find(p => itemIcons.has(p)) ?? null;
    const beh = d.AbilityBehavior ?? '';
    itemCands.push({
      key, name, ev, cover, src: itemEvents[ev].files[0] + '_c', iconSrc: iconPath,
      cost: +d.ItemCost || 0, quality: d.ItemQuality || '', shop: (d.ItemShopTags || '').split(';').filter(Boolean),
      target: /PASSIVE/.test(beh) ? 'Пассивный' : /UNIT_TARGET/.test(beh) ? 'На цель' : /POINT/.test(beh) ? 'В точку' : /TOGGLE/.test(beh) ? 'Переключаемый' : 'Без цели',
    });
  }
  // Один звуковой файл — одному предмету (с лучшим совпадением)
  const itemByFile = new Map();
  for (const c of itemCands.sort((a, b) => b.cover - a.cover)) if (!itemByFile.has(c.src)) itemByFile.set(c.src, c);
  const items = [...itemByFile.values()].map(c => {
    const cfg = itemCfg[c.key] ?? {};
    const short = c.key.slice(5);
    return {
      id: c.key, name: c.name, ru: cfg.ru ?? null, aliases: [cfg.ru, ...(cfg.aliases ?? [])].filter(Boolean),
      event: c.ev, cost: c.cost, quality: c.quality, shop: c.shop, target: c.target,
      file: need('en', c.src, `assets/items/${short}`),
      icon: c.iconSrc ? need('en', c.iconSrc, `assets/items/icons/${short}`) : null,
    };
  });
  const noRu = items.filter(i => !i.ru).map(i => i.id);
  console.log(`\nПредметов со звуком: ${items.length}` + (noRu.length ? ` (без русского названия в tools/items.json: ${noRu.length})` : ''));
  if (noRu.length) report.info.push(`Предметы без названия в tools/items.json: ${noRu.join(', ')}`);
  const unusedCfg = Object.keys(itemCfg).filter(k => k.startsWith('item_') && !items.some(i => i.id === k));
  if (unusedCfg.length) report.warn.push(`В tools/items.json описаны, но не попали в игру (нет предмета или звука): ${unusedCfg.join(', ')}`);

  // Распаковка и копирование в assets
  const missing = [];
  for (const which of ['en', 'ru']) {
    if (!want[which].size) continue;
    console.log(`\nРаспаковываю из ${which === 'en' ? 'основного' : 'русского'} архива: ${want[which].size} файлов...`);
    const got = await extractFiles(which, [...want[which].keys()]);
    for (const [src, asset] of want[which]) {
      const f = got.get(src);
      if (!f) { missing.push(src); continue; }
      const dest = join(ROOT, asset + extname(f).toLowerCase());
      await mkdir(dirname(dest), { recursive: true });
      if (!await exists(dest)) await copyFile(f, dest);
    }
  }
  // Подставляем расширения в пути и выкидываем то, что не распаковалось
  const ext = new Map();
  for (const which of ['en', 'ru']) {
    const got = await extractFiles(which, [...want[which].keys()]);
    for (const [src, asset] of want[which]) { const f = got.get(src); if (f) ext.set(asset, asset + extname(f).toLowerCase()); }
  }
  const fix = a => ext.get(a) ?? null;
  for (const h of out) {
    for (const k of ['icon', 'mini', 'portrait']) h[k] = fix(h[k]);
    h.abilities = h.abilities.map(a => ({ ...a, file: fix(a.file), icon: a.icon ? fix(a.icon) : null })).filter(a => a.file);
    for (const k of ['ru', 'en']) h.voice[k] = h.voice[k].map(l => ({ ...l, file: fix(l.file) })).filter(l => l.file);
    if (!h.icon) report.warn.push(`${h.name}: нет иконки`);
    if (!h.abilities.length) report.warn.push(`${h.name}: нет ни одного звука способности`);
  }
  for (const it of items) { it.file = fix(it.file); it.icon = it.icon ? fix(it.icon) : null; }
  const itemsReady = items.filter(it => it.file).sort((a, b) => a.name.localeCompare(b.name));

  // Удаляем из папок собранных героев файлы, на которые больше нет ссылок (после смены выбора реплик)
  const used = new Set(out.flatMap(h => [h.icon, h.mini, h.portrait, ...h.abilities.map(a => a.file), ...h.abilities.map(a => a.icon), ...h.voice.ru.map(l => l.file), ...h.voice.en.map(l => l.file)]).filter(Boolean).map(p => join(ROOT, p)));
  let removed = 0;
  for (const h of out) {
    const walk = async d => {
      for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
        const p = join(d, e.name);
        if (e.isDirectory()) await walk(p);
        else if (!used.has(p)) { await rm(p); removed++; }
      }
    };
    await walk(join(ROOT, 'assets', 'heroes', h.id));
  }
  if (removed) console.log(`Удалено устаревших файлов: ${removed}`);

  // Слияние с уже собранными героями, если собирали не всех
  const dataPath = join(ROOT, 'data/data.js');
  let prev = [];
  if (ONLY.length && await exists(dataPath)) {
    const src = await readFile(dataPath, 'utf8');
    try { prev = JSON.parse(src.slice(src.indexOf('{'), src.lastIndexOf('}') + 1)).heroes ?? []; } catch {}
  }
  const merged = [...prev.filter(p => !out.some(o => o.id === p.id)), ...out]
    .sort((a, b) => a.name.localeCompare(b.name));
  await mkdir(join(ROOT, 'data'), { recursive: true });
  await writeFile(dataPath, '// Сгенерировано tools/collect.mjs — руками не править\nwindow.QUIZ_DATA = '
    + JSON.stringify({ generated: new Date().toISOString(), heroes: merged, items: itemsReady }, null, 1) + ';\n');
  console.log(`\nЗаписан data/data.js (героев: ${merged.length}, предметов: ${itemsReady.length})`);

  if (missing.length) report.warn.push(`Не распаковалось файлов: ${missing.length}\n    ` + missing.slice(0, 20).join('\n    '));
  for (const [k, title] of [['info', 'Заметки'], ['warn', 'Предупреждения']]) {
    if (report[k].length) console.log(`\n${title}:\n  ` + report[k].join('\n  '));
  }
}

main().catch(e => { console.error('\nОШИБКА:', e.message); process.exitCode = 1; });
