# セキュリティ

脆弱性は、公開の Issue に詳細を書かずに連絡してください。

1. リポジトリの **Security** タブに **Report a vulnerability** があれば、そこから非公開で送ります。
2. 無い場合は、詳細を書かずに「脆弱性の連絡先を知りたい」という Issue を開いてください。

影響を受ける版またはコミット、再現の条件、期待する挙動、個人情報を取り除いたログがあると確認できます。

*English: please do not put the details of a vulnerability in a public issue. Use **Report a vulnerability** in the **Security** tab if it is there; otherwise open an issue that only asks for a contact.*

モデルの確認には v3 の制限付き検査を使います。ビルドの入手元と SHA-256 を確認し、Defender のスキャン完了後に実行します。詳しくは [依存と成果物](docs/security-and-supply-chain.md) を参照してください。
