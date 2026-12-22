# 生成安装向导品牌图（奶油纸张 + 手绘墨线 + 珊瑚红，与手绘 App 图标一致）
# 输出：installer/brand/wizard-large.png（328x628，2x 高清）、wizard-small.png（116x116，2x 高清）
param(
  [string]$OutDir = (Join-Path $PSScriptRoot 'brand'),
  [string]$IconPath = (Join-Path (Split-Path $PSScriptRoot -Parent) 'assets\icon.png'),
  [string]$Version = '5.35.0'
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

function New-RoundedPath([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

function Add-Sparkle($g, [single]$cx, [single]$cy, [single]$r, [System.Drawing.Color]$c, [single]$penW) {
  $pts = @(
    (New-Object System.Drawing.PointF($cx, ($cy - $r))),
    (New-Object System.Drawing.PointF(($cx + $r * 0.22), ($cy - $r * 0.22))),
    (New-Object System.Drawing.PointF(($cx + $r), $cy)),
    (New-Object System.Drawing.PointF(($cx + $r * 0.22), ($cy + $r * 0.22))),
    (New-Object System.Drawing.PointF($cx, ($cy + $r))),
    (New-Object System.Drawing.PointF(($cx - $r * 0.22), ($cy + $r * 0.22))),
    (New-Object System.Drawing.PointF(($cx - $r), $cy)),
    (New-Object System.Drawing.PointF(($cx - $r * 0.22), ($cy - $r * 0.22)))
  )
  $pen = New-Object System.Drawing.Pen($c, $penW)
  $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
  $g.DrawPolygon($pen, [System.Drawing.PointF[]]$pts)
  $pen.Dispose()
}

function New-LargeImage([int]$pw, [int]$ph) {
  $S = 4.0                       # 先按 4 倍逻辑尺寸绘制，再缩到目标像素
  $W = [int]($pw * $S); $H = [int]($ph * $S)
  $bmp = New-Object System.Drawing.Bitmap($W, $H, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $g.ScaleTransform([single]($W / 164.0), [single]($H / 314.0))

  # ---- 纸张底色 ----
  $rect = New-Object System.Drawing.RectangleF(0, 0, 164, 314)
  $lg = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect, [System.Drawing.Color]::FromArgb(255, 18, 70, 54), [System.Drawing.Color]::FromArgb(255, 7, 34, 27), [single]90)
  $g.FillRectangle($lg, $rect)
  $lg.Dispose()
  # 右上角一抹极淡的珊瑚光
  $gp = New-Object System.Drawing.Drawing2D.GraphicsPath
  $gp.AddEllipse(78, -46, 150, 150)
  $pgb = New-Object System.Drawing.Drawing2D.PathGradientBrush($gp)
  $pgb.CenterColor = [System.Drawing.Color]::FromArgb(80, 110, 242, 178)
  $pgb.SurroundColors = @([System.Drawing.Color]::FromArgb(0, 90, 232, 165))
  $g.FillPath($pgb, $gp)
  $pgb.Dispose(); $gp.Dispose()

  # ---- 纸张颗粒 ----
  $rnd = New-Object System.Random(20261218)
  for ($i = 0; $i -lt 900; $i++) {
    $px = $rnd.NextDouble() * 164; $py = $rnd.NextDouble() * 314
    $sz = 0.25 + $rnd.NextDouble() * 0.55
    $a = 6 + $rnd.Next(16)
    $col = if ($rnd.NextDouble() -lt 0.55) { [System.Drawing.Color]::FromArgb($a, 214, 255, 238) } else { [System.Drawing.Color]::FromArgb($a + 6, 255, 255, 255) }
    $br = New-Object System.Drawing.SolidBrush($col)
    $g.FillEllipse($br, [single]$px, [single]$py, [single]$sz, [single]$sz)
    $br.Dispose()
  }

  # ---- 图标下方的手绘珊瑚笔触（一段波浪线，像马克笔随手划的一道）----
  $ink = [System.Drawing.Color]::FromArgb(235, 236, 252, 244)
  $coral = [System.Drawing.Color]::FromArgb(255, 124, 240, 188)
  $wave = New-Object System.Drawing.Pen($coral, 3.2)
  $wave.StartCap = [System.Drawing.Drawing2D.LineCap]::Round; $wave.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pts = @(
    (New-Object System.Drawing.PointF(22, 160)), (New-Object System.Drawing.PointF(40, 155.5)),
    (New-Object System.Drawing.PointF(60, 160.5)), (New-Object System.Drawing.PointF(82, 155)),
    (New-Object System.Drawing.PointF(104, 160.5)), (New-Object System.Drawing.PointF(126, 155.5)),
    (New-Object System.Drawing.PointF(143, 158.5))
  )
  $g.DrawCurve($wave, [System.Drawing.PointF[]]$pts, [single]0.5)
  $wave.Dispose()

  # ---- 手绘风 App 图标 ----
  $icon = [System.Drawing.Image]::FromFile($IconPath)
  $ix = 28.0; $iy = 34.0; $is = 108.0
  # 轻微纸面投影（两层，模拟贴纸压在纸上）
  $sh1 = New-RoundedPath ($ix + 1.2) ($iy + 2.6) $is $is 18
  $b1 = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(46, 0, 0, 0))
  $g.FillPath($b1, $sh1); $b1.Dispose(); $sh1.Dispose()
  $sh2 = New-RoundedPath ($ix + 0.5) ($iy + 1.2) $is $is 18
  $b2 = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(34, 0, 0, 0))
  $g.FillPath($b2, $sh2); $b2.Dispose(); $sh2.Dispose()
  $clip = New-RoundedPath $ix $iy $is $is 17
  $oldClip = $g.Clip
  $g.SetClip($clip)
  $g.DrawImage($icon, [single]$ix, [single]$iy, [single]$is, [single]$is)
  $g.Clip = $oldClip
  $clip.Dispose(); $icon.Dispose()

  # ---- 标题 ----
  $title = 'Fairy Music'
  $fam = $null
  foreach ($name in @('Ink Free', 'Segoe Print', 'Segoe Script')) {
    try { $fam = New-Object System.Drawing.FontFamily($name); break } catch { }
  }
  if ($null -eq $fam) { $fam = New-Object System.Drawing.FontFamily('Segoe UI') }
  $style = if ($fam.IsStyleAvailable([System.Drawing.FontStyle]::Bold)) { [System.Drawing.FontStyle]::Bold } else { [System.Drawing.FontStyle]::Regular }
  $tp = New-Object System.Drawing.Drawing2D.GraphicsPath
  $sf = New-Object System.Drawing.StringFormat([System.Drawing.StringFormat]::GenericTypographic)
  $tp.AddString($title, $fam, [int]$style, 27, (New-Object System.Drawing.PointF(0, 0)), $sf)
  $tb = $tp.GetBounds()
  $tx = [single]((164 - $tb.Width) / 2 - $tb.X)
  $ty = [single](170 - $tb.Y)
  $m = New-Object System.Drawing.Drawing2D.Matrix
  $m.Translate($tx, $ty)
  $tp.Transform($m)
  $inkBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(246, 246, 255, 251))
  $g.FillPath($inkBrush, $tp)
  # 极细的珊瑚描边，让字带一点手绘感
  $edge = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(96, 130, 240, 190), 0.35)
  $g.DrawPath($edge, $tp)
  $edge.Dispose(); $inkBrush.Dispose(); $tp.Dispose(); $m.Dispose(); $sf.Dispose(); $fam.Dispose()

  # ---- 副标题 ----
  $sub = '聚合音乐 · 纯净聆听'
  $fSub = New-Object System.Drawing.Font('Microsoft YaHei', 9.2, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  $fSub = New-Object System.Drawing.Font('Microsoft YaHei', 9.2, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  $brSub = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(226, 192, 234, 220))
  $sfC = New-Object System.Drawing.StringFormat
  $sfC.Alignment = [System.Drawing.StringAlignment]::Center
  $g.DrawString($sub, $fSub, $brSub, (New-Object System.Drawing.PointF(82, 205)), $sfC)
  $brSub.Dispose(); $fSub.Dispose(); $sfC.Dispose()

  # ---- 手绘墨线分隔 ----
  $line = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(110, 222, 250, 240), 1.1)
  $line.StartCap = [System.Drawing.Drawing2D.LineCap]::Round; $line.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $g.DrawBezier($line, 46, 230, 68, 226.5, 96, 233, 118, 229.5)
  $line.Dispose()

  # ---- 点缀：手绘小星与墨点 ----
  Add-Sparkle $g 20 26 4.2 ([System.Drawing.Color]::FromArgb(215, 236, 252, 244)) 1.1
  Add-Sparkle $g 146 22 3.0 ([System.Drawing.Color]::FromArgb(225, 126, 242, 190)) 1.0
  Add-Sparkle $g 142 258 5.0 ([System.Drawing.Color]::FromArgb(190, 236, 252, 244)) 1.15
  Add-Sparkle $g 24 250 3.4 ([System.Drawing.Color]::FromArgb(210, 238, 112, 104)) 1.0
  $dot = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(175, 230, 250, 242))
  $g.FillEllipse($dot, 30, 276, 2.1, 2.1)
  $g.FillEllipse($dot, 130, 284, 1.7, 1.7)
  $dot.Dispose()
  # 底部版本号
  $fVer = New-Object System.Drawing.Font('Segoe UI', 8.4, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  $brVer = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(205, 170, 214, 198))
  $sfC2 = New-Object System.Drawing.StringFormat
  $sfC2.Alignment = [System.Drawing.StringAlignment]::Center
  $g.DrawString("v$Version", $fVer, $brVer, (New-Object System.Drawing.PointF(82, 292)), $sfC2)
  $brVer.Dispose(); $fVer.Dispose(); $sfC2.Dispose()

  $g.Dispose()

  $out = New-Object System.Drawing.Bitmap($pw, $ph, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g2 = [System.Drawing.Graphics]::FromImage($out)
  $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g2.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g2.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $attr = New-Object System.Drawing.Imaging.ImageAttributes
  $attr.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
  $dest = New-Object System.Drawing.Rectangle(0, 0, $pw, $ph)
  $g2.DrawImage($bmp, $dest, 0, 0, $W, $H, [System.Drawing.GraphicsUnit]::Pixel, $attr)
  $g2.Dispose(); $bmp.Dispose(); $attr.Dispose()
  return $out
}

function New-SmallImage([int]$px) {
  $icon = [System.Drawing.Image]::FromFile($IconPath)
  $out = New-Object System.Drawing.Bitmap($px, $px, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($out)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $pad = [single]($px * 0.02)
  $r = [single]($px * 0.16)
  $clip = New-RoundedPath $pad $pad ($px - 2 * $pad) ($px - 2 * $pad) $r
  $g.SetClip($clip)
  $attr = New-Object System.Drawing.Imaging.ImageAttributes
  $attr.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
  $g.DrawImage($icon, (New-Object System.Drawing.Rectangle(0, 0, $px, $px)), 0, 0, $icon.Width, $icon.Height, [System.Drawing.GraphicsUnit]::Pixel, $attr)
  $g.ResetClip(); $clip.Dispose(); $attr.Dispose(); $g.Dispose(); $icon.Dispose()
  return $out
}

$large = New-LargeImage 328 628
$large.Save((Join-Path $OutDir 'wizard-large.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$large.Dispose()
$small = New-SmallImage 116
$small.Save((Join-Path $OutDir 'wizard-small.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$small.Dispose()
Write-Host "brand images written to $OutDir"
