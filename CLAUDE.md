# rss-feed-notify

購読しているフィードの新着を、なんでもお知らせくん経由で Slack に知らせる。

作業の前に、次の原則を前提にする。

- @docs/PRODUCT.md
- @docs/DESIGN.md
- @docs/SECURITY.md

## ブランチと PR

- develop から作業ブランチを切り、develop に PR を出す（スカッシュでマージ）
- develop にマージすると、CD が dev にデプロイする。main にマージする（リリース）と、CD が prod にデプロイし、タグとリリースを作る（[docs/deploy.md](docs/deploy.md)）。PR には、向き先の環境の plan がコメントされる
- PR のタイトルは Conventional Commits の形にする（`feat: ...`、`fix: ...`）。リリースの流れは nandemo-oshirase の docs/release.md と同じ

## 開発のコマンド

開発に使うツール（Node.js、pre-commit、gitleaks、actionlint、conftest）は `flake.nix` の devShell で入れる。direnv が使えれば、ディレクトリに入ると devShell に入る。使えなければ `nix develop` で入る。terraform は devShell に入れていないので、別に入れる。

| コマンド | 内容 |
|---|---|
| `npm ci` | 依存を入れる |
| `npm run lint` | Biome で lint とフォーマットを検査する |
| `npm run fmt` | Biome で直せるものを直す |
| `npm run typecheck` | TypeScript の型を検査する |
| `npm test` | テストを動かす。Worker のビルド成果物を Miniflare で動かす E2E も含む（外部にはアクセスしない） |
| `npm run mutation-test` | ミューテーションテストをする（[mutator](https://github.com/mizchi/mutator)。コードをわざと壊し、テストが失敗するかを確かめる。1分半ほど。結果は `.mutator/report/mutation.json`。2回目からは、変更に関係する分だけを動かす）。毎週月曜に `mutation-test.yml` も動かし、検出できなかった変更を issue にまとめる（[docs/DESIGN.md](docs/DESIGN.md) の「テスト」） |
| `npm run build` | 2つの Worker を `dist/worker.js` と `dist/feed-fetcher.js` にビルドする |
| `npm run feed -- <URL>` | フィードを取得し、作品名と記事を表示する。購読する前に、読めるかを確かめる |
| `npm run sub -- <add\|list\|remove\|pause\|resume\|check> --env <dev\|prod>` | 購読を管理する（[docs/deploy.md](docs/deploy.md) の「購読を管理する」）。AWS の認証（`AWS_PROFILE` など）が要る |
| `npm run migrate -- --env <dev\|prod>` | `migrations/` の SQL のうち、まだ適用していないものを D1 に適用する。CD が apply の後に動かす |
| `npm run mock-feeds` | テスト用のフィードを返すモックを localhost で動かす（ポートは `-- --port <番号>` で変える）。外部にアクセスせずに `npm run feed` を試せる |
| `terraform -chdir=tf/envs/<dev\|prod> init -backend=false` | dev と prod の両方で、`.tf` をコミットする前や、`pre-commit run --all-files` の前に1回だけ動かす。pre-commit の `terraform validate` が使うプロバイダーとモジュールを取得する。AWS の認証は要らない |
| `pre-commit run --all-files` | コミット時と同じ検査を、すべてのファイルに行う |

デプロイのしかたは [docs/deploy.md](docs/deploy.md) に書く。

コミットするときは、devShell の中で `git commit` する。devShell の外では、pre-commit のフックが使うツールが見つからずに失敗する。
