// Собирает веб-часть игры для Android-приложения (Capacitor) в build/www:
// index.html + data + assets. Запускается сам из `npm run apk`.
import { cp, rm, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'build', 'www');

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
for (const p of ['index.html', 'data', 'assets']) await cp(join(ROOT, p), join(OUT, p), { recursive: true });

// Только для Android: браузерные сборки Capacitor и плагина App (кнопка «Назад»).
// В версию для ПК они не попадают, там они не нужны.
await mkdir(join(OUT, 'vendor'), { recursive: true });
await cp(join(ROOT, 'node_modules/@capacitor/core/dist/capacitor.js'), join(OUT, 'vendor/capacitor.js'));
await cp(join(ROOT, 'node_modules/@capacitor/app/dist/plugin.js'), join(OUT, 'vendor/capacitor-app.js'));
const htmlPath = join(OUT, 'index.html');
const html = await readFile(htmlPath, 'utf8');
const tag = '<script src="data/data.js"></script>';
if (!html.includes(tag)) throw new Error('В index.html не нашёл подключение data/data.js');
await writeFile(htmlPath, html.replace(tag, '<script src="vendor/capacitor.js"></script>\n<script src="vendor/capacitor-app.js"></script>\n' + tag));

console.log('Веб-часть для Android готова: build/www');
