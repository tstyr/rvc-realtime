# ハードウェアと検証状況

| 環境 | 経路 | 状態 |
| --- | --- | --- |
| Windows 11 x64、Radeon RX 7600 | ネイティブ DirectML | 合成 WAV の変換を index 有効・無効で確認 |
| Windows 11 x64、対応 CPU | CPU | 同じモデルでコア API の短時間変換を確認 |
| Windows x64、対応 NVIDIA GPU | ネイティブ DirectML | 上流の候補。実機未検証 |
| Linux x64 | CPU / TensorRT | 上流の経路。TensorRT の実機は未検証 |

上流 x64 エンジンは AVX2、FMA、F16C を使います。DirectML には D3D12 対応 GPU とドライバ、GUI には WebView2 Runtime が必要です。複数 GPU の環境ではアダプタ名と実際のバックエンドを記録します。

実機確認は Windows 11 build 26300、Ryzen 5 PRO 6650H、RX 7600 のドライバ `32.0.32031.5009` で実施しました。[計測条件と範囲](../benchmarks/rx7600-smoke.md) を参照してください。
