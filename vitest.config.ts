import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		// 既定ではリポジトリ全体を探し、direnv が置く .direnv/（nixpkgs のソース）のテストまで拾うため
		include: ["test/**/*.test.ts"],
	},
});
