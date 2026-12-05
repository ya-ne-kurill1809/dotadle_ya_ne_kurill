// Electron: открывает игру (index.html) в отдельном окне.
// Запуск для разработки: npm start. Сборка установщика: npm run dist.
const { app, BrowserWindow, shell, Menu } = require('electron');
const path = require('node:path');

// Служебная самопроверка: QUIZ_SELFTEST=1 npm start — печатает отчёт и закрывается
const SELFTEST = !!process.env.QUIZ_SELFTEST;

// Рекорды (localStorage) хранятся в профиле пользователя: %APPDATA%\Угадай героя.
// Самопроверка работает в отдельном временном профиле, чтобы не мешать открытой игре и её рекордам.
if (SELFTEST) app.setPath('userData', path.join(app.getPath('temp'), 'ugaday-geroya-selftest'));
if (!app.requestSingleInstanceLock()) app.quit();

let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 760,
    height: 940,
    minWidth: 420,
    minHeight: 600,
    title: 'Угадай героя',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    backgroundColor: '#0e1114', // без белой вспышки при запуске
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  Menu.setApplicationMenu(null);

  // Ссылки (например, на Dota 2 Wiki) — в обычном браузере, а не в окне игры
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) { e.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url); }
  });

  win.once('ready-to-show', () => { if (!SELFTEST) win.show(); });
  win.loadFile(path.join(__dirname, 'index.html'));

  if (SELFTEST) selfTest(win);
}

// Собранный .exe не пишет в консоль: QUIZ_SELFTEST=путь\к\отчёту.txt — отчёт в файл
function out(text) {
  if (/\.(txt|json)$/i.test(process.env.QUIZ_SELFTEST)) require('node:fs').writeFileSync(process.env.QUIZ_SELFTEST, text);
  else console.log(text);
}

function selfTest(w) {
  const problems = [];
  w.webContents.on('console-message', (e) => {
    const { level, message } = e;
    if (level === 'error' || level === 3) problems.push('console: ' + message);
  });
  w.webContents.on('did-fail-load', (_e, code, desc, url) => problems.push(`load failed ${code} ${desc} ${url}`));
  w.webContents.on('did-finish-load', async () => {
    try {
      const report = await w.webContents.executeJavaScript(`(async () => {
        await document.fonts.ready;
        const H = window.QUIZ_DATA?.heroes ?? [], OWH = window.QUIZ_DATA_OW?.heroes ?? [];
        const files = [...H.flatMap(h => [...h.abilities.map(a => a.file), ...h.voice.ru.map(l => l.file), ...h.voice.en.map(l => l.file)]),
                       ...(window.QUIZ_DATA?.items ?? []).map(i => i.file), ...(window.QUIZ_MUSIC ?? []),
                       ...OWH.flatMap(h => [...h.voice.ru, ...h.voice.en, ...h.ultLines.ru, ...h.ultLines.en].map(l => l.file)),
                       ...OWH.flatMap(h => [...(h.weapon?.files ?? []), ...h.abilities.flatMap(a => a.files ?? [])]),
                       ...(window.QUIZ_DATA_OW?.music ?? [])].filter(Boolean);
        const owImgs = OWH.flatMap(h => [h.icon, h.portrait, ...h.abilities.map(a => a.icon)]).filter(Boolean);
        const ctx = new OfflineAudioContext(1, 1, 44100);
        let bad = [];
        for (let i = 0; i < files.length; i += 16) {
          await Promise.all(files.slice(i, i + 16).map(async f => {
            try { const r = await fetch(f); await ctx.decodeAudioData(await r.arrayBuffer()); } catch (e) { bad.push(f); }
          }));
        }
        const imgs = [...H.flatMap(h => [h.icon, h.mini, h.portrait]).filter(Boolean), ...owImgs, 'assets/games/dota.png', 'assets/games/ow.png'];
        let badImg = 0;
        await Promise.all(imgs.map(src => new Promise(res => { const i = new Image(); i.onload = res; i.onerror = () => { badImg++; res(); }; i.src = src; })));
        let storage = false;
        try { localStorage.setItem('quiz.selftest', '1'); storage = localStorage.getItem('quiz.selftest') === '1'; localStorage.removeItem('quiz.selftest'); } catch {}
        return {
          game: document.body.classList.contains('ow') ? 'ow' : 'dota',
          heroes: H.length, owHeroes: OWH.length,
          sounds: files.length, badSounds: bad.length, badSample: bad.slice(0, 5),
          images: imgs.length, badImages: badImg,
          fontReaver: [...document.fonts].some(f => f.family.replace(/"/g,'') === 'Reaver' && f.status === 'loaded'),
          fontRadiance: [...document.fonts].some(f => f.family.replace(/"/g,'') === 'Radiance' && f.status === 'loaded'),
          musicTracks: (window.QUIZ_MUSIC ?? []).length,
          musicPlaying: !!window.QUIZ_MUSIC_PLAYING?.(),
          traitsHeroes: H.filter(h => h.traits?.year && h.traits?.race && h.traits?.positions?.length).length,
          menuCards: document.querySelectorAll('.card').length,
          storage,
          externalRequests: performance.getEntriesByType('resource').filter(r => !r.name.startsWith('file:')).map(r => r.name),
        };
      })()`);
      out('SELFTEST ' + JSON.stringify({ ...report, problems }, null, 1));
    } catch (e) {
      out('SELFTEST FAILED ' + e.message);
    }
    app.quit();
  });
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
