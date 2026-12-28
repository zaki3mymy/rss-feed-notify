# デプロイ

Worker、D1、Queue、Cron は Terraform（`tf/envs/dev`・`tf/envs/prod`）で管理します。ふだんは CD がデプロイします。

| きっかけ | 動くこと |
|---|---|
| develop への PR | CI が dev の plan を流し、結果を PR にコメントする |
| develop へのマージ | CD（`.github/workflows/cd.yml`）が dev に apply し、`npm run migrate` でテーブルを作り、変える |
| main への PR（リリース） | CI が prod の plan を流し、結果を PR にコメントする |
| main へのマージ | CD が prod に apply し、`npm run migrate` を動かす。その後に、タグを打ち、GitHub リリースを作り、main を develop に取り込む |

CD が使う AWS のロールと state のバケットは、GitHub の Environment（`develop`・`prod`）の Secrets に置いてあります。Cloudflare のトークンなどは、CD も SSM から読みます。

| 環境 | Worker・D1 の名前 | tfstate のキー |
|---|---|---|
| dev | `dev-rss-feed-notify` | `rss-feed-notify/dev/terraform.tfstate` |
| prod | `prod-rss-feed-notify` | `rss-feed-notify/terraform.tfstate` |

## リリースする

1. Actions の「Create release PR」（`.github/workflows/release-pr.yml`）を手で動かす。develop → main のリリースの PR ができ、本文にリリースノートが入る
2. PR にコメントされた prod の plan を確かめる
3. PR をマージする（マージコミットで）。CD が prod にデプロイし、タグとリリースを作り、main を develop に取り込む

CD は、Worker・Terraform・マイグレーションなどに関係するファイルが変わったときだけ動きます（`cd.yml` の `paths`）。リリースに関係するファイルの変更がないと、タグとリリースも作られません。そのときは、Actions から CD を手で動かします（`workflow_dispatch`）。

手元からデプロイするときは、次の手順で行います。

## 前提

- Terraform を入れる（バージョンは `tf/envs/<環境>/versions.tf` の `required_version`。devShell には入れていません）
- AWS の認証：tfstate のバケットと SSM のパラメータがあるアカウント（なんでもお知らせくんと同じ）に入れるようにする
- 次の値は、リポジトリの外で SSM に置いてあります。Terraform は実行のたびに読みます

| パラメータ | 中身 |
|---|---|
| `/app/rss-feed-notify/cloudflare-api-token` | Cloudflare の API トークン（権限は [SECURITY.md](SECURITY.md) の「守るもの」） |
| `/app/rss-feed-notify/cloudflare-account-id` | Cloudflare のアカウント ID |
| `/app/rss-feed-notify/<dev\|prod>/notify-endpoint` | なんでもお知らせくん（同じ環境）の通知の API の URL |
| `/app/rss-feed-notify/<dev\|prod>/notify-api-key` | なんでもお知らせくん（同じ環境）の API キー |

## 手元からデプロイする

```sh
npm run build
terraform -chdir=tf/envs/<dev|prod> init -backend-config="bucket=<BUCKET_NAME>"
terraform -chdir=tf/envs/<dev|prod> plan
terraform -chdir=tf/envs/<dev|prod> apply
```

Terraform は `dist/worker.js` を上げます。`npm run build` を忘れると、古いビルドが上がるか、ファイルがなくて plan が失敗します。

dev の Worker は、なんでもお知らせくんの dry run で送るので、LINE には届きません（[DESIGN.md](DESIGN.md) の「環境」）。

## テーブルを作る

CD が apply の後に `npm run migrate` を動かし、`migrations/` の SQL のうち、まだ適用していないものを D1 に適用します（[DESIGN.md](DESIGN.md) の「マイグレーション」）。手元から動かすときは、次のようにします。

```sh
AWS_PROFILE=<プロファイル> npm run migrate -- --env <dev|prod>
```

## 購読を管理する

`npm run sub` で、購読を追加・一覧・削除・一時停止・再開します。どの環境を操作するかは `--env` で必ず指定します（既定値はありません）。

```sh
AWS_PROFILE=<プロファイル> npm run sub -- add <フィードの URL> --env dev
AWS_PROFILE=<プロファイル> npm run sub -- list --env dev
AWS_PROFILE=<プロファイル> npm run sub -- remove <ID> --env dev
AWS_PROFILE=<プロファイル> npm run sub -- pause <ID> --env dev
AWS_PROFILE=<プロファイル> npm run sub -- resume <ID> --env dev
```

- `add` はフィードを取得して読めるかを確かめ、リダイレクトをたどって最終の URL を保存します。Worker はリダイレクトをたどらないためです（[DESIGN.md](DESIGN.md) の「決めたことと、採らなかった方法」）
- `remove` は、その購読の見つけた記事と未送信も消します。同じフィードを足し直すと、初めての確認からやり直します（今ある記事は通知されません）
- `list` の「直近のエラー」で、取得に失敗している購読や、移転したフィード（移転先が出ます）が分かります

`npm run sub` と `npm run migrate` は、接続先を実行のたびに次の方法で決めます。値をファイルに保存したり、表示したりはしません。

- Cloudflare の API トークンとアカウント ID：SSM（「前提」の表）から、手元の `aws` コマンドで読む
- D1 の ID：D1 の名前（dev は `dev-rss-feed-notify`、prod は `prod-rss-feed-notify`）で探す
- 環境変数（`CLOUDFLARE_API_TOKEN`・`CLOUDFLARE_ACCOUNT_ID`）があれば、そちらを使う。D1 の ID は環境ごとに違うので、環境変数では受けず、必ず `--env` の名前で探す

## 動いたかを確かめる

1. Cron と Queue の実行：ダッシュボードの Worker の画面で、毎時5分（振り分け）と毎時20分（送信）に実行されているか、Queue からの実行がエラーになっていないかを見る
2. 最初の確認：D1 の Console で `SELECT * FROM subscriptions;` を流し、`last_checked_at` が入り、`last_error` が空であることを見る。最初の確認では通知を送らず、今ある記事を `seen_entries` に記録するだけです
3. 通知のリクエスト（dry run）：新着を作るため、D1 の Console で、`seen_entries` から今もフィードに載っている記事の行を1つ消す

   ```sql
   SELECT entry_id FROM seen_entries WHERE subscription_id = <ID>;
   DELETE FROM seen_entries WHERE subscription_id = <ID> AND entry_id = '<記事の ID>';
   ```

   次の毎時5分の後に、`seen_entries` に同じ行が戻り、`pending_entries` にその記事が入ります。毎時20分の後に `pending_entries` が空になっていれば、dry run の送信に成功しています。送信に失敗したときは、`pending_entries` に残り、Cron の実行がエラーになります
