# 変更履歴

## Unreleased

- Windows の DirectML で計算用キューを優先し、ゲームの描画と音声変換が GPU を共有するときの競合を軽減。
- Radeon RX 7600 向けの開発、互換性、計測手順を追加。
- モデルを使わずに CPU エンジンをビルドし、リサンプラを検査する CI を追加。
- GitHub Actions の配布ビルドを Windows x64 専用にし、PR と `main` への push で ZIP を自動生成。
