# Debug Studio の進捗

| Phase | 内容 | 状態 |
| --- | --- | --- |
| 0 | 既存の互換性・診断・音声経路修正を統合 | [PR #10](https://github.com/tstyr/rvc-realtime/pull/10) の CPU CI・Windows ZIP とローカル GUI 検査が成功 |
| 1 | デバッグメニュー、能力の取得、採取と解除 | [PR #11](https://github.com/tstyr/rvc-realtime/pull/11) の [CPU CI](https://github.com/tstyr/rvc-realtime/actions/runs/50817178552)・[Windows build](https://github.com/tstyr/rvc-realtime/actions/runs/50817178345) が成功 |
| 2 | 推論速度、音声バッファ、F0 比較 | [PR #12](https://github.com/tstyr/rvc-realtime/pull/12) で処理時間・キューの時系列と段別時間を実装。[PR #14](https://github.com/tstyr/rvc-realtime/pull/14) で CPU / DirectML の実推論 F0 採取、[PR #15](https://github.com/tstyr/rvc-realtime/pull/15) で WAV との照合を追加。[PR #30](https://github.com/tstyr/rvc-realtime/pull/30) でビブラート比較、[PR #31](https://github.com/tstyr/rvc-realtime/pull/31) でライブ入出力の録音を追加 |
| 3 | スペクトログラム、フォルマント追跡、リプレイ | [PR #13](https://github.com/tstyr/rvc-realtime/pull/13) の WAV 分析と [PR #16](https://github.com/tstyr/rvc-realtime/pull/16) の CPU／DirectML 再変換。再変換の入出力と HuBERT 入力をそろえて比較する経路を追加。[PR #33](https://github.com/tstyr/rvc-realtime/pull/33) で区間のスペクトル包絡と高域の電力割合を比較 |
| 4 | INDEX Explorer | [PR #18](https://github.com/tstyr/rvc-realtime/pull/18)。登録済み INDEX の PCA、点／重心の実次元近傍検索、混合・保護の試算を実装。Windows で描画、検索距離、正規化重み、JSON 保存を確認 |
| 5 | HuBERT 特徴量、モデル間比較、実験管理 | [PR #19](https://github.com/tstyr/rvc-realtime/pull/19) の試行モデル、実特徴、INDEX ヒット、メタデータ履歴。[PR #23](https://github.com/tstyr/rvc-realtime/pull/23) の録音と同一録音の共有 PCA。[PR #32](https://github.com/tstyr/rvc-realtime/pull/32) で別録音を含む試行の比較と報告を追加。DirectML の INDEX なし融合グラフからの特徴取得と、複数話者の体系的な評価は範囲外 |
| 6 | 手動フォルマント前処理 | [PR #20](https://github.com/tstyr/rvc-realtime/pull/20) の CPU／DirectML 再変換。Windows の CPU で 0 の WAV、加工時の RMVPE、出力長の一致と HuBERT 特徴の変化を確認 |
| 7 | 自動フォルマント最適化 | [PR #21](https://github.com/tstyr/rvc-realtime/pull/21) の固定候補探索、保留検証、A/B、明示採用、プロファイル。[PR #24](https://github.com/tstyr/rvc-realtime/pull/24) の実験的ライブ適応を RX 7600 で 30 分確認。[PR #29](https://github.com/tstyr/rvc-realtime/pull/29) で[別録音による保留検証](experiments/formant-optimization.md) を追加。実発話の聴感とゲーム併用は未確認 |
| 8 | レイヤー解析 | [PR #22](https://github.com/tstyr/rvc-realtime/pull/22)。CPU の HuBERT 12 層・RMVPE のメルと salience・Synth の encoder と flow、DirectML のホストメルを 1 窓採取。先行 ZIP の CPU で 6 箇所と採取時の出力一致を確認。[PR #25](https://github.com/tstyr/rvc-realtime/pull/25) で generator 先頭の活性値を追加。GPU 内部層と Attention は対象外 |
| 9 | 全体回帰、配布物、実機・研究評価 | [PR #25](https://github.com/tstyr/rvc-realtime/pull/25) と [検証マトリクス](debug-validation.md)。Windows CPU と RX 7600 の 4 モードを計測。RX 7600 の 30 分で期限超過と入力破棄は 0 件。実声とゲーム併用は未確認 |

[PR #26](https://github.com/tstyr/rvc-realtime/pull/26) で DirectML の初期化と確保エラーを改善し、[PR #27](https://github.com/tstyr/rvc-realtime/pull/27) で既定 GPU の選択を更新しました。[PR #28](https://github.com/tstyr/rvc-realtime/pull/28) では再変換のチャンク・コンテキストの上書き、話声・歌声の分析窓、LPC のピークの強さを追加しました。

[PR #29](https://github.com/tstyr/rvc-realtime/pull/29) は #28 の後に取り込みます。Windows の RX 7600 DirectML（INDEX あり）で、別々の 48 kHz と 44.1 kHz の合成 WAV を共通の 44.1 kHz で校正 9 件、検証 4 件に変換しました。この入力ペアでは基準 0 が残りました。同一 PCM の拒否、検証側の試聴・評点、設定を保存せずに完了することを確認しました。対象コミットの Windows ビルドと CPU CI の結果は PR の検証欄に記録します。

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

Windows の共有 WASAPI 出力を、既存の出力デバイスに 48 kHz・2 チャンネルで開けることも別に確認しました。音声は送信していません。

## デバッグ採取の実機確認

`8f6a67b` の Windows ZIP を同条件で試し、120 秒に 286 ブロックを処理しました。採取中の P50 は 35.27 ms、P95 は 37.45 ms、P99 は 45.88 ms で、期限超過と入力破棄は 0 件でした。プロファイラーからバッファ採取への切り替え、変換停止による採取終了、別の採取の拒否を確認しました。各条件は単回の測定で、差の再現性やゲームと同時に動作させた場合は未確認です。

## 時系列とオフライン分析の検証

`025bfc7` の Windows 向けテストでは server-core の 37 件と HTTP / WebSocket テストハーネスの 7 件が成功しました。ハーネスで追加モデルを必要とするケースは資産を指定せず、モデルを使う試験はループバックの合成音声による別試験で確認しました。GUI からの採取開始・終了、実測値の時系列、CSV と JSON の保存を確認しました。

WAV のパーサー、STFT のピークと dBFS、ダウンサンプリング、F0、LPC を合成データで検証しました。ブラウザで合成 WAV のスペクトログラムが描画され、181 Hz の入力を 181 Hz と表示することを確認しました。F1〜F3 の実発話での推定精度と、再生時の聴感は未検証です。

## 実推論 F0

CPU と DirectML で、補間前の RMVPE 推定と合成に実際に渡した連続 F0・離散ピッチを採取できます。コア API の出力をループバック経由で 1 窓最大 128 フレームに制限して表示します。入力座標と合成末尾の境界を保持し、両方が有声の対応フレームからシフト量と設定との差を計算します。

`c3ccea2` の [CPU CI](https://github.com/tstyr/rvc-realtime/actions/runs/50825294117) と [Windows build](https://github.com/tstyr/rvc-realtime/actions/runs/50825294361) が成功しました。CPU CI はローリング・全窓のフレーム整列、採取上限、負の時刻、非有限値をモデルなしで検証しました。Windows では server-core 38 件と HTTP / WebSocket ハーネス 7 件が成功しました。モデルを使う実機試験は合成入力で別に実施し、結果を [PR #14 の検証欄](https://github.com/tstyr/rvc-realtime/pull/14) に記録します。

## 波形の独立 F0 と同期

「WAV と実推論の F0 を同期比較」で、同じ変換の入力・出力 WAV から独立推定した F0 と、保存済みの RMVPE・合成条件を重ねます。WAV 間のずれは音量包絡から推定し、推論と入力 WAV の対応は入力サンプルの起点を指定します。有声・無声の一致率、誤差の中央値と P95、1 オクターブ誤り候補を表示します。モデル、録音機能、変換経路への変更はありません。

合成波形で正負の遅れ、音量・周波数・レートの違い、推定不能な一定音と周期波形をテストしました。Windows のブラウザで 230 ms の既知の遅れを検出し、4 系列の表示、時間カーソルからの A/B 再生、手動同期、不正 JSON の処理を確認しました。RX 7600 の DirectML で合成音を実変換し、収集した F0 と入出力 WAV も照合しました。CI の結果は [PR #15 の検証欄](https://github.com/tstyr/rvc-realtime/pull/15) に記録します。

ビブラート比較を追加し、既知の周期と深さを持つ合成 F0 で、音程差・直線的な傾き・無声・欠測・周期の変化を検証しました。実発話での同期精度と実際の歌声による評価は未確認です。CI と配布物の検証は [PR #30](https://github.com/tstyr/rvc-realtime/pull/30) を参照してください。

## オフライン再変換

選択中のモデルを CPU または DirectML の専用ストリームに読み込み、有限長の WAV を終端まで変換します。バックエンド、ピッチ、INDEX 混合率、無声部の保護を試行ごとに指定できます。試聴、出力 WAV、再現用の JSON を追加しました。[PR #17](https://github.com/tstyr/rvc-realtime/pull/17) で、試行ごとの F0 採取、F0 JSON 保存、入出力 WAV との同期比較を追加しました。ライブ録音と実験履歴の永続化は次の作業です。

再変換の採取は末尾補完時もチャンク単位で行い、入力の 10 ms 座標ごとに合成末尾を優先して保持します。ライブの F0 JSON に加え、保存した再変換 F0 を同期比較に再読込できます。合成データによる欠測・無声、座標、上限シフトの検査と、Windows 実機での結果を [PR #17 の検証欄](https://github.com/tstyr/rvc-realtime/pull/17) に記録します。

モデルを指定しない状態で [CPU CI](https://github.com/tstyr/rvc-realtime/actions/runs/50835536887) のエンジンと Rust のテストが成功しました。Windows 向けのローカルテストでは server-core 40 件と HTTP / WebSocket ハーネス 8 件が成功しました。ハッシュ照合・Defender 確認済みの Windows ZIP で、CPU と RX 7600 の DirectML（INDEX あり）の再変換を実施しました。48 kHz の合成入力 45,123 サンプルに対し、公称遅延の 3,015 サンプルを含む 48,138 サンプルを出力しました。同じ CPU 条件の再実行は WAV がバイト単位で一致しました。ライブとの排他、中止、保存設定・音声経路の維持、ブラウザでの A/B 再生と WAV・JSON 保存を確認しました。実発話での聴感は未検証です。[PR #16 の検証欄](https://github.com/tstyr/rvc-realtime/pull/16)
