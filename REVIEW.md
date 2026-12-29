# レビューの観点

Claude による PR のレビュー（[claude-review.yml](.github/workflows/claude-review.yml)）で、このリポジトリだけに当てはまる観点です。同じ指摘を人がくり返したら、ここに足します。

重要度、書き方、どのリポジトリでも見る点は、[zaki3mymy/actions](https://github.com/zaki3mymy/actions) の `claude-review.yml` のプロンプトに書いてあります。ここにはくり返しません。

## 前提にするドキュメント

レビューの前に読み、これらと違う変更を指摘します。

- [docs/PRODUCT.md](docs/PRODUCT.md)：何のために作り、何を優先するか
- [docs/DESIGN.md](docs/DESIGN.md)：どう実現するか。決めたことと、採らなかった方法
- [docs/SECURITY.md](docs/SECURITY.md)：何を守り、何を気にしなくてよいか。ここで「気にしなくてよい」としたものは指摘しない

## このリポジトリで避けたいこと

次のどれかが起きる変更は、「🔴 重要」にします。

- 新しい記事が通知されない
- 送信と、通知済みの記録の両方に成功した記事が、もう一度通知される（記録に失敗したときの再送は、[docs/PRODUCT.md](docs/PRODUCT.md) で許している）
- 購読を追加した直後に、過去の記事がまとめて通知される
- テストや dev 環境から、本番の通知先（Slack）や LINE に送信してしまう
- 1回の確認で2通以上送るなど、通知を必要以上に増やす
- 1つのフィードの取得や解析に失敗すると、ほかのフィードの確認も止まる
- 秘密情報（通知 API のキー、Cloudflare の API トークン）や Cloudflare のアカウント ID が、ログやリポジトリに出る（リポジトリは公開）

## 特に注意して見る場所

- 見つけた記事と未送信の記録：`seen_entries` と `pending_entries` を1つの batch で記録しているか（片方だけが残ると、通知されない記事か、二重に送る記事ができる）。送信に成功する前に、未送信から消していないか
- D1 のマイグレーション：適用済みのファイルを書き換えていないか。書き換えると、本番の D1 とテストの D1 でテーブルの形が変わる
- テーブルを作り直すマイグレーション：`subscriptions` を消すと、`ON DELETE CASCADE` で `seen_entries` の行も消え、次の実行で過去の記事をまとめて通知する。`PRAGMA defer_foreign_keys` でも CASCADE は止まらない（[docs/DESIGN.md](docs/DESIGN.md) の「マイグレーション」）。子のテーブルの行が残ることをテストで確かめているか
- CLI から D1 に送る SQL：値をパラメータで渡しているか。フィードの作品名などを、文字列の連結で SQL に入れていないか
- 1回の実行で外へ送るリクエストの数：Workers の無料プランの上限（50回）を超えないか
- テスト：本物のフィード、通知 API、D1 にアクセスしていないか
- 片方だけ変えると壊れるもの
  - Terraform で定義する Worker のバインディング（D1、Queue、シークレット）と、コードが読む名前
  - Cron の式（`worker.json`）と、ドキュメントに書いた確認の間隔と遅れ
  - `package.json` の scripts と、`.pre-commit-config.yaml`・CI のワークフローでのツールの呼び方。ツール（Biome など）は scripts から呼び、オプションを scripts だけに書く
- PR の本文の「リスクと戻し方」：差分から分かるリスクや、revert だけでは戻らない変更（D1 のマイグレーション、送信済みの通知）が抜けていないか
