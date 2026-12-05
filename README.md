# Угадай героя

Фанатская викторина по Dota 2: угадай героя по звуку способности, ульту, реплике или цитате.
Звуки, иконки и озвучка взяты из файлов установленной Dota 2, тексты реплик — с Dota 2 Wiki. Dota 2 © Valve.

Режимы: способности, ульты, реплики (где есть — на русском), цитаты (RU / EN) × правила «Классика», «Похожие», «До ошибки»; отдельный режим «Признаки» в духе Dotadle; список героев по атрибутам; микшер громкости.

**Overwatch** (ветка `overwatch`): та же игра, переключатель Dota 2 / Overwatch вверху меню. Режимы: герой по реплике и по фразе ульты (RU / EN / Мульти), герой по выстрелу (или удару, если оружия нет), способность по звуку и «Признаки» (пол, роль, подкласс, раса, родина, год). Overwatch © Blizzard Entertainment.

## Скачать

Готовый установщик для Windows — в разделе [Releases](https://github.com/ya-ne-kurill1809/dotadle_ya_ne_kurill/releases). Dota 2, Steam и интернет для игры не нужны.

## Важно: звуки и база героев не в репозитории

Папки `assets/heroes/` (звуки, озвучка, иконки героев — файлы Valve, ~285 МБ), `assets/items/`, `assets/game-fonts/` (шрифты Reaver и Radiance),
`assets/music/` (музыка главного меню) и `data/` (база героев) в Git не хранятся.
Их собирает `npm run collect` из **установленной Dota 2** (нужна Dota 2 и Source 2 Viewer CLI в `tools/s2v/`).
Без них игра из исходников не запустится — для игры берите установщик из Releases.

## Сборка из исходников

1. Node.js LTS, затем `npm install`.
2. Source 2 Viewer CLI (github.com/ValveResourceFormat/ValveResourceFormat, `cli-windows-x64.zip`) распаковать в `tools/s2v/`.
3. `npm run collect` — соберёт `assets/heroes/` и `data/data.js` из Dota 2.
4. `npm start` — запустить, `npm run dist` — собрать установщик.

## Команды (в папке проекта)

| Что сделать | Команда |
|---|---|
| Запустить игру в окне (для проверки) | `npm start` |
| Собрать установщик `dist\Ugaday-geroya-Setup-<версия>.exe` | `npm run dist` |
| Собрать APK для Android `dist\Ugaday-geroya-<версия>.apk` | `npm run apk` |
| Пересобрать базу героев после обновления Доты | `npm run collect` |
| Собрать Overwatch (`data/ow.js`, `assets/ow/`, иконки игр `assets/games/`) | `npm run collect-ow` |
| Открыть игру в браузере | `node tools/serve.mjs`, затем http://localhost:5173 |
| Перерисовать иконку приложения | `powershell -ExecutionPolicy Bypass -File tools\make-icon.ps1` |

## Что где лежит

- `index.html` — вся игра (меню, режимы, рекорды).
- `main.js` — окно Electron.
- `data/data.js` — база героев, генерируется `tools/collect.mjs`, руками не править.
- `assets/` — звуки, иконки героев, шрифты (OFL), иконка приложения.
- `tools/heroes.json` — русское название (`ru`) и сленговые прозвища всех героев для ввода (пудж, шейкер, петух, фв...). Английские прозвища, настоящие имена и титулы сборщик добавляет сам с Dota 2 Wiki.
- `tools/races.json` — раса героя для режима «Признаки» (составлена вручную, в игре этих данных нет).
- `tools/positions.json` — позиции героя 1–5 (Керри, Мидер, Хардлейн, Саппорт, Хард саппорт), тоже вручную.
- `tools/collect-ow.mjs` — сборщик Overwatch: всё берёт из установленной игры через DataTool (github.com/overtools/OWLib, `toolchain-release.zip` распаковать в `tools/datatool/`). Первый запуск распаковывает озвучку (~6 минут).
- `tools/ow_heroes.json` — прозвища, раса и родина героев Overwatch (вручную); год выхода — в `YEARS` внутри сборщика.
- Звуки выстрелов и способностей Overwatch: `node tools/ow-sfx.mjs` распаковывает игровые звуки героев (~30 минут, один раз),
  затем `npm run collect-ow`. Какой звук чей, сборщик определяет сам (`tools/ow-sounds.mjs`): надстройка `tools/ow-hook/OwSounds.cs`
  читает через библиотеки DataTool игровые скрипты способностей и эффекты, на которые они ссылаются. Компилятор C# штатный в Windows.
- `tools/ow_music.json` (необязательный) — список треков из `tools/cache/ow/music` для музыки меню Overwatch.
- `tools/hero_years.json` — год выхода, если его нет на вики (новые герои).
- `tools/ability_sounds.json` — (необязательно) ручная привязка способность → звуковое событие, если автоматика ошиблась.
- `tools/s2v/` — Source 2 Viewer CLI для чтения файлов игры; `tools/cache/` — кэш, можно удалять.

Рекорды хранятся в профиле Windows: `%APPDATA%\Угадай героя`.

## Android

- `android/` — проект Capacitor (создан `npx cap add android`), `capacitor.config.json` — его настройки.
- Java 21 и Android SDK лежат в `C:\ugaday-android` (латинский путь: инструменты Android не работают с кириллицей). Окружение — `tools/android-env.ps1`.
- `tools/build-apk.ps1` (запускается через `npm run apk`): готовит `build/www`, синхронизирует, собирает через временную букву диска.
- `tools/android-icons.ps1` — иконки и заставка из `assets/icon.png`.
- **Ключ подписи APK: `C:\ugaday-android\keystore` — сохраните копию!** Без него новые версии не встанут поверх старых.
