# ハードウェアと検証状況

| 環境 | 経路 | 状態 |
| --- | --- | --- |
| Windows 11 x64、Radeon RX 7600 | ネイティブ DirectML | 機器を確認。変換の実測は未完了 |
| Windows 11 x64、対応 CPU | CPU | 比較用。Windows での変換は未検証 |
| Windows x64、対応 NVIDIA GPU | ネイティブ DirectML | 上流の候補。実機未検証 |
| Linux x64 | CPU / TensorRT | 上流の経路。TensorRT の実機は未検証 |

上流 x64 エンジンは AVX2、FMA、F16C を使います。DirectML には D3D12 対応 GPU とドライバ、GUI には WebView2 Runtime が必要です。複数 GPU の環境ではアダプタ名と実際のバックエンドを記録します。
