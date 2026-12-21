# Debug Studio の進捗

| Phase | 内容 | 状態 |
| --- | --- | --- |
| 0 | 既存の互換性・診断・音声経路修正を統合 | [PR #10](https://github.com/tstyr/rvc-realtime/pull/10) の CPU CI・Windows ZIP とローカル GUI 検査が成功 |
| 1 | デバッグメニュー、能力の取得、採取と解除 | [PR #11](https://github.com/tstyr/rvc-realtime/pull/11) の [CPU CI](https://github.com/tstyr/rvc-realtime/actions/runs/50817178552)・[Windows build](https://github.com/tstyr/rvc-realtime/actions/runs/50817178345) が成功 |
| 2 | 推論速度、音声バッファ、F0 比較 | 処理時間・キューの時系列、段別時間、CSV・JSON を実装。F0 採取・比較は未対応 |
| 3 | スペクトログラム、フォルマント追跡、リプレイ | 未着手 |
| 4 | INDEX Explorer | 未着手 |
| 5 | HuBERT 特徴量、モデル間比較、実験管理 | 未着手 |
| 6 | 手動フォルマント前処理 | 未着手 |
| 7 | 自動フォルマント最適化 | 未着手 |
| 8 | レイヤー解析 | 未着手 |
| 9 | 全体回帰、配布物、実機・研究評価 | 未着手 |

## 既存修正の統合

`main` の `78e0601` を起点に、PR #2〜#6 の各 head コミットを含む `56b8007` を統合しています。変更履歴の競合を解消し、Windows ビルド、DirectML の計算用キュー、ノイズゲートも統合後のツリーで確認します。

| 元 PR | 機能 | 取り込みを確認したコミット |
| --- | --- | --- |
| #2 | 旧形式 ContentVec チェックポイントの読み込み | `dcf5c72` |
| #3 | ローカル診断、P95、計測窓の標本数 | `137bde5` |
| #4 | 稼働中のバックエンド・アダプターの表示 | `94a5c52` |
| #5 | 停止・再構築中の WebSocket 入力の破棄 | `293f6b9` |
| #6 | 384 kHz のブラウザ音声と Windows 共有出力 | `68bc5d2` |

過去の測定は [RX 7600 の短時間試験](../benchmarks/rx7600-smoke.md) にコミットと条件を区別して記録しています。統合版の測定は [計測手順](performance.md) に従います。[CPU CI](https://github.com/tstyr/rvc-realtime/actions/runs/50815892669) では合成チェックポイントとリサンプラを検証し、[Windows build](https://github.com/tstyr/rvc-realtime/actions/runs/50815892514) では ZIP を生成しました。

統合版 `08bba34` の Windows ZIP を、RX 7600 の DirectML、48 kHz の合成入力、420 ms チャンク、410 ms コンテキスト、INDEX 有効で確認しました。30 秒のウォームアップ後、120 秒に 286 ブロックを処理し、期限超過・入力破棄は 0 件でした。終了時の直近 361 ブロックの P50 は 35.45 ms、P95 は 37.33 ms、P99 は 40.33 ms でした。出力の長さ、有限値、ノイズゲートと停止中の空キューを確認しました。物理マイクからスピーカーまでの遅延や、他のチャンク設定と詳細な音質はこの試験の範囲外です。
