# デプロイ

Worker、D1、Cron は Terraform（`tf/`）で管理します。今は dev だけです。

| きっかけ | 動くこと |
|---|---|
| develop への PR | CI が dev の plan を流し、結果を PR にコメントする |
| develop へのマージ | CD（`.github/workflows/cd.yml`）が dev に apply し、`npm run migrate` でテーブルを作り、変える |

CD が使う AWS のロールと state のバケットは、GitHub の Environment（`develop`）の Secrets に置いてあります。Cloudflare のトークンなどは、CD も SSM から読みます。手元からデプロイするときは、次の手順で行います。

## 前提

- Terraform を入れる（バージョンは `tf/envs/dev/versions.tf` の `required_version`。devShell には入れていません）
- AWS の認証：tfstate のバケットと SSM のパラメータがあるアカウント（なんでもお知らせくんと同じ）に入れるようにする
- 次の値は、リポジトリの外で SSM に置いてあります。Terraform は実行のたびに読みます

| パラメータ | 中身 |
|---|---|
| `/app/rss-feed-notify/cloudflare-api-token` | Cloudflare の API トークン（権限は [SECURITY.md](SECURITY.md) の「守るもの」） |
| `/app/rss-feed-notify/cloudflare-account-id` | Cloudflare のアカウント ID |
| `/app/rss-feed-notify/dev/notify-endpoint` | なんでもお知らせくん（dev）の通知の API の URL |
| `/app/rss-feed-notify/dev/notify-api-key` | なんでもお知らせくん（dev）の API キー |

## dev にデプロイする

```sh
npm run build
terraform -chdir=tf/envs/dev init -backend-config="bucket=<BUCKET_NAME>"
terraform -chdir=tf/envs/dev plan
terraform -chdir=tf/envs/dev apply
```

Terraform は `dist/worker.js` を上げます。`npm run build` を忘れると、古いビルドが上がるか、ファイルがなくて plan が失敗します。

dev の Worker は、なんでもお知らせくんの dry run で送るので、LINE には届きません（[DESIGN.md](DESIGN.md) の「環境」）。

## テーブルを作る

`npm run migrate` で、`migrations/` の SQL のうち、まだ適用していないものを D1 に適用します（[DESIGN.md](DESIGN.md) の「マイグレーション」）。接続先は環境変数で渡します。

```sh
export CLOUDFLARE_API_TOKEN=$(aws ssm get-parameter --region ap-northeast-1 --name /app/rss-feed-notify/cloudflare-api-token --with-decryption --query Parameter.Value --output text)
export CLOUDFLARE_ACCOUNT_ID=$(aws ssm get-parameter --region ap-northeast-1 --name /app/rss-feed-notify/cloudflare-account-id --with-decryption --query Parameter.Value --output text)
export D1_DATABASE_ID=$(terraform -chdir=tf/envs/dev output -raw d1_database_id)
npm run migrate
```

## 購読を入れる（CLI ができるまで）

購読を管理する CLI（`npm run sub`）ができるまでは、Cloudflare のダッシュボードの D1 の画面（`dev-rss-feed-notify` の Console）で SQL を流します。

```sql
INSERT INTO subscriptions (feed_url) VALUES ('<フィードの URL>');
```

入れる前に、`npm run feed -- <URL>` で読めるか、リダイレクトしないかを確かめます。Worker はリダイレクトをたどりません（[DESIGN.md](DESIGN.md) の「決めたことと、採らなかった方法」）

## 動いたかを確かめる

1. Cron と Queue の実行：ダッシュボードの Worker の画面で、毎時5分（振り分け）と毎時20分（送信）に実行されているか、Queue からの実行がエラーになっていないかを見る
2. 最初の確認：D1 の Console で `SELECT * FROM subscriptions;` を流し、`last_checked_at` が入り、`last_error` が空であることを見る。最初の確認では通知を送らず、今ある記事を `seen_entries` に記録するだけです
3. 通知のリクエスト（dry run）：新着を作るため、`seen_entries` から、今もフィードに載っている記事の行を1つ消す

   ```sql
   SELECT entry_id FROM seen_entries WHERE subscription_id = <ID>;
   DELETE FROM seen_entries WHERE subscription_id = <ID> AND entry_id = '<記事の ID>';
   ```

   次の毎時5分の後に、`seen_entries` に同じ行が戻り、`pending_entries` にその記事が入ります。毎時20分の後に `pending_entries` が空になっていれば、dry run の送信に成功しています。送信に失敗したときは、`pending_entries` に残り、Cron の実行がエラーになります
