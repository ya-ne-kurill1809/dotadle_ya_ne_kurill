# Рисует иконку приложения (как кнопка Play в игре) в build/icon.png и assets/icon.png.
# Запуск из папки проекта: powershell -ExecutionPolicy Bypass -File tools\make-icon.ps1
Add-Type -AssemblyName System.Drawing
$root = Split-Path $PSScriptRoot -Parent
$S = 512
$bmp = New-Object System.Drawing.Bitmap $S, $S
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.Clear([System.Drawing.Color]::Transparent)

$gold  = [System.Drawing.Color]::FromArgb(255, 231, 184, 74)
$gold2 = [System.Drawing.Color]::FromArgb(255, 185, 134, 42)

# Тёмный круг с мягким градиентом
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$path.AddEllipse(16, 16, $S - 32, $S - 32)
$br = New-Object System.Drawing.Drawing2D.PathGradientBrush $path
$br.CenterPoint = New-Object System.Drawing.PointF ($S / 2), ($S * 0.4)
$br.CenterColor = [System.Drawing.Color]::FromArgb(255, 48, 45, 36)
$br.SurroundColors = @([System.Drawing.Color]::FromArgb(255, 14, 17, 20))
$g.FillEllipse($br, 16, 16, $S - 32, $S - 32)

# Золотое кольцо
$pen = New-Object System.Drawing.Pen $gold, 26
$g.DrawEllipse($pen, 29, 29, $S - 58, $S - 58)

# Треугольник Play
$tri = [System.Drawing.PointF[]]@(
  (New-Object System.Drawing.PointF 140, 156),
  (New-Object System.Drawing.PointF 140, 356),
  (New-Object System.Drawing.PointF 286, 256))
$g.FillPolygon((New-Object System.Drawing.SolidBrush $gold), $tri)

# Звуковые волны справа
$wave = New-Object System.Drawing.Pen $gold2, 16
$wave.StartCap = 'Round'; $wave.EndCap = 'Round'
$g.DrawArc($wave, 250, 191, 90, 130, -45, 90)
$g.DrawArc($wave, 236, 151, 150, 210, -42, 84)

$g.Dispose()
New-Item -ItemType Directory -Force (Join-Path $root 'build') | Out-Null
$bmp.Save((Join-Path $root 'build\icon.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Save((Join-Path $root 'assets\icon.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
'Иконка готова: build\icon.png, assets\icon.png'
