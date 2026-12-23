<#
.SYNOPSIS
  install.ps1 の試験。ネットワークは使わず、一時フォルダだけに書きます。失敗があれば終了コード 1。
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$installer = Join-Path $PSScriptRoot 'install.ps1'
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$root = Join-Path ([System.IO.Path]::GetTempPath()) ('rvc-setup-test-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$shortcuts = Join-Path $root 'start-menu'
$shortcut = Join-Path $shortcuts 'rvc-realtime.lnk'
$app = Join-Path $root 'Programs\rvc-realtime'
$script:failures = 0

function Assert-That([string]$Name, [bool]$Condition) {
    if ($Condition) {
        Write-Host "  ok    $Name"
    } else {
        Write-Host "  FAIL  $Name" -ForegroundColor Red
        $script:failures++
    }
}

# 配布物と同じ形の小さな ZIP。-Wrap は GitHub Actions の Artifacts と同じく ZIP を ZIP に入れる
function New-Package([string]$Version, [switch]$Wrap) {
    $work = Join-Path $root "src-$Version-$([Guid]::NewGuid().ToString('N').Substring(0, 6))"
    $name = "vcclient-$Version-windows-x86_64"
    $dir = Join-Path $work "in\$name"
    New-Item -ItemType Directory -Force -Path (Join-Path $dir 'web') | Out-Null
    foreach ($file in 'vcclient-app.exe', 'vcclient-server.exe', 'WebView2Loader.dll', 'web\index.html', 'README.txt', 'LICENSE.txt') {
        Set-Content -LiteralPath (Join-Path $dir $file) -Value $Version
    }
    $zip = Join-Path $work "$name.zip"
    [System.IO.Compression.ZipFile]::CreateFromDirectory((Join-Path $work 'in'), $zip)
    if ($Wrap) {
        $outer = Join-Path $work 'out'
        New-Item -ItemType Directory -Path $outer | Out-Null
        Move-Item -LiteralPath $zip -Destination $outer
        $zip = Join-Path $work 'vcclient-windows-x86_64.zip'
        [System.IO.Compression.ZipFile]::CreateFromDirectory($outer, $zip)
    }
    return $zip
}

# GitHub API の応答の代わり。download の場所にはローカルのファイルを書く
function New-Release([string]$Zip, [string]$Digest, [string]$Sums) {
    $name = Split-Path -Leaf $Zip
    $assets = @(@{ name = $name; browser_download_url = $Zip; digest = $Digest })
    if ($Sums) {
        $sumsFile = Join-Path (Split-Path -Parent $Zip) 'SHA256SUMS.txt'
        Set-Content -LiteralPath $sumsFile -Value "$Sums  $name" -Encoding Ascii
        $assets += @{ name = 'SHA256SUMS.txt'; browser_download_url = $sumsFile }
    }
    $json = Join-Path $root "release-$([Guid]::NewGuid().ToString('N').Substring(0, 6)).json"
    ConvertTo-Json -Depth 4 @{ tag_name = 'v0.0.0-test'; assets = $assets } | Set-Content -LiteralPath $json -Encoding UTF8
    return $json
}

function Invoke-Installer([string[]]$Arguments, [string]$Dir = $app) {
    $all = @('-NoProfile', '-NonInteractive', '-File', $installer, '-InstallDir', $Dir, '-ShortcutDir', $shortcuts) + $Arguments
    $script:output = (& $powershell @all) -join "`n"
    return $LASTEXITCODE
}

function Get-Version {
    $file = Join-Path $app 'vcclient-app.exe'
    if (-not (Test-Path -LiteralPath $file)) { return $null }
    return (Get-Content -LiteralPath $file -TotalCount 1)
}

function Get-LeftoverCount {
    return @(Get-ChildItem -LiteralPath (Split-Path -Parent $app) -Force | Where-Object { $_.Name -match '\.(new|old)-' }).Count
}

try {
    New-Item -ItemType Directory -Path $root | Out-Null
    Write-Host '文字コード'
    foreach ($script in $installer, $PSCommandPath) {
        $bytes = [System.IO.File]::ReadAllBytes($script)
        Assert-That "UTF-8 BOM: $(Split-Path -Leaf $script)" ($bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)
    }

    Write-Host '新規インストール (-ZipPath)'
    $v1 = New-Package '1.0.0'
    Set-Content -LiteralPath $v1 -Stream Zone.Identifier -Value "[ZoneTransfer]`r`nZoneId=3"
    Assert-That '終了コード 0' ((Invoke-Installer @('-ZipPath', $v1)) -eq 0)
    Assert-That 'プログラムが入る' ((Get-Version) -eq '1.0.0')
    Assert-That 'ショートカットができる' (Test-Path -LiteralPath $shortcut)
    Assert-That 'SHA-256 を表示する' ($script:output -match (Get-FileHash -LiteralPath $v1).Hash)
    $mark = Get-Content -LiteralPath (Join-Path $app 'vcclient-app.exe') -Stream Zone.Identifier -ErrorAction SilentlyContinue
    Assert-That 'インターネットの印を引き継ぐ' (($mark -join "`n") -match 'ZoneId=3')

    Write-Host 'リリースからの更新 (digest)'
    $v2 = New-Package '2.0.0'
    $json = New-Release $v2 ('sha256:' + (Get-FileHash -LiteralPath $v2).Hash.ToLower())
    Assert-That '終了コード 0' ((Invoke-Installer @('-ReleaseJson', $json)) -eq 0)
    Assert-That '新しい版になる' ((Get-Version) -eq '2.0.0')
    Assert-That '一時フォルダが残らない' ((Get-LeftoverCount) -eq 0)

    Write-Host 'リリースからの更新 (SHA256SUMS.txt)'
    $v3 = New-Package '3.0.0'
    $json = New-Release $v3 $null (Get-FileHash -LiteralPath $v3).Hash.ToLower()
    Assert-That '終了コード 0' ((Invoke-Installer @('-ReleaseJson', $json)) -eq 0)
    Assert-That '新しい版になる' ((Get-Version) -eq '3.0.0')

    Write-Host '入れないもの'
    $v4 = New-Package '4.0.0'
    $good = (Get-FileHash -LiteralPath $v4).Hash
    $bad = '0' * 64
    $cases = @(
        @{ Name = 'digest が違う'; Json = (New-Release $v4 "sha256:$bad") },
        @{ Name = 'SHA256SUMS.txt が違う'; Json = (New-Release $v4 $null $bad) },
        @{ Name = '片方だけ違う'; Json = (New-Release $v4 "sha256:$good" $bad) },
        @{ Name = 'SHA-256 がない'; Json = (New-Release $v4 $null) }
    )
    foreach ($case in $cases) {
        Assert-That "$($case.Name): 失敗する" ((Invoke-Installer @('-ReleaseJson', $case.Json)) -eq 1)
        Assert-That "$($case.Name): 前の版が残る" ((Get-Version) -eq '3.0.0')
    }
    $none = Join-Path $root 'no-release.json'
    Set-Content -LiteralPath $none -Value '{"message":"Not Found","status":"404"}' -Encoding UTF8
    Assert-That 'リリースがない: 失敗する' ((Invoke-Installer @('-ReleaseJson', $none)) -eq 1)
    Assert-That 'リリースがない: -ZipPath を案内する' ($script:output -match '-ZipPath')
    $broken = Join-Path $root 'broken.zip'
    Set-Content -LiteralPath $broken -Value 'not a zip'
    Assert-That '壊れた ZIP: 失敗する' ((Invoke-Installer @('-ZipPath', $broken)) -eq 1)
    Assert-That '壊れた ZIP: 前の版が残る' ((Get-Version) -eq '3.0.0')
    Assert-That '一時フォルダが残らない' ((Get-LeftoverCount) -eq 0)

    Write-Host 'GitHub Actions の Artifacts (ZIP の中の ZIP)'
    $wrapped = New-Package '5.0.0' -Wrap
    Assert-That '終了コード 0' ((Invoke-Installer @('-ZipPath', $wrapped)) -eq 0)
    Assert-That '新しい版になる' ((Get-Version) -eq '5.0.0')

    Write-Host 'プログラムが動いている'
    $server = Join-Path $app 'vcclient-server.exe'
    Copy-Item -LiteralPath (Join-Path $env:SystemRoot 'System32\PING.EXE') -Destination $server -Force
    $process = Start-Process -FilePath $server -ArgumentList '-n', '60', '127.0.0.1' -WindowStyle Hidden -PassThru
    try {
        $v6 = New-Package '6.0.0'
        Assert-That '更新は失敗する' ((Invoke-Installer @('-ZipPath', $v6)) -eq 1)
        Assert-That '理由にプロセスを示す' ($script:output -match "PID $($process.Id)")
        Assert-That '前の版が残る' ((Get-Version) -eq '5.0.0')
        Assert-That '削除も失敗する' ((Invoke-Installer @('-Uninstall')) -eq 1)
        Assert-That 'ファイルが残る' (Test-Path -LiteralPath (Join-Path $app 'web\index.html'))
    } finally {
        Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
        $process.WaitForExit()
    }

    Write-Host 'このプログラムのものではないフォルダ'
    $other = Join-Path $root 'other'
    New-Item -ItemType Directory -Path $other | Out-Null
    Set-Content -LiteralPath (Join-Path $other 'keep.txt') -Value 'keep'
    Assert-That 'インストールしない' ((Invoke-Installer @('-ZipPath', $v1) $other) -eq 1)
    Assert-That '削除しない' ((Invoke-Installer @('-Uninstall') $other) -eq 1)
    Assert-That '中身が残る' (Test-Path -LiteralPath (Join-Path $other 'keep.txt'))
    $mine = Join-Path $app 'my-recording.wav'
    Set-Content -LiteralPath $mine -Value 'keep'
    Assert-That '利用者のファイルがある: 更新しない' ((Invoke-Installer @('-ZipPath', $v1)) -eq 1)
    Assert-That '利用者のファイルがある: 削除しない' ((Invoke-Installer @('-Uninstall')) -eq 1)
    Assert-That '利用者のファイルが残る' (Test-Path -LiteralPath $mine)
    Remove-Item -LiteralPath $mine

    Write-Host 'web の中の利用者のファイル'
    $deep = Join-Path $app 'web\my-note.txt'
    Set-Content -LiteralPath $deep -Value 'keep'
    Assert-That '更新しない' ((Invoke-Installer @('-ZipPath', $v1)) -eq 1)
    Assert-That '削除しない' ((Invoke-Installer @('-Uninstall')) -eq 1)
    Assert-That 'ファイルと前の版が残る' ((Test-Path -LiteralPath $deep) -and (Get-Version) -eq '5.0.0')
    Remove-Item -LiteralPath $deep

    Write-Host '使用中のフォルダは、何も消さずに失敗する'
    function Assert-Intact([string]$Name) {
        Assert-That "${Name}: 全部残る" ((@(Get-ChildItem -LiteralPath $app -Recurse -File).Count -eq 7) -and (Get-Version) -eq '5.0.0')
        Assert-That "${Name}: ショートカットも残る" (Test-Path -LiteralPath $shortcut)
        Assert-That "${Name}: 一時フォルダが残らない" ((Get-LeftoverCount) -eq 0)
    }
    $lock = [System.IO.File]::Open((Join-Path $app 'vcclient-server.exe'), 'Open', 'Read', 'None')
    try {
        Assert-That 'ロックされたファイル: 削除は失敗する' ((Invoke-Installer @('-Uninstall')) -eq 1)
        Assert-That 'ロックされたファイル: 更新は失敗する' ((Invoke-Installer @('-ZipPath', $v1)) -eq 1)
    } finally {
        $lock.Dispose()
    }
    Assert-Intact 'ロックされたファイル'
    $process = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\PING.EXE') -ArgumentList '-n', '60', '127.0.0.1' -WorkingDirectory (Join-Path $app 'web') -WindowStyle Hidden -PassThru
    try {
        Assert-That '作業フォルダにしているプロセス: 削除は失敗する' ((Invoke-Installer @('-Uninstall')) -eq 1)
        Assert-That '作業フォルダにしているプロセス: 更新は失敗する' ((Invoke-Installer @('-ZipPath', $v1)) -eq 1)
    } finally {
        Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
        $process.WaitForExit()
    }
    Assert-Intact '作業フォルダにしているプロセス'

    Write-Host '入れ替えの失敗'
    $v7 = New-Package '7.0.0'
    Assert-That '失敗する' ((Invoke-Installer @('-ZipPath', $v7, '-TestFailure', 'Place')) -eq 1)
    Assert-Intact '入れ替えの失敗'
    Assert-That '戻せないときも失敗する' ((Invoke-Installer @('-ZipPath', $v7, '-TestFailure', 'Restore')) -eq 1)
    $kept = @(Get-ChildItem -LiteralPath (Split-Path -Parent $app) -Directory | Where-Object { $_.Name -like '*.old-*' })
    Assert-That '前の版が .old に残る' ($kept.Count -eq 1 -and (Get-Content -LiteralPath (Join-Path $kept[0].FullName 'vcclient-app.exe') -TotalCount 1) -eq '5.0.0')
    Assert-That '.old の場所を示す' ($kept.Count -eq 1 -and $script:output.Contains($kept[0].Name))
    if ($kept.Count -eq 1) { [System.IO.Directory]::Move($kept[0].FullName, $app) }

    Write-Host 'ZIP の外へ書こうとする ZIP'
    $slip = Join-Path $root 'slip.zip'
    Copy-Item -LiteralPath $v7 -Destination $slip
    $archive = [System.IO.Compression.ZipFile]::Open($slip, 'Update')
    try {
        $writer = New-Object System.IO.StreamWriter ($archive.CreateEntry('../escaped.txt').Open())
        $writer.Write('x')
        $writer.Dispose()
    } finally {
        $archive.Dispose()
    }
    Assert-That '失敗する' ((Invoke-Installer @('-ZipPath', $slip)) -eq 1)
    Assert-That '外にファイルを作らない' (-not (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $app) 'escaped.txt')))
    Assert-That '前の版が残る' ((Get-Version) -eq '5.0.0')

    Write-Host '削除'
    Assert-That '終了コード 0' ((Invoke-Installer @('-Uninstall')) -eq 0)
    Assert-That 'プログラムが消える' (-not (Test-Path -LiteralPath $app))
    Assert-That 'ショートカットが消える' (-not (Test-Path -LiteralPath $shortcut))
    Assert-That 'データの場所を示す' ($script:output -match 'vcclient')

    Write-Host '削除のあとの再インストール、空のフォルダ、-NoShortcut'
    New-Item -ItemType Directory -Path $app | Out-Null
    Assert-That '空のフォルダに入る' ((Invoke-Installer @('-ZipPath', $v1, '-NoShortcut')) -eq 0 -and (Get-Version) -eq '1.0.0')
    Assert-That 'ショートカットを作らない' (-not (Test-Path -LiteralPath $shortcut))
    Remove-Item -LiteralPath (Join-Path $app 'installed-files.txt')
    Assert-That '手で展開した形: 削除しない' ((Invoke-Installer @('-Uninstall')) -eq 1 -and (Get-Version) -eq '1.0.0')
    Assert-That '手で展開した形: 更新はできる' ((Invoke-Installer @('-ZipPath', $v7)) -eq 0 -and (Get-Version) -eq '7.0.0')
    foreach ($version in $v1, $null) {
        New-Item -ItemType Directory -Force -Path (Join-Path $app 'web\assets') | Out-Null
        Set-Content -LiteralPath (Join-Path $app 'web\assets\index-newer.js') -Value 'x'
        if ($version) {
            Assert-That '新しい ZIP を上から展開した形: 更新できる' ((Invoke-Installer @('-ZipPath', $version)) -eq 0 -and (Get-Version) -eq '1.0.0')
        } else {
            Assert-That '新しい ZIP を上から展開した形: 削除できる' ((Invoke-Installer @('-Uninstall')) -eq 0 -and -not (Test-Path -LiteralPath $app))
        }
    }
} finally {
    if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
}

if ($script:failures -gt 0) {
    Write-Host "$($script:failures) 件の失敗" -ForegroundColor Red
    exit 1
}
Write-Host 'すべて成功'
exit 0
