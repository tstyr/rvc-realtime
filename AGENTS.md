# このリポジトリでの作業

Windows 11 と Radeon RX 7600 を優先し、RVC の音質と互換性を保ちながらリアルタイム処理を改善する。固定した上流版をビルドし、現用環境との比較で採否を決める。取り込み手順は [上流管理](docs/upstream.md) を参照する。

- `src/engines/rvc` は C++20 推論と DSP、`src/crates/rvcn` は Rust から C API への境界を担当する。
- `src/apps/server-core` はモデル、デバイス、変換スレッド、`src/apps/vcclient-server` は REST と WebSocket、`src/apps/gui` は React と Tauri の UI を担当する。
- `tools/package` は配布用ビルド。既存のロックファイル、コンパイラ、ビルド手順を使う。詳しいコマンドは [開発手順](docs/development.md) を参照する。
- C++ は CMake の対象ツールで検証する。Rust は変更した crate で `cargo fmt --check` と `cargo test --locked`、GUI は `pnpm lint`、`pnpm typecheck`、`pnpm format:check` を実行する。
- 音声コールバック上の I/O、大きな割り当て、長い待機を避ける。同じストリームの並行呼び出しはコア API の規約に従う。既存のパイプラインと計測 API を調べてから変更する。
- 現用版のファイル、モデル、設定は読み取り専用で扱う。個人モデル、録音、ログ、ローカルの絶対パス、認証情報をコミットやアップロードに含めない。Defender の検出がある成果物は実行を保留する。
- `codex/` 配下の作業ブランチから PR を開く。目的単位でコミットし、利用者に影響する変更は CHANGELOG に追記する。上流との差分、検証結果、未実施の項目を PR に記載する。重要な設計判断は `docs/adr/` に残す。
- GPU 利用は実際に選択されたバックエンドとアダプタで確認する。処理時間、キュー、E2E 遅延の定義は [計測手順](docs/performance.md) に従う。同条件の性能と音質を比較し、実機試験の範囲を明記する。
