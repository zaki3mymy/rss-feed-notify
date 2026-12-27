# rss-feed-notify

購読しているフィードの新着を、なんでもお知らせくん経由で LINE に知らせる。

作業の前に、次の原則を前提にする。

- @docs/PRODUCT.md
- @docs/DESIGN.md
- @docs/SECURITY.md

## ブランチと PR

- develop から作業ブランチを切り、develop に PR を出す（スカッシュでマージ）
- PR のタイトルは Conventional Commits の形にする（`feat: ...`、`fix: ...`）。リリースの流れは nandemo-oshirase の docs/release.md と同じ

## 開発のコマンド

開発に使うツール（Node.js、pre-commit、gitleaks、actionlint）は `flake.nix` の devShell で入れる。direnv が使えれば、ディレクトリに入ると devShell に入る。使えなければ `nix develop` で入る。terraform は devShell に入れていないので、別に入れる。

| コマンド | 内容 |
|---|---|
| `npm ci` | 依存を入れる |
| `npm run lint` | Biome で lint とフォーマットを検査する |
| `npm run fmt` | Biome で直せるものを直す |
| `npm run typecheck` | TypeScript の型を検査する |
| `npm test` | テストを動かす（外部にはアクセスしない） |
| `npm run feed -- <URL>` | フィードを取得し、作品名と記事を表示する。購読する前に、読めるかを確かめる |
| `npm run mock-feeds` | テスト用のフィードを返すモックを localhost で動かす（既定のポートは 8787、`-- --port <番号>` で変える）。外部にアクセスせずに `npm run feed` を試せる |
| `pre-commit run --all-files` | コミット時と同じ検査を、すべてのファイルに行う |

コミットするときは、devShell の中で `git commit` する。devShell の外では、pre-commit のフックが使うツールが見つからずに失敗する。
