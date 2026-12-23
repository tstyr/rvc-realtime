<#
.SYNOPSIS
  rvc-realtime (VCClient) を現在のユーザー用にインストール、更新、削除します。管理者権限は要りません。

.DESCRIPTION
  引数なしでは、tstyr/rvc-realtime の公開されている最新リリースから Windows x64 の ZIP を取得し、
  SHA-256 を照合してから %LOCALAPPDATA%\Programs\rvc-realtime に入れます。
  モデルと設定 (%APPDATA%\vcclient) には触れません。

.PARAMETER ZipPath
  手元の ZIP から入れます (GitHub Actions の Artifacts から取得した ZIP もそのまま指定できます)。

.PARAMETER InstallDir
  インストール先を変えます。

.PARAMETER NoShortcut
  スタート メニューのショートカットを作りません。

.PARAMETER Uninstall
  プログラムのフォルダとショートカットを削除します。

.PARAMETER ReleaseJson
  試験用。GitHub API の応答の代わりに、このファイルを読みます (ダウンロード元にローカルのファイルを書けます)。

.PARAMETER ShortcutDir
  試験用。ショートカットを置くフォルダ。
#>
[CmdletBinding()]
param(
    [string]$ZipPath,
    [string]$InstallDir,
    [switch]$NoShortcut,
    [switch]$Uninstall,
    [string]$ReleaseJson,
    [string]$ShortcutDir
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue' # 5.1 は進み具合の表示でダウンロードが非常に遅くなる

$Repository = 'tstyr/rvc-realtime'
$ReleaseApi = "https://api.github.com/repos/$Repository/releases/latest"
$ActionsPage = "https://github.com/$Repository/actions/workflows/build.yml"
$WebView2Page = 'https://developer.microsoft.com/microsoft-edge/webview2/'
$ShortcutName = 'rvc-realtime.lnk'
$ManifestName = 'installed-files.txt'
# 配布物の直下にある名前。これ (と前回の installed-files.txt) に無いものがあるフォルダは、消さない
$PackageNames = @('vcclient-app.exe', 'vcclient-server.exe', 'WebView2Loader.dll', 'web',
    'LICENSE.txt', 'THIRD-PARTY-LICENSES.txt', 'README.txt', $ManifestName)

# 利用者に見せて終わる失敗
function Stop-Setup([string]$Message) {
    throw (New-Object System.ApplicationException $Message)
}

function Get-FullPath([string]$Path) {
    $full = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
    return [System.IO.Path]::GetFullPath($full).TrimEnd('\')
}

function Test-Environment {
    if (-not [Environment]::Is64BitOperatingSystem) {
        Stop-Setup '64 ビット版の Windows が必要です。この PC は 32 ビット版のため、インストールできません。'
    }
    if (-not ('RvcSetup.Kernel32' -as [type])) {
        Add-Type -Namespace RvcSetup -Name Kernel32 -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool IsProcessorFeaturePresent(uint feature);'
    }
    if (-not [RvcSetup.Kernel32]::IsProcessorFeaturePresent(40)) {
        Stop-Setup 'この CPU は AVX2 に対応していないため、動きません。AVX2 に対応した CPU (おおむね 2013 年以降の Intel Core、AMD Ryzen) の PC で使ってください。仮想マシンの場合は、CPU の機能が隠されていないか設定を確認してください。'
    }
    if (-not (Test-WebView2)) {
        Write-Warning "WebView2 ランタイムが見つかりません。ウィンドウの表示に必要です。次の Microsoft のページから「Evergreen」版を取得してインストールしてください: $WebView2Page"
    }
}

function Test-WebView2 {
    $client = 'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    foreach ($key in "HKLM:\SOFTWARE\WOW6432Node\$client", "HKLM:\SOFTWARE\$client", "HKCU:\Software\$client") {
        $entry = Get-ItemProperty -Path $key -Name pv -ErrorAction SilentlyContinue
        if ($entry -and $entry.pv -and $entry.pv -ne '0.0.0.0') { return $true }
    }
    return $false
}

# 公開されている最新リリースの情報。下書きとプレリリースは含まれない
function Get-Release {
    $noRelease = "公開されているリリースがまだありません。`n" +
    "次の方法でインストールできます。`n" +
    "  1. $ActionsPage を開き、新しい成功した実行の Artifacts から vcclient-windows-x86_64 を取得します (GitHub へのサインインが必要)。`n" +
    "  2. 取得した ZIP を指定して実行します: .\install.ps1 -ZipPath <取得した ZIP>"
    if ($ReleaseJson) {
        $release = Get-Content -LiteralPath $ReleaseJson -Raw -Encoding UTF8 | ConvertFrom-Json
    } else {
        try {
            $release = Invoke-RestMethod -Uri $ReleaseApi -UseBasicParsing -UserAgent 'rvc-realtime-installer' `
                -Headers @{ Accept = 'application/vnd.github+json' }
        } catch {
            $response = $_.Exception.Response
            if ($response -and [int]$response.StatusCode -eq 404) { Stop-Setup $noRelease }
            Stop-Setup "GitHub からリリースの情報を取得できませんでした。ネットワークの接続を確認して、しばらくしてから実行してください。($($_.Exception.Message))"
        }
    }
    if (-not $release.assets) { Stop-Setup $noRelease }
    return $release
}

function Save-Asset($Asset, [string]$Destination) {
    $url = [string]$Asset.browser_download_url
    if ($ReleaseJson -and (Test-Path -LiteralPath $url -PathType Leaf)) {
        Copy-Item -LiteralPath $url -Destination $Destination
        return
    }
    if (-not $url.StartsWith('https://')) { Stop-Setup "ダウンロード元が https ではありません: $url" }
    try {
        Invoke-WebRequest -Uri $url -OutFile $Destination -UseBasicParsing -UserAgent 'rvc-realtime-installer'
    } catch {
        Stop-Setup "ダウンロードに失敗しました: $url ($($_.Exception.Message))"
    }
}

# リリースの ZIP を取得して、SHA-256 を照合する。照合する値が無いものは入れない
function Get-ReleaseZip([string]$WorkDir) {
    $release = Get-Release
    $zips = @($release.assets | Where-Object { $_.name -like '*-windows-x86_64.zip' })
    if ($zips.Count -ne 1) {
        Stop-Setup "リリース $($release.tag_name) に Windows x64 の ZIP がありません (または複数あります)。"
    }
    $asset = $zips[0]
    $expected = @()
    if ([string]$asset.digest -match '^sha256:([0-9a-fA-F]{64})$') { $expected += $Matches[1] }
    $sums = $release.assets | Where-Object { $_.name -eq 'SHA256SUMS.txt' } | Select-Object -First 1
    if ($sums) {
        $sumsFile = Join-Path $WorkDir 'SHA256SUMS.txt'
        Save-Asset $sums $sumsFile
        foreach ($line in Get-Content -LiteralPath $sumsFile -Encoding UTF8) {
            if ($line -match '^([0-9a-fA-F]{64})[ \t]+\*?(.+?)\s*$' -and $Matches[2] -eq $asset.name) {
                $expected += $Matches[1]
            }
        }
    }
    if ($expected.Count -eq 0) {
        Stop-Setup "リリース $($release.tag_name) には $($asset.name) の SHA-256 がありません。内容を確かめられないため、インストールしません。"
    }
    Write-Host "リリース $($release.tag_name) の $($asset.name) を取得しています..."
    $zip = Join-Path $WorkDir 'package.zip'
    Save-Asset $asset $zip
    $actual = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
    foreach ($value in $expected) {
        if ($actual -ne $value) {
            Stop-Setup "SHA-256 が一致しません。ダウンロードが壊れたか、改ざんされた可能性があります。インストールしません。`n  期待: $value`n  実際: $actual"
        }
    }
    Write-Host "SHA-256 を確認しました: $actual"
    return $zip
}

function Expand-Zip([string]$Zip, [string]$Destination) {
    try {
        [System.IO.Compression.ZipFile]::ExtractToDirectory($Zip, $Destination)
    } catch {
        Stop-Setup "ZIP を展開できませんでした: $Zip ($($_.Exception.Message))"
    }
}

# 展開したフォルダの中で、プログラムがある場所 (直下か、1 つだけあるフォルダの中)
function Find-PackageRoot([string]$Dir) {
    $candidates = @($Dir) + @(Get-ChildItem -LiteralPath $Dir -Directory -Force | ForEach-Object { $_.FullName })
    foreach ($candidate in $candidates) {
        if ((Test-Path -LiteralPath (Join-Path $candidate 'vcclient-app.exe') -PathType Leaf) -and
            (Test-Path -LiteralPath (Join-Path $candidate 'vcclient-server.exe') -PathType Leaf)) {
            return $candidate
        }
    }
    return $null
}

# 配布物の ZIP か、それを 1 つ含む ZIP (GitHub Actions の Artifacts) を展開して、プログラムの場所を返す
function Expand-Package([string]$Zip, [string]$Staging, [string]$WorkDir) {
    Expand-Zip $Zip $Staging
    $root = Find-PackageRoot $Staging
    if ($root) { return $root }
    $inner = @(Get-ChildItem -LiteralPath $Staging -File -Filter '*-windows-x86_64.zip')
    if ($inner.Count -eq 1) {
        $moved = Join-Path $WorkDir 'inner.zip'
        Move-Item -LiteralPath $inner[0].FullName -Destination $moved
        Expand-Zip $moved $Staging
        $root = Find-PackageRoot $Staging
        if ($root) { return $root }
    }
    Stop-Setup 'この ZIP は VCClient の Windows 版ではありません (vcclient-app.exe と vcclient-server.exe がありません)。'
}

# ブラウザで取得した ZIP の「インターネットから取得した」印 (Zone.Identifier) は、展開すると失われる。
# SmartScreen の確認が省かれないように、展開したファイルに引き継ぐ
function Set-ZoneMark([string]$Dir, [string]$Zone) {
    if (-not $Zone) { return }
    foreach ($file in Get-ChildItem -LiteralPath $Dir -Recurse -File -Force) {
        if ('.exe', '.dll' -contains $file.Extension) {
            Set-Content -LiteralPath $file.FullName -Stream Zone.Identifier -Value $Zone
        }
    }
}

function Assert-NotRunning([string]$Dir) {
    $prefix = $Dir + '\'
    $running = @(Get-CimInstance Win32_Process | Where-Object {
            $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
        })
    if ($running.Count -gt 0) {
        $names = ($running | ForEach-Object { "$($_.Name) (PID $($_.ProcessId))" }) -join ', '
        Stop-Setup "このフォルダのプログラムが動いています: $names`nVCClient のウィンドウを閉じ、サーバを終了してから、もう一度実行してください。"
    }
}

# 消したり置き換えたりしてよいのは、このプログラムだけが入っているフォルダ
function Assert-OurFolder([string]$Dir) {
    $item = Get-Item -LiteralPath $Dir -Force
    if (-not $item.PSIsContainer) { Stop-Setup "インストール先がフォルダではありません: $Dir" }
    if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
        Stop-Setup "インストール先がリンク (ジャンクション) のため、変更しません: $Dir"
    }
    if (-not (Test-Path -LiteralPath (Join-Path $Dir 'vcclient-app.exe') -PathType Leaf)) {
        Stop-Setup "このフォルダには vcclient-app.exe がないため、変更しません: $Dir"
    }
    $known = $PackageNames
    $manifest = Join-Path $Dir $ManifestName
    if (Test-Path -LiteralPath $manifest) { $known += Get-Content -LiteralPath $manifest -Encoding UTF8 }
    $other = @(Get-ChildItem -LiteralPath $Dir -Force | Where-Object { $known -notcontains $_.Name })
    if ($other.Count -gt 0) {
        $names = ($other | Select-Object -First 10 | ForEach-Object { $_.Name }) -join ', '
        Stop-Setup "このフォルダには VCClient のものではないファイルがあるため、変更しません: $Dir`n  $names`n必要なファイルをほかの場所へ移してから、もう一度実行してください。"
    }
}

function Get-ShortcutPath {
    $dir = $ShortcutDir
    if (-not $dir) { $dir = [Environment]::GetFolderPath('Programs') }
    return Join-Path (Get-FullPath $dir) $ShortcutName
}

function New-Shortcut([string]$Dir) {
    $path = Get-ShortcutPath
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $path) | Out-Null
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
    $link.TargetPath = Join-Path $Dir 'vcclient-app.exe'
    $link.WorkingDirectory = $Dir
    $link.Description = 'Realtime Voice Changer Client'
    $link.Save()
    Write-Host "スタート メニューに登録しました: $path"
}

# このインストール先を指すショートカットだけを消す
function Remove-Shortcut([string]$Dir) {
    $path = Get-ShortcutPath
    if (-not (Test-Path -LiteralPath $path)) { return }
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
    if ($link.TargetPath -eq (Join-Path $Dir 'vcclient-app.exe')) {
        Remove-Item -LiteralPath $path -Force
        Write-Host "ショートカットを削除しました: $path"
    }
}

function Remove-Leftover([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    try {
        Remove-Item -LiteralPath $Path -Recurse -Force
    } catch {
        Write-Warning "一時フォルダを削除できませんでした。あとで削除してください: $Path"
    }
}

function Install-Package([string]$Dir) {
    Test-Environment
    if (Test-Path -LiteralPath $Dir) {
        Assert-OurFolder $Dir
        Assert-NotRunning $Dir
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $parent = Split-Path -Parent $Dir
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
    $id = [Guid]::NewGuid().ToString('N').Substring(0, 8)
    $staging = "$Dir.new-$id"
    $old = "$Dir.old-$id"
    $work = Join-Path ([System.IO.Path]::GetTempPath()) "rvc-realtime-setup-$id"
    New-Item -ItemType Directory -Path $work | Out-Null
    $swapped = $false
    try {
        if ($ZipPath) {
            $zip = Get-FullPath $ZipPath
            if (-not (Test-Path -LiteralPath $zip -PathType Leaf)) { Stop-Setup "ZIP が見つかりません: $zip" }
            Write-Host "$zip の SHA-256: $((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash)"
            $zone = Get-Content -LiteralPath $zip -Stream Zone.Identifier -ErrorAction SilentlyContinue
            $zone = $zone -join "`r`n"
        } else {
            $zip = Get-ReleaseZip $work
            $zone = "[ZoneTransfer]`r`nZoneId=3"
        }
        $root = Expand-Package $zip $staging $work
        Set-ZoneMark $root $zone
        $names = Get-ChildItem -LiteralPath $root -Force | ForEach-Object { $_.Name }
        Set-Content -LiteralPath (Join-Path $root $ManifestName) -Value $names -Encoding UTF8

        # 新しいフォルダができてから入れ替える。途中で失敗したら、前の版を元に戻す
        $updating = Test-Path -LiteralPath $Dir
        if ($updating) {
            Assert-NotRunning $Dir
            try {
                [System.IO.Directory]::Move($Dir, $old)
            } catch {
                Stop-Setup "前の版のフォルダを移動できません。フォルダを開いているプログラムを閉じてから、もう一度実行してください。前の版はそのままです。($($_.Exception.Message))"
            }
        }
        try {
            [System.IO.Directory]::Move($root, $Dir)
        } catch {
            if ($updating) { [System.IO.Directory]::Move($old, $Dir) }
            Stop-Setup "新しい版を配置できませんでした。前の版はそのままです。($($_.Exception.Message))"
        }
        $swapped = $true
    } finally {
        Remove-Leftover $staging
        # 前の版は、入れ替えが済んだときだけ消す (元に戻せなかったときは残しておく)
        if ($swapped) { Remove-Leftover $old }
        Remove-Leftover $work
    }
    if (-not $NoShortcut) {
        try {
            New-Shortcut $Dir
        } catch {
            Write-Warning "ショートカットを作れませんでした。$Dir\vcclient-app.exe をダブルクリックして起動してください。($($_.Exception.Message))"
        }
    }
    if ($updating) { Write-Host "更新しました: $Dir" } else { Write-Host "インストールしました: $Dir" }
    Write-Host 'コード署名がないため、最初の起動で SmartScreen の警告が出ることがあります (「詳細情報」→「実行」)。'
}

function Uninstall-Package([string]$Dir) {
    if (Test-Path -LiteralPath $Dir) {
        Assert-OurFolder $Dir
        Assert-NotRunning $Dir
        Remove-Item -LiteralPath $Dir -Recurse -Force
        Write-Host "プログラムを削除しました: $Dir"
    } else {
        Write-Host "インストールされていません: $Dir"
    }
    Remove-Shortcut $Dir
    Write-Host "モデル、設定、ログは残っています: $env:APPDATA\vcclient (不要ならフォルダを手で削除してください)"
}

try {
    # Windows PowerShell 5.1 は、既定のままだと GitHub に接続できないことがある
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    if (-not $InstallDir) {
        if (-not $env:LOCALAPPDATA) { Stop-Setup 'LOCALAPPDATA がありません。-InstallDir でインストール先を指定してください。' }
        $InstallDir = Join-Path $env:LOCALAPPDATA 'Programs\rvc-realtime'
    }
    $target = Get-FullPath $InstallDir
    if (-not (Split-Path -Parent $target)) { Stop-Setup "ドライブの直下は指定できません: $InstallDir" }
    if ($Uninstall) { Uninstall-Package $target } else { Install-Package $target }
} catch {
    Write-Host "エラー: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
exit 0
