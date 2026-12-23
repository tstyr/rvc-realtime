# ハードウェアと検証状況

| 環境 | 経路 | 状態 |
| --- | --- | --- |
| Windows 11 x64、Radeon RX 7600 | ネイティブ DirectML | 合成 WAV の変換を index 有効・無効で確認 |
| Windows 11 x64、対応 CPU | CPU | 同じモデルでコア API の短時間変換を確認 |
| Windows Server 2025 x64、GeForce GTX 1070 | ネイティブ DirectML | 合成 WAV の変換を index 有効・無効で確認。[計測](../benchmarks/gtx1070-smoke.md) |
| Windows x64、その他の対応 NVIDIA GPU | ネイティブ DirectML | GTX 1070 と同じ経路。実機未検証 |
| Windows x64、Intel などその他の GPU | ネイティブ DirectML | GTX 1070 と同じ経路。実機未検証 |
| Linux x64 | CPU / TensorRT | 上流の経路。TensorRT の実機は未検証 |

上流 x64 エンジンは AVX2、FMA、F16C を使います。DirectML には D3D12 対応 GPU とドライバ、GUI には WebView2 Runtime が必要です。重みの初期化方法は GPU ベンダーで変えています。理由と切り替え方は [ADR](adr/directml-initialization-memory.md) を参照してください。複数 GPU の環境ではアダプタ名と実際のバックエンドを記録します。

DirectML は機能レベル 5.1 以上 (DirectML 1.9 以降) が必要です。build 26100 の Windows Server 2025 に入っている版 (1.15.5) は条件を満たします。Windows 11 24H2 も同じ build ですが、実機では確認していません。Microsoft の一覧では、22H2 に最初に入った版は 1.8.0 で足りず、それより前の Windows も同様です (更新で新しくなっているかは未確認です)。サーバは起動時に GPU を調べ、使えない GPU には理由を付けます。初回の起動で DirectML を選ぶのは、自動で選ばれる GPU の専用メモリが 1900 MiB 以上の場合です。それより小さい GPU や、主メモリを共有する GPU でも、詳細設定で DirectML を選べます。GPU が使えなくなったときは CPU で続けます。いずれも確認したのは GeForce GTX 1070 だけで、AMD の GPU では未検証です。[仕組みと検証の範囲](adr/automatic-gpu-and-fallback.md)

実機確認は Windows 11 build 26300、Ryzen 5 PRO 6650H、RX 7600 のドライバ `32.0.32031.5009` で実施しました。[計測条件と範囲](../benchmarks/rx7600-smoke.md) を参照してください。
