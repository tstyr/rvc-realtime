# モデル互換性

| 項目 | 固定した v3 の対応形式 |
| --- | --- |
| 音声モデル | RVC v2 `.pth`。F0 あり・なし。32、40、48 kHz |
| 特徴抽出 | 標準 ContentVec の `hubert_base.pt`、768 次元 |
| F0 推定 | `rmvpe.pt` を使う RMVPE |
| 検索 index | FAISS IVF Flat、768 次元 |

出所を記録したローカルの作業コピーを使い、`rvcn_probe_model` と `rvcn_probe_index` で構成を確認します。メタデータと、重みのロード、実際の変換、音質を個別に検証します。index とモデルの組み合わせは入手元や生成条件から確認します。v1 や他の形式が必要な場合は現用版での経路を残します。
