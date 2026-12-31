import { expect, test } from "vitest";
import { type CheckMessage, dispatch } from "../src/dispatch.ts";
import type { Database } from "../src/store.ts";

// 一時停止していない購読の ID を返すだけの D1
function database(ids: number[]): Database {
	const statement = {
		bind: () => statement,
		all: async <T>() => ({ results: ids.map((id) => ({ id })) as T[] }),
	};
	return { prepare: () => statement, batch: async () => [] };
}

function queue() {
	const sent: CheckMessage[] = [];
	const batchSizes: number[] = [];
	return {
		sent,
		batchSizes,
		sendBatch: async (messages: { body: CheckMessage }[]) => {
			batchSizes.push(messages.length);
			sent.push(...messages.map((m) => m.body));
		},
	};
}

test("購読を1件ずつ積み、積んだ数を返す。振り分けのトレース ID があれば、メッセージに入れる", async () => {
	const q = queue();

	const count = await dispatch(
		database([1, 2]),
		q,
		new Date("2026-12-27T00:05:00Z"),
		"081b7a99be0930318af0391fb89001b3",
	);

	expect(count).toBe(2);
	expect(q.sent).toEqual([
		{
			subscriptionId: 1,
			scheduledTime: "2026-12-27T00:05:00.000Z",
			dispatchTraceId: "081b7a99be0930318af0391fb89001b3",
		},
		{
			subscriptionId: 2,
			scheduledTime: "2026-12-27T00:05:00.000Z",
			dispatchTraceId: "081b7a99be0930318af0391fb89001b3",
		},
	]);
});

test("振り分けのトレース ID がなければ（トレースが無効なとき）、メッセージに入れない", async () => {
	const q = queue();

	await dispatch(database([1]), q, new Date("2026-12-27T00:05:00Z"));

	// toEqual は、値が undefined の dispatchTraceId があっても通る
	expect(q.sent).toStrictEqual([
		{ subscriptionId: 1, scheduledTime: "2026-12-27T00:05:00.000Z" },
	]);
});

test.each([
	{ total: 0, sizes: [] },
	{ total: 200, sizes: [100, 100] },
	{ total: 201, sizes: [100, 100, 1] },
])(
	"$total 件の購読を、Queue が一度に受け取れる 100 件ずつに分けて、1回ずつ積む（空のまとまりは積まない）",
	async ({ total, sizes }) => {
		const q = queue();
		const ids = Array.from({ length: total }, (_, i) => i + 1);

		const count = await dispatch(
			database(ids),
			q,
			new Date("2026-12-27T00:05:00Z"),
		);

		expect(count).toBe(total);
		expect(q.batchSizes).toEqual(sizes);
		expect(q.sent.map((m) => m.subscriptionId)).toEqual(ids);
	},
);

test("Queue に積めなければ、失敗する（Cron の実行の失敗として残るように）", async () => {
	const q = {
		sendBatch: async () => {
			throw new Error("Queue に積めません");
		},
	};

	await expect(
		dispatch(database([1]), q, new Date("2026-12-27T00:05:00Z")),
	).rejects.toThrow("Queue に積めません");
});
