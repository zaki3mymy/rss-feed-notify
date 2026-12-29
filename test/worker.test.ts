import { afterEach, beforeEach, expect, test } from "vitest";
import type { CheckMessage } from "../src/dispatch.ts";
import type { Span } from "../src/tracing.ts";
import worker from "../src/worker.ts";
import config from "../worker.json" with { type: "json" };
import { createMockFeeds } from "./support/mock-feeds.ts";
import { createMockNotify, type MockNotify } from "./support/mock-notify.ts";
import { type Server, serve } from "./support/serve.ts";
import { createSqliteDatabase } from "./support/sqlite-database.ts";

// Worker の入口が、実行のスパンに件数などの属性を載せ、なんでもお知らせくんに traceparent を渡すことを確かめる。
// Miniflare ではトレースが動かないので、入口を Node で直接動かし、偽のスパンを ctx に渡す

type FakeSpan = Span & {
	attributes: Record<string, unknown>;
	exceptions: unknown[];
	status: unknown;
};

const TRACE_ID = "081b7a99be0930318af0391fb89001b3";
const SPAN_ID = "9d3db859184a4f2c";

let notify: MockNotify;
let notifyServer: Server;
let feedsServer: Server;

beforeEach(async () => {
	notify = createMockNotify();
	notifyServer = await serve(notify.handle);
	feedsServer = await serve(createMockFeeds().handle);
});

afterEach(async () => {
	await notifyServer.close();
	await feedsServer.close();
});

function fakeSpan(): FakeSpan {
	const span: FakeSpan = {
		attributes: {},
		exceptions: [],
		status: undefined,
		setAttributes: (attributes) => Object.assign(span.attributes, attributes),
		recordException: (exception) => {
			span.exceptions.push(exception);
		},
		setStatus: (status) => {
			span.status = status;
		},
		// Cron の起動では traceFlags が 0 になる（workerd のソースの既定値。Cloudflare のドキュメントは、traceFlags がサンプリングを表さないとしている）
		spanContext: () => ({ traceId: TRACE_ID, spanId: SPAN_ID, traceFlags: 0 }),
	};
	return span;
}

function setup() {
	const { db, database } = createSqliteDatabase();
	const queued: CheckMessage[] = [];
	const env = {
		DB: database,
		CHECK_QUEUE: {
			sendBatch: async (messages: { body: CheckMessage }[]) => {
				queued.push(...messages.map((m) => m.body));
			},
		},
		NOTIFY_ENDPOINT: `${notifyServer.url}/notify`,
		NOTIFY_API_KEY: "key",
		NOTIFY_DRY_RUN: "true",
	};
	const span = fakeSpan();
	const ctx = { tracing: { getActiveSpan: () => span } };
	return { db, env, span, ctx, queued };
}

function subscribe(
	db: ReturnType<typeof setup>["db"],
	path: string,
	seen: string[] = [],
): number {
	const { id } = db
		.prepare(
			"INSERT INTO subscriptions (feed_url, initialized_at) VALUES (?, '2026-01-01T00:00:00.000Z') RETURNING id",
		)
		.get(`${feedsServer.url}${path}`) as { id: number };
	for (const entryId of seen) {
		db.prepare(
			"INSERT INTO seen_entries (subscription_id, entry_id) VALUES (?, ?)",
		).run(id, entryId);
	}
	return id;
}

test("振り分けでは、積んだ購読の数を属性に載せ、振り分けのトレース ID を Queue のメッセージに入れる", async () => {
	const { db, env, span, ctx, queued } = setup();
	subscribe(db, "/feeds/gigaviewer.xml");
	subscribe(db, "/feeds/nicomanga.xml");

	await worker.scheduled(
		{
			cron: config.crons.dispatch,
			scheduledTime: Date.parse("2026-12-27T00:05:00Z"),
		},
		env,
		ctx,
	);

	expect(span.attributes).toEqual({ "rss.subscriptions": 2 });
	expect(queued.map((m) => m.dispatchTraceId)).toEqual([TRACE_ID, TRACE_ID]);
});

test("確認では、購読の ID・振り分けのトレース ID・結果・新着の数を属性に載せる", async () => {
	const { db, env, span, ctx } = setup();
	const id = subscribe(db, "/feeds/gigaviewer.xml", [
		"giga_sample:episode:1001",
	]);

	await worker.queue(
		{
			messages: [
				{
					body: {
						subscriptionId: id,
						scheduledTime: "2026-12-27T00:05:00.000Z",
						dispatchTraceId: TRACE_ID,
					},
				},
			],
		},
		env,
		ctx,
	);

	expect(span.attributes).toEqual({
		"rss.subscription.id": id,
		"rss.dispatch.trace_id": TRACE_ID,
		"rss.check.status": "checked",
		"rss.entries.recorded": undefined,
		"rss.entries.new": 1,
	});
	expect(span.status).toBeUndefined();
});

test("確認でフィードの取得に失敗したら、スパンに例外と error の状態を記録する", async () => {
	const { db, env, span, ctx } = setup();
	const id = subscribe(db, "/status/503");

	await worker.queue(
		{
			messages: [
				{
					body: {
						subscriptionId: id,
						scheduledTime: "2026-12-27T00:05:00.000Z",
					},
				},
			],
		},
		env,
		ctx,
	);

	expect(span.attributes["rss.check.status"]).toBe("failed");
	expect(span.exceptions).toHaveLength(1);
	expect(span.status).toMatchObject({ code: "error" });
});

test("送信では、送信のスパンから作った traceparent をなんでもお知らせくんに渡し、件数を属性に載せる", async () => {
	const { db, env, span, ctx } = setup();
	const id = subscribe(db, "/feeds/gigaviewer.xml");
	db.prepare(
		"INSERT INTO pending_entries (subscription_id, entry_id, feed_title, title, url) VALUES (?, 'e1', '作品', '第1話', 'https://example.com/1')",
	).run(id);

	await worker.scheduled(
		{
			cron: config.crons.send,
			scheduledTime: Date.parse("2026-12-27T00:20:00Z"),
		},
		env,
		ctx,
	);

	expect(notify.requests[0]?.traceparent).toBe(`00-${TRACE_ID}-${SPAN_ID}-01`);
	expect(span.attributes).toEqual({
		"rss.pending": 1,
		"rss.sent": 1,
		"rss.messages": 1,
	});
});

test("SELF があれば、確認を自分自身の fetch で動かし、結果を Queue の実行のスパンに載せる", async () => {
	const { db, env, span, ctx } = setup();
	const id = subscribe(db, "/feeds/gigaviewer.xml", [
		"giga_sample:episode:1001",
	]);
	let calls = 0;
	const self = {
		fetch: (url: string, init: RequestInit) => {
			calls++;
			return worker.fetch(new Request(url, init), env);
		},
	};

	await worker.queue(
		{
			messages: [
				{ body: { subscriptionId: id, scheduledTime: "2026-12-27T00:05:00Z" } },
			],
		},
		{ ...env, SELF: self },
		ctx,
	);

	expect(calls).toBe(1);
	expect(span.attributes).toMatchObject({
		"rss.subscription.id": id,
		"rss.check.status": "checked",
		"rss.entries.new": 1,
	});
});

test("SELF の呼び出しに失敗したら、Queue に送り直させるために投げる", async () => {
	const { env, ctx } = setup();
	const self = { fetch: async () => new Response(null, { status: 500 }) };

	await expect(
		worker.queue(
			{
				messages: [
					{
						body: { subscriptionId: 1, scheduledTime: "2026-12-27T00:05:00Z" },
					},
				],
			},
			{ ...env, SELF: self },
			ctx,
		),
	).rejects.toThrow("500");
});
