# Сборка Android-APK одной командой:  npm run apk
# Результат: dist\Ugaday-geroya-<версия>.apk
# Нужны Java 21 и Android SDK в C:\ugaday-android (см. tools\android-env.ps1).
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $PSScriptRoot 'android-env.ps1')
Set-Location $root

Write-Host '1/4 Готовлю веб-часть...'
node tools/prepare-mobile.mjs
if ($LASTEXITCODE) { throw 'prepare-mobile.mjs завершился с ошибкой' }

Write-Host '2/4 Синхронизирую с Android-проектом...'
npx cap sync android
if ($LASTEXITCODE) { throw 'cap sync завершился с ошибкой' }

# Путь к SDK и разрешение на нелатинский путь проекта (на всякий случай)
Set-Content -Encoding ascii (Join-Path $root 'android\local.properties') 'sdk.dir=C\:\\ugaday-android\\sdk'
$gp = Join-Path $root 'android\gradle.properties'
if (-not (Select-String -Path $gp -Pattern 'overridePathCheck' -Quiet)) { Add-Content -Encoding ascii $gp "`nandroid.overridePathCheck=true" }

# Инструменты Android ломаются на кириллице в пути — собираем через временную букву диска
$letter = @('U','V','W','X','Y','Z') | Where-Object { -not (Test-Path "$($_):\") } | Select-Object -First 1
if (-not $letter) { throw 'Нет свободной буквы диска для сборки' }
subst "$($letter):" "$root"
try {
  Write-Host "3/4 Собираю APK (через $($letter):)..."
  Set-Location "$($letter):\android"
  & .\gradlew.bat assembleRelease --no-daemon --console=plain
  if ($LASTEXITCODE) { throw 'Сборка Gradle завершилась с ошибкой' }
} finally {
  Set-Location $root
  subst "$($letter):" /d
}

Write-Host '4/4 Копирую результат...'
$ver = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$apk = Join-Path $root 'android\app\build\outputs\apk\release\app-release.apk'
if (-not (Test-Path $apk)) { throw "Не найден $apk" }
$out = Join-Path $root "dist\Ugaday-geroya-$ver.apk"
New-Item -ItemType Directory -Force (Join-Path $root 'dist') | Out-Null
Copy-Item $apk $out -Force
Write-Host ("Готово: dist\Ugaday-geroya-$ver.apk ({0} МБ)" -f [math]::Round((Get-Item $out).Length / 1MB, 1))
