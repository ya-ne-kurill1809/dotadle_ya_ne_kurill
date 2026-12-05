// Разметка звуков Overwatch на слух: какой звук — выстрел/удар героя, какой — его способность.
// Запуск: node tools/label-ow.mjs   → откройте адрес из консоли (с телефона — адрес с 192.168…, в той же Wi‑Fi сети).
// Каждое назначение сразу сохраняется в tools/ow_sounds.json; сборщик collect-ow.mjs берёт звуки оттуда.

import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync, createReadStream, statSync } from 'node:fs';
import { dirname, join, normalize, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SFX = join(ROOT, 'tools', 'cache', 'ow', 'sfx');
const LABELS = join(ROOT, 'tools', 'ow_sounds.json');
const PORT = +(process.argv[2] || 5180);
const SHARED_MIN = 3; // звук есть у 3+ героев — общий (шаги, попадания), не показываем

const readJson = p => JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, ''));
let labels = existsSync(LABELS) ? readJson(LABELS) : {};

function heroesData() {
  global.window = {};
  new Function(readFileSync(join(ROOT, 'data', 'ow.js'), 'utf8'))();
  return window.QUIZ_DATA_OW.heroes;
}

function buildData() {
  const heroes = heroesData();
  const idx = {};
  for (const h of heroes) {
    const p = join(SFX, h.id, 'index.json');
    if (existsSync(p)) idx[h.id] = readJson(p).groups;
  }
  const count = new Map();
  for (const gs of Object.values(idx)) for (const g of gs) count.set(g.id, (count.get(g.id) ?? 0) + 1);
  return heroes.map(h => {
    const gs = (idx[h.id] ?? []).filter(g => count.get(g.id) < SHARED_MIN || Object.values(labels[h.id] ?? {}).includes(g.id));
    const main = gs.filter(g => g.where.some(w => !w.startsWith('Models'))), anim = gs.filter(g => g.where.every(w => w.startsWith('Models')));
    const sort = a => a.sort((x, y) => y.variants - x.variants || x.files[0].sec - y.files[0].sec);
    return {
      id: h.id, name: h.name, ru: h.ru, icon: h.icon, role: h.traits.role, ready: !!idx[h.id],
      targets: [{ key: 'weapon', name: 'Выстрел / удар', hint: 'основная атака: выстрел, а если оружия нет — удар' },
        ...h.abilities.map(a => ({ key: a.key, name: a.name, en: a.en, icon: a.icon, ult: a.ult, kind: a.kind }))],
      groups: [...sort(main).map(g => ({ ...g, anim: false })), ...sort(anim).map(g => ({ ...g, anim: true }))]
        .map(g => ({ id: g.id, variants: g.variants, anim: g.anim, files: g.files.map(f => ({ ...f, url: `/sfx/${h.id}/${f.file}` })) })),
    };
  });
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.ogg': 'audio/ogg', '.png': 'image/png', '.js': 'text/javascript' };
function sendFile(res, p) {
  if (!existsSync(p) || !statSync(p).isFile()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[extname(p)] ?? 'application/octet-stream', 'Cache-Control': 'max-age=3600' });
  createReadStream(p).pipe(res);
}
const inside = (base, rel) => { const p = normalize(join(base, rel)); return p.startsWith(base) ? p : null; };

createServer(async (req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  try {
    if (url === '/' || url === '/index.html') return sendFile(res, join(ROOT, 'tools', 'label-ow.html'));
    if (url === '/data') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ heroes: buildData(), labels })); }
    if (url.startsWith('/sfx/')) { const p = inside(SFX, url.slice(5)); return p ? sendFile(res, p) : (res.writeHead(403), res.end()); }
    if (url.startsWith('/assets/ow/')) { const p = inside(join(ROOT, 'assets', 'ow'), url.slice(11)); return p ? sendFile(res, p) : (res.writeHead(403), res.end()); }
    if (url === '/save' && req.method === 'POST') {
      let body = ''; for await (const c of req) body += c;
      const { hero, target, group } = JSON.parse(body);
      if (!/^[a-z0-9_]+$/.test(hero) || !/^[a-z0-9_]+$/.test(target)) throw new Error('bad');
      labels[hero] ??= {};
      if (group === null) delete labels[hero][target]; else labels[hero][target] = String(group);
      if (!Object.keys(labels[hero]).length) delete labels[hero];
      await writeFile(LABELS, JSON.stringify(labels, null, 1));
      res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true }));
    }
    res.writeHead(404); res.end();
  } catch (e) { res.writeHead(500); res.end(String(e.message)); }
}).listen(PORT, '0.0.0.0', () => {
  const ips = Object.values(networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  console.log(`Разметка звуков Overwatch:\n  на этом компьютере: http://localhost:${PORT}`);
  for (const ip of ips) console.log(`  с телефона (та же Wi‑Fi): http://${ip}:${PORT}`);
});
