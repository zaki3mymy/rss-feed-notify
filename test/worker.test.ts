import { afterEach, beforeEach, expect, test, vi } from "vitest";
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
	vi.restoreAllMocks();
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
		FEED_FETCHER: { fetch },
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

const sendEvent = {
	cron: config.crons.send,
	scheduledTime: Date.parse("2026-12-27T00:20:00Z"),
};

function checkBatch(subscriptionId: number) {
	return {
		messages: [
			{ body: { subscriptionId, scheduledTime: "2026-12-27T00:05:00.000Z" } },
		],
	};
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
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	const { db, env, span, ctx } = setup();
	const id = subscribe(db, "/status/503");

	await worker.queue(checkBatch(id), env, ctx);

	expect(span.attributes["rss.check.status"]).toBe("failed");
	expect(span.exceptions).toHaveLength(1);
	expect(span.exceptions[0]).toEqual({
		name: "FeedError",
		message: expect.stringContaining("503"),
	});
	expect(span.status).toMatchObject({ code: "error" });
	expect(warn).toHaveBeenCalledExactlyOnceWith({
		message: "check failed",
		subscriptionId: id,
		error: expect.stringContaining("503"),
	});
});

test("送信では、送信のスパンから作った traceparent をなんでもお知らせくんに渡し、件数を属性に載せる", async () => {
	const { db, env, span, ctx } = setup();
	const id = subscribe(db, "/feeds/gigaviewer.xml");
	db.prepare(
		"INSERT INTO pending_entries (subscription_id, entry_id, feed_title, title, url) VALUES (?, 'e1', '作品', '第1話', 'https://example.com/1')",
	).run(id);

	await worker.scheduled(sendEvent, env, ctx);

	expect(notify.requests[0]?.traceparent).toBe(`00-${TRACE_ID}-${SPAN_ID}-01`);
	expect(span.attributes).toEqual({
		"rss.pending": 1,
		"rss.sent": 1,
		"rss.messages": 1,
	});
});

test("初めての確認では、結果と記録した記事の数を属性に載せる", async () => {
	const { db, env, span, ctx } = setup();
	const id = subscribe(db, "/feeds/gigaviewer.xml");
	db.exec("UPDATE subscriptions SET initialized_at = NULL");

	await worker.queue(checkBatch(id), env, ctx);

	expect(span.attributes).toMatchObject({
		"rss.check.status": "initialized",
		"rss.entries.recorded": 2,
		"rss.entries.new": undefined,
	});
});

test("初めての確認では、今ある記事と購読を始めた日時を記録し、未送信には入れない", async () => {
	const { db, env, ctx } = setup();
	const id = subscribe(db, "/feeds/gigaviewer.xml");
	db.exec("UPDATE subscriptions SET initialized_at = NULL");

	await worker.queue(checkBatch(id), env, ctx);

	expect(
		db.prepare("SELECT entry_id FROM seen_entries ORDER BY entry_id").all(),
	).toEqual([
		{ entry_id: "giga_sample:episode:1001" },
		{ entry_id: "giga_sample:episode:1002" },
	]);
	expect(
		db.prepare("SELECT initialized_at, last_error FROM subscriptions").all(),
	).toEqual([{ initialized_at: "2026-12-27T00:05:00.000Z", last_error: null }]);
	expect(db.prepare("SELECT * FROM pending_entries").all()).toEqual([]);
});

test("初めての確認でフィードを取得できなければ、エラーを記録し、購読を始めた日時は記録しない", async () => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	const { db, env, ctx } = setup();
	const id = subscribe(db, "/status/503");
	db.exec("UPDATE subscriptions SET initialized_at = NULL");

	await worker.queue(checkBatch(id), env, ctx);

	expect(
		db
			.prepare(
				"SELECT initialized_at, last_checked_at, last_error FROM subscriptions",
			)
			.all(),
	).toEqual([
		{
			initialized_at: null,
			last_checked_at: "2026-12-27T00:05:00.000Z",
			last_error: expect.stringContaining("503"),
		},
	]);
});

test("フィードは、取得用の Worker を通して取得する", async () => {
	const { db, env, ctx } = setup();
	const id = subscribe(db, "/feeds/gigaviewer.xml");
	const fetcher = vi.fn(fetch);

	await worker.queue(
		checkBatch(id),
		{ ...env, FEED_FETCHER: { fetch: fetcher } },
		ctx,
	);

	expect(fetcher).toHaveBeenCalledExactlyOnceWith(
		`${feedsServer.url}/feeds/gigaviewer.xml`,
		expect.anything(),
	);
});

test("送った新着は未送信から消し、次の送信でもう一度送らない", async () => {
	const { db, env, ctx } = setup();
	const id = subscribe(db, "/feeds/gigaviewer.xml");
	await worker.queue(checkBatch(id), env, ctx);

	await worker.scheduled(sendEvent, env, ctx);
	await worker.scheduled(sendEvent, env, ctx);

	expect(notify.requests).toHaveLength(1);
	expect(db.prepare("SELECT * FROM pending_entries").all()).toEqual([]);
});

test("D1 に書き込めなければ、確認も送信も失敗する（確認は Queue が送り直し、送信は失敗としてログに残るように）", async () => {
	const { db, env, ctx } = setup();
	const id = subscribe(db, "/feeds/gigaviewer.xml");
	await worker.queue(checkBatch(id), env, ctx);
	const broken = {
		...env,
		DB: {
			...env.DB,
			batch: async () => {
				throw new Error("D1 に書き込めません");
			},
		},
	};

	await expect(worker.queue(checkBatch(id), broken, ctx)).rejects.toThrow(
		"D1 に書き込めません",
	);
	await expect(worker.scheduled(sendEvent, broken, ctx)).rejects.toThrow(
		"D1 に書き込めません",
	);
});

test("積んだ後に購読が消されていたら、確認しなかったことを属性に載せる", async () => {
	const { env, span, ctx } = setup();

	await worker.queue(checkBatch(99), env, ctx);

	expect(span.attributes["rss.check.status"]).toBe("skipped");
	expect(span.status).toBeUndefined();
});

test("見つけた新着は、公開日の古いものから順に送る", async () => {
	const { db, env, ctx } = setup();
	const id = subscribe(db, "/feeds/gigaviewer.xml");

	await worker.queue(checkBatch(id), env, ctx);
	await worker.scheduled(sendEvent, env, ctx);

	// フィードでは第2話が先に並んでいる
	const message = notify.requests[0]?.body.messages[0] ?? "";
	expect(message.match(/第\d話/g)).toEqual(["第1話", "第2話"]);
});

test("公開日のない記事も新着として送り、いつのものか分からないので最後に並べる", async () => {
	const { db, env, ctx } = setup();
	const undated = subscribe(db, "/encoding");
	const dated = subscribe(db, "/feeds/gigaviewer.xml");

	await worker.queue(checkBatch(undated), env, ctx);
	await worker.queue(checkBatch(dated), env, ctx);
	await worker.scheduled(sendEvent, env, ctx);

	const message = notify.requests[0]?.body.messages[0] ?? "";
	expect(message.match(/【.*】/g)).toEqual([
		"【となりのサンプル（作品A）】",
		"【となりのサンプル（作品A）】",
		"【feed】",
	]);
});

test("未送信がなければ、送らず、件数を 0 として属性に載せる", async () => {
	const { env, span, ctx } = setup();

	await worker.scheduled(sendEvent, env, ctx);

	expect(notify.requests).toEqual([]);
	expect(span.attributes).toEqual({
		"rss.pending": 0,
		"rss.sent": 0,
		"rss.messages": 0,
	});
});

test.each([
	["ctx に tracing がない", {}],
	["ctx がない", undefined],
])("%s ときも、振り分け・確認・送信を行う", async (_, ctx) => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	const { db, env, queued } = setup();
	const broken = subscribe(db, "/status/503");
	const id = subscribe(db, "/feeds/gigaviewer.xml");

	await worker.scheduled(
		{
			cron: config.crons.dispatch,
			scheduledTime: Date.parse("2026-12-27T00:05:00Z"),
		},
		env,
		ctx,
	);
	await worker.queue({ messages: queued.map((body) => ({ body })) }, env, ctx);
	await worker.scheduled(sendEvent, env, ctx);

	expect(queued.map((m) => m.subscriptionId)).toEqual([broken, id]);
	expect(notify.requests).toHaveLength(1);
	expect(notify.requests[0]?.traceparent).toBeNull();
});
