// Worker の入口。Cron（振り分けと送信）と Queue で起動したときだけ動く。
// HTTP のリクエストを受ける処理（fetch）は書かない。外から呼べる入口を持たないため（docs/SECURITY.md）

import worker from "../worker.json" with { type: "json" };
import { checkSubscription } from "./check.ts";
import { type NotifyEnv, notifyConfig } from "./config.ts";
import { type CheckMessage, type CheckQueue, dispatch } from "./dispatch.ts";
import { send } from "./send.ts";
import type { Database } from "./store.ts";

export type Env = NotifyEnv & {
	DB: Database;
	CHECK_QUEUE: CheckQueue;
};

type QueueBatch = {
	messages: { body: CheckMessage }[];
};

export default {
	async scheduled(
		controller: { scheduledTime: number; cron: string },
		env: Env,
	): Promise<void> {
		// 実行が遅れても、予定の時刻を基準に公開日を比べる（テストでも時刻を決められるように）
		const now = new Date(controller.scheduledTime);
		switch (controller.cron) {
			case worker.crons.dispatch:
				await dispatch(env.DB, env.CHECK_QUEUE, now);
				return;
			case worker.crons.send:
				// 設定が正しくなければ、送る前に止める
				await send(env.DB, notifyConfig(env));
				return;
			default:
				throw new Error(
					`知らない Cron の式で起動されました: ${controller.cron}`,
				);
		}
	},

	// Queue の受け取り側は、1回に1件ずつ受け取る（tf/ の設定）。何件来ても1件ずつ確認する
	async queue(batch: QueueBatch, env: Env): Promise<void> {
		for (const { body } of batch.messages) {
			await checkSubscription(
				env.DB,
				body.subscriptionId,
				new Date(body.scheduledTime),
			);
		}
	},
};
