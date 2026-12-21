# 上流管理

| 用途 | タグ | 固定コミット |
| --- | --- | --- |
| v3 のビルド基準 | `v.3.0.0` | [`ed1be2409e24347e5aa2a73d48a14d807c99c306`](https://github.com/w-okada/voice-changer/commit/ed1be2409e24347e5aa2a73d48a14d807c99c306) |
| 旧版のソース比較 | `v.1.5.3.18a` | [`a42051bb40331de2365a4a2c2743775560a807ad`](https://github.com/w-okada/voice-changer/commit/a42051bb40331de2365a4a2c2743775560a807ad) |

`upstream` は `https://github.com/w-okada/voice-changer.git`、`origin` は本リポジトリです。旧版の公開ソースはローカルのタグを参照し、必要なら別 worktree を使います。現用 EXE と公開タグのビルド同一性は未検証です。

更新時は `upstream` から対象 ref を取得し、取り込み用 PR でコミット、ライセンス、CI 起動条件を確認します。上流タグの push は避けます。エンジンの最終採用は手持ちモデル、RX 7600 の実処理、音質と遅延の比較で決めます。
