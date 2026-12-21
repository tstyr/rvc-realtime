# 依存と成果物

上流の MIT ライセンス、DirectX-Headers のライセンス、パッケージ生成時の `THIRD-PARTY-LICENSES.txt` を保持します。Rust と GUI は既存のロックファイルを使い、ツールチェーンは上流 CI の固定バージョンを確認します。

ビルドごとにソース SHA、ツールチェーン、ハッシュ、検査結果を記録します。Windows では Defender で ZIP と展開先を検査し、検出や実行制限があれば実行を保留します。モデル、録音、ログと保存先はアクセス制限されたローカル領域に保管します。

共有モデルの取得元、固定リビジョン、サイズ、SHA-256 は [上流の定義](https://github.com/w-okada/voice-changer/blob/ed1be2409e24347e5aa2a73d48a14d807c99c306/src/apps/server-core/src/shared.rs) にあります。ローカルファイルを `--hubert` や `--rmvpe` で指定する場合は事前に照合します。サーバーの検証はループバックにバインドします。
