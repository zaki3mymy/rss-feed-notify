# rss-feed-notify

Notify RSS feed updates

購読しているフィード（RSS・Atom）に新しい記事が出たら、なんでもお知らせくん経由で Slack に知らせます。1時間ごとに確認し、見つけた新着は1通にまとめて送ります。

Cloudflare Workers（Cron・Queues）と D1 で動きます。

## 購読を管理する

`npm run sub` で、購読を追加・一覧・削除・一時停止・再開します。使い方は [docs/deploy.md](docs/deploy.md) の「購読を管理する」に書いています。

## ドキュメント

| 文書 | 内容 |
|---|---|
| [docs/PRODUCT.md](docs/PRODUCT.md) | 何をするか、何を優先するか |
| [docs/DESIGN.md](docs/DESIGN.md) | 構成、1回の確認の流れ、決めたこと |
| [docs/SECURITY.md](docs/SECURITY.md) | 守るものと、気にしなくてよいもの |
| [docs/deploy.md](docs/deploy.md) | デプロイ、リリース、購読の管理 |
| [CLAUDE.md](CLAUDE.md) | 開発の進め方と、開発のコマンド |
