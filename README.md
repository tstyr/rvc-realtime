# Realtime Voice Changer Client (VCClient) v3

このリポジトリでは、Windows 11 と Radeon RX 7600 で、手持ちの RVC モデルを使うリアルタイム音声変換を検証しています。VCClient v3 の DirectML は移行候補です。モデル互換性と音質、遅延、長時間の安定性を現用環境と比較して採否を決めます。

NVIDIA の GPU では、GeForce GTX 1070 で DirectML の変換を確認しました。GPU の自動選択と、失敗したときの CPU への切り替えも GTX 1070 で確認したもので、Radeon ではまだ試していません。

- [Windows でのビルドと起動](docs/development.md)
- [ハードウェアと検証状況](docs/hardware-support.md)
- [モデル互換性](docs/compatibility.md)
- [計測手順](docs/performance.md)
- [トラブルシューティング](docs/troubleshooting.md)

以下の配布リンクと参考ベンチマークは上流プロジェクトのものです。

[日本語](README.md) | [English](README_en.md) | [한국어](README_ko.md) | [中文](README_zh.md) | [Deutsch](README_de.md) | [Español](README_es.md) | [Français](README_fr.md) | [Italiano](README_it.md) | [Русский](README_ru.md) | [Ελληνικά](README_el.md) | [العربية](README_ar.md) | [Bahasa Melayu](README_ms.md) | [Latina](README_la.md)

AI を用いたリアルタイムのボイスチェンジャーです。Python や PyTorch を使わない独自の推論エンジンで動き、
配布物は 10 MB 前後です。CPU だけでも動き、GPU があればさらに短い遅延で変換できます。

v3 は作り直した版です。v2 までの設定、データ、API との互換はありません。

## できること

- マイクの声をリアルタイムに変換して、スピーカーや仮想オーディオデバイスへ出す
- ボイスモデルを複数登録して、画面から切り替える (モデルごとにピッチなどの設定を保存)
- index による検索 (声質を学習データへ寄せる) と、無声音の保護
- ほかの PC やスマートフォンのブラウザから使う (そのブラウザのマイクとスピーカーで変換)
- REST と WebSocket の API でほかのアプリから操作する
- サンプルのボイスモデルを画面から取得する
- 13 言語の画面、ライト / ダークのテーマ

### 対応しているモデル

| 項目 | 対応 |
|---|---|
| RVC のバージョン | v2 (v1 は非対応) |
| F0 (ピッチ) | あり / なし |
| サンプリング周波数 | 32 kHz / 40 kHz / 48 kHz |
| 特徴抽出 | RVC 公式の `hubert_base` (ContentVec) |
| ピッチ推定 | RMVPE |
| index | faiss の IVF Flat (RVC が出力する `.index`) |

日本語版の HuBERT など、別の特徴抽出で学習したモデルは使えません。

### 実行環境とバックエンド

| OS | バックエンド | 動作条件 |
|---|---|---|
| Windows 10 / 11 (x64) | CPU、DirectML | AVX2。DirectML は Direct3D 12 対応の GPU (メーカーは問いません)。Windows に入っている DirectML が機能レベル 5.1 未満だと GPU は使えず、CPU で動きます (build 26100 以降で動作を確認) |
| macOS 14 以降 | Metal | Apple シリコン |
| Linux (x86-64) | CPU、TensorRT | AVX2、glibc 2.39 以降、ALSA。TensorRT は NVIDIA の GPU とドライバ |

ウィンドウの表示には、Windows では WebView2 ランタイム (Windows 11 には付属)、Linux では WebKitGTK 4.1 が必要です。
サーバだけを起動してブラウザから使う場合は要りません。

## 変換の速さ (v1 との比較)

1 回の変換 (チャンク長 80 ms、F0 抽出は RMVPE、index なし) にかかる時間です。数字は中央値で、かっこ内は 99% 値です。
同じ機械、同じモデル (v2、40 kHz、F0 あり) で測りました。v1 は 1.5.3 系の最終版です。

![v1 と v3 の変換時間の比較](src/docs/speed-v1-v3.ja.svg)

| 機械 | 構成 | v1 | v3 | 短縮 |
|---|---|---:|---:|---:|
| Linux: Core i9-14900KF (4 コアに固定) + RTX 4090 | GPU | 35.1 ms (39.8) — CUDA、fp16 | 8.2 ms (9.6) — TensorRT、fp16 | 4.3 倍 |
| | CPU | 152.9 ms (206.8) | 43.4 ms (51.6) | 3.5 倍 |
| Windows: Ryzen 9 7900X + Radeon RX 7900 XTX | GPU | 54.6 ms (73.8) — ONNX、DirectML | 11.2 ms (12.4) — DirectML | 4.9 倍 |
| | CPU | 110.0 ms (159.9) — ONNX | 30.1 ms (32.1) | 3.7 倍 |
| Mac: MacBook Air (M1) | GPU | 291.9 ms (305.6) | 42.5 ms (46.6) — Metal | 6.9 倍 |

変換時間がチャンク長 (ここでは 80 ms) を超えると、実時間では変換できません。v1 の CPU と Mac は 80 ms を超えています。

- v1 は Windows と Mac では配布されていた実行ファイル、Linux ではソースから動かしました。Windows の v1 は、モデルを v1 の機能で
  ONNX に書き出したものです (.pth のままでは CPU で 161.9 ms)。
- v1 の時間は、変換結果を返す HTTP の口の往復時間から、変換をしないときの往復時間を引いたものです。v3 の時間はサーバが自分で測った値です。
- 各条件 30 秒、1 回ずつの計測です。Linux の v3 は、TensorRT の fp32 では 21.1 ms (21.8) です。
- 時間は、機械、モデル、設定によって変わります。

### 配布物の大きさ

ダウンロードするファイルの大きさです。v1 は、上の計測に使った配布物です。

| OS | v1 | v3 |
|---|---:|---:|
| Windows | 3,193 MB | 10.9 MB |
| Mac | 808 MB | 6.8 MB |
| Linux | (配布物なし。ソースから動かす) | 8.4 MB |

どちらの版も、このほかに、変換に使う共用モデルを最初の起動のときに取得します (v3 は約 360 MB)。

## 使い方

### 1. 入手して起動する

このフォーク (tstyr/rvc-realtime) の Windows 版の入手方法です。[最新のリリース](https://github.com/tstyr/rvc-realtime/releases/latest) から ZIP を取得します。

必要なもの: 64 ビット版の Windows 10 / 11、AVX2・FMA・F16C に対応した CPU、WebView2 ランタイム (Windows 11 には付属)。管理者権限は要りません。

#### ZIP を取得する

[最新のリリース](https://github.com/tstyr/rvc-realtime/releases/latest) の **Assets** から `vcclient-<版>-windows-x86_64.zip` を取得します。サインインは要りません。

リリース前の変更を試すときは、GitHub にサインインして [Windows build の実行一覧](https://github.com/tstyr/rvc-realtime/actions/workflows/build.yml) を開き、`main` ブランチの成功した実行の **Artifacts** から `vcclient-windows-x86_64` を取得します。保存期間は 7 日です。

#### 方法 A: 展開して起動する

1. 取得した ZIP を「すべて展開」します。Artifacts から取得した場合は、中にある `vcclient-<版>-windows-x86_64.zip` も展開します。
2. 展開したフォルダの `vcclient-app.exe` をダブルクリックします。

#### 方法 B: インストーラーを使う

[tools/setup/install.ps1](tools/setup/install.ps1) は、`%LOCALAPPDATA%\Programs\rvc-realtime` に入れて、スタート メニューに登録します。
このリポジトリを取得し (`git clone`、または「Code」→「Download ZIP」)、そのフォルダを開いた PowerShell で実行します。

```powershell
.\tools\setup\install.ps1
```

- 引数なしで実行すると、最新のリリースを取得し、SHA-256 を照合して入れます。
  SHA-256 は同じリリースにある値なので、ダウンロードの破損は分かりますが、リリース自体の改ざんは分かりません。
- 取得済みの ZIP を使うときは `-ZipPath <ZIP のパス>` を付けます。この場合は SHA-256 を表示するだけで、照合はしません。
- 更新は同じ手順です。失敗した場合は前の版が残ります。実行中の VCClient は先に終了してください。
- `-InstallDir <フォルダ>` で場所を変え、`-NoShortcut` でショートカットを省けます。
- `-Uninstall` はプログラムとショートカットを削除します。モデルと設定 (`%APPDATA%\vcclient`) は残ります。

Windows の既定の設定では、PowerShell のスクリプトは実行できません。「スクリプトの実行が無効」や「デジタル署名されていません」と
表示される場合は、方法 A を使ってください。

#### 起動

| 使い方 | 起動するもの |
|---|---|
| ウィンドウつき | `vcclient-app.exe` (インストーラーを使った場合はスタート メニューの「rvc-realtime」) |
| サーバだけ | `vcclient-server.exe` を起動し、ブラウザで `http://127.0.0.1:18888/` を開く |

ポート 18888 が使われているときは、空いている次のポートを使います。実際の場所は起動時に表示されます。

このアプリにはコード署名がありません。SmartScreen の警告が出たら、入手元を確かめたうえで「詳細情報」→「実行」を選びます。

#### 起動できないとき

Windows では、起動できない理由、ログのフォルダ、次の手順をメッセージの窓に表示します (Ctrl+C で文章をコピーできます)。

| 表示や症状 | すること |
|---|---|
| WebView2 ランタイムがない | [Microsoft のページ](https://developer.microsoft.com/microsoft-edge/webview2/) から「Evergreen」版を入れる |
| CPU が AVX2・FMA・F16C に対応していない | 対応した CPU の PC を使う。仮想マシンでは CPU の機能の設定を確認する |
| サーバが起動の途中で終了した | 表示された内容と `%APPDATA%\vcclient\logs` を確認する |
| サーバが応答しない | もう一度起動する。繰り返す場合はログと GPU のドライバを確認する |
| `vcclient-server.exe` がない | ZIP をすべて展開する。セキュリティ ソフトが削除していないか記録を確認する |

詳しくは [トラブルシューティング](docs/troubleshooting.md) を参照してください。

#### 上流版と、ほかの OS

このフォークが作る配布物は Windows x64 だけです。上流の [w-okada/voice-changer](https://github.com/w-okada/voice-changer) の配布物は
[Releases (上流版)](https://github.com/w-okada/voice-changer/releases) にあります。このフォークの変更は含まれません。
上流版の起動は、macOS では `VCClient.app` (初回は右クリック →「開く」。開けないときは `xattr -dr com.apple.quarantine VCClient.app`)、
Linux では `./vcclient-app` (サーバだけなら `./vcclient-server`) です。

### 2. 最初の起動

変換に必要な共用モデル (HuBERT と RMVPE、あわせて約 360 MB) を、最初の起動のときに Hugging Face から取得します。
進み具合は画面に出ます。

ボイスモデルは入っていません。次のどちらかで用意します。

- **モデルをアップロード**: RVC v2 の `.pth` を登録します。`.index` とアイコンの画像も一緒に登録できます。
- **サンプルを取得**: サンプルのボイスモデルを選んで取得します。それぞれに利用規約があります。使う前に必ず読んでください。

### 3. 変換する

1. ボイスモデルのタイルを押して、モデルを選びます。
2. 「入力 / 出力」の「音声設定」で、マイクとスピーカーを選びます。
3. 「開始」を押します。

| 設定 | 内容 |
|---|---|
| ピッチシフト | 声の高さを半音単位で上下します |
| インデックス比率 | 学習データの声質へ寄せる強さ。0 で検索を使いません |
| プロテクト | 無声音 (子音や息) を検索の影響から守る強さ。0.5 で無効 |
| チャンク長 | 1 回に変換する長さ。短いほど遅延が減り、負荷が上がります |
| コンテキスト長 | 変換のときに参照する、手前の音声の長さ。長いほど安定し、負荷が上がります |
| 声の強弱を入力に合わせる | 変換後の音量を、入力の音量の変化に合わせる強さ (0〜1)。0 (初期値) は合わせません。小声や語尾が平らに聞こえるときに上げます。上げるほど、息や部屋の音の大小も出力に出ます |
| 音質プリセット | チャンク長、コンテキスト長、自然さの処理をまとめて設定します。Original は処理を加えません。Natural は、子音や息に音程を付けず、インデックスから遠い音ほど混合率を下げます。Natural High Quality は遅延が増え、Low Latency は減ります。値は計測と、1 人が 1 つの録音で行った試聴で選んだ暫定値です。使う声で Original と聴き比べてください |
| 自然さの処理 | プリセットの中の処理を 1 つずつ切り替えます。「実験機能」の 2 つ (チャンクのつなぎ目の処理) は、計測では音量の揺れが減りましたが、試聴では選ばれませんでした |

モデルごとの設定は、変更すると選択中のモデルに保存されます。「パフォーマンス」の処理時間がチャンク長より短く収まっていれば、
途切れずに変換できています。

### GPU を使う

「詳細メニュー」→「詳細設定」でバックエンドを選びます。その配布物で使えるものだけが出ます。

- **Windows (DirectML)** は、初めて起動したときに自動で選ばれます。NVIDIA と AMD の GPU に対応します。Windows の build 26100 (Windows 11 24H2 の世代)
  以降なら、追加の準備は要りません。それより前の Windows では、OS に入っている DirectML が古くて GPU を使えないことがあります。
  GPU が使えない PC や、専用メモリが約 2 GB に満たない PC では CPU が選ばれます。
  GPU が複数あるときは、「詳細設定」の「GPU」で選べます。以前の版から使っている場合、設定は変わりません。CPU のままなら、
  バックエンドで `directml` を選んでください。
- **macOS (Metal)** も、追加の準備は要りません。
- **Linux (TensorRT)** は、NVIDIA のドライバに加えて、NVIDIA の TensorRT-RTX と CUDA のランタイムライブラリが必要です。
  配布物には入っていません。「詳細設定」のバックエンドの欄にある取得のボタンを押すと、NVIDIA の配布元から取得して
  データの置き場に保存します (取得は約 90 MB、保存後は約 210 MB)。取得すると、NVIDIA のライセンスに同意したことになります。
  ライセンスへのリンクは、ボタンの横にあります。
  また、Linux 版の配布物には TensorRT 用のプラグイン (`librvcn_trt.so`) が入っていません。入っていない間は、バックエンドに
  TensorRT が出ません。使うときは、[Linux の TensorRT 用プラグイン](#linux-の-tensorrt-用プラグイン) の手順で作って、配布物のフォルダに置いてください。

設定を変えると、GPU 向けにエンジンを組み立て直すので、数秒待つことがあります。

GPU が変換の途中で使えなくなると、CPU で変換を続け、画面に理由を表示します。設定はそのままで、「GPU をもう一度試す」を押すか、
次に開始したときに GPU から試します。何度も起きるときは [トラブルシューティング](docs/troubleshooting.md#gpu-の初期化または起動に失敗する) を参照してください。

### ほかの端末のブラウザから使う

「入力 / 出力」のモードを「ネットワーク」にすると、画面を開いているブラウザのマイクとスピーカーで変換します。
ほかの端末から開くには、次のように起動して `https://<この PC の IP アドレス>:18888/` を開きます。

```
vcclient-server --listen 0.0.0.0 --allow-lan --https
```

ブラウザがマイクを使うには HTTPS が必要です。証明書は自己署名なので、ブラウザの警告が出ます。
信頼できないネットワークで使うときは、`--token` で合い言葉を付けてください。

## データの置き場

| OS | 場所 |
|---|---|
| Windows | `%APPDATA%\vcclient` |
| macOS | `~/Library/Application Support/vcclient` |
| Linux | `~/.local/share/vcclient` |

モデル、設定、共用モデル、GPU 向けのキャッシュ、ログが入ります。`--data-dir` で場所を変えられます。
使用量の確認と初期化は、「詳細メニュー」→「データ管理」から行えます。

## Debug Studio

「その他の設定」の「デバッグ」で推論速度、音声バッファ、実推論 F0 を採取できます。変換停止中は WAV を再変換して音響解析、INDEX、HuBERT 特徴、レイヤーを調べたり、フォルマントの候補を評価したりできます。[操作手順](docs/debug-studio.md)、[実験手順](docs/experiments/formant-optimization.md)

## API

画面が行う操作は、すべて REST の API でも行えます。音声は WebSocket で送受信できます。

- REST / WebSocket の仕様: [apps/vcclient-server/docs/api.md](src/apps/vcclient-server/docs/api.md)
- 変換エンジンを直接使う C API (コア API): [engines/rvc/docs/core_api.md](src/engines/rvc/docs/core_api.md)
- サーバのオプション: `vcclient-server --help`、[apps/vcclient-server/README.md](src/apps/vcclient-server/README.md)

## 構成

| フォルダ | 内容 |
|---|---|
| `src/engines/rvc` | 推論エンジン (C++)。CPU (AVX2 / NEON)、DirectML、TensorRT、Metal |
| `src/crates/rvcn` | エンジンの Rust ラッパー |
| `src/apps/server-core` | モデル管理、設定、音声の経路、変換スレッド |
| `src/apps/vcclient-server` | REST + WebSocket のサーバ |
| `src/apps/gui` | 画面 (TypeScript + React) と、ウィンドウ (Tauri) |

ビルドの手順は、各フォルダの README にあります。

## ビルド

配布物は `tools/package/` のスクリプトで作ります。出力先は `dist-package/` です。

| OS | スクリプト | 作る場所 |
|---|---|---|
| Linux (x86-64) | `tools/package/package_linux.sh` | Linux |
| Windows (x64) | `tools/package/package_windows.sh` | Linux (llvm-mingw でクロスビルド) |
| Windows (x64) | `tools/package/build_windows.ps1` | Windows ([手順](docs/development.md)) |
| macOS (Apple シリコン) | `tools/package/package_macos.sh` | Mac |

必要な道具は、各スクリプトの先頭に書いてあります。

GitHub Actions の **Windows build** は、PR と `main` への push で Windows x64 の ZIP を作ります。手動で起動した場合も、実行結果の **Artifacts** から ZIP を取得できます。`v` で始まるタグを push するか、手動起動時に `release_tag` を指定すると、ZIP を下書きのリリースに載せます。

### Linux の TensorRT 用プラグイン

Linux で TensorRT を使うには、プラグイン `librvcn_trt.so` が `vcclient-server` と同じフォルダに必要です。ビルドに NVIDIA の SDK が
要るので、GitHub Actions では作っていません。次の手順で作ります。

1. 次のものを用意します。
   - clang++ 18
   - TensorRT for RTX 1.7.1 の SDK (CUDA 12.9 用)。NVIDIA の開発者向けサイトから、ライセンスに同意して取得します。
   - CUDA 12.9 のランタイムのアーカイブ (`cuda_cudart-linux-x86_64-12.9.79-archive.tar.xz`)。NVIDIA が公開している
     再配布用のアーカイブです。
2. ビルドします。

   ```sh
   TENSORRT_RTX_ROOT=<TensorRT-RTX-1.7.1.116 を展開した場所> \
   CUDA_PATH=<cuda_cudart のアーカイブを展開した場所> \
   RVCN_TRT_RPATH=origin RVCN_TRT_BUILD_DIR=<出力先> \
     src/engines/rvc/tools/build_trt.sh librvcn_trt
   ```

3. `<出力先>/librvcn_trt.so` を、配布物を展開したフォルダ (`vcclient-server` の隣) に置きます。

`tools/package/package_linux.sh` に同じ `TENSORRT_RTX_ROOT` と `CUDA_PATH` を付けて動かすと、プラグインを含んだ配布物ができます
(`VCCLIENT_SKIP_TRT=1` を付けると、プラグインなしになります)。

プラグインを置いたあと、実行時に要る NVIDIA のライブラリは、[GPU を使う](#gpu-を使う) のとおりに画面から取得します。

## ライセンス

このソフトウェアは MIT ライセンスです ([LICENSE](LICENSE))。組み込んでいるソフトウェアのライセンスは、
画面の「詳細メニュー」→「ライセンス情報」と、配布物の `THIRD-PARTY-LICENSES.txt` にあります。

ボイスモデルには、それぞれの作者が定めた利用規約があります。モデルを使うとき、変換した音声を公開するときは、
その規約に従ってください。他人の声を、本人の同意なしに、なりすましや誤解を招く目的で使わないでください。

## 支援

開発を支援していただける場合は、[Buy Me a Coffee](https://www.buymeacoffee.com/wokad) からお願いします。
