$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

$outDir = Join-Path $PSScriptRoot "..\src\assets"
if (-not (Test-Path $outDir)) {
    New-Item -ItemType Directory -Path $outDir | Out-Null
}

$size = 1024
$bmp = New-Object System.Drawing.Bitmap $size, $size
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.Clear([System.Drawing.Color]::Transparent)

# Rounded dark indigo-slate background
$rect = New-Object System.Drawing.Rectangle 48, 48, 928, 928
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$radius = 224
$diam = $radius * 2
$path.AddArc($rect.X, $rect.Y, $diam, $diam, 180, 90)
$path.AddArc($rect.Right - $diam, $rect.Y, $diam, $diam, 270, 90)
$path.AddArc($rect.Right - $diam, $rect.Bottom - $diam, $diam, $diam, 0, 90)
$path.AddArc($rect.X, $rect.Bottom - $diam, $diam, $diam, 90, 90)
$path.CloseFigure()

$bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.Point 0, 0),
    (New-Object System.Drawing.Point 1024, 1024),
    ([System.Drawing.Color]::FromArgb(255, 18, 22, 38)),
    ([System.Drawing.Color]::FromArgb(255, 36, 26, 72))
)
$g.FillPath($bgBrush, $path)

$borderPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(180, 124, 92, 255)), 24
$g.DrawPath($borderPen, $path)

# Draw stylized "S" glyph
$font = New-Object System.Drawing.Font "Segoe UI", 512, ([System.Drawing.FontStyle]::Bold)
$textBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.Point 160, 160),
    (New-Object System.Drawing.Point 840, 840),
    ([System.Drawing.Color]::FromArgb(255, 56, 189, 248)),
    ([System.Drawing.Color]::FromArgb(255, 168, 85, 247))
)
$sf = New-Object System.Drawing.StringFormat
$sf.Alignment = [System.Drawing.StringAlignment]::Center
$sf.LineAlignment = [System.Drawing.StringAlignment]::Center
$g.DrawString("S", $font, $textBrush, (New-Object System.Drawing.RectangleF 0, 16, 1024, 1024), $sf)

$outPath = Join-Path $outDir "icon.png"
$bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
Write-Host "Generated $outPath"
