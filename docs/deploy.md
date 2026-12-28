# デプロイ

Worker、D1、Cron は Terraform（`tf/`）で管理します。今は dev だけで、手元から apply します。

## 前提

- Terraform 1.17 以上を入れる（devShell には入れていません）
- AWS の認証：tfstate のバケットと SSM のパラメータがあるアカウント（なんでもお知らせくんと同じ）に入れるようにする
- 次の値は、リポジトリの外で SSM に置いてあります。Terraform は実行のたびに読みます

| パラメータ | 中身 |
|---|---|
| `/app/rss-feed-notify/cloudflare-api-token` | Cloudflare の API トークン（Workers Scripts と D1 の編集だけ） |
| `/app/rss-feed-notify/cloudflare-account-id` | Cloudflare のアカウント ID |
| `/app/rss-feed-notify/dev/notify-endpoint` | なんでもお知らせくん（dev）の通知の API の URL |
| `/app/rss-feed-notify/dev/notify-api-key` | なんでもお知らせくん（dev）の API キー |

## dev にデプロイする

```sh
npm run build
terraform -chdir=tf/envs/dev init \
  -backend-config="bucket=<BUCKET_NAME>" \
  -backend-config="key=rss-feed-notify/dev/terraform.tfstate" \
  -backend-config="region=ap-northeast-1"
terraform -chdir=tf/envs/dev plan
terraform -chdir=tf/envs/dev apply
```

Terraform は `dist/worker.js` を上げます。`npm run build` を忘れると、古いビルドが上がるか、ファイルがなくて plan が失敗します。

dev の Worker は、なんでもお知らせくんの dry run で送るので、LINE には届きません（[DESIGN.md](DESIGN.md) の「環境」）。

## テーブルを作り、購読を入れる（CLI ができるまで）

購読を管理する CLI（`npm run sub`）ができるまでは、Cloudflare のダッシュボードの D1 の画面（`dev-rss-feed-notify` の Console）で SQL を流します。

1. `migrations/0001_init.sql` の中身を流して、テーブルを作る
2. 購読を1件入れる

   ```sql
   INSERT INTO subscriptions (feed_url) VALUES ('<フィードの URL>');
   ```

   入れる前に、`npm run feed -- <URL>` で読めるか、リダイレクトしないかを確かめます。Worker はリダイレクトをたどりません（[DESIGN.md](DESIGN.md) の「決めたことと、採らなかった方法」）

## 動いたかを確かめる

- Cron の実行：ダッシュボードの Worker の画面で、毎時5分の実行とエラーを見る。`console` の出力は Logs に出ます
- 確認の結果：D1 の Console で `SELECT * FROM subscriptions;` を流し、`last_checked_at` と `last_error` を見る。最初の確認では、今ある記事を通知済みとして記録するだけなので、`seen_entries` に行が増え、通知は送られません
