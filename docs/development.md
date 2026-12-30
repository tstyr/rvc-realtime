# Windows でのビルドと起動

## クロスビルド

固定した v3 を Linux または WSL でビルドします。上流 CI は Rust 1.96.1、`x86_64-pc-windows-gnu`、llvm-mingw 20240619 UCRT、Node.js 24、pnpm 10.28.1 を使います。`LLVM_MINGW` に展開先を設定します。取得元は [固定した CI 定義](https://github.com/w-okada/voice-changer/blob/ed1be2409e24347e5aa2a73d48a14d807c99c306/.github/workflows/build.yml) を参照してください。

```bash
bash src/apps/vcclient-server/tools/build_windows.sh --locked
bash tools/package/package_windows.sh
```

1 行目はサーバーと確認用ツールを `src/apps/vcclient-server/target/x86_64-pc-windows-gnu/release/dist/` に生成します。2 行目は GUI を含む ZIP を `dist-package/` に出力します。

GitHub Actions の **Windows build** は、PR と `main` への push で Windows x64 の ZIP を自動生成します。手動でも実行でき、実行結果の **Artifacts** から ZIP を 7 日間取得できます。`v` で始まるタグを push するか、手動実行時に `release_tag` を指定すると、ZIP を下書きのリリースに添付します。

## Windows 上でのビルド

```powershell
$env:LLVM_MINGW = '<llvm-mingw を展開した場所>'
.\tools\package\build_windows.ps1
```

`package_windows.sh` と同じ設定と中身の ZIP を `dist-package\` に作ります。要るものは Rust、llvm-mingw (UCRT x86_64 版)、Node.js、pnpm で、
スクリプトは足りないものを表示するだけで、何もインストールしません。並列数は環境変数 `CARGO_BUILD_JOBS` で変えられます。

- Rust のホストが `x86_64-pc-windows-gnu` の場合 (`rustup default 1.96.1-x86_64-pc-windows-gnu`) は、ほかに要るものはありません。
  この構成で確認しています。
- ホストが MSVC の場合は、target `x86_64-pc-windows-gnu` を追加し、ビルドスクリプトをリンクするための MSVC Build Tools が要ります。
  この構成は未確認です。

PowerShell のスクリプトが実行できない設定の PC では、このスクリプトは使えません。

## インストーラーの試験

`powershell -File tools\setup\test-install.ps1` は、一時フォルダと合成した ZIP で `install.ps1` を確認します。ネットワークは使いません。
CI の **CPU checks** でも実行します。

## 隔離起動

ハッシュと由来、スキャン結果を確認してから、新しいフォルダでサーバーの `--help` を確認します。

```powershell
.\vcclient-server.exe --data-dir .\test-data --listen 127.0.0.1 --port 28781 --no-auto-download
Invoke-RestMethod http://127.0.0.1:28781/api/v1/info
```

共有モデルが必要な場合は [依存と成果物](security-and-supply-chain.md) の手順で照合します。切り戻すときは試験プロセスを終了し、現用版を普段どおり使います。

デスクトップウィンドウを試す場合は、同じフォルダに `vcclient-app.exe` と `WebView2Loader.dll` を置き、同じ起動コマンドに `--gui` を加えます。モデルを取り込んだ後、詳細設定で DirectML が選ばれていることを確かめ、メイン画面のバックエンド表示で実際のアダプタを確認します。

## 変更時の検証

- エンジンは Linux で `cmake -S src/engines/rvc -B src/engines/rvc/build-cpu` と `cmake --build src/engines/rvc/build-cpu --parallel 2`。`build-cpu` の `rvcn_*_test` (F0、音量、自然さの処理、UTF-8 のパス) はモデルなしで動く。
- Rust は該当する crate で `cargo fmt --check` と `cargo test --locked`。モデルを使う試験は [サーバーの README](../src/apps/vcclient-server/README.md) を参照。
- GPU の喪失からの復帰は、D3D12 対応 GPU のある Windows で `RVCN_TEST_ASSETS` を指定し、`src/apps/server-core` で `cargo test --locked --features test-hooks --test gpu_recovery` を実行する。サーバも `--features test-hooks` でビルドすると、環境変数 `RVCN_TEST_DEVICE_LOSS=50,50` (変換した回数。`build` は次の構築中) でデバイスを失わせられる。このビルドは配布しない。
- `src/apps/gui` は `pnpm install --frozen-lockfile`、`pnpm lint`、`pnpm typecheck`、`pnpm format:check`、`pnpm test` (Node.js 24)。
- 文書は `node tools/docs/check-links.mjs` で、リポジトリ内のリンクと見出しが切れていないかを確認する。
- ウィンドウ (`src/apps/gui/src-tauri`) は、先に `pnpm build` で画面を作ってから `cargo test --locked`。Linux では `libwebkit2gtk-4.1-dev` が要る。

GitHub Actions の **CPU checks** は、PR ごとに上のエンジン、Rust、GUI、ウィンドウ、インストーラーの検証を行います (GPU とモデルが必要な試験を除く)。Rust では、不具合の可能性が高いものに限って clippy も実行します。書き方だけの指摘は、上流との差分を増やさないために対象外です。
