# 変更履歴

## Unreleased

- Windows の DirectML で計算用キューを優先し、ゲームの描画と音声変換が GPU を共有するときの競合を軽減。
- Radeon RX 7600 向けの開発、互換性、計測手順を追加。
- モデルを使わずに CPU エンジンをビルドし、リサンプラを検査する CI を追加。
- GitHub Actions の配布ビルドを Windows x64 専用にし、PR と `main` への push で ZIP を自動生成。
- ノイズゲートを追加 (全体設定 `noise_gate` / `noise_gate_db`、画面の「ゲイン」欄)。話していない間の雑音がエンジンのような音に変換されるのを防ぐ。既定は無効。
