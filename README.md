<div align="center">

# rvc-realtime

**手持ちの RVC モデルで、マイクの声をリアルタイムに変える Windows アプリ**

[![最新のリリース](https://img.shields.io/github/v/release/tstyr/rvc-realtime?label=release)](https://github.com/tstyr/rvc-realtime/releases/latest)
[![Windows build](https://github.com/tstyr/rvc-realtime/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/tstyr/rvc-realtime/actions/workflows/build.yml)
[![MIT License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[**ダウンロード**](https://github.com/tstyr/rvc-realtime/releases/latest) · [使い方](docs/usage.md) · [困ったとき](docs/troubleshooting.md) · [変更履歴](CHANGELOG.md)

[日本語](README.md) | [English](README_en.md) | [한국어](README_ko.md) | [中文](README_zh.md) | [Deutsch](README_de.md) | [Español](README_es.md) | [Français](README_fr.md) | [Italiano](README_it.md) | [Русский](README_ru.md) | [Ελληνικά](README_el.md) | [العربية](README_ar.md) | [Bahasa Melayu](README_ms.md) | [Latina](README_la.md)

</div>

[w-okada/voice-changer](https://github.com/w-okada/voice-changer) v3 (VCClient) のフォークです。Python も PyTorch も要らない専用のエンジンで動き、
ダウンロードは約 12 MB です。声は PC の中で変換し、インターネットへは送りません。

<p align="center">
  <img src="docs/images/app-ja.png" width="760" alt="メイン画面。上にボイスモデルの一覧、右に開始と停止、入力と出力、ゲインの設定が並ぶ">
</p>

## 特長

- **GPU を自動で選ぶ**: DirectML で NVIDIA と AMD の GPU を使います。GPU が無くても動き、変換の途中で使えなくなったら CPU で続けます。
- **声を整えやすい**: 5 種類の音質プリセット、ノイズゲート、声の強弱の追従があります。ピッチなどの設定はモデルごとに保存します。
- **ほかの端末でも使える**: スマートフォンや別の PC のブラウザから、その端末のマイクとスピーカーで変換できます。
- **ほかのアプリから操作できる**: 画面の操作はすべて REST API にあり、音声は WebSocket で送受信できます。
- **音の問題を調べられる**: Debug Studio で、処理時間、ピッチ、index の効き方を見たり、同じ録音を設定だけ変えて聴き比べたりできます。

## はじめかた

1. [最新のリリース](https://github.com/tstyr/rvc-realtime/releases/latest) の **Assets** から `vcclient-<版>-windows-x86_64.zip` を取得し、「すべて展開」します。
2. `vcclient-app.exe` をダブルクリックします。最初の起動では、変換に必要な共用モデル (約 360 MB) を自動で取得します。
3. 「モデルをアップロード」で、RVC v2 の `.pth` (あれば `.index` も) を登録します。手元に無ければ「サンプルを取得」で試せます。
4. 「音声設定」でマイクとスピーカーを選び、「開始」を押します。

コード署名が無いため、SmartScreen の警告が出ることがあります。入手元を確かめてから「詳細情報」→「実行」を選んでください。

Discord や OBS、ゲームへ声を出すには、仮想オーディオデバイスが必要です。設定は [通話や配信のアプリへ出す](docs/usage.md#通話や配信のアプリへ出す) にあります。
スタート メニューに登録するインストーラーもあります ([使い方](docs/usage.md#方法-b-インストーラーを使う))。

## 動作環境

| 項目 | 必要なもの |
|---|---|
| OS | 64 ビット版の Windows 10 / 11。ウィンドウの表示に WebView2 ランタイム (Windows 11 には付属) |
| CPU | AVX2、FMA、F16C に対応したもの |
| GPU (なくても可) | Direct3D 12 対応で、専用メモリ 2 GB 以上が目安。Windows の build 26100 (Windows 11 24H2 の世代) 以降を推奨 |

実機で変換を確認した GPU は、Radeon RX 7600 と GeForce GTX 1070 です。GPU の自動選択と CPU への切り替えは、GTX 1070 だけで確認しています。
詳しくは [ハードウェアと検証状況](docs/hardware-support.md) を参照してください。

このフォークが配布するのは Windows 版だけです。macOS と Linux では、[上流の配布物](https://github.com/w-okada/voice-changer/releases) を使うか、[自分でビルド](docs/building.md) します。

### 使えるモデル

| 項目 | 対応 |
|---|---|
| RVC のバージョン | v2 (v1 は非対応) |
| ピッチ (F0) | あり / なし。推定は RMVPE |
| サンプリング周波数 | 32 kHz / 40 kHz / 48 kHz |
| 特徴抽出 | RVC 公式の `hubert_base` (ContentVec)。日本語版の HuBERT などで学習したモデルは使えません |
| index | RVC が出力する `.index` (faiss の IVF Flat) |

## 困ったとき

| 症状 | まず試すこと |
|---|---|
| 音が途切れる | チャンク長を長くする。「パフォーマンス」の処理時間が、チャンク長より短く収まるのが目安です |
| 遅れが気になる | 音質プリセットの Low Latency を試すか、チャンク長を短くする |
| 話していないのにエンジンのような音がする | ノイズゲートを有効にする |
| 小声や語尾が平らに聞こえる | 「声の強弱を入力に合わせる」を 0.5 から試す |
| GPU が使われない | 「詳細メニュー」→「詳細設定」でバックエンドを `directml` にする。使えない GPU には理由が出ます |
| 起動しない | 表示されたメッセージの手順に従う。ログは `%APPDATA%\vcclient\logs` にあります |

解決しないときは [トラブルシューティング](docs/troubleshooting.md) を参照してください。

## 変換の速さ

上流プロジェクトが、同じ機械とモデルで v1 と v3 を比べた結果です。1 回の変換にかかる時間で、短いほど速くなります。

![v1 と v3 の変換時間の比較](src/docs/speed-v1-v3.ja.svg)

数値と計測の条件は [変換の速さ](docs/speed.md)、このフォークでの計測は [RX 7600](benchmarks/rx7600-smoke.md) と [GTX 1070](benchmarks/gtx1070-smoke.md) にあります。

## 上流版との違い

- GPU の自動選択と、失敗したときの CPU への切り替え。GeForce GTX 1070 で DirectML の初期化に失敗する不具合の修正
- 音質プリセット、ノイズゲート、声の強弱の追従
- Debug Studio
- Windows 用のインストーラーと、起動できない原因の表示

ほかの変更は [変更履歴](CHANGELOG.md)、取り込んだ上流の版は [上流管理](docs/upstream.md) にあります。v2 までの設定、データ、API との互換はありません。

## ドキュメント

| 読む人 | 内容 |
|---|---|
| 使う人 | [使い方](docs/usage.md)、[トラブルシューティング](docs/troubleshooting.md)、[モデル互換性](docs/compatibility.md)、[Debug Studio](docs/debug-studio.md) |
| アプリをつなぐ人 | [REST / WebSocket API](src/apps/vcclient-server/docs/api.md)、[サーバのオプション](src/apps/vcclient-server/README.md)、[変換エンジンの C API](src/engines/rvc/docs/core_api.md) |
| 開発する人 | [構成とビルド](docs/building.md)、[Windows での開発と検証](docs/development.md)、[設計](docs/architecture.md)、[計測手順](docs/performance.md)、[開発への参加](CONTRIBUTING.md) |

不具合の報告と要望は [Issues](https://github.com/tstyr/rvc-realtime/issues) へお願いします。脆弱性は [セキュリティ](SECURITY.md) の方法で連絡してください。

## 使う前に

- ボイスモデルには、それぞれの作者が定めた利用規約があります。使うときも、変換した音声を公開するときも、規約に従ってください。
- 他人の声を、本人の同意なしに、なりすましや誤解を招く目的で使わないでください。

## ライセンスと謝辞

[MIT ライセンス](LICENSE) です。組み込んでいるソフトウェアのライセンスは、画面の「詳細メニュー」→「ライセンス情報」と、配布物の `THIRD-PARTY-LICENSES.txt` にあります。

変換エンジンとアプリの土台は、w-okada さんの [voice-changer](https://github.com/w-okada/voice-changer) です。上流の開発は [Buy Me a Coffee](https://www.buymeacoffee.com/wokad) から支援できます。
