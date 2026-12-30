# vcclient-server API (v1)

1 つのポートで REST (`/api/v1/...`) と WebSocket (`/ws/audio`, `/ws/events`) を出す。既定は `127.0.0.1:18888`。

**この文書の REST / WebSocket は「コア API」ではない。** コア API は変換エンジンの層 (C の `rvcn_stream_*` とそのバインディング。
[`src/engines/rvc/docs/core_api.md`](../../../engines/rvc/docs/core_api.md)) を指し、範囲は変換だけ。ここにあるのは、その上の
アプリ層 (server-core = モデル管理・設定・経路・変換スレッド) を外に出す口である。変換そのもの (周波数変換、チャンクへの分割、
SOLA、index 検索) はコア API の中で行われ、設定項目の名前と単位 (`pitch_shift`、`index_ratio`、`chunk_sec`、`context_sec` など) は
コア API と同じ。
音声の入力がマイクでも WebSocket でも、**制御は常に REST**。本文と応答は JSON (UTF-8)。

## 共通

- エラー応答は常に `{"error": {"code": "<種類>", "message": "<説明>"}}`。

  | HTTP | code | 意味 |
  |---|---|---|
  | 400 | `invalid_argument` | 値の範囲・型・未知の項目・壊れた JSON・対応していないモデルファイル |
  | 401 | `unauthorized` | トークンが無い / 違う (`--token` 指定時) |
  | 403 | `forbidden` | 許可されていない Origin / Host、許可された場所の外のパス |
  | 404 | `not_found` | モデルやエンドポイントが無い |
  | 409 | `conflict` | モデル未選択での開始、モデル未選択でのモデルごとの設定の変更、2 つ目の音声クライアント |
  | 413 | `too_large` | アップロードが上限超過 (.pth: `--max-upload-mb`、index: `--max-index-mb`、アイコン: `--max-icon-kb`)。それ以外の本文 (JSON) は 1 MiB までで、超過時は axum の既定の 413 (本文は JSON でない) |
  | 422 | `unsupported` | このビルド / 環境で使えないバックエンド |
  | 500 | `engine` / `gpu` / `io` / `internal` | エンジン、GPU、ファイル操作の失敗 |

- **時間の単位**: 設定など利用者が指定する時間はすべて秒 (`*_sec`、0.01 刻み。0.01 の倍数でない値は 400)。
  計測値 (`*_ms`: 処理時間、構築時間、遅延、滞留量) はミリ秒のまま。
- 変更系 (`select` / `settings` / `route` / `start` / `stop`) は、望む状態を書き換えてすぐ返る。実際の反映 (エンジンの構築、
  デバイスを開く) は変換スレッドが行う。クエリ `?wait_ms=N` (最大 300000) を付けると、反映が終わるまで最大 N ms 待ってから返る。
  応答には常に `status` (下の `GET /status` と同じ) と `settled` (`wait_ms` を付けたとき: 時間内に終わったか。付けなければ `null`) が入る。
- セキュリティ:
  - 既定の待ち受けは 127.0.0.1。他のアドレスは `--listen ADDR --allow-lan` を両方付けたときだけ。
  - `Origin` ヘッダ (ブラウザが付ける) があれば許可リストと照合する。既定で許可するのは自分自身
    (`http://127.0.0.1:<port>`, `http://localhost:<port>`, `http://[::1]:<port>`) と Tauri
    (`tauri://localhost`, `http(s)://tauri.localhost`)。追加は `--allow-origin` (末尾の `/` と大文字は無視する)。
    `Origin` の無い要求 (ブラウザ以外) は通す。
  - ループバックで待ち受けている間は `Host` が `localhost` / `127.0.0.1` / `::1` の要求だけを受ける (DNS リバインディング対策)。
  - `--allow-lan` で LAN に出していて `--token` が無い間は、`Host` が IP アドレス、`localhost`、この PC のホスト名 (`<名前>` / `<名前>.local`)、
    `--allow-origin` で許可したホストの要求だけを受ける。ブラウザは同じオリジンへの GET に `Origin` を付けないので、別のドメインを
    この PC の IP に向けたページからの読み取りは `Host` でしか見分けられない。ルータなどが付けた別の名前で使うときは、`--token` か
    `--allow-origin http://<名前>:<port>` を付ける。
  - 許可したオリジンからの CORS の事前確認 (`OPTIONS` + `Access-Control-Request-Method`) には 204 で答え、応答には
    `Access-Control-Allow-Origin: <そのオリジン>` を付ける (Tauri の WebView のように、画面とサーバのオリジンが違う場合のため)。
  - `--web-dir DIR` を付けると、`/api/` と `/ws/` 以外の GET に DIR の中のファイル (GUI。`src/apps/gui/dist`) を返す。
    ファイルの無いパス (拡張子なし) には `index.html` を返す。DIR の外には出られない。**GUI のファイルにはトークンを要求しない**
    (API と WebSocket には要求する。トークン付きのサーバの画面は `http://host:port/?token=T` で開く)。
  - `--token T` を付けると、API と WebSocket の全要求に `Authorization: Bearer T` (ブラウザの WebSocket はヘッダを付けられないので `?token=T` も可。
    `T` に記号があるときは URL 用に符号化する) を要求する。空の `T` では起動しない。
  - 画面のファイルには `X-Frame-Options: SAMEORIGIN` と `frame-ancestors 'self'` を付ける (ほかのサイトのページには埋め込めない)。
  - `--allow-lan` で LAN に出しているときは、**このサーバ自身が配信した画面** (`--web-dir`) からの要求を `--allow-origin` なしで受ける:
    `Origin` が `http(s)://<Host ヘッダと同じ host:port>` で、その host が IP アドレスそのものか、この PC のホスト名
    (`<名前>` / `<名前>.local`) のとき。任意のドメイン名は受けない (DNS リバインディングでは Origin と Host が攻撃者のドメインで
    一致してしまうため。IP アドレスとこの PC の名前は、攻撃者のページの Origin にはならない)。
  - **HTTPS**: `--https` で HTTPS / WSS になる (`--tls-cert` / `--tls-key` で証明書を指定。無ければ自己署名の証明書を作って
    `<data-dir>/tls/` に置き、次回も使う。名前 (SAN) は localhost、この PC の LAN のアドレスとホスト名、`--listen` のアドレス、
    `--allow-origin` のホスト。有効 397 日。期限の 30 日前か名前が変わったら作り直す)。自己署名なので、ブラウザは最初に警告を出す。
    ブラウザのマイク (getUserMedia) と AudioWorklet は HTTPS か localhost でしか使えないので、**LAN の別の PC のブラウザを
    音声クライアントにするには HTTPS が要る**。平文のままなら、LAN に出すと通信は暗号化されない。
  - モデルの `.pth` は自作ローダで読む (pickle のコードは実行しない)。

## REST

### `GET /api/v1/info`
`{"name", "version", "api": "v1", "os": "linux"|"windows"|"macos", "arch": "x86_64"|"aarch64", "default_backend": "cpu"|"metal"|"directml",
"recommended_backend": "...", "gpus": Gpus | null, "priority": {"process": "normal"|"high", "process_mode": "auto"|"normal"|"high", "conversion_thread": "..."}, "backends": [{"name": "cpu"|"tensorrt"|"directml"|"metal", "available": bool, "packaged": bool (この配布物に入っているか。false は画面の選択肢に出さない), "reason": "使えない理由"}],
"device_rate": 48000, "shared_models": {"hubert": bool, "rmvpe": bool}, "max_upload_bytes": N, "max_index_bytes": N, "max_icon_bytes": N,
"path_import": bool, "capabilities": {"index": bool, "protect": bool, "icon": true, "exclusive_mode": bool}, "defaults": {"model": ModelSettings, "global": GlobalSettings}}`

`default_backend` は設定の初期値 (macOS は `metal`、ほかは `cpu`。Windows は GPU の一覧がそろうと、初回に選ぶもの。下記)。macOS では `cpu` の `packaged` が false で、画面の選択肢には出ない (API からは指定できる)。`recommended_backend` は、その計算機で使えるものの中から
サーバが勧める値 (Windows: 下記の「初回」の条件を満たせば `directml`、macOS: `metal`、Linux: `tensorrt`、使えなければ `cpu`)。

`gpus` は DirectML を含むビルドだけにある (ほかは null):
`{"ready": bool, "error": "一覧を作れなかった理由" | null, "adapters": [{"device": 0, "also_listed_as": [1], "name", "vendor": "nvidia"|"amd"|"intel"|"other",
"dedicated_mib": 8067, "usable": bool, "reason": "使えない理由" | null, "automatic": bool}]}`。
サーバは起動時に別スレッドで GPU を調べ、終わるまでは `ready` が false で `adapters` は空。終わると `status.gpus_ready` が true になる。
`device` は設定 `gpu_device` に入れる番号、`automatic` は `gpu_device` が null のときに使われる GPU、`also_listed_as` は同じ GPU が
リモートデスクトップなどのためにもう一度並んでいる番号。使える GPU が無いと分かると、`backends` の `directml` も `available: false` になり、理由が付く。
**初回** (`settings.json` がまだ無い) に限り、`automatic` の GPU が使えて `dedicated_mib` が 1900 以上なら、サーバが `backend` を `directml` にする。
保存済みの設定は変えない。

`priority.conversion_thread` は、`--thread-priority` について実際に行ったことの説明文 (例: `"audio (MMCSS Pro Audio)"`、
`"audio (QoS USER_INTERACTIVE)"`、`"normal"`)。`priority.process_mode` は `--process-priority` の指定、`priority.process` は
プロセスの**いまの実際の**優先度クラス (`status.process_priority` と同じ値。下の Status を参照)。
`device_rate` は Linux で音声デバイスを開くレート (Windows / macOS はデバイスの現在のレートで開くので、この値は使わない)。

`capabilities.index` / `capabilities.protect` は、index 検索と protect の処理がエンジンに入っているか。**このビルドではどちらも `true`**
(全バックエンド。GPU バックエンドでも検索は CPU で行う。下の「index 検索と protect」を参照)。
`capabilities.exclusive_mode` は、音声デバイスを排他モードで開けるか (**Windows だけ `true`**。下の「経路」の「排他モード」を参照)。

### モデル

モデルは「複数のファイル + 保存された設定」を持つスロット: 本体 `.pth` (必須)、index (任意)、アイコン画像 (任意)、情報、設定。

| メソッド / パス | 内容 |
|---|---|
| `GET /api/v1/models` | `{"models": [Model...], "selected": "<id>" or null}` (取り込み順) |
| `POST /api/v1/models/upload?name=<表示名>` | 本文に `.pth` の中身をそのまま (`application/octet-stream`)。201 `{"model": Model}` |
| `POST /api/v1/models` | `{"path": "<サーバ側の絶対パス>", "name": "<表示名 (省略時はファイル名)>"}`。`--import-dir` で許可した場所の下だけ (未指定なら 403)。201 `{"model": Model}` |
| `GET /api/v1/models/{id}` | `{"model": Model}` |
| `PATCH /api/v1/models/{id}` | `{"name"?, "description"?, "settings"?: {ModelSettings の一部}}` → `{"model": Model}`。選択中でないモデルの設定もここで編集できる (選択中のモデルなら `PATCH /settings` と同じ扱いで、動作中のエンジンにも反映)。どれか 1 つでも不正なら何も変えない |
| `DELETE /api/v1/models/{id}` | `{"deleted": true, "status": Status}`。index とアイコンも消える。選択中なら選択を外して停止する |
| `POST /api/v1/models/{id}/select` | 選択。**そのモデルに保存されている設定を読み込む**。動作中ならエンジンを作り直す。`{"selected", "settings": Settings, "settled", "status"}` |
| `POST /api/v1/models/{id}/move` | 並べ替え: 本文 `{"before": "<id>" \| null}`。このモデルを `before` の直前へ動かす (null: 末尾へ)。応答は動かしたあとの一覧 `{"models": [...], "selected"}`。知らない ID は 404 |
| `PUT /api/v1/models/{id}/index` | 本文に `.index` の中身をそのまま。既にあれば差し替え。→ `{"model": Model}` |
| `POST /api/v1/models/{id}/index` | `{"path": "<サーバ側の絶対パス>"}` (複製して取り込む。`--import-dir` の下だけ)。→ `{"model": Model}` |
| `DELETE /api/v1/models/{id}/index` | index を消す (無ければ 404)。→ `{"model": Model}` |
| `PUT /api/v1/models/{id}/icon` | 本文に画像の中身をそのまま。既にあれば差し替え。→ `{"model": Model}` |
| `GET /api/v1/models/{id}/icon` | 画像そのもの (無ければ 404)。`Content-Type` は保存時に判定した種類、`X-Content-Type-Options: nosniff`、`ETag`、`Cache-Control: private, no-cache`。`If-None-Match` が合えば 304 |
| `DELETE /api/v1/models/{id}/icon` | アイコンを消す (無ければ 404)。→ `{"model": Model}` |

`Model` = `{"id", "name", "description", "sample_rate": 32000|40000|48000, "has_f0": bool, "n_speakers": N, "file_bytes", "created_unix",
"has_index": bool, "index_bytes": N, "index_vectors": N, "index_lists": N, "index_memory_bytes": N, "index_rev": N, "has_icon": bool, "icon_type": "image/png"|"image/jpeg"|"image/webp"|null, "icon_rev": N,
"settings": ModelSettings}`

- `sample_rate` / `has_f0` / `n_speakers` は取り込み時に `.pth` から読む。対応していないファイル (v1 など) は取り込み時に 400 で、何も残らない。
- `id` は表示名から作る英数字と `-` の文字列 (重複時は `-2`, `-3`, ...)。
- **index**: 取り込み時にエンジンと同じ読み取り処理で検査する (ベクトル本体は読まない) — faiss の IVF Flat (種類 `IwFl`。RVC の学習が
  書き出す `added_*.index`)、次元 768、距離 L2、粗い量子化器が Flat、リスト表の合計がベクトル数と一致しファイルに収まること、空でないこと
  (`trained_*.index` は空なので拒否)。合わなければ 400 (理由つき) で、何も変わらない (差し替えの失敗なら元の index が残る)。
  上限は `.pth` とは別 (`--max-index-mb`、既定 2048)。アップロードはメモリに載せずファイルへ直接書く。
  - `index_vectors` / `index_lists`: ベクトル数とリスト数。`index_memory_bytes`: エンジンが読み込んだときに使うメモリ (ほぼファイルの大きさ。
    index はメモリに全部載せる)。`index_rev`: 登録・差し替え・削除のたびに増える。
  - **動作中のエンジンへの反映**: 選択中のモデルの index を登録・差し替え・削除すると、index を持つ構成のエンジンは**作り直し**になる
    (応答はすぐ返る。作り直しの間は `status.state` が `loading` で無音)。選択していないモデルの index は保存されるだけ。
- **アイコン**: PNG / JPEG / WebP だけ。**先頭バイトで判定**し、拡張子や `Content-Type` の申告は見ない (SVG・GIF・HTML などは 400)。
  上限は `--max-icon-kb` (既定 2048 = 2 MiB)。`icon_rev` は差し替え・削除のたびに 1 増える (`<img src=".../icon?rev=N">` のようにキャッシュ回避に使える。
  `ETag` も同じ値から作る)。画像の中身 (寸法や復号できるか) は検査しない。再圧縮もしない。
  `<img>` で `--token` 付きのサーバから読むには `?token=` を付ける。

### 設定

設定は 2 種類に分かれ、保存先が違う。**変更の入口は `PATCH /api/v1/settings` の 1 か所**。

- **モデルごと** (`ModelSettings`): そのモデルのスロット (`models/<id>/meta.json`) に保存。モデルを選ぶと読み込まれる。新しいモデルの初期値は既定値。
- **全体** (`GlobalSettings`): データディレクトリ直下の `settings.json` に保存 (最後に選択したモデルと経路も同じファイル)。

`Settings` = `{"model_id": "<選択中の id>" | null, "model": ModelSettings | null, "global": GlobalSettings}`

- `GET /api/v1/settings` → `{"settings": Settings}`。モデル未選択の間は `model_id` と `model` が `null`。
- `PATCH /api/v1/settings` — 変えたい項目だけを送る。平らな形 (`{"pitch_shift": 2, "threads": 4}`) でも、`GET` と同じ 2 階層
  (`{"model": {...}, "global": {...}}`) でもよい (項目名は重ならない。2 階層で属する側を間違えると 400)。
  → `{"settings": Settings, "applied": {"<変わった項目>": "immediate" | "rebuild"}, "rebuild": bool, "settled", "status"}`
  - `immediate`: 次のブロックから有効。`rebuild`: エンジンを作り直す (動作中ならその間は出力が止まる)。値が同じなら `applied` に入らない。
  - モデルごとの項目は**選択中のモデルに**、全体の項目は全体設定に、すぐ自動保存される (書き込みは約 0.3 秒間引く)。
  - **モデル未選択のときにモデルごとの項目を送ると 409 `conflict`** (保存先が無いため。一時的な値としても持たない)。同じ要求に全体の項目が
    混ざっていても、何も変えない。
  - 1 つでも不正な項目があれば、要求全体を適用しない。

モデルごと (`ModelSettings`):

| 項目 | 既定 | 範囲 | 反映 |
|---|---|---|---|
| `pitch_shift` | 0 | −48〜48 半音 (F0 なしのモデルでは効果なし) | immediate |
| `index_ratio` | 0 | 0〜1。index の混合率。0 では検索しない。モデルに index が無ければ効果なし | immediate (GPU バックエンドで 0 ⇔ 0 以外をまたぐときだけ rebuild) |
| `chunk_sec` | 0.08 | 0.01〜2.00 | rebuild |
| `context_sec` | 0.40 | 0〜10.00 | rebuild |
| `speaker_id` | 0 | 0〜話者数−1 | CPU: immediate / GPU: rebuild |
| `protect` | 0.5 | 0〜0.5 (0.5 = 無効)。無声部の保護。index 検索が効いていて F0 ありのモデルのときだけ効く | immediate |
| `coherent_chunks` | false | 実験機能。乱数とサイン音源の位相を、推論の窓をまたいで続ける。CPU と DirectML | immediate |
| `steady_sola` | false | 実験機能。チャンクの接続位置を、明らかに良い位置があるときだけ動かし、相関の低いつなぎ目でも音量を保つ。全バックエンド | immediate |
| `unvoiced_f0` | false | 無声フレームの F0 を補間せず 0 Hz で渡す。CPU と DirectML の F0 ありのモデル | immediate |
| `adaptive_index` | 0 | 0〜1。近傍までの距離が遠いフレームほど index の混合率を下げる強さ。CPU と DirectML で、`index_ratio` が 0 より大きいときだけ効く | immediate |

最後の 4 項目がすべて既定値なら、変換は従来と同じ計算をします。対応しないバックエンドでは `steady_sola` だけを使い、ログに警告を残します。
設計と計測は [ADR](../../../../docs/adr/natural-voice-options.md) にあります。

#### index 検索と protect

- **index 検索**: HuBERT の特徴のうち出力に届くフレーム (既定の形状で 1 ブロックあたり 6 本) それぞれについて、index から近い 8 本を探し、
  距離の 2 乗の逆数の 2 乗で重み付けした平均を作って、`index_ratio × 検索結果 + (1 − index_ratio) × 元の特徴` に置き換える
  (公式 RVC のリアルタイム変換と同じ計算)。`index_ratio` が 0 のときは検索を一切行わず、出力は index なしと同じ。
- **protect**: 無声フレーム (F0 が 0) の特徴を `protect × 検索後 + (1 − protect) × 検索前` にする (公式 RVC のオフライン変換と同じ定義)。
  **0 で無声部を検索前に完全に戻し、0.5 で無効 (検索後のまま)**。0.49 では約半分だけ戻るので、0.5 との間に段差がある (公式と同じ)。
  index 検索が効いていないとき (index なし / `index_ratio` 0) と F0 なしのモデルでは何もしない。
  公式のリアルタイム変換には protect が無いので、リアルタイムでの protect はこの実装の拡張。
- **バックエンドごとの構成**:
  - CPU: index があれば常にエンジンが保持する。`index_ratio` は 0 を含めて即時反映 (0 の間は検索しないので速さも出力も index なしと同じ)。
  - GPU (TensorRT / DirectML / Metal): 検索は CPU で行う。そのために HuBERT と synth を別のグラフにして間で特徴を CPU に戻すので、
    1 グラフの最速構成ではなくなる。そこで **`index_ratio` が 0 の間は index なしの最速構成のまま動かし、0 より大きくしたときに
    index つきの構成へ作り直す** (`applied` に `rebuild` と出る。0 より大きい値どうしの変更と `protect` は即時)。
- **状態**: `status.engine.index` (下記) に、読み込んだ index のベクトル数・メモリ・読み込み時間が出る。`status.perf.index_ms_last` は直近
  ブロックでの検索 + 混合の時間。

全体 (`GlobalSettings`):

| 項目 | 既定 | 範囲 | 反映 |
|---|---|---|---|
| `backend` | "cpu" (Windows の初回は GPU に応じて "directml"。`info.gpus` を参照) | `info.backends` で `available` のもの | rebuild |
| `precision` | "default" | "default" / "fp32" / "fp16" | rebuild |
| `f0_mode` | "rolling" | "rolling" / "full" | rebuild |
| `threads` | 4 | 1〜64 (CPU バックエンド) | rebuild |
| `cpu_affinity` | [] | スレッドを固定する論理 CPU の並び (空: 固定しない) | rebuild |
| `gpu_device` | null | GPU の番号。DirectML の null は Windows の高パフォーマンス順、指定した番号は DXGI の通常列挙順 (`info.gpus` の `device`)。無い番号や使えない GPU なら CPU で続ける | rebuild |
| `crossfade_sec` | 0.05 | 0.01〜0.50 (`chunk_sec` より長ければ `chunk_sec` に丸める) | rebuild |
| `sola_sec` | 0.01 | 0〜0.10 | rebuild |
| `input_gain_db`, `output_gain_db` | 0 | −60〜24 | immediate |
| `monitor_gain_db` | 0 | −60〜24。モニタ出力の音量 (出力ゲインとは独立) | immediate |
| `noise_gate` | false | ノイズゲート。入力 (入力ゲインの後) の 10 ms ごとの RMS が `noise_gate_db` 未満の区間を、保持 250 ms のあと 30 ms かけて 0 に絞ってから変換する。入力が「エンジンの遅延 + 文脈 + 1 チャンク」より長く閉じていたら出力も消す。素通しにも効く | immediate |
| `noise_gate_db` | −50 | −100〜0 (dBFS、RMS)。メーターの `input_level_db` はピークなので、同じ音でも数 dB〜十数 dB 高く出る。`status.noise_gate_open` を見て決める | immediate |
| `loudness_follow` | 0 | 0〜1。出力の音量を入力の音量に合わせる強さ (RVC 公式の `1 − rms_mix_rate`)。10 ms ごとに 40 ms 窓の RMS を比べ、ずれを補正する。増幅は +12 dB まで。0 は補正せず、モデルの出力のまま。0 より大きいと、入力が完全な無音 (ノイズゲートが閉じたときなど) の区間は出力も無音になる。振幅が 1 を超えた分は切り取られるので、歪むときは `output_gain_db` を下げる。素通しには効かない | immediate |
| `max_backlog_sec` | 0.40 | 0.05〜10.00。入力の滞留がこれを超えたら古い入力を捨てる。スピーカーへの出力の滞留の上限にも使う (0.25 秒より短くはならない) | immediate |
| `passthrough` | false | 変換せず素通し | immediate |
| `prevent_sleep` | true | 変換が動いている間 (開始〜停止)、システムのアイドルスリープを抑止する | immediate |
| `gpu_cache_max_gb` | 4.0 | GPU バックエンドのキャッシュ (TensorRT のプランなど) の上限 (GB、0〜1024)。超えたら、使用中でないものを最後に使った時刻の古い順に消す。0 は使用中のものだけ残す | immediate |

**再起動後**: 最後に選択したモデル (とその設定)・全体設定・経路が復元される。変換は自動では始まらない (`state` は `stopped`。開始状態は保存しない)。

### 経路

- `GET /api/v1/route` → `{"route": Route}`
- `PUT /api/v1/route` — `{"input"?: "mic"|"ws", "output"?: "speaker"|"ws", "input_device"?: "<ID か名前の一部>" | null, "output_device"?: ..., "monitor_device"?: "<ID か名前の一部>" | null,
  "input_exclusive"?: bool, "output_exclusive"?: bool}`
  (省略した項目は今の値のまま)。→ `{"route", "settled", "status"}`。動作中でも変換は止めずに切り替え、切り替え時にエンジンの履歴を消す。
  入力が `ws` でクライアントがいない間は、変換を回さずに待つ (無音扱い)。デバイスを開けなければ `status.state` が `error` になって止まる。
- **モニタ出力** (`monitor_device`。null = なし): 変換後の音声を、主の出力 (スピーカー / ws) とは別の出力デバイスにも同時に流す
  (主の出力が仮想デバイスや ws のとき、自分のヘッドホンで確かめる用)。
  - 変換が動いている間だけ開く。動作中に切り替えても、主の経路とエンジンはそのまま (開き直さない、履歴も消さない)。
  - モニタに流すのは「入力ゲイン → 変換 (素通しのときは素通しの音)」の後、**出力ゲインを掛ける前**の音声。音量は全体設定
    `monitor_gain_db` (−60〜24、既定 0、即時反映) だけで決まる。
  - モニタのデバイスを開けない / 途中で止まった (抜かれた) ときは、**変換と主の出力は止めず**、モニタだけ閉じて
    `status.monitor_warning` に理由を出す (`status.state` は `running` のまま)。同じ指定のままでは開き直さないので、いったん
    null にしてから指定し直す。
  - 主の出力がスピーカーのとき、それと同じデバイスは指定できない (400)。
  - デバイスのレートが変換の出力レートと違えば、モニタ用に変換する。モニタ用のバッファが 0.25 秒 + 1 ブロックを超えてたまったら
    (モニタのデバイスの時計が遅い)、たまった分を捨てる (`perf.monitor_overruns`)。足りなかった回数は `perf.monitor_underruns`。
  - `route` は全体設定と一緒に保存され、再起動後に復元される。
- **排他モード** (`input_exclusive` / `output_exclusive`。既定はどちらも false): 入力 / 出力のデバイスを WASAPI の排他モードで開く
  (Windows だけ。`info.capabilities.exclusive_mode`)。OS の混合エンジンを通らず、デバイスの最小周期で直接やりとりするので遅延が
  短くなる。開いている間、ほかのアプリはそのデバイスを使えない。
  - 入力と出力は別々に選ぶ (別のデバイスなので、片方だけほかのアプリと共用できる)。経路がデバイス (`mic` / `speaker`) の側にだけ
    意味がある。モニタ出力は常に共有モード。
  - 動作中に変えると、デバイスを開き直す (デバイスの変更と同じ扱い)。`route` の一部として保存される。
  - Windows 以外では、値は受け付けて保存するが、使わない (共有モード / その OS の通常の開き方のまま)。
  - 形式はデバイスが受け付けるものの中から選ぶ: レートは 48000、44100、96000、88200、192000、176400、32000、24000、16000、
    デバイスの現在の設定のレートの順。チャネル数はデバイスの現在の設定 (受け付けなければ 2 と 1)。サンプル形式は f32、
    24 bit (32 bit の入れ物)、24 bit、16 bit、32 bit の順。レートの違いは変換エンジンが、チャネル数と形式の違いはサーバが吸収する
    (入力は全チャネルの平均、出力は全チャネルに同じ音)。
  - 周期はデバイスの最小周期 (その周期で開けないデバイスは既定の周期)。選ばれた構成は `status.input_exclusive` /
    `status.output_exclusive` とログに出る。
  - 開けなかったときは**共有モードへ切り替えずに止まり** (`state` は `error`)、`status.device_error` に理由が入る
    (`exclusive` が true)。`kind`: `device_busy` = ほかのアプリが使用中、`exclusive_not_allowed` = デバイスの設定で排他の使用が
    許可されていない、`device_unsupported_config` = 使える形式が無い。その向きの排他モードを false にすれば共有モードで開く。
  - 排他モードで開いたデバイスは、開いたときの既定のデバイスのまま使い続ける (あとで OS の既定のデバイスが変わっても移らない)。
    デバイスが抜かれた / 無効になったときは、変換が止まって `state` が `error` になる。
  - 主の出力が排他モードのとき、モニタに同じデバイスは指定できない (別の指定の仕方で同じデバイスを指していても 400)。
- **デバイスの指定** (`input_device` / `output_device` / `monitor_device`。null は既定):
  - Linux: `default` (システムの既定 = PipeWire の既定のシンク / ソース。共有)、`shared:<ノード名>` (PipeWire のシンク / ソースを
    名前で指定。共有 = ほかのアプリと同時に使える。cpal の PulseAudio ホスト経由)、`direct:<カード>,<デバイス>` (ALSA の
    `plughw:CARD=<カード>,DEV=<デバイス>`。占有・低遅延)。それ以外の文字列は ALSA の PCM 名として扱う (`hw:CARD=2,DEV=0` など)。
  - Windows / macOS: 一覧の `id`、または名前の一部。
  - **同じ機器の二重使用**: 主の出力 (スピーカー) とモニタが同じ機器に行き着く場合を、別名 (`hw:` / `plughw:` / `sysdefault:` /
    カード番号) と「既定 → いまの既定のシンク」を解決したうえで調べる。直接 + 直接、共有 + 直接は 400 `invalid_argument`
    (理由つき)。共有 + 共有は通す (同じ音が二重に出るので `status.monitor_warning` に出す)。
  - 開けなかったときは `status.device_error` (主の経路。`state` は `error`) / `status.monitor_error` (モニタ。変換は続く) に
    `{"kind": "device_busy" | "device_unsupported_config" | "device_not_found" | "device_error" | "exclusive_not_allowed",
    "direction": "input" | "output" | "monitor", "device": "<指定した ID>", "message": "<説明>", "suggest": "<代わりに勧める ID>" | null,
    "exclusive": bool}`。`exclusive` は、排他モードで開こうとして失敗したか (その向きの排他モードを無効にすれば開ける見込みがある)。`suggest` は、直接の指定が使用中
    (`device_busy`) のときの、同じ機器の「共有」の ID (無ければ `default`)。
- `GET /api/v1/audio/devices` → `{"sample_rate": 48000, "devices": [{"id", "name", "input": "<構成>" or null, "output": ..., "default_input": bool, "default_output": bool,
  "mode": "default" | "shared" | "direct" | "raw", "device": "<機器の名前>" | null, "current_output": ..., "current_input": ...}]}`
  - `mode`: 方式。Linux は機器ごとに `shared` (共有) と `direct` (直接) の項目、それに `default` (システムの既定。`current_output` /
    `current_input` に、いまの既定の機器名)。surround / iec958 / dmix / dsnoop / front / sysdefault とカード番号の別名は出さない
    (`--all-audio-devices` で、ALSA の PCM をすべて `raw` として足す)。Windows / macOS は機器ごとに 1 行で `shared`。
  - `device`: 物理的な機器の名前 (同じ機器の項目を見分ける用)。
  - Linux の一覧はデバイスを開かずに作る (`/proc/asound` と `pw-dump` の読み取り)。`pw-dump` が無い環境では共有の項目は `default` だけ。
  - `input` / `output` は、その向きで開くときの構成 (`"48000 Hz / 2 ch / f32"`)。使えない向きは null。
  - Linux (ALSA): `id` は PCM 名 (`plughw:CARD=...`)、`--device-rate` で開けるものだけ。既定は `default`。
  - Windows (WASAPI 共有モード) / macOS (CoreAudio): `id` は OS の識別子、`name` が表示名 (UTF-8。日本語名もそのまま)。
    構成はデバイスの現在の形式 (混合形式 / 公称レート) で、レートはデバイスごとに違ってよい (44100 Hz など。変換はコア API の中)。
    `default_input` / `default_output` は OS の既定のデバイス。
  - `route` の `input_device` / `output_device` には `id` か名前の一部を渡す。省略 (null) は既定のデバイス。

### 共用モデル (HuBERT / RMVPE) の自動取得

`SharedFile` = `{"state": "missing" | "downloading" | "verifying" | "ready" | "error", "bytes": N, "total": N, "error": "<理由>" | null}`
(`bytes` は取得済みの量。取得中は約 0.2 秒ごとに `status` と `/ws/events` に出る)。

- 起動時、`--hubert` / `--rmvpe` を付けておらず、`<data-dir>/shared/` に無ければ、**自動で取得する** (`--no-auto-download` で無効)。
  取得はバックグラウンドで、サーバはすぐ使える (モデルの管理や設定はできる)。場所を明示したファイルは取得も照合もしない。
- 取得元は RVC 公式の Hugging Face リポジトリ `lj1995/VoiceConversionWebUI` (ライセンス表記 MIT) の、リビジョンを固定した URL。
  URL・サイズ・SHA-256 は実行ファイルに定数で入っていて、**取得後に必ず SHA-256 を照合する** (合わなければ捨てて `error`)。
  `--shared-models-url URL` で取得元を差し替えられる (`URL/hubert_base.pt`、`URL/rmvpe.pt`。HTTPS のみ。照合は外せない)。
- **`POST /start` は、共用モデルがそろうまで 409 `conflict`** (理由つき): 取得 / 照合の途中はどのモデルでも断る。それ以外は、
  HuBERT が `ready` であること、F0 ありのモデルなら RMVPE も `ready` であることが条件 (F0 なしのモデルは RMVPE が無くても始められる)。
- `GET /api/v1/shared-models` → `{"shared_models": {"status": {"hubert": SharedFile, "rmvpe": SharedFile}, "auto_download": bool,
  "paths": ["<hubert の置き場>", "<rmvpe の置き場>"], "sources": [{"name", "file", "url", "bytes", "sha256", "license"}],
  "repository", "revision", "license"}}`。`GET /info` の `shared_model_files` も同じ内容。
- `POST /api/v1/shared-models/download` → 不足しているものの取得を (もう一度) 試す。すぐ返る (応答は GET と同じ形)。
  `--no-auto-download` で起動していても、この要求では取得する (利用者が明示して頼んだ場合)。
- 手で置く場合: `paths` の場所に置く。次の起動時 (または上の POST) に SHA-256 を照合し、合えば使う (取得はしない)。
- 途中で切れたら `<名前>.part` を残して続きから取る (HTTP Range。最大 6 回、間隔 1〜16 秒。進んでいる間は数え直す)。
  空き容量が足りなければ始めない。同じ置き場を使う別のプロセスとはロックファイルで順番に取る。
- **外部への通信はこの取得だけ**。送るのは通常の HTTPS の GET で、User-Agent は `vcclient/<版>`。利用者や機器の情報は送らない。
  証明書は OS の証明書ストアで検証し、プロキシは環境変数 (`HTTPS_PROXY` など) に従う。

### GPU 用ライブラリ (Linux の TensorRT)

Linux の `tensorrt` バックエンドは、NVIDIA のドライバのほかに NVIDIA のライブラリ 2 つ (TensorRT for RTX の `libtensorrt_rtx.so.1` と
CUDA ランタイムの `libcudart.so.12`) を使う。**配布物には入っていない**。OS の検索パスにあればそれを使い、無ければ、利用者の指示で
NVIDIA が PyPI で配っている wheel から取得して `<data-dir>/runtime/tensorrt/` に置く。

- 取得は、この API (か画面のボタン) を呼んだときだけ。自動では取得しない。取得するものは 2 つで合計 約 90 MB、取り出したあとは 約 210 MB。
  大きさと SHA-256 を照合し、合わなければ捨てる。HTTPS のみ。途中で切れたら `<data-dir>/tmp/gpu-runtime/` の `.part` から続ける。
- 取り出すのは、ライブラリ 2 つと、それぞれの wheel に入っている許諾の文書 (`LICENSE-TensorRT.txt`、`LICENSE-CUDA.txt`) だけ。
  ライブラリは書き換えない。**これらは NVIDIA の許諾 (NVIDIA Software License Agreement、CUDA Toolkit EULA) の下で使う**。
  画面は、取得のボタンと一緒に許諾へのリンクを出す。
- 取得が終わると、ライブラリをこのプロセスに読み込み、再起動なしで `GET /info` の `backends` の `tensorrt` が `available: true` になる。
  次回からは起動時に読み込む。NVIDIA のドライバ (`libcuda.so.1`) が無い計算機では、取得しても使えない (`driver: false`)。
- `--gpu-runtime-url URL` で取得元を差し替えられる (`URL/<wheel のファイル名>`。HTTPS のみ。照合は外せない)。
- Linux (x86-64) 以外では、`gpu_runtime` は null で、取得の API は 422 (`unsupported`) を返す。

- `GET /api/v1/gpu-runtime` → `{"gpu_runtime": GpuRuntime | null, "packages": [{"id": "cuda" | "tensorrt", "name", "version", "wheel", "bytes", "sha256", "url", "page", "license", "license_url"}], "path": "<取り出し先>" | null}`
- `POST /api/v1/gpu-runtime/download` → 取得を始める (すぐ返る。応答は GET と同じ形)。取り出し済みなら 409。失敗や中止のあとに呼ぶと、続きから再試行する。
- `POST /api/v1/gpu-runtime/cancel` → 取得を中止する (途中のファイルは残り、次は続きから)。失敗の表示を消すのにも使う。

`GpuRuntime` (`status.gpu_runtime` と同じ):
`{"state": "missing" | "downloading" | "installing" | "installed" | "error", "bytes": <取得済み>, "total": <取得する合計>, "file": "cuda" | "tensorrt" | null, "error": "..." | null, "installed_bytes": N, "version": "<取り出してあるものの名前と版>" | null, "backend_available": bool, "driver": bool}`。
`backend_available` は `tensorrt` がいま使えるか (取得したライブラリでも、OS にあるライブラリでも true)。

### GPU キャッシュ

GPU バックエンドのコンパイル結果のキャッシュ (いまは TensorRT のプランと実行時キャッシュだけ。DirectML はファイルのキャッシュを
持たず、Metal は OS が管理するシェーダキャッシュだけなので対象外)。場所は `--cache-dir` (既定 `<data-dir>/cache`)。

- `GET /api/v1/cache` → `{"cache": {"dir", "max_bytes", "total_bytes", "in_use_bytes", "backends": {"tensorrt": {"bytes", "entries"}},
  "entries": [{"name", "backend", "bytes", "last_used" (UNIX 秒), "in_use": bool, "models": ["<使ったモデルの ID>"]}]}}`
- `DELETE /api/v1/cache` → 使用中 (いまのエンジンが使っているもの) 以外をすべて消す。`{"removed": {"entries": [...], "bytes"}, "cache": ...}`
- `GET /api/v1/info` の `gpu_cache` に要約 (`bytes`、`max_bytes`、`entries`)。

掃除の規則: (1) エンジンを作ったあと・起動時・設定変更時に、合計が `gpu_cache_max_gb` を超えていたら、使用中でないものを
最後に使った時刻の古い順に消す (時刻はファイルの更新時刻。エンジンがプランを読み込むたびに更新するので、atime を記録しない
ファイルシステムでも正しい)。(2) モデルを削除すると、そのモデルだけが使っていたキャッシュを消す。(3) 読み込めなくなったプラン
(壊れたファイル、TensorRT / ドライバ / GPU の変更) は、エンジンが消して作り直す (`engine.description` の末尾が `plan=rebuilt`)。
(4) 消す対象は、キャッシュディレクトリの直下にある、命名規則 (`hubert|rmvpe|f0|synth|single|rmvpe+f0` + `-` + 16 桁の 16 進 + `.plan` / `.rtcache`。`hubert` と `rmvpe` は声のモデル間で共通)
に合う通常ファイルだけ。シンボリックリンクはたどらず、ほかのファイルやサブディレクトリには触らない。
消されたキャッシュは、次にその構成を使うときに作り直される。

`status.build` (エンジンを作っている間だけ。それ以外は null): `{"started_unix_ms", "expected_ms", "stage", "reason", "measured"}`。
コア API は構築の進み具合を出さないので、これは**見込み**: `expected_ms` は同じ条件 (バックエンド、精度、F0 の有無、index の有無、
TensorRT ならキャッシュの有無) での前回の実績 (`<data-dir>/build_times.json` に保存。`measured` が true)、無ければバックエンド別の初期値
(CPU 0.5 秒、TensorRT キャッシュあり 2 秒 / なし 9 秒、DirectML 3 秒、Metal 5 秒)。`stage` は `loading` (エンジンの構築) /
`opening_devices` (音声デバイスを開いている)。`reason` は `"compile"` (TensorRT でこのモデルのキャッシュが見当たらず、コンパイルが
要る見込み) か null。画面は「経過 ÷ 見込み」をバーにし、95 % で止めて完了を待つ。`build_times.json` は初期化の `settings` で消える。

モデルの並び順: `GET /models` は並び順で返す。初期の順は取り込み順で、`POST /models/{id}/move` で 1 件ずつ動かす (1 件ずつなので、
複数のクライアントが同時に並べ替えても一覧が欠けたり重複したりしない)。新しいモデルは末尾、削除すると詰まる。順序は `settings.json`
(`model_order`) に保存され、再起動後も同じ。データの初期化の `settings` で取り込み順に戻る。
`status.models_rev` は、一覧が変わるたび (取り込み・編集・index / アイコンの変更・削除・並べ替え) に増える。`/ws/events` で届くので、
クライアントは値が変わったら `GET /models` を読み直す。

### サンプルモデル

サンプルモデル「つくよみちゃん」と「あみたろ」(どちらも RVC v2 / 40 kHz / F0 あり) を、
利用者の操作で取得して、モデルとして登録できる。配布元は `https://huggingface.co/wok000/vcclient_model` で、URL はリビジョン
(コミット `c46962577db8cf3fba2b3fc3526af98eb6611840`) に固定、ファイルごとに大きさと SHA-256 を照合する。
**自動では取得しない** (どちらにも利用規約があるので、利用者の操作を挟む。`--no-auto-download` でも、この操作は取得する)。

- `GET /api/v1/samples` → `{"samples": [{"id", "name", "credit", "terms_url", "sample_rate", "has_f0", "has_index", "icon_url", "bytes", "files": [{"kind", "url", "bytes", "sha256"}], "state", "progress": {"id", "state", "bytes", "total", "file", "error"}, "model_id"}], "repository"}`。
  `state`: `available` (未取得) / `queued` / `downloading` / `installing` (検査と登録) / `installed` (登録済み。`model_id` がそのモデル) / `error`。
- `POST /api/v1/samples/{id}/download` → 取得を始める (すぐ返る)。登録済みなら 409。失敗のあとに呼ぶと、続きから再試行する。
- `POST /api/v1/samples/{id}/cancel` → 取得を中止する (途中のファイルは `tmp/sample-<id>/` に残り、次は続きから)。失敗の表示を消すのにも使う。
- 進み具合は `status.samples` (取得中 / 失敗のものだけ) で、`/ws/events` に流れる。登録されると `status.models_rev` が増える。

取得の手順は共用モデルと同じ (HTTPS のみ、`.part` + Range で再開、空き容量の確認、照合が合わなければ破棄)。そろったら、通常の
取り込みと同じ検査を通して登録し、index とアイコン (配布元にあるもの) を付け、`meta.json` に出所を残す
(`Model.sample` = サンプルの ID、`Model.terms_url`、`Model.credit`。利用者が取り込んだモデルでは null)。
登録後は通常のモデルと同じ扱い (削除、並べ替え、初期化)。取得元は `--sample-models-url URL` で差し替えられる。

### データの初期化と使用量

- `GET /api/v1/storage` → `{"storage": {"data_dir", "targets": [{"target", "path", "files", "bytes", "items", "note"}], "tmp_bytes", "other": [...], "kept": [...]}}`。
  区分ごとの置き場・ファイル数・バイト数・件数 (`items`: モデルの数 / 既定値でない設定を持つモデルの数 / キャッシュの組の数 / ファイルの数)。
  `note` は対象外の理由 (`--hubert` / `--rmvpe` を明示している、置き場がシンボリックリンク)。`other` は、データディレクトリ直下の
  「このサーバのものではない名前」(初期化では触らない)。GPU キャッシュの細目 (組ごとの一覧と上限) は `GET /cache`。
- `POST /api/v1/reset`、本文 `{"targets": ["settings", ...] | "all", "confirm": "reset"}` → `{"reset": {"done": [...], "freed_bytes", "kept": [...], "failed": [...]}, "storage", "settings", "status"}`。
  `confirm` が `"reset"` でなければ 400 (誤操作の防止)。知らない区分・空の指定も 400。**変換が動いていれば、先に止めて
  エンジンとデバイスを放してから消す** (どの区分でも止まる。自動では再開しない)。元には戻せない。
  `done` は区分ごとの消したファイル数・バイト数・件数、`kept` は触らずに残したもの、`failed` は消せなかったもの (ほかのプロセスが
  開いている等。ほかの項目は続けて処理する)。初期化のたびに `status.data_epoch` が 1 増える (`/ws/events` で届くので、
  クライアントはモデルの一覧・設定・キャッシュを読み直す)。

| 区分 | 消すもの / すること |
|---|---|
| `settings` | `settings.json` (全体設定、選択中のモデル、経路とデバイス) と、読めなかったときの複製 `settings.json.bad`。メモリ上の設定も既定値に戻す |
| `model_settings` | 各モデルの `meta.json` の `settings` を既定値に書き直す (モデル・index・アイコン・名前は残す) |
| `models` | `models/<id>/` の `model.pth` / `model.index` / `icon` / `meta.json` と、空になったフォルダ。選択も外れる |
| `cache` | GPU キャッシュ (命名規則に合うファイルと索引。使用中のものも、止めてから消す) |
| `shared_models` | `shared/` の `hubert_base.pt` / `rmvpe.pt` と、その `.sha256` / `.part`、`.download.lock`。**消したあと、その場では取得し直さない** (次回の起動時か `POST /shared-models/download` で。約 370 MB)。`--hubert` / `--rmvpe` で場所を明示したファイルは対象外 |
| `gpu_runtime` | `runtime/tensorrt/` の GPU 用ライブラリ (`lib*.so*`)、許諾の文書、取り出しの印と、`tmp/gpu-runtime/` の取得途中の wheel。読み込み済みのライブラリは、サーバを終えるまで使われ続ける (次回の起動からは無い状態になる) |
| `tls` | `tls/` の `cert.pem` / `key.pem` / `info.txt`。動作中の証明書は差し替えない (次回の起動時に作り直され、ブラウザの警告の許可をやり直すことになる) |
| `logs` | ログ置き場の `vcclient-server.log` と古い世代 (`.log.1` …)。消したあと、新しいファイルに書き続ける |

`tmp/` の `upload-*` (中断されたアップロード) は、区分に関係なく毎回消す。

消さないもの: 上の表に無い名前のファイルとフォルダすべて (データディレクトリには、ほかのソフトのファイルが同居しうる)。データディレクトリも、`models/` `cache/` `shared/` `tls/` `logs/` `tmp/` のフォルダ自体も消さない。
再帰的な削除はしない (決まった名前のファイルを 1 つずつ消し、モデルのフォルダは空になったときだけ消す。見知らぬファイルが
入っていれば、そのフォルダは残る)。シンボリックリンクはたどらない (`models/` などがリンクならその区分は何もしない。決まった名前の
ファイルがリンクなら、リンクだけを消す)。モデルのフォルダは、名前が ID の規則に合い、通常ファイルの `meta.json` があるものだけ。

サーバを起動せずに行う場合: `vcclient-server --reset <区分,…|all> [--data-dir DIR] [--yes]` (README)。

### ログ

- `GET /api/v1/logs?lines=N&level=error|warn|info|debug&after=SEQ` → `{"lines": [{"seq", "level", "text"}], "last_seq", "level", "dir", "file", "max_bytes", "generations"}`。
  サーバがメモリに持っている直近 (最大 2000 行) から、`level` より詳しい行を除いた最後の `lines` 行 (既定 200、最大 2000)。
  `after` を付けると、その通し番号より新しい行だけ (続きの取得)。`dir` はログのファイルの置き場 (`--no-log-file` なら null)。
- `GET /api/v1/logs/download` → `text/plain` (添付: `vcclient-server-log.txt`)。先頭に環境の要約 (`# ` で始まる行: 版、OS、CPU、GPU、
  バックエンドと使えない理由、バックエンド / 精度 / スレッド数、エンジンの構成、状態)、続けてログのファイルを古い世代から順につなげたもの。

形は 1 行 1 件: `時刻 レベル 対象 メッセージ` (時刻は UTC の ISO 8601、ミリ秒。本文は英語で、値は `key=value`)。
内容・置き場・記録しないものは README の「ログ」。

### 変換

- `POST /api/v1/start` — 選択中のモデルで開始 (モデル未選択は 409)。`POST /api/v1/stop` — 停止 (デバイスを放す。エンジンは保持)。
- `GET /api/v1/status` → `Status`:

```json
{
  "state": "stopped" | "loading" | "running" | "error",
  "revision": 123,
  "model": "<id>" | null,
  "engine": {"model", "backend", "description", "sample_rate", "in_sample_rate", "out_sample_rate", "has_f0", "n_speakers",
             "build_ms", "latency_sec", "resample_delay_sec", "chunk_sec",
             "index": {"vectors", "lists", "memory_bytes", "load_ms", "queries_per_block"} | null} | null,
  "route": Route,
  "input_device": "<開いているデバイス>" | null, "output_device": ... ,
  "perf": {"blocks", "proc_window_blocks", "proc_ms_p50", "proc_ms_p95", "proc_ms_p99", "proc_ms_max", "proc_ms_last", "index_ms_last", "resample_ms_last", "deadline_misses",
           "input_dropped_ms", "device_in_overruns", "device_out_underruns",
           "monitor_underruns", "monitor_overruns", "monitor_ms_last",
           "input_queue_ms", "output_queue_ms", "output_dropped_ms", "device_in_delay_ms", "device_out_delay_ms"},
  "input_level_db": -6.0, "output_level_db": -4.5,
  "noise_gate_open": bool | null,
  "ws": {"session", "in_sample_rate", "out_sample_rate", "queued_ms", "dropped_ms", "blocks_sent"} | null,
  "last_error": "<最後のエラー>" | null,
  "backend_fallback": {"from": "directml", "to": "cpu", "reason": "<GPU の最後の失敗>"} | null,
  "gpus_ready": bool,
  "process_priority": "normal" | "high", "process_priority_warning": "<変えられなかった理由>" | null,
  "sleep_inhibited": bool, "sleep_inhibit_warning": "<抑止を取れなかった理由>" | null,
  "shared_models": {"hubert": SharedFile, "rmvpe": SharedFile},
  "gpu_runtime": GpuRuntime | null,
  "monitor_device": "<開いているモニタ出力>" | null, "monitor_warning": "<モニタを開けなかった / 止まった理由>" | null,
  "input_exclusive": ExclusiveInfo | null, "output_exclusive": ExclusiveInfo | null
}
```

`input_exclusive` / `output_exclusive` は、その向きを排他モードで開いているときの構成 (共有モードや、開いていない間は null):
`{"sample_rate", "channels", "format": "f32" | "i24 (32-bit container)" | "i24" | "i16" | "i32", "period_ms": <周期>,
"buffer_frames": <バッファ長 (1 周期分)>, "min_period_ms": <デバイスの最小周期>, "default_period_ms": <デバイスの既定の周期
(共有モードの混合エンジンの周期)>, "stream_latency_ms": <デバイスが申告する遅延>}`。排他モードの側の `perf.device_in_delay_ms` /
`perf.device_out_delay_ms` は、実測ではなく「1 周期 + デバイスが申告する遅延」。

`backend_fallback` は、GPU が使えず、いまの変換を CPU で続けているときだけ入る。GPU の構築か変換が失敗すると、GPU で 1 回作り直し、
それも失敗するか、作り直してから 60 秒以内にまた失敗すると CPU に替える。設定 (`backend`) は変えない。`POST /start` をもう一度呼ぶか
(動作中でもよい)、エンジンを作り直す設定を変えると、GPU から試して null に戻る。停止しても null に戻る。モデルや引数の誤りでは替えずに `error` になる。
`gpus_ready` は `GET /info` の `gpus` がそろったか。true になったら `/info` と `/settings` を読み直す (初回は `backend` が変わることがある)。

遅延の見積もりに使える値 (`perf`): `input_queue_ms` = マイクから届いて変換の順番を待っている入力 (1 ブロック取り出した後の残り)、
`output_queue_ms` = スピーカーへ渡してまだデバイスが取り出していない出力、`device_in_delay_ms` / `device_out_delay_ms` = 音声デバイスが
報告する遅れ (取り込み → コールバック、コールバック → 再生。報告しないデバイスでは 0)。経路が ws の側は 0 のまま (ネットワークと
クライアント側の遅れはサーバからは分からない)。`monitor_ms_last` は直近ブロックでモニタ出力へ渡すのにかかった時間 (`proc_ms` に含まれる)。

`perf.input_dropped_ms` は、**動作中に**処理が追いつかず、上限 (`max_backlog_sec`) を超えてたまった入力を捨てた量の累計。経路を
開いた直後 (開始時、作り直しの後) は、たまっていたマイク入力を数えずに捨ててから変換を始める (その分の遅れを残さないため)。

`perf.output_dropped_ms` は、スピーカーへ渡す前にたまりすぎて捨てた出力の累計。出力デバイスの時計が入力より遅いときや、処理が一時的に
止まってたまった入力をまとめて変換したあとは、出力がたまって遅れが伸びたままになる。滞留が「1 チャンク + `max_backlog_sec` と 0.25 秒の
長い方」を超えたら、直近の 1 チャンクと最大 0.1 秒の余裕だけを残し、残りを捨てて前後を約 5 ms 重ねてつなぐ。

`sleep_inhibited` は、システムのアイドルスリープを抑止しているか。`prevent_sleep` が true で、変換が動いている間 (`start` から `stop` まで。
素通しの間と、WebSocket の入力を待っている間も含む) だけ true。停止・エラー停止・プロセスの終了 (異常終了を含む) で解除される。
抑止するのはアイドルによる自動スリープだけで、画面の消灯、ふたを閉じる・電源ボタン・電池切れによるスリープは止めない。
方式: macOS = IOKit の電源アサーション (`PreventUserIdleSystemSleep`)、Windows = `PowerCreateRequest` + `PowerSetRequest(SystemRequired)`、
Linux = logind の抑止ロック (`idle`、`block`。`systemd-inhibit` を子プロセスにして保持)。取れなかったとき (logind の無い WSL や
コンテナなど) は `sleep_inhibit_warning` に理由が入り、変換はそのまま続く。

`process_priority` はプロセスの実際の優先度クラス (Windows は `GetPriorityClass` の値。Linux / macOS は常に `"normal"`)。
`--process-priority auto` (既定) のとき、**Windows で、CPU バックエンドで変換している間だけ** `"high"` (HIGH_PRIORITY_CLASS) になる。
停止中・モデル未選択・GPU バックエンド (DirectML)・素通し (`passthrough`) の間は `"normal"`。バックエンドの切り替え、素通しの切り替え、
開始 / 停止に追随する。`--process-priority normal` / `high` を指定したときはその値に固定。優先度を変えられなかったときは
`process_priority_warning` に理由が入り、変換はそのまま続く。

`perf` は現在のエンジン / 経路になってからの値。`proc_ms_*` は 1 ブロックの処理時間 (変換 (エンジン内の周波数変換を含む) + 出力渡し)。
p50 / p95 / p99 は直近最大 512 ブロックの値で、標本数は `proc_window_blocks`。最大値は現在のエンジン / 経路の全ブロックが対象。
`deadline_misses` は処理時間が `chunk_sec` を超えた回数。`engine.build_ms` はエンジンの構築時間 (モデル切り替えの所要時間)、
`engine.sample_rate` は声のモデルのレート、`engine.in_sample_rate` / `out_sample_rate` はエンジンの入出力のレート
(経路がデバイスならデバイスのレート、ws ならクライアントのレート。周波数変換はエンジン = コア API の中)。
`engine.latency_sec` はエンジンが加える遅延 (秒) = クロスフェード + SOLA + 周波数変換の遅延 (`resample_delay_sec`。入力側 + 出力側。
48 kHz 入出力・40 kHz モデルで 0.0028)。`perf.resample_ms_last` は直近ブロックでの周波数変換の時間 (`proc_ms` に含まれる)。
`engine.index` はこのエンジンが読み込んでいる index (読み込んでいなければ null。モデルに index があっても、GPU バックエンドで `index_ratio` が
0 の間は読み込まない): `memory_bytes` は保持しているメモリ、`load_ms` は読み込み時間 (`build_ms` に含まれる)、`queries_per_block` は 1 ブロックの
検索数。`perf.index_ms_last` は直近ブロックでの検索 + 混合の時間 (`proc_ms` に含まれる。検索しなかったブロックは 0)。

## WebSocket `/ws/audio` (音声、同時 1 接続)

2 つ目の接続は WebSocket にせず HTTP 409 で断る。接続は入出力の経路が `ws` でなくても張れる (入力が `ws` でない間に届いた音声は捨て、
出力が `ws` でない間は何も返らない)。停止中やエンジンの再構築中に受け取った音声はキューに保持しない。
接続内の入力サンプル番号はこの場合も進み、動作中の滞留超過による破棄の累計には加えない。

1. クライアント → サーバ (テキスト): `{"type": "hello", "sample_rate": 48000, "format": "i16" | "f32", "channels": 1, "out_sample_rate": 48000, "out_format": "i16" | "f32"}`
   - モノラルのみ。レートは 8000〜192000 Hz の 100 の倍数。`format` 省略時 f32、`out_*` 省略時は入力と同じ。
2. サーバ → クライアント (テキスト): `{"type": "ready", "session", "sample_rate", "format", "out_sample_rate", "out_format", "chunk_sec", "state", "route", "frame_header"}`。
   失敗時は `{"type": "error", "code", "message"}` を送って閉じる。
3. クライアント → サーバ (バイナリ): リトルエンディアンの PCM。**塊の大きさは自由** (サーバがブロックに切り直す)。レート変換はサーバ側 (エンジン = コア API の中)。
4. サーバ → クライアント (バイナリ): 変換できたブロックを順に。24 バイトのヘッダ (リトルエンディアン) + PCM。

   | オフセット | 型 | 内容 |
   |---|---|---|
   | 0 | u32 `seq` | 接続ごとに 0 からの連番 |
   | 4 | u32 `n_samples` | 続く PCM のサンプル数 |
   | 8 | u64 `input_end` | このブロックを作るのに使った入力の終端 (接続後に受け取った入力サンプルの通し番号、入力レート) |
   | 16 | u64 `dropped` | 滞留超過で捨てた入力サンプルの累計 (入力レート) |

   往復遅延 = 「`input_end` 番目のサンプルを送った時刻」から「このフレームを受け取った時刻」まで。
5. `{"type": "ping", ...}` (テキスト) にはそのまま `{"type": "pong", ...}` を返す。
6. 滞留: サーバ側にたまった未変換の入力が `chunk_sec + max_backlog_sec` を超えたら、古い方を捨てて最新の 1 ブロック分だけ残す (`dropped` が増える)。
   クライアントが出力を読まずに 256 ブロックたまったら、サーバが接続を切る。

ブラウザを音声クライアントにする例 (GUI の「ネットワーク」がこれを行う。`src/apps/gui/src/audio/browserAudio.ts`):
`getUserMedia` → AudioWorklet で約 10 ms ずつ f32 を取り出して送る (`hello` の `sample_rate` は AudioContext のレート。44100 でも
48000 でもよい。変換はサーバ側)。受けたフレームは 24 バイトのヘッダを外して AudioWorklet の再生バッファへ。往復の遅延は、
`input_end` 番目のサンプルを含む塊を送った時刻から、そのフレームを受け取った時刻まで。

## WebSocket `/ws/events` (状態通知、最大 16 接続)

サーバ → クライアント (テキスト): `{"type": "status", ...Status}`。接続直後に 1 回、以降は状態が変わったとき (最短 100 ms 間隔。動作中はレベルと
計測値が 4 ブロックごとに更新される) と、変化が無くても 1 秒ごと。

## Debug Studio (ループバック限定)

`GET /api/v1/debug/capabilities` は `schema_version`、取得できる `channels`、`sample_interval_ms`、`session_limit_ms` を返す。通常の Host・Origin・トークンの制約に加え、待ち受けと接続元の両方がループバックであることが条件。LAN 待ち受けでは 403 を返す。

`/ws/debug?channel=performance`、`?channel=buffers` または `?channel=pitch` を開くと、稼働中の設定で採取を開始する。別の採取が稼働中、変換停止中、設定変更の反映中なら 409 を返す。`pitch` は F0 ありモデルを CPU または DirectML で変換中に利用できる。対象外またはパススルー中は 422 を返す。同時に 1 接続、最長 15 分。クライアントからコマンドを送らず、切断で採取を終える。

| `type` | フィールド |
| --- | --- |
| `started` | `schema_version`、`session_id`、`channel`、`context`。文脈には実エンジン、モデルと INDEX の版、適用済み設定、`stream_generation`、入出力の種類が含まれる |
| `sample` | `session_id`、単調時計の `elapsed_ms`、前回と今回の間に個別の処理時間を採取できなかった `unsampled_blocks`、`snapshot` |
| `stopped` | `session_id`、`reason` は `stream_changed` または `session_limit` |

`snapshot` は `block_id` と `channel` に加え、`performance` では `timings`、`buffers` では `queues`、`pitch` では `pitch` を含む。測定前または該当しない値は `null`。`block_id` はその時点の変換済みブロック数で、同じ値のままキューだけ変わる場合もある。`unsampled_blocks` は音声の欠落数とは別の指標。処理時間のパーセンタイルには既存の直近最大 512 ブロックを用いる。採取データに PCM、特徴ベクトル、ファイルパスは含まれない。

`pitch` の各窓は `chunk`（エンジン側のチャンク通番）、`sample_rate`（16000）、`hop_samples`（160）、`rmvpe_first_sample`、`conditioning_first_sample`、`synth_tail_first_sample` と `frames` を持つ。各フレームは `[RMVPE の補間前 Hz, 合成に渡した Hz, 離散ピッチ]`。同じ推定に由来する行を組にして、最新の最大 128 組を返す。2 系列の時刻はそれぞれの開始位置から `hop_samples` ずつ進む。座標はモデル入力の時系列で、初期パディングは負値。無声は 0 Hz。接続後に計測できた新しいブロックを一度ずつ送る。

### WebSocket `/ws/debug/waves`

`debug/capabilities.live_waves` が true のとき、ループバック上で変換中の入力・出力を採取する。診断用接続の同時枠を共有し、変換停止中や別の診断接続がある場合は 409 を返す。対応レートは 8〜192 kHz の 100 Hz 刻み。パススルー中は録音不可。

開始通知は `{"type":"started","schema_version":1,"limit_ms":10000}`。採取中は `progress` に `elapsed_ms` を返す。テキスト `stop` または上限到達で終了し、`result` に `elapsed_ms`、`input_bytes`、`output_bytes` を返してから、モノラル float32 WAV を入力、出力の順にバイナリで送る。入力ゲイン前の入力と出力ゲイン後の出力を同じ変換ブロックから得る。エンジンの遅延は出力波形に含まれ、再生デバイスへのキュー待ちは含まれない。録音中の切断は破棄、ストリーム変更や入力欠落は `error` の `stream_changed` を返す。サーバーに WAV は保存しない。

### WebSocket `/ws/replay`

`debug/capabilities.replay` が true のサーバーで使える。ループバック限定で、採取接続と同じ同時 1 接続の枠を使う。ライブ停止中に選択されたモデルと設定を使う。

1. テキストで `{"sample_rate":48000,"options":{"backend":"directml","pitch_shift":12}}` を送る。レートは 8000〜192000 Hz の 100 の倍数。オプションの `backend`、`pitch_shift`、`index_ratio`、`protect` は省略時に現在値を使用する。`debug/capabilities.replay_f0` が true の場合、`options.capture_f0: true` でこの試行の F0 採取を有効にできる。
2. バイナリ 1 メッセージで正規化したモノラル f32 LE の PCM を送る。無効値・空・30 秒超は拒否される。各入力メッセージの待ち時間は 12 秒。
3. `{"type":"progress","progress":{"input_frames", "processed_frames", "engine_ready"}}` を最大 5 Hz で返す。接続切断で中止する。ジョブ上限は 180 秒で、現在のネイティブ呼び出しが終わった時点でエンジンを解放する。
4. 成功時に `{"type":"result","manifest":{...},"f0_trace":null|{...}}`、続いて IEEE float 32-bit WAV のバイナリ 1 メッセージを返す。`output_frames` は入力長と公称遅延に対応し、WAV のレートは入力レートと同じ。エラーは `{"type":"error","code":"..."}` を返す。

F0 採取未指定・F0 なし・有効フレームなしの場合は `f0_trace` が `null`。取得した場合は `schema_version: 1`、`kind: "replay_f0"`、`sample_rate: 16000`、`hop_samples: 160`、`wave_sample_rate`、`input_frames`、`output_frames`、`latency_samples`、`pitch_shift`、`captured_chunks` と `frames` を返す。先頭は入力の 0 サンプル、1 行は 10 ms で、`[RMVPE の Hz, 合成に渡した Hz, 離散ピッチ]` の各値は欠測時に `null`。無声は 0 Hz。WAV のサンプル数は `wave_sample_rate` に対応する。F0 の座標は WAV 出力の遅延を含まない。

`debug/capabilities.replay_features` が true のときは `options.capture_features` で特徴採取を有効にできます。`features` は 200 ms 以上離れた最大 150 件の配列です。各件に 16 kHz 座標の `sample` と `source_sample`、`input`、`mixed`、`protected` の特徴、検索した `hits`、チャンク内の INDEX 所要時間 `index_ms` が入ります。検索を行わない段の混合後特徴と所要時間は null、ヒットは空配列です。モデルの試行用変更は `options.model_id` で指定します。

### WebSocket `/ws/index-explorer`

`debug/capabilities.index_explorer` が true のサーバーで使用できます。ループバック限定でデバッグ接続枠を使用し、停止中に現在選択されているモデルの INDEX を解析します。

- 最初の `view` はスキーマ版 1、設定世代、INDEX ハッシュと版、IVF の構成、標本シード、PCA 寄与率と `points` を含みます。各点は `[物理行, ID, IVF リスト, リスト長, PCA 座標, 重心の PCA 座標]` です。
- `{"row":0,"centroid":true}` で検索を要求します。`selection` の各 `hits` は `[物理行, ID, IVF リスト, 二乗 L2, 重み, PCA 座標]` です。応答にはクエリと重み付き平均の投影座標を含みます。
- 1 接続で保留できる検索は 1 件、解析初期化は最長 120 秒、接続は最長 15 分です。切断と設定世代の変更で終了します。

`debug/capabilities.replay_formant` が true のとき、`options.formant_shift` に -3〜+3 を半音相当で指定できます。0 または省略は従来の変換経路です。CPU と DirectML の HuBERT 入力に適用し、マニフェストに `formant_shift` と前処理時間 `formant_ms` を記録します。

`debug/capabilities.replay_layers` はバックエンドごとの採取可能な層 ID を返します。`options.capture_layer` に `layer` と入力時刻 `at_ms` を指定します。CPU の 0〜11 は HuBERT、12・13 は RMVPE の log-mel・salience、14・15・16 は Synth の encoder・flow・generator 先頭の畳み込み後の活性値です。DirectML は F0 モデルの 12 を提供します。結果の `layer` は単一のスナップショットまたは null です。`first_sample` と `hop_samples` は 16 kHz の入力座標で、`values` は時刻優先の最大 24×48 個です。非有限のサンプルは null になります。

`options.capture_processed` が true で `processed_wave` が返る試行では、変換出力 WAV に続けて HuBERT 用入力 WAV をもう 1 フレーム送ります。どちらもモノラルの IEEE Float32 です。2 つ目の WAV は公称遅延がなく、`manifest.input_frames` と同じサンプル数です。入力ゲイン、ノイズゲート、選択したフォルマント前処理を反映します。

`model.live_formant_shift` を ±3 半音相当で指定します。0 が標準です。`model.live_formant_adaptive` を true にすると F0 対応モデルで有声時の緩やかな補正が可能になります。CPU と DirectML の実験モードです。`status.engine.formant_delay_sec` は前処理の遅延、`live_formant_shift` は適用中の値、`live_formant_limited` は処理負荷による制限を示します。

`debug/capabilities.replay_quality` が true のとき、`options` に `coherent_chunks`、`steady_sola`、`unvoiced_f0`、`adaptive_index` を指定できます。省略時はモデル設定を使います。`options.capture_quality: true` を付けると、結果の `quality` に次の記録が入ります (付けなければ `null`)。

- `schema_version: 1`、`hop_samples: 160`
- `chunks`: チャンクごとの `sample` (16 kHz の入力での終わりの位置)、`sola_score` (接続位置の正規化相関。比べる音が無ければ 0)、`sola_offset_ms`、処理時間 `total_ms`・`index_ms`・`sola_ms`・`loudness_ms`・`resample_ms`
- `index`: 入力 10 ms ごとの `[距離, 信頼度, 混合率, Protect の係数]`。距離は index 内の典型的な間隔を 1 とした値です。検索しなかったフレームは `null`、index を使わない試行では空配列です。

記録のための推論や GPU からの読み戻しは追加しません。

`debug/capabilities.replay_window` が true のとき、`options.chunk_sec` と `options.context_sec` を試行ごとに指定できます。10 ms 刻みで、チャンクは 0.01〜2 秒、コンテキストは 0〜10 秒です。省略時はモデル設定を使用し、採用した値は `manifest.settings.model` に記録します。

特徴を採取する試行は `manifest.feature_extractor_sha256` に読み込んだ HuBERT の識別ハッシュを含みます。異なる試行の特徴ベクトルを同じ PCA 基底で扱う際は、この識別に加えてエンジンビルド、バックエンド、精度を確認してください。
