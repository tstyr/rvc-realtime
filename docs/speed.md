# 変換の速さ (v1 との比較)

[English](speed_en.md) | [README に戻る](../README.md)

上流プロジェクト ([w-okada/voice-changer](https://github.com/w-okada/voice-changer)) による計測です。このフォークの計測は [Radeon RX 7600](../benchmarks/rx7600-smoke.md) と [GeForce GTX 1070](../benchmarks/gtx1070-smoke.md) にあります。

1 回の変換 (チャンク長 80 ms、F0 抽出は RMVPE、index なし) にかかる時間です。数字は中央値で、かっこ内は 99% 値です。
同じ機械、同じモデル (v2、40 kHz、F0 あり) で測りました。v1 は 1.5.3 系の最終版です。

![v1 と v3 の変換時間の比較](../src/docs/speed-v1-v3.ja.svg)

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

## 配布物の大きさ

ダウンロードするファイルの大きさです。v1 は、上の計測に使った配布物です。

| OS | v1 | v3 |
|---|---:|---:|
| Windows | 3,193 MB | 10.9 MB |
| Mac | 808 MB | 6.8 MB |
| Linux | (配布物なし。ソースから動かす) | 8.4 MB |

どちらの版も、このほかに、変換に使う共用モデルを最初の起動のときに取得します (v3 は約 360 MB)。
