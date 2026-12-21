# モデル互換性

| 項目 | 固定した v3 の対応形式 |
| --- | --- |
| 音声モデル | RVC v2 `.pth`。F0 あり・なし。32、40、48 kHz |
| 特徴抽出 | 標準 ContentVec の `hubert_base.pt`、768 次元 |
| F0 推定 | `rmvpe.pt` を使う RMVPE |
| 検索 index | FAISS IVF Flat、768 次元 |

出所を記録したローカルの作業コピーを使い、`rvcn_probe_model` と `rvcn_probe_index` で構成を確認します。メタデータと、重みのロード、実際の変換、音質を個別に検証します。index とモデルの組み合わせは入手元や生成条件から確認します。v1 や他の形式が必要な場合は現用版での経路を残します。

一部の RVC v2 チェックポイントは、保存時のメタデータに `typing.OrderedDict` 型への参照を含みます。この参照は v3 の制限付きパーサーでデータとして読み込めます。

旧 WebUI 形式の 19 項目の設定は、標準 ContentVec の 12 層目と 768 次元が明記されている場合に読み込めます。出力層や特徴抽出器の異なるモデルは互換性エラーになります。

Debug Studio の比較は 768 次元の標準 ContentVec が対象です。CPU は HuBERT の特徴と選択層を採取します。DirectML の特徴採取には INDEX による分割経路が必要で、レイヤー採取は CPU 側で計算する RMVPE log-mel を扱います。TensorRT と Metal は標準変換を使用できます。[デバッグ機能の検証範囲](debug-validation.md)

DirectML の GPU が未指定のときは、Windows の高パフォーマンス順で D3D12 に対応したアダプターを選びます。番号を指定すると、ソフトウェアアダプターを除外した DXGI の通常列挙順で選びます。実際の GPU 名は変換起動後のエンジン表示に出ます。[DXGI の GPU 選択](https://learn.microsoft.com/en-us/windows/win32/api/dxgi1_6/nf-dxgi1_6-idxgifactory6-enumadapterbygpupreference)
