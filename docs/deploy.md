# デプロイ

Worker、D1、Queue、Cron は Terraform（`tf/envs/dev`・`tf/envs/prod`）で管理します。ふだんは CD がデプロイします。

| きっかけ | 動くこと |
|---|---|
| develop への PR | CI が dev の plan を流し、結果を PR にコメントする |
| develop へのマージ | CD（`.github/workflows/cd.yml`）が dev に apply し、`npm run migrate` でテーブルを作り、変える |
| main への PR（リリース） | CI が prod の plan を流し、結果を PR にコメントする |
| main へのマージ | CD が prod に apply し、`npm run migrate` を動かす。その後に、タグを打ち、GitHub リリースを作り、main を develop に取り込む |

CD が使う AWS のロールと state のバケットは、GitHub の Environment（`develop`・`prod`）の Secrets に置いてあります。Cloudflare のトークンなどは、CD も SSM から読みます。

Worker・D1・Queue の名前は [DESIGN.md](DESIGN.md) の「環境」に、tfstate のキーは `tf/envs/<環境>/backend.tf` にあります。

## リリースする

1. Actions の「Create release PR」（`.github/workflows/release-pr.yml`）を手で動かす。develop → main のリリースの PR ができ、本文にリリースノートが入る
2. PR にコメントされた prod の plan を確かめる
3. PR をマージする（マージコミットで）。CD が prod にデプロイし、タグとリリースを作り、main を develop に取り込む

CD は、Worker・Terraform・マイグレーションなどに関係するファイルが変わったときだけ動きます（`cd.yml` の `paths`）。リリースに関係するファイルの変更がないと、タグとリリースも作られません。そのときは、Actions から CD を、ブランチに `main` を選んで手で動かします（`workflow_dispatch`）。ほかのブランチを選ぶと、dev にデプロイするだけで、タグもリリースも作られません。

手元からデプロイするときは、次の手順で行います。

## 前提

- Terraform を入れる（バージョンは `tf/envs/<環境>/versions.tf` の `required_version`。devShell には入れていません）
- AWS の認証：tfstate のバケットと SSM のパラメータがあるアカウント（なんでもお知らせくんと同じ）に入れるようにする
- 次の値は、リポジトリの外で SSM に置いてあります。Terraform は実行のたびに読みます

| パラメータ | 中身 |
|---|---|
| `/app/rss-feed-notify/cloudflare-api-token` | Cloudflare の API トークン（権限は [SECURITY.md](SECURITY.md) の「守るもの」） |
| `/app/rss-feed-notify/cloudflare-account-id` | Cloudflare のアカウント ID |
| `/app/rss-feed-notify/<dev\|prod>/notify-endpoint` | 通知の API の URL。宛先まで含める（環境ごとの送り先と理由は [DESIGN.md](DESIGN.md) の「環境」） |
| `/app/rss-feed-notify/<dev\|prod>/notify-api-key` | 通知の API キー。同じ環境の、なんでもお知らせくんの値 |

## 手元からデプロイする

```sh
npm run build
terraform -chdir=tf/envs/<dev|prod> init -backend-config="bucket=<BUCKET_NAME>"
terraform -chdir=tf/envs/<dev|prod> plan
terraform -chdir=tf/envs/<dev|prod> apply
```

Terraform は `dist/` の `worker.js` と `feed-fetcher.js` を上げます。`npm run build` を忘れると、古いビルドが上がるか、ファイルがなくて plan が失敗します。

dev の Worker は、なんでもお知らせくんの dry run で送るので、どこにも届きません（[DESIGN.md](DESIGN.md) の「環境」）。

## テーブルを作る

CD が apply の後に `npm run migrate` を動かし、`migrations/` の SQL のうち、まだ適用していないものを D1 に適用します（[DESIGN.md](DESIGN.md) の「マイグレーション」）。手元から動かすときは、次のようにします。

```sh
AWS_PROFILE=<プロファイル> npm run migrate -- --env <dev|prod>
```

## 購読を管理する

`npm run sub` で、購読を追加・一覧・削除・一時停止・再開し、すぐに確認させます。どの環境を操作するかは `--env` で必ず指定します（既定値はありません）。

```sh
AWS_PROFILE=<プロファイル> npm run sub -- add <フィードの URL> --env dev
AWS_PROFILE=<プロファイル> npm run sub -- list --env dev
AWS_PROFILE=<プロファイル> npm run sub -- remove <ID> --env dev
AWS_PROFILE=<プロファイル> npm run sub -- pause <ID> --env dev
AWS_PROFILE=<プロファイル> npm run sub -- resume <ID> --env dev
AWS_PROFILE=<プロファイル> npm run sub -- check <ID> --env dev
```

- `add` はフィードを取得して読めるかを確かめ、リダイレクトをたどって最終の URL を保存します。Worker はリダイレクトをたどらないためです（[DESIGN.md](DESIGN.md) の「決めたことと、採らなかった方法」）
- `add` は、その時点でフィードにある記事を記録します。記録した記事は通知せず、その後に出た記事を通知します
- `remove` は、その購読の見つけた記事と未送信も消します。同じフィードを足し直すと、足し直した時点でフィードにある記事は通知されません
- `list` の「直近のエラー」で、取得に失敗している購読や、移転したフィード（移転先が出ます）が分かります
- `check` は、毎時5分を待たずに、Worker に1件だけ確認させ、終わるのを最大60秒待って結果を表示します。デプロイの後や、取得のエラーを直した後に使います。見つけた新着は、いつもどおり次の毎時20分に通知されます

`npm run sub` と `npm run migrate` は、接続先を実行のたびに次の方法で決めます。値をファイルに保存したり、表示したりはしません。

- Cloudflare の API トークンとアカウント ID：SSM（「前提」の表）から、手元の `aws` コマンドで読む
- D1 と Queue の ID：環境の D1 と Queue の名前（[DESIGN.md](DESIGN.md) の「環境」）で探す
- 環境変数（`CLOUDFLARE_API_TOKEN`・`CLOUDFLARE_ACCOUNT_ID`）があれば、そちらを使う。D1 の ID は環境ごとに違うので、環境変数では受けず、必ず `--env` の名前で探す

## Grafana にトレースとログを送る

dev と prod の Worker は、トレースとログを OTLP で Grafana Cloud（Tempo と Loki）に送ります（[DESIGN.md](DESIGN.md) の「決めたことと、採らなかった方法」）。送り先（Cloudflare の Observability の Destination）は Terraform で管理できないので、ダッシュボードで手で作ります。送り先は、Cloudflare のアカウントのほかの Workers とも共通で、アプリと環境は `service.name`（Worker の名前）で区別します。Worker は送り先を名前で指定するので（`tf/modules/rss_feed_notify/main.tf` の `observability`）、apply の前に作っておきます。

1. Cloudflare のダッシュボードの Observability > Destinations で、次の2つを作る

   | 名前 | 種類 | URL |
   |---|---|---|
   | `tf/modules/rss_feed_notify/main.tf` の `traces` の `destinations` の値 | Traces | Grafana Cloud のスタックの OTLP のエンドポイントに `/v1/traces` を付けたもの |
   | 同じく `logs` の `destinations` の値 | Logs | 同じエンドポイントに `/v1/logs` を付けたもの |

2. どちらにも、ヘッダー `Authorization` を付ける。値は、リポジトリの外で Cloudflare のアカウントで1つ作り、SSM に置いている。パラメータの名前は、Grafana の OTLP の認証情報を管理している非公開のリポジトリの名前を含むので、ここには書かない（[SECURITY.md](SECURITY.md) の「守るもの」）。そのリポジトリの Grafana の設定の、Cloudflare 用の認証情報の出力（置いた場所）を見る。rss-feed-notify の下（`/app/rss-feed-notify/`）にある Grafana の値は使わない（前に dev 用に作ったもので、消す）。Grafana のトークンを作り直したら、ここも直す

件数などは、トレースの実行ごとのスパンの属性（`rss.` で始まるもの）に載ります。振り分けた購読の数、購読ごとの確認の結果と見つけた新着の数、送った件数などです。確認のスパンには振り分けのトレースの ID（`rss.dispatch.trace_id`）も載るので、Tempo で `{ span.rss.dispatch.trace_id = "<ID>" }` と探すと、1回の振り分けの確認をまとめて見られます。`<ID>` は 32 桁です。Tempo の検索結果ではトレースの ID の先頭の 0 が省かれるので、32 桁に足りなければ、先頭を 0 で埋めます。送信のトレースは、なんでもお知らせくんのトレースとつながります。

ログには、フィードの取得の失敗だけを出します（ほかの失敗は、実行のエラーとしてログに残ります）。トークンや通知の API キーなどの秘密の値は出しません。

## 動いたかを確かめる

1. Cron と Queue の実行：ダッシュボードの Worker の画面で、毎時5分（振り分け）と毎時20分（送信）に実行されているか、Queue からの実行がエラーになっていないかを見る
2. 最初の確認：`npm run sub -- list --env <環境>` で、最後の確認の日時が入り、直近のエラーがないことを見る。今ある記事は `add` が `seen_entries` に記録しているので、最初の確認では、`add` の後に出た記事だけが `pending_entries` に入ります
3. 通知のリクエスト（dry run）：新着を作るため、D1 の Console で、`seen_entries` から今もフィードに載っている記事の行を1つ消す。購読を始める前に公開された記事は通知されないので、`initialized_at` も記事の公開日より前にする。元の値は、後で戻すので控えておく

   ```sql
   SELECT initialized_at FROM subscriptions WHERE id = <ID>;
   SELECT entry_id FROM seen_entries WHERE subscription_id = <ID>;
   DELETE FROM seen_entries WHERE subscription_id = <ID> AND entry_id = '<記事の ID>';
   UPDATE subscriptions SET initialized_at = '2000-01-01T00:00:00.000Z' WHERE id = <ID>;
   ```

   次の毎時5分の後に、`seen_entries` に同じ行が戻り、`pending_entries` にその記事が入ります。毎時20分の後に `pending_entries` が空になっていれば、dry run の送信に成功しています。送信に失敗したときは、`pending_entries` に残り、Cron の実行がエラーになります

   確かめたら、`initialized_at` を控えた値に戻します。戻さないと、サイトが過去の話を後からフィードに載せたときに、新着として通知されます

   ```sql
   UPDATE subscriptions SET initialized_at = '<控えた値>' WHERE id = <ID>;
   ```
