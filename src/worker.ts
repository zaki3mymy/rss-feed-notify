// Worker の入口。Cron で起動したときだけ動く。
// HTTP のリクエストを受ける処理（fetch）は書かない。外から呼べる入口を持たないため（docs/SECURITY.md）

import { check } from "./check.ts";
import type { Database } from "./store.ts";

export type Env = {
	DB: Database;
	NOTIFY_ENDPOINT: string;
	NOTIFY_API_KEY: string;
	// "true" なら dry run で送る（dev 用）。Terraform のバインディングは文字列なので、真偽値ではなく文字列で受ける
	NOTIFY_DRY_RUN?: string;
};

export default {
	async scheduled(
		controller: { scheduledTime: number },
		env: Env,
	): Promise<void> {
		// 実行が遅れても、予定の時刻を基準に公開日を比べる（テストでも時刻を決められるように）
		await check(
			env.DB,
			{
				endpoint: env.NOTIFY_ENDPOINT,
				apiKey: env.NOTIFY_API_KEY,
				dryRun: env.NOTIFY_DRY_RUN === "true",
			},
			new Date(controller.scheduledTime),
		);
	},
};
