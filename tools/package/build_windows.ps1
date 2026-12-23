<#
.SYNOPSIS
  Windows (x64) の配布物を Windows 上で作る: dist-package\vcclient-<版>-windows-x86_64.zip

.DESCRIPTION
  tools/package/package_windows.sh (Linux からのクロスビルド) と同じ設定と中身で作る。何もインストールしない。
  要るもの: Rust、llvm-mingw (LLVM_MINGW=<dir>。既定: <repo>\sdk\llvm-mingw\*)、Node.js、pnpm。
  Rust のホストが x86_64-pc-windows-gnu でないときは、target x86_64-pc-windows-gnu と、ビルドスクリプト用の
  ホスト側のリンカ (MSVC ならその Build Tools) も要る。
  環境変数: VCCLIENT_VERSION、VCCLIENT_PACKAGE_DIR、VCCLIENT_SKIP_GUI=1、VCCLIENT_THIRD_PARTY
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$Root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$Apps = Join-Path $Root 'src\apps'
$Target = 'x86_64-pc-windows-gnu'

function Invoke-Native([string]$Command, [string[]]$Arguments) {
    # 5.1 は標準エラー出力を例外にすることがあるので、成否は終了コードで見る
    $ErrorActionPreference = 'Continue'
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "失敗しました (終了コード $LASTEXITCODE): $Command $($Arguments -join ' ')"
    }
}

function Find-Tool([string[]]$Names) {
    foreach ($name in $Names) {
        $found = Get-Command $name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($found) { return $found.Source }
    }
    return $null
}

function Get-LlvmMingw {
    if ($env:LLVM_MINGW) { return $env:LLVM_MINGW }
    $found = Get-ChildItem -LiteralPath (Join-Path $Root 'sdk\llvm-mingw') -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found) { return $found.FullName }
    return $null
}

# zip コマンドと同じく、区切りは / で、フォルダ名 (配布物の名前) を先頭に付ける
function New-PackageZip([string]$Stage, [string]$Zip) {
    $base = (Split-Path -Parent $Stage).TrimEnd('\').Length + 1
    $archive = [System.IO.Compression.ZipFile]::Open($Zip, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($file in Get-ChildItem -LiteralPath $Stage -Recurse -File -Force) {
            $name = $file.FullName.Substring($base).Replace('\', '/')
            [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $name,
                [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
        }
    } finally {
        $archive.Dispose()
    }
}

$saved = @{}
Get-ChildItem Env: | ForEach-Object { $saved[$_.Name] = $_.Value }
try {
    # --- 道具の確認 (足りないものをまとめて知らせる) ---
    $missing = @()
    $cargo = Find-Tool 'cargo'
    $rustc = Find-Tool 'rustc'
    if (-not $cargo -or -not $rustc) { $missing += 'Rust (cargo、rustc): https://rustup.rs/ (上流の CI は 1.96.1)' }
    $mingw = Get-LlvmMingw
    if (-not $mingw -or -not (Test-Path -LiteralPath (Join-Path $mingw 'bin\x86_64-w64-mingw32-clang.exe'))) {
        $missing += 'llvm-mingw (UCRT x86_64 版): https://github.com/mstorsjo/llvm-mingw/releases を展開して、環境変数 LLVM_MINGW にその場所を指定してください (CI は 20240619)'
    }
    $node = Find-Tool 'node'
    if (-not $node) { $missing += 'Node.js: https://nodejs.org/ (CI は 24)' }
    $pnpm = Find-Tool 'pnpm.cmd', 'pnpm'
    $skipGui = $env:VCCLIENT_SKIP_GUI -eq '1' -and (Test-Path -LiteralPath (Join-Path $Apps 'gui\dist\index.html'))
    if (-not $pnpm -and -not $skipGui) { $missing += 'pnpm: https://pnpm.io/installation (CI は 10.28.1)' }
    $hostTriple = $null
    if ($rustc) {
        $hostTriple = (& $rustc -vV | Where-Object { $_ -like 'host:*' }) -replace '^host:\s*', ''
        if ($hostTriple -ne $Target) {
            $sysroot = (& $rustc --print sysroot)
            if (-not (Test-Path -LiteralPath (Join-Path $sysroot "lib\rustlib\$Target\lib"))) {
                $missing += "Rust の target $Target (rustup target add $Target)"
            }
        }
    }
    if ($missing.Count -gt 0) {
        throw "足りないものがあります:`n  - $($missing -join "`n  - ")"
    }

    $version = $env:VCCLIENT_VERSION
    if (-not $version) {
        $line = Select-String -LiteralPath (Join-Path $Apps 'vcclient-server\Cargo.toml') -Pattern '^version = "(.*)"' | Select-Object -First 1
        $version = $line.Matches[0].Groups[1].Value
    }
    $out = $env:VCCLIENT_PACKAGE_DIR
    if (-not $out) { $out = Join-Path $Root 'dist-package' }
    $out = [System.IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($out))
    $name = "vcclient-$version-windows-x86_64"
    $stage = Join-Path $out $name
    $zip = Join-Path $out "$name.zip"
    foreach ($path in $stage, $zip) {
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force }
    }

    # --- コンパイラの設定 (package_windows.sh と同じ) ---
    foreach ($variable in 'RUSTFLAGS', 'CXX', 'CC', 'CARGO_BUILD_TARGET', 'CARGO_TARGET_DIR', 'RVCN_LIB_DIR', 'RVCN_ENGINE_DIR') {
        Remove-Item -LiteralPath "Env:$variable" -ErrorAction SilentlyContinue
    }
    $env:PATH = "$mingw\bin;$env:PATH"
    $env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER = 'x86_64-w64-mingw32-clang'
    $env:CC_x86_64_pc_windows_gnu = 'x86_64-w64-mingw32-clang'
    $env:CXX_x86_64_pc_windows_gnu = 'x86_64-w64-mingw32-clang++'
    $env:AR_x86_64_pc_windows_gnu = 'llvm-ar'
    $env:CXXSTDLIB_x86_64_pc_windows_gnu = 'c++'
    $env:CXXSTDLIB_STATIC_x86_64_pc_windows_gnu = '1'
    # Rust の windows-gnu ターゲットが求める libgcc / libgcc_eh は llvm-mingw に無いので、空のライブラリで満たす
    $stubs = Join-Path $out 'build-win-stubs'
    New-Item -ItemType Directory -Force -Path $stubs | Out-Null
    foreach ($library in 'gcc', 'gcc_eh') {
        $file = Join-Path $stubs "lib$library.a"
        if (-not (Test-Path -LiteralPath $file)) { Invoke-Native 'llvm-ar' @('rc', $file) }
    }
    # 区切りに 0x1F を使う形式は、パスに空白があっても壊れない
    $env:CARGO_ENCODED_RUSTFLAGS = @('-L', "native=$stubs", '-C', 'link-arg=-static', '-C', 'link-arg=-l:libunwind.a') -join [char]0x1f

    # ホストが同じなら --target を付けない。付けると、ビルドスクリプトに上の RUSTFLAGS が渡らずリンクできない
    $targetArguments = @()
    $releaseDir = 'target\release'
    if ($hostTriple -ne $Target) {
        $targetArguments = @('--target', $Target)
        $releaseDir = "target\$Target\release"
    }

    # --- ビルド ---
    if (-not $skipGui) {
        Push-Location -LiteralPath (Join-Path $Apps 'gui')
        try {
            Invoke-Native $pnpm @('install', '--frozen-lockfile')
            Invoke-Native $pnpm @('build')
        } finally { Pop-Location }
    }
    $server = Join-Path $Apps 'vcclient-server'
    $app = Join-Path $Apps 'gui\src-tauri'
    foreach ($build in @(
            @{ Dir = $server; Extra = @('--features', 'directml', '--bin', 'vcclient-server') },
            @{ Dir = $app; Extra = @() })) {
        Push-Location -LiteralPath $build.Dir
        try {
            Invoke-Native $cargo (@('build', '--release', '--locked') + $targetArguments + $build.Extra)
        } finally { Pop-Location }
    }

    # --- 配布物を組み立てる (common.sh の add_common と同じ中身) ---
    $web = Join-Path $stage 'web'
    New-Item -ItemType Directory -Force -Path $web | Out-Null
    Get-ChildItem -LiteralPath (Join-Path $Apps 'gui\dist') -Force |
        ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $web -Recurse -Force }
    if (-not (Test-Path -LiteralPath (Join-Path $web 'index.html') -PathType Leaf)) {
        throw '配布物に web\index.html がありません。src\apps\gui の画面をビルドできていません。'
    }
    Copy-Item -LiteralPath (Join-Path $Root 'LICENSE') -Destination (Join-Path $stage 'LICENSE.txt')
    $thirdParty = Join-Path $stage 'THIRD-PARTY-LICENSES.txt'
    if ($env:VCCLIENT_THIRD_PARTY) {
        Copy-Item -LiteralPath $env:VCCLIENT_THIRD_PARTY -Destination $thirdParty
    } else {
        # PowerShell の > は文字コードを変えるので、UTF-8 として受けて書く (Start-Process は角括弧をワイルドカードにする)
        $info = New-Object System.Diagnostics.ProcessStartInfo $node
        $info.Arguments = "`"$(Join-Path $Root 'tools\package\licenses-text.mjs')`" `"$(Join-Path $Apps 'gui\public\licenses.json')`""
        $info.UseShellExecute = $false
        $info.RedirectStandardOutput = $true
        $info.StandardOutputEncoding = New-Object System.Text.UTF8Encoding $false
        $process = [System.Diagnostics.Process]::Start($info)
        $licenses = $process.StandardOutput.ReadToEnd()
        $process.WaitForExit()
        if ($process.ExitCode -ne 0) { throw 'ライセンスの一覧を作れませんでした。' }
        [System.IO.File]::WriteAllText($thirdParty, $licenses, (New-Object System.Text.UTF8Encoding $false))
    }
    Copy-Item -LiteralPath (Join-Path $Root 'tools\package\README.txt') -Destination (Join-Path $stage 'README.txt')

    $appRelease = Join-Path $app $releaseDir
    Copy-Item -LiteralPath (Join-Path $appRelease 'vcclient-app.exe'), (Join-Path $appRelease 'WebView2Loader.dll') -Destination $stage
    Invoke-Native 'llvm-strip' @('--strip-debug', '-o', (Join-Path $stage 'vcclient-server.exe'), (Join-Path $server "$releaseDir\vcclient-server.exe"))
    Invoke-Native 'llvm-strip' @('--strip-debug', (Join-Path $stage 'vcclient-app.exe'))

    # 追加の DLL に依存していないこと (Windows 付属のものと WebView2Loader.dll だけ)
    foreach ($exe in 'vcclient-server.exe', 'vcclient-app.exe') {
        $imports = Invoke-Native 'llvm-objdump' @('-p', (Join-Path $stage $exe))
        if ($imports -match 'DLL Name:.*(libc\+\+|libunwind|libgcc|libstdc|libwinpthread)') {
            throw "$exe が配布物にないランタイム DLL に依存しています。"
        }
    }
    # Windows のメモ帳でも読めるように、テキストの改行を CRLF にする
    $utf8 = New-Object System.Text.UTF8Encoding $false
    foreach ($text in 'LICENSE.txt', 'THIRD-PARTY-LICENSES.txt', 'README.txt') {
        $path = Join-Path $stage $text
        $content = [System.IO.File]::ReadAllText($path, $utf8) -replace "`r?`n", "`r`n"
        [System.IO.File]::WriteAllText($path, $content, $utf8)
    }
    New-PackageZip $stage $zip
    Write-Host "built $zip"
} catch {
    Write-Host "エラー: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
} finally {
    # この PowerShell の環境変数を元に戻す
    Get-ChildItem Env: | Where-Object { -not $saved.ContainsKey($_.Name) } | ForEach-Object { Remove-Item -LiteralPath "Env:$($_.Name)" }
    foreach ($key in $saved.Keys) { Set-Item -LiteralPath "Env:$key" -Value $saved[$key] }
}
exit 0
