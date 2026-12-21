# 構成

GUI は REST で設定と状態を扱い、ブラウザ経由の音声では WebSocket を使います。Rust サーバーはローカルの音声デバイスにも接続でき、入力、変換、出力を別々に扱います。

```mermaid
flowchart LR
    GUI[GUI] --> Server[REST / WebSocket]
    Devices[WASAPI 音声デバイス] <--> Core[server-core]
    Server <--> Core
    Core <--> Crate[Rust rvcn crate]
    Crate <--> Engine[C++20 RVC エンジン]
    Engine --> CPU[CPU]
    Engine --> DML[DirectML / D3D12]
```

エンジンはリサンプリング、チャンクと履歴、ContentVec、index 検索、RMVPE、RVC 合成、SOLA を扱います。バックエンドによりグラフの分割が変わります。[コア API](../src/engines/rvc/docs/core_api.md) と [サーバー API](../src/apps/vcclient-server/docs/api.md) を参照してください。

[Debug Studio](debug-studio.md) の初期実装は、`server-core` が公開する稼働統計を専用のローカル WebSocket から読み出します。音声ワーカーやコア API に採取処理を追加せず、接続を開いた画面が計測の寿命を管理します。

WAV の再変換、INDEX の探索とレイヤー採取は、停止中に専用スレッドを使います。再変換はモデル・設定のスナップショットから独立した `rvcn` ストリームを作り、統計、音声、選択した特徴をループバック WebSocket で呼び出し元に返します。標準のライブ変換では前処理用バッファを確保しません。実験モードは、変換ワーカーでゲート後の入力を RMVPE と HuBERT に分岐し、両経路に同じ遅延を加えます。
