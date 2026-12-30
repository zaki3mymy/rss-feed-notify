import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import { Miniflare, type Response as MiniflareResponse } from "miniflare";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createMockFeeds, type MockFeeds } from "./support/mock-feeds.ts";
import { createMockNotify, type MockNotify } from "./support/mock-notify.ts";

// Queue は非同期に届き、マシンの負荷が高いと1件に数秒かかることがある。振り分けを2回待つテストもあるので、
// 既定の 5 秒では足りず、タイムアウトしたテストの残りのメッセージが次のテストの間に処理されて、そのテストまで失敗する
vi.setConfig({ testTimeout: 30_000 });

// デプロイするビルド成果物（dist/ の2つの Worker）を Miniflare で動かし、Cron の起動から Queue を経て通知までを確かめる。
// D1 はローカルの SQLite で、Worker から外へのリクエストはすべてモックが受ける（本物のフィード・通知 API・D1 にはアクセスしない）

type Env = {
	feeds: MockFeeds;
	notify: MockNotify;
	db: D1;
	// 振り分けの Cron を動かし、積んだ購読の確認がすべて終わるまで待つ。購読が多いときは timeoutMs を延ばす
	dispatch: (scheduledTime: string, timeoutMs?: number) => Promise<void>;
	send: (scheduledTime: string) => Promise<void>;
	// Queue を通さずに、受け取り側へ直接メッセージを渡す
	receive: (body: unknown) => Promise<void>;
	// Cron の式を指定して動かす（知らない式のときの動きを確かめるため）
	scheduled: (cron: string, scheduledTime: string) => Promise<void>;
};

type D1 = Awaited<ReturnType<Miniflare["getD1Database"]>>;

type Instance = Omit<Env, "feeds" | "notify"> & {
	mf: Miniflare;
	// outboundService から参照する。テストごとに新しいモックに差し替える
	mocks: { feeds: MockFeeds; notify: MockNotify };
};

type SubscriptionRow = {
	id: number;
	title: string | null;
	initialized_at: string | null;
	last_checked_at: string | null;
	last_error: string | null;
};

const FEEDS = "https://feeds.test";
const NOTIFY_ENDPOINT = "https://notify.test/notify";
const API_KEY = "test-api-key";
const QUEUE = "check";
// 本番の Worker（tf/）と同じ互換日付と Cron の式で動かす
const WORKER: {
	compatibilityDate: string;
	crons: { dispatch: string; send: string };
} = JSON.parse(readFileSync("worker.json", "utf8"));

// Miniflare の起動には数秒かかり、テストごとに起動するとコミットのたびの検査が遅くなるので、
// dry run の設定ごとに1つだけ起動し、テストの前に D1 とモックを空にして使い回す。
// 起動は beforeAll で行う。最初のテストの中で起動すると、起動の時間がテストのタイムアウト（5 秒）に数えられ、
// ほかのテストと並んで負荷が高いときに失敗するため
const instances = new Map<boolean, Instance>();

async function start({ dryRun = false } = {}): Promise<Env> {
	const instance = instances.get(dryRun);
	if (instance === undefined) {
		throw new Error("beforeAll で Miniflare を起動していません");
	}
	instance.mocks.feeds = createMockFeeds();
	instance.mocks.notify = createMockNotify();
	await instance.db.prepare("DELETE FROM pending_entries").run();
	await instance.db.prepare("DELETE FROM seen_entries").run();
	await instance.db.prepare("DELETE FROM subscriptions").run();
	return {
		...instance,
		feeds: instance.mocks.feeds,
		notify: instance.mocks.notify,
	};
}

async function launch(dryRun: boolean): Promise<Instance> {
	const mocks = { feeds: createMockFeeds(), notify: createMockNotify() };
	// Worker ごとに、アクセスしてよい相手だけにつなぐ。フィードを取得用の Worker を通さずに取得したら、失敗して気づけるように
	const outbound = (allowedHost: "feeds.test" | "notify.test") => ({
		type: "fetcher" as const,
		// Miniflare の Request・Response の型は、Node の型と定義が少し違う（実体はどちらも undici）。
		// モックは Node の型で書いているので、ここで型だけを合わせる
		handler: async (request: unknown) => {
			const req = request as Request;
			const { host } = new URL(req.url);
			if (host !== allowedHost) {
				throw new Error(`この Worker からはアクセスしないはずです: ${host}`);
			}
			const mock = host === "notify.test" ? mocks.notify : mocks.feeds;
			return (await mock.handle(req)) as unknown as MiniflareResponse;
		},
	});
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "rss-feed-notify",
					compatibilityDate: WORKER.compatibilityDate,
					manifest: {
						mainModule: "worker.js",
						modules: {
							"worker.js": {
								type: "esm",
								contents: readFileSync("dist/worker.js", "utf8"),
							},
						},
					},
					env: {
						DB: { type: "d1", id: "db" },
						CHECK_QUEUE: { type: "queue", name: QUEUE },
						FEED_FETCHER: { type: "worker", worker: "feed-fetcher" },
						NOTIFY_ENDPOINT: { type: "text", value: NOTIFY_ENDPOINT },
						NOTIFY_API_KEY: { type: "text", value: API_KEY },
						NOTIFY_DRY_RUN: { type: "text", value: String(dryRun) },
					},
					// 本番（tf/）と同じく、1回に1件ずつ受け取る
					triggers: [
						{ type: "queue", name: QUEUE, maxBatchSize: 1, maxBatchTimeout: 0 },
					],
				},
				dev: { outboundService: outbound("notify.test") },
			},
			{
				config: {
					name: "feed-fetcher",
					compatibilityDate: WORKER.compatibilityDate,
					manifest: {
						mainModule: "feed-fetcher.js",
						modules: {
							"feed-fetcher.js": {
								type: "esm",
								contents: readFileSync("dist/feed-fetcher.js", "utf8"),
							},
						},
					},
				},
				dev: { outboundService: outbound("feeds.test") },
			},
		],
	});
	const db = await mf.getD1Database("DB");
	await migrate(db);
	const worker = await mf.getWorker();

	// Miniflare の scheduled() と queue() は、Worker が失敗しても投げずに outcome で返す。
	// 失敗に気づけるよう、ok 以外なら投げる
	const scheduled = async (cron: string, scheduledTime: string) => {
		const { outcome } = await worker.scheduled({
			scheduledTime: new Date(scheduledTime),
			cron,
		});
		if (outcome !== "ok") {
			throw new Error(`Worker の実行が失敗しました: ${outcome}`);
		}
	};
	return {
		mf,
		db,
		mocks,
		scheduled,
		dispatch: async (scheduledTime, timeoutMs) => {
			await scheduled(WORKER.crons.dispatch, scheduledTime);
			await waitUntilChecked(db, scheduledTime, timeoutMs);
		},
		send: (scheduledTime) => scheduled(WORKER.crons.send, scheduledTime),
		receive: async (body) => {
			const result = await worker.queue(QUEUE, [
				{ id: crypto.randomUUID(), timestamp: new Date(), attempts: 1, body },
			]);
			if (result.outcome !== "ok") {
				throw new Error(`Queue の受け取りが失敗しました: ${result.outcome}`);
			}
		},
	};
}

// Queue は非同期に届くので、一時停止していない購読がすべて、この振り分けの時刻で確認されるまで待つ。
// 待つ上限はテストのタイムアウト（30 秒）より短くする。Queue の受け取りが壊れたときに、
// ただのタイムアウトではなく、ここで止まったことが分かるようにするため
async function waitUntilChecked(
	db: D1,
	scheduledTime: string,
	timeoutMs = 10_000,
): Promise<void> {
	const checkedAt = new Date(scheduledTime).toISOString();
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const row = await db
			.prepare(
				"SELECT count(*) AS n FROM subscriptions WHERE paused = 0 AND (last_checked_at IS NULL OR last_checked_at <> ?)",
			)
			.bind(checkedAt)
			.first<{ n: number }>();
		if (row?.n === 0) {
			return;
		}
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error("Queue に積んだ購読の確認が終わりません");
}

// 本番と同じ migrations/ の SQL を、ファイル名の順に適用する
async function migrate(db: D1): Promise<void> {
	const files = readdirSync("migrations")
		.filter((f) => f.endsWith(".sql"))
		.sort();
	for (const file of files) {
		const sql = readFileSync(`migrations/${file}`, "utf8").replace(
			/--.*$/gm,
			"",
		);
		for (const statement of sql
			.split(";")
			.map((s) => s.trim())
			.filter(Boolean)) {
			await db.prepare(statement).run();
		}
	}
}

async function subscribe(
	db: D1,
	path: string,
	{
		initialized = true,
		initializedAt = "2026-01-01T00:00:00.000Z",
		notified = [] as string[],
		paused = false,
	} = {},
): Promise<number> {
	const row = await db
		.prepare(
			"INSERT INTO subscriptions (feed_url, paused, initialized_at) VALUES (?, ?, ?) RETURNING id",
		)
		.bind(`${FEEDS}${path}`, paused ? 1 : 0, initialized ? initializedAt : null)
		.first<{ id: number }>();
	const id = row?.id ?? 0;
	for (const entryId of notified) {
		await db
			.prepare(
				"INSERT INTO seen_entries (subscription_id, entry_id) VALUES (?, ?)",
			)
			.bind(id, entryId)
			.run();
	}
	return id;
}

async function seenIds(db: D1, subscriptionId: number): Promise<string[]> {
	const { results } = await db
		.prepare(
			"SELECT entry_id FROM seen_entries WHERE subscription_id = ? ORDER BY entry_id",
		)
		.bind(subscriptionId)
		.all<{ entry_id: string }>();
	return results.map((r) => r.entry_id);
}

async function pendingIds(db: D1): Promise<string[]> {
	const { results } = await db
		.prepare("SELECT entry_id FROM pending_entries ORDER BY entry_id")
		.all<{ entry_id: string }>();
	return results.map((r) => r.entry_id);
}

async function subscription(
	db: D1,
	id: number,
): Promise<SubscriptionRow | null> {
	return db
		.prepare(
			"SELECT id, title, initialized_at, last_checked_at, last_error FROM subscriptions WHERE id = ?",
		)
		.bind(id)
		.first<SubscriptionRow>();
}

beforeAll(async () => {
	await promisify(execFile)("npm", ["run", "--silent", "build"]);
	await Promise.all(
		[false, true].map(async (dryRun) => {
			instances.set(dryRun, await launch(dryRun));
		}),
	);
}, 60_000);

afterAll(async () => {
	await Promise.all([...instances.values()].map((i) => i.mf.dispose()));
});

test("購読を追加して初めての確認では、通知せず、公開済みの記事を見つけた記事として記録し、作品名を保存する", async () => {
	const env = await start();
	const id = await subscribe(env.db, "/feeds/gigaviewer.xml", {
		initialized: false,
	});

	await env.dispatch("2026-12-27T00:05:00Z");
	await env.send("2026-12-27T00:20:00Z");

	expect(env.notify.requests).toEqual([]);
	expect(await pendingIds(env.db)).toEqual([]);
	expect(await seenIds(env.db, id)).toEqual([
		"giga_sample:episode:1001",
		"giga_sample:episode:1002",
	]);
	expect(await subscription(env.db, id)).toMatchObject({
		title: "となりのサンプル（作品A）",
		initialized_at: "2026-12-27T00:05:00.000Z",
		last_checked_at: "2026-12-27T00:05:00.000Z",
		last_error: null,
	});
});

test("振り分けでは通知せず、新着を未送信として記録する", async () => {
	const env = await start();
	const id = await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001"],
	});

	await env.dispatch("2026-12-27T00:05:00Z");

	expect(env.notify.requests).toEqual([]);
	expect(await pendingIds(env.db)).toEqual(["giga_sample:episode:1002"]);
	expect(await seenIds(env.db, id)).toEqual([
		"giga_sample:episode:1001",
		"giga_sample:episode:1002",
	]);
});

test("購読を始める前に公開された記事が後からフィードに載っても、通知せず、見つけた記事として記録する", async () => {
	const env = await start();
	const id = await subscribe(env.db, "/feeds/gigaviewer.xml", {
		initializedAt: "2026-10-01T00:00:00.000Z",
	});

	await env.dispatch("2026-12-27T00:05:00Z");

	expect(await pendingIds(env.db)).toEqual(["giga_sample:episode:1002"]);
	expect(await seenIds(env.db, id)).toEqual([
		"giga_sample:episode:1001",
		"giga_sample:episode:1002",
	]);
});

test("送信では、全購読の未送信を、API キーを付けた1回のリクエストで通知し、未送信から消す", async () => {
	const env = await start();
	await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001"],
	});
	await subscribe(env.db, "/feeds/nicomanga.xml", {
		notified: ["7363b3c0d777da335df4c1ed654bf294"],
	});

	await env.dispatch("2026-12-27T00:05:00Z");
	await env.send("2026-12-27T00:20:00Z");

	expect(env.notify.requests).toHaveLength(1);
	expect(env.notify.requests[0]?.apiKey).toBe(API_KEY);
	expect(env.notify.requests[0]?.body).toEqual({
		messages: [
			[
				"新着 2 件",
				"",
				"【となりのサンプル（作品A）】",
				"[第2話] 作品A",
				"https://giga.example.com/episode/1002",
				"",
				"【作品B - サンプル静画（マンガ）】",
				"作品B 第35話",
				"https://nico.example.com/watch/mg235",
			].join("\n"),
		],
	});
	expect(await pendingIds(env.db)).toEqual([]);
});

test("新着がなければ、送信しない", async () => {
	const env = await start();
	await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001", "giga_sample:episode:1002"],
	});

	await env.dispatch("2026-12-27T00:05:00Z");
	await env.send("2026-12-27T00:20:00Z");

	expect(env.notify.requests).toEqual([]);
});

test("送信に失敗したら、未送信に残し、次の送信で送り直す", async () => {
	const env = await start();
	await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001"],
	});
	await env.dispatch("2026-12-27T00:05:00Z");

	env.notify.respondWith(500);
	await expect(env.send("2026-12-27T00:20:00Z")).rejects.toThrow();
	expect(await pendingIds(env.db)).toEqual(["giga_sample:episode:1002"]);

	env.notify.respondWith(200);
	await env.send("2026-12-27T01:20:00Z");

	expect(env.notify.requests).toHaveLength(2);
	expect(env.notify.requests[1]?.body.messages[0]).toContain("[第2話] 作品A");
	expect(await pendingIds(env.db)).toEqual([]);
});

test("送信の前に次の振り分けが動いても、同じ記事を二重に送らない", async () => {
	const env = await start();
	await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001"],
	});

	await env.dispatch("2026-12-27T00:05:00Z");
	await env.dispatch("2026-12-27T01:05:00Z");
	await env.send("2026-12-27T01:20:00Z");

	expect(env.notify.requests).toHaveLength(1);
	expect(env.notify.requests[0]?.body.messages[0]).toContain("新着 1 件");
});

test("1つのフィードの取得に失敗しても、ほかの購読の新着は通知し、失敗した購読には直近のエラーを記録する", async () => {
	const env = await start();
	const broken = await subscribe(env.db, "/status/503");
	await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001"],
	});

	await env.dispatch("2026-12-27T00:05:00Z");
	await env.send("2026-12-27T00:20:00Z");

	expect(env.notify.requests).toHaveLength(1);
	expect(env.notify.requests[0]?.body.messages[0]).toContain("[第2話] 作品A");
	expect(await subscription(env.db, broken)).toMatchObject({
		last_checked_at: "2026-12-27T00:05:00.000Z",
		last_error: expect.stringContaining("503"),
	});
});

test("取得に成功したら、前回の直近のエラーを消す", async () => {
	const env = await start();
	const id = await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001", "giga_sample:episode:1002"],
	});
	await env.db
		.prepare("UPDATE subscriptions SET last_error = 'old error' WHERE id = ?")
		.bind(id)
		.run();

	await env.dispatch("2026-12-27T00:05:00Z");

	expect((await subscription(env.db, id))?.last_error).toBeNull();
});

test("初めての確認でフィードを取得できなければ、記録せず、次に取得できたときに初めての確認として扱う", async () => {
	const env = await start();
	const id = await subscribe(env.db, "/status/503", { initialized: false });

	await env.dispatch("2026-12-27T00:05:00Z");

	expect(await subscription(env.db, id)).toMatchObject({
		initialized_at: null,
		title: null,
	});
	expect(await seenIds(env.db, id)).toEqual([]);

	// サイトが直って取得できるようになった（URL を差し替えて再現する）
	await env.db
		.prepare("UPDATE subscriptions SET feed_url = ? WHERE id = ?")
		.bind(`${FEEDS}/feeds/gigaviewer.xml`, id)
		.run();
	await env.dispatch("2026-12-27T01:05:00Z");
	await env.send("2026-12-27T01:20:00Z");

	expect(env.notify.requests).toEqual([]);
	expect(await seenIds(env.db, id)).toEqual([
		"giga_sample:episode:1001",
		"giga_sample:episode:1002",
	]);
	expect(await subscription(env.db, id)).toMatchObject({
		initialized_at: "2026-12-27T01:05:00.000Z",
		last_error: null,
	});
});

test("一時停止中の購読は、確認しない", async () => {
	const env = await start();
	await subscribe(env.db, "/feeds/gigaviewer.xml", { paused: true });

	await env.dispatch("2026-12-27T00:05:00Z");
	await env.send("2026-12-27T00:20:00Z");

	expect(env.feeds.requests).toEqual([]);
	expect(env.notify.requests).toEqual([]);
});

test("一時停止していない購読は、件数によらずすべて確認する", async () => {
	const env = await start();
	// 取得したフィードだけを見るので、初めての確認にする（通知済みの記事を入れずに済む）
	for (let i = 0; i < 45; i++) {
		await subscribe(env.db, `/feeds/gigaviewer.xml?n=${i}`, {
			initialized: false,
		});
	}

	// Miniflare は Queue のメッセージを1件ずつ順に届けるので、45 件だと既定の待つ上限（10 秒）では足りない
	await env.dispatch("2026-12-27T00:05:00Z", 50_000);

	expect(env.feeds.requests).toHaveLength(45);
}, 60_000);

test("Queue に積んだ後に購読が消されたり一時停止されたりしたら、その購読は確認しない", async () => {
	const env = await start();
	const paused = await subscribe(env.db, "/feeds/gigaviewer.xml", {
		paused: true,
	});

	await env.receive({
		subscriptionId: paused,
		scheduledTime: "2026-12-27T00:05:00.000Z",
	});
	await env.receive({
		subscriptionId: paused + 1000,
		scheduledTime: "2026-12-27T00:05:00.000Z",
	});

	expect(env.feeds.requests).toEqual([]);
});

test("購読を消したら、その購読の未送信も消え、送信しない", async () => {
	const env = await start();
	const id = await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001"],
	});
	await env.dispatch("2026-12-27T00:05:00Z");

	await env.db.prepare("DELETE FROM subscriptions WHERE id = ?").bind(id).run();
	await env.send("2026-12-27T00:20:00Z");

	expect(env.notify.requests).toEqual([]);
	expect(await pendingIds(env.db)).toEqual([]);
});

test("公開日が未来の記事は通知せず、公開された後の確認で通知する", async () => {
	const env = await start();
	const id = await subscribe(env.db, "/feeds/gigaviewer.xml");

	await env.dispatch("2026-10-01T00:05:00Z");
	await env.send("2026-10-01T00:20:00Z");
	expect(env.notify.requests[0]?.body.messages[0]).toContain("[第1話] 作品A");
	expect(env.notify.requests[0]?.body.messages[0]).not.toContain(
		"[第2話] 作品A",
	);
	expect(await seenIds(env.db, id)).toEqual(["giga_sample:episode:1001"]);

	await env.dispatch("2026-11-13T03:05:00Z");
	await env.send("2026-11-13T03:20:00Z");
	expect(env.notify.requests[1]?.body.messages[0]).toContain("[第2話] 作品A");
});

test("送れる量を超えた記事は未送信に残し、次の送信で送る", async () => {
	const env = await start();
	const id = await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001", "giga_sample:episode:1002"],
	});
	// 1件で1つのメッセージを埋める長さの記事を、5件のメッセージに収まらない7件入れる
	for (let i = 0; i < 7; i++) {
		await env.db
			.prepare(
				"INSERT INTO pending_entries (subscription_id, entry_id, feed_title, title, url, published_at) VALUES (?, ?, ?, ?, ?, ?)",
			)
			.bind(
				id,
				`long-${i}`,
				"作品",
				"あ".repeat(4000),
				`https://example.com/${i}`,
				`2026-12-0${i + 1}T00:00:00.000Z`,
			)
			.run();
	}

	await env.send("2026-12-27T00:20:00Z");
	expect(env.notify.requests[0]?.body.messages).toHaveLength(5);
	expect(await pendingIds(env.db)).toEqual(["long-5", "long-6"]);

	await env.send("2026-12-27T01:20:00Z");
	expect(env.notify.requests[1]?.body.messages).toHaveLength(2);
	expect(await pendingIds(env.db)).toEqual([]);
});

test("トレースが無効な環境では、なんでもお知らせくんへのリクエストに traceparent を付けない", async () => {
	// Miniflare ではトレースが動かないので、Cloudflare でトレースが無効なときと同じになる
	const env = await start();
	await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001"],
	});

	await env.dispatch("2026-12-27T00:05:00Z");
	await env.send("2026-12-27T00:20:00Z");

	expect(env.notify.requests[0]?.traceparent).toBeNull();
});

test("dev では dry run で送り、LINE には届かないようにする", async () => {
	const env = await start({ dryRun: true });
	await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001"],
	});

	await env.dispatch("2026-12-27T00:05:00Z");
	await env.send("2026-12-27T00:20:00Z");

	expect(env.notify.requests[0]?.body.dry_run).toBe(true);
});

test("prod では dry run を付けずに送る", async () => {
	const env = await start({ dryRun: false });
	await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001"],
	});

	await env.dispatch("2026-12-27T00:05:00Z");
	await env.send("2026-12-27T00:20:00Z");

	expect(env.notify.requests[0]?.body).not.toHaveProperty("dry_run");
});

test("取得したフィードの作品名が空なら、保存した作品名で通知する", async () => {
	const env = await start();
	const id = await subscribe(env.db, "/feeds/no-title.xml");
	await env.db
		.prepare("UPDATE subscriptions SET title = '保存した作品名' WHERE id = ?")
		.bind(id)
		.run();

	await env.dispatch("2026-12-27T00:05:00Z");
	await env.send("2026-12-27T00:20:00Z");

	expect(env.notify.requests[0]?.body.messages[0]).toContain(
		"【保存した作品名】\n第1話",
	);
	expect((await subscription(env.db, id))?.title).toBe("保存した作品名");
});

test("知らない Cron の式で起動されたら、何もせずに失敗する", async () => {
	const env = await start();
	await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001"],
	});

	await expect(
		env.scheduled("0 0 * * *", "2026-12-27T00:00:00Z"),
	).rejects.toThrow();

	expect(env.feeds.requests).toEqual([]);
	expect(env.notify.requests).toEqual([]);
});

test("取得用の Worker を通しても、User-Agent に rss-feed-notify を付けて取得する", async () => {
	const env = await start();
	await subscribe(env.db, "/feeds/gigaviewer.xml");

	await env.dispatch("2026-12-27T00:05:00Z");

	expect(env.feeds.requests[0]?.headers.get("user-agent")).toBe(
		"rss-feed-notify",
	);
});

test("リダイレクトはたどらず、移転先を含むエラーを記録する", async () => {
	const env = await start();
	const id = await subscribe(env.db, "/redirect");

	await env.dispatch("2026-12-27T00:05:00Z");

	expect(env.feeds.requests).toHaveLength(1);
	expect((await subscription(env.db, id))?.last_error).toContain(
		`移転先 ${FEEDS}/feeds/gigaviewer.xml`,
	);
});
