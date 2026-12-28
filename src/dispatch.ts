import { activeSubscriptionIds, type Database } from "./store.ts";

export type CheckMessage = {
	subscriptionId: number;
	// 振り分けの予定の時刻。受け取りが遅れても、この時刻を基準に公開日を比べる
	scheduledTime: string;
	// 振り分けのトレースの ID。受け取った側のスパンの属性に載せ、1回の振り分けの確認をまとめて探せるようにする。
	// Workers は Queue を通したトレースを1つにまとめず、スパンのリンクを作る API もドキュメントにないため（docs/DESIGN.md）
	dispatchTraceId?: string;
};

export type CheckQueue = {
	sendBatch(messages: { body: CheckMessage }[]): Promise<void>;
};

// Queue の sendBatch に一度に渡せるメッセージの数
const MAX_MESSAGES_PER_BATCH = 100;

// 一時停止していない購読を、1件ずつ Queue に積み、積んだ数を返す（docs/DESIGN.md の「1回の確認の流れ」）
export async function dispatch(
	db: Database,
	queue: CheckQueue,
	now: Date,
	dispatchTraceId?: string,
): Promise<number> {
	const ids = await activeSubscriptionIds(db);
	for (let i = 0; i < ids.length; i += MAX_MESSAGES_PER_BATCH) {
		await queue.sendBatch(
			ids.slice(i, i + MAX_MESSAGES_PER_BATCH).map((subscriptionId) => ({
				body: {
					subscriptionId,
					scheduledTime: now.toISOString(),
					...(dispatchTraceId === undefined ? {} : { dispatchTraceId }),
				},
			})),
		);
	}
	return ids.length;
}
