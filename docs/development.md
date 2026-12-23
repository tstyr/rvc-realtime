# Windows でのビルドと起動

## クロスビルド

固定した v3 を Linux または WSL でビルドします。上流 CI は Rust 1.96.1、`x86_64-pc-windows-gnu`、llvm-mingw 20240619 UCRT、Node.js 24、pnpm 10.28.1 を使います。`LLVM_MINGW` に展開先を設定します。取得元は [固定した CI 定義](https://github.com/w-okada/voice-changer/blob/ed1be2409e24347e5aa2a73d48a14d807c99c306/.github/workflows/build.yml) を参照してください。

```bash
bash src/apps/vcclient-server/tools/build_windows.sh --locked
bash tools/package/package_windows.sh
```

1 行目はサーバーと確認用ツールを `src/apps/vcclient-server/target/x86_64-pc-windows-gnu/release/dist/` に生成します。2 行目は GUI を含む ZIP を `dist-package/` に出力します。

GitHub Actions の **Windows build** は、PR と `main` への push で Windows x64 の ZIP を自動生成します。手動でも実行でき、実行結果の **Artifacts** から ZIP を 7 日間取得できます。`v` で始まるタグを push するか、手動実行時に `release_tag` を指定すると、ZIP を下書きのリリースに添付します。

## 隔離起動

ハッシュと由来、スキャン結果を確認してから、新しいフォルダでサーバーの `--help` を確認します。

```powershell
.\vcclient-server.exe --data-dir .\test-data --listen 127.0.0.1 --port 28781 --no-auto-download
Invoke-RestMethod http://127.0.0.1:28781/api/v1/info
```

共有モデルが必要な場合は [依存と成果物](security-and-supply-chain.md) の手順で照合します。切り戻すときは試験プロセスを終了し、現用版を普段どおり使います。

デスクトップウィンドウを試す場合は、同じフォルダに `vcclient-app.exe` と `WebView2Loader.dll` を置き、同じ起動コマンドに `--gui` を加えます。モデルを取り込んだ後、詳細設定で DirectML が選ばれていることを確かめ、メイン画面のバックエンド表示で実際のアダプタを確認します。

## 変更時の検証

- エンジンは Linux で `cmake -S src/engines/rvc -B src/engines/rvc/build-cpu` と `cmake --build src/engines/rvc/build-cpu --parallel 2`。
- Rust は該当する crate で `cargo fmt --check` と `cargo test --locked`。モデルを使う試験は [サーバーの README](../src/apps/vcclient-server/README.md) を参照。
- GPU の喪失からの復帰は、D3D12 対応 GPU のある Windows で `RVCN_TEST_ASSETS` を指定し、`src/apps/server-core` で `cargo test --locked --features test-hooks --test gpu_recovery` を実行する。サーバも `--features test-hooks` でビルドすると、環境変数 `RVCN_TEST_DEVICE_LOSS=50,50` (変換した回数。`build` は次の構築中) でデバイスを失わせられる。このビルドは配布しない。
- `src/apps/gui` は `pnpm install --frozen-lockfile`、`pnpm lint`、`pnpm typecheck`、`pnpm format:check`。
