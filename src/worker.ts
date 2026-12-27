// Worker の入口。Cron で起動したときだけ動く。
// HTTP のリクエストを受ける処理（fetch）は書かない。外から呼べる入口を持たないため（docs/SECURITY.md）

import { check } from "./check.ts";
import { type NotifyEnv, notifyConfig } from "./config.ts";
import type { Database } from "./store.ts";

export type Env = NotifyEnv & {
	DB: Database;
};

export default {
	async scheduled(
		controller: { scheduledTime: number },
		env: Env,
	): Promise<void> {
		// 設定が正しくなければ、購読を確認する前に止める
		const config = notifyConfig(env);
		// 実行が遅れても、予定の時刻を基準に公開日を比べる（テストでも時刻を決められるように）
		await check(env.DB, config, new Date(controller.scheduledTime));
	},
};
