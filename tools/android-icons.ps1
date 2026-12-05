# Иконки и заставка Android из assets/icon.png (золотая кнопка Play).
# Запуск из папки проекта после «npx cap add android»:
#   powershell -ExecutionPolicy Bypass -File tools\android-icons.ps1
Add-Type -AssemblyName System.Drawing
$root = Split-Path $PSScriptRoot -Parent
$res = Join-Path $root 'android\app\src\main\res'
$src = [System.Drawing.Image]::FromFile((Join-Path $root 'assets\icon.png'))
$bgColor = [System.Drawing.Color]::FromArgb(255, 7, 9, 13)

function Save-Icon([int]$canvas, [double]$scale, [string]$path, [bool]$fill) {
  $bmp = New-Object System.Drawing.Bitmap $canvas, $canvas
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.InterpolationMode = 'HighQualityBicubic'; $g.PixelOffsetMode = 'HighQuality'
  if ($fill) { $g.Clear($bgColor) } else { $g.Clear([System.Drawing.Color]::Transparent) }
  $s = [int]($canvas * $scale); $o = [int](($canvas - $s) / 2)
  $g.DrawImage($src, $o, $o, $s, $s)
  $g.Dispose(); $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
}

# Обычная и круглая иконка (Android 7 и старше) и передний план адаптивной (Android 8+, зона 108dp)
$dens = @{ 'mdpi' = 1.0; 'hdpi' = 1.5; 'xhdpi' = 2.0; 'xxhdpi' = 3.0; 'xxxhdpi' = 4.0 }
foreach ($d in $dens.Keys) {
  $k = $dens[$d]; $dir = Join-Path $res "mipmap-$d"
  Save-Icon ([int](48 * $k)) 0.92 (Join-Path $dir 'ic_launcher.png') $false
  Save-Icon ([int](48 * $k)) 0.92 (Join-Path $dir 'ic_launcher_round.png') $false
  # Безопасная зона адаптивной иконки — 66 из 108 dp, рисуем чуть меньше
  Save-Icon ([int](108 * $k)) 0.60 (Join-Path $dir 'ic_launcher_foreground.png') $false
}
# Тёмный фон адаптивной иконки
Set-Content -Encoding utf8 (Join-Path $res 'values\ic_launcher_background.xml') @'
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#07090D</color>
</resources>
'@

# Заставка: тёмный фон и иконка по центру, размеры — как у исходных файлов Capacitor
Get-ChildItem $res -Recurse -Filter 'splash.png' | ForEach-Object {
  $old = [System.Drawing.Image]::FromFile($_.FullName); $w = $old.Width; $h = $old.Height; $old.Dispose()
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.InterpolationMode = 'HighQualityBicubic'; $g.Clear($bgColor)
  $s = [int]([Math]::Min($w, $h) * 0.28); $g.DrawImage($src, [int](($w - $s) / 2), [int](($h - $s) / 2), $s, $s)
  $g.Dispose(); $bmp.Save($_.FullName, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
}
$src.Dispose()
'Иконки и заставка Android готовы'
