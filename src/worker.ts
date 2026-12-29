// Worker の入口。Cron（振り分けと送信）と Queue で起動したときだけ動く。
// fetch は、確認を決めた場所で動かすために、自分自身から呼ぶだけに使う（placement は Queue と Cron の起動に効かないため）。
// ルートも workers.dev の URL も作らないので、外からは呼べない（docs/SECURITY.md）。
// 件数などは、トレースの実行のスパンの属性に載せる。ログは失敗だけにする（同じ情報を2か所に出さないため）

import worker from "../worker.json" with { type: "json" };
import { type CheckOutcome, checkSubscription } from "./check.ts";
import { type NotifyEnv, notifyConfig } from "./config.ts";
import { type CheckMessage, type CheckQueue, dispatch } from "./dispatch.ts";
import { send } from "./send.ts";
import type { Database } from "./store.ts";
import {
	activeSpan,
	type Span,
	type TracingContext,
	traceparent,
} from "./tracing.ts";

export type Env = NotifyEnv & {
	DB: Database;
	CHECK_QUEUE: CheckQueue;
	// この Worker 自身。あるときだけ、確認を placement で決めた場所で動かす（tf/ の placement_region）
	SELF?: { fetch(url: string, init: RequestInit): Promise<Response> };
};

type QueueBatch = {
	messages: { body: CheckMessage }[];
};

export default {
	async scheduled(
		controller: { scheduledTime: number; cron: string },
		env: Env,
		ctx?: TracingContext,
	): Promise<void> {
		const span = activeSpan(ctx);
		// 実行が遅れても、予定の時刻を基準に公開日を比べる（テストでも時刻を決められるように）
		const now = new Date(controller.scheduledTime);
		switch (controller.cron) {
			case worker.crons.dispatch: {
				const count = await dispatch(
					env.DB,
					env.CHECK_QUEUE,
					now,
					span?.spanContext().traceId,
				);
				span?.setAttributes({ "rss.subscriptions": count });
				return;
			}
			case worker.crons.send: {
				// 設定が正しくなければ、送る前に止める
				const result = await send(env.DB, notifyConfig(env), {
					traceparent: traceparent(span),
				});
				span?.setAttributes({
					"rss.pending": result.pending,
					"rss.sent": result.sent,
					"rss.messages": result.messages,
				});
				return;
			}
			default:
				throw new Error(
					`知らない Cron の式で起動されました: ${controller.cron}`,
				);
		}
	},

	// Queue の受け取り側は、1回に1件ずつ受け取る（tf/ の設定）。何件来ても1件ずつ確認する
	async queue(
		batch: QueueBatch,
		env: Env,
		ctx?: TracingContext,
	): Promise<void> {
		const span = activeSpan(ctx);
		for (const { body } of batch.messages) {
			const outcome =
				env.SELF === undefined
					? await check(env, body)
					: await checkInPlacement(env.SELF, body);
			record(span, body, outcome);
		}
	},

	async fetch(request: Request, env: Env): Promise<Response> {
		return Response.json(
			await check(env, (await request.json()) as CheckMessage),
		);
	},
};

function check(env: Env, message: CheckMessage): Promise<CheckOutcome> {
	return checkSubscription(
		env.DB,
		message.subscriptionId,
		new Date(message.scheduledTime),
	);
}

async function checkInPlacement(
	self: NonNullable<Env["SELF"]>,
	message: CheckMessage,
): Promise<CheckOutcome> {
	const response = await self.fetch("https://self.invalid/check", {
		method: "POST",
		body: JSON.stringify(message),
	});
	// 投げて、Queue に送り直させる（SELF を使わないときに、D1 への書き込みに失敗したのと同じ）
	if (!response.ok) {
		throw new Error(
			`確認の呼び出しに失敗しました（ステータスコード ${response.status}）`,
		);
	}
	return (await response.json()) as CheckOutcome;
}

function record(
	span: Span | undefined,
	message: CheckMessage,
	outcome: CheckOutcome,
): void {
	span?.setAttributes({
		"rss.subscription.id": message.subscriptionId,
		"rss.dispatch.trace_id": message.dispatchTraceId,
		"rss.check.status": outcome.status,
		"rss.entries.recorded":
			outcome.status === "initialized" ? outcome.recorded : undefined,
		"rss.entries.new":
			outcome.status === "checked" ? outcome.newEntries : undefined,
	});
	if (outcome.status === "failed") {
		// 取得の失敗は投げない（Queue が送り直して同じ失敗をくり返すため）ので、スパンの状態とログで残す
		span?.recordException({ name: "FeedError", message: outcome.error });
		span?.setStatus({ code: "error", message: outcome.error });
		console.warn({
			message: "check failed",
			subscriptionId: message.subscriptionId,
			error: outcome.error,
		});
	}
}
