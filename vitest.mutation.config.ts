import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.ts";

// ミューテーションテスト（npm run mutation-test）で動かすテストの設定。
// E2E は、変異を入れたコードではなく dist/ のビルド成果物を動かす。変異ごとにビルドと Miniflare の起動もするので、
// 検出できないうえに時間がかかる。
// E2E だけで確かめているファイル（feed-fetcher.ts）と、子プロセスで動かすテストだけで確かめているファイル（mock-feeds.ts。
// 変異は子プロセスに伝わらない）は、mutator.config.json の exclude でも外す
export default mergeConfig(
	base,
	defineConfig({ test: { exclude: ["test/worker.e2e.test.ts"] } }),
);
