import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import { Miniflare, type Response as MiniflareResponse } from "miniflare";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createMockFeeds, type MockFeeds } from "./support/mock-feeds.ts";
import { createMockNotify, type MockNotify } from "./support/mock-notify.ts";

// デプロイするビルド成果物（dist/worker.js）を Miniflare で動かし、Cron の起動から通知までを確かめる。
// D1 はローカルの SQLite で、Worker から外へのリクエストはすべてモックが受ける（本物のフィード・通知 API・D1 にはアクセスしない）

type Env = {
	feeds: MockFeeds;
	notify: MockNotify;
	db: D1;
	run: (scheduledTime: string) => Promise<void>;
};

type D1 = Awaited<ReturnType<Miniflare["getD1Database"]>>;

type Instance = {
	mf: Miniflare;
	db: D1;
	run: Env["run"];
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
// 本番の Worker（tf/）と同じ互換日付で動かす
const COMPATIBILITY_DATE: string = JSON.parse(
	readFileSync("worker.json", "utf8"),
).compatibilityDate;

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
	await instance.db.prepare("DELETE FROM seen_entries").run();
	await instance.db.prepare("DELETE FROM subscriptions").run();
	return {
		feeds: instance.mocks.feeds,
		notify: instance.mocks.notify,
		db: instance.db,
		run: instance.run,
	};
}

async function launch(dryRun: boolean): Promise<Instance> {
	const mocks = { feeds: createMockFeeds(), notify: createMockNotify() };
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "rss-feed-notify",
					compatibilityDate: COMPATIBILITY_DATE,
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
						NOTIFY_ENDPOINT: { type: "text", value: NOTIFY_ENDPOINT },
						NOTIFY_API_KEY: { type: "text", value: API_KEY },
						NOTIFY_DRY_RUN: { type: "text", value: String(dryRun) },
					},
				},
				dev: {
					outboundService: {
						type: "fetcher",
						// Miniflare の Request・Response の型は、Node の型と定義が少し違う（実体はどちらも undici）。
						// モックは Node の型で書いているので、ここで型だけを合わせる
						handler: async (request) => {
							const req = request as unknown as Request;
							const res =
								new URL(req.url).host === "notify.test"
									? await mocks.notify.handle(req)
									: await mocks.feeds.handle(req);
							return res as unknown as MiniflareResponse;
						},
					},
				},
			},
		],
	});
	const db = await mf.getD1Database("DB");
	await migrate(db);
	const worker = await mf.getWorker();
	return {
		mf,
		db,
		mocks,
		// Miniflare の scheduled() は、Worker が失敗しても投げずに outcome で返す。
		// 失敗に気づけるよう、ok 以外なら投げる
		run: async (scheduledTime) => {
			const { outcome } = await worker.scheduled({
				scheduledTime: new Date(scheduledTime),
				cron: "5 * * * *",
			});
			if (outcome !== "ok") {
				throw new Error(`Worker の実行が失敗しました: ${outcome}`);
			}
		},
	};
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
		notified = [] as string[],
		paused = false,
		lastCheckedAt = null as string | null,
	} = {},
): Promise<number> {
	const row = await db
		.prepare(
			"INSERT INTO subscriptions (feed_url, paused, initialized_at, last_checked_at) VALUES (?, ?, ?, ?) RETURNING id",
		)
		.bind(
			`${FEEDS}${path}`,
			paused ? 1 : 0,
			initialized ? "2026-01-01T00:00:00.000Z" : null,
			lastCheckedAt,
		)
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

async function notifiedIds(db: D1, subscriptionId: number): Promise<string[]> {
	const { results } = await db
		.prepare(
			"SELECT entry_id FROM seen_entries WHERE subscription_id = ? ORDER BY entry_id",
		)
		.bind(subscriptionId)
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

function fetchedPaths(feeds: MockFeeds): string[] {
	return feeds.requests.map((r) => new URL(r.url).pathname);
}

beforeAll(async () => {
	await promisify(execFile)("npm", ["run", "--silent", "build"]);
	for (const dryRun of [false, true]) {
		instances.set(dryRun, await launch(dryRun));
	}
}, 60_000);

afterAll(async () => {
	await Promise.all([...instances.values()].map((i) => i.mf.dispose()));
});

test("購読を追加して初めての確認では、通知せず、公開済みの記事を通知済みとして記録し、作品名を保存する", async () => {
	const env = await start();
	const id = await subscribe(env.db, "/feeds/gigaviewer.xml", {
		initialized: false,
	});

	await env.run("2026-12-27T00:05:00Z");

	expect(env.notify.requests).toEqual([]);
	expect(await notifiedIds(env.db, id)).toEqual([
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

test("全購読の新着を、API キーを付けた1回のリクエストで通知し、通知済みとして記録する", async () => {
	const env = await start();
	const giga = await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001"],
	});
	const nico = await subscribe(env.db, "/feeds/nicomanga.xml", {
		notified: ["7363b3c0d777da335df4c1ed654bf294"],
	});

	await env.run("2026-12-27T00:05:00Z");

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
	expect(await notifiedIds(env.db, giga)).toEqual([
		"giga_sample:episode:1001",
		"giga_sample:episode:1002",
	]);
	expect(await notifiedIds(env.db, nico)).toEqual([
		"7363b3c0d777da335df4c1ed654bf294",
		"bd7529c03a65cd88506ba0f0ef075e53",
	]);
});

test("新着がなければ、通知しない", async () => {
	const env = await start();
	await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001", "giga_sample:episode:1002"],
	});

	await env.run("2026-12-27T00:05:00Z");

	expect(env.notify.requests).toEqual([]);
});

test("通知に失敗したら、通知済みとして記録せず、次の確認で送り直す", async () => {
	const env = await start();
	const id = await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001"],
	});

	env.notify.respondWith(500);
	await expect(env.run("2026-12-27T00:05:00Z")).rejects.toThrow();
	expect(await notifiedIds(env.db, id)).toEqual(["giga_sample:episode:1001"]);

	env.notify.respondWith(200);
	await env.run("2026-12-27T01:05:00Z");

	expect(env.notify.requests).toHaveLength(2);
	expect(env.notify.requests[1]?.body.messages[0]).toContain("[第2話] 作品A");
	expect(await notifiedIds(env.db, id)).toEqual([
		"giga_sample:episode:1001",
		"giga_sample:episode:1002",
	]);
});

test("1つのフィードの取得に失敗しても、ほかの購読の新着は通知し、失敗した購読には直近のエラーを記録する", async () => {
	const env = await start();
	const broken = await subscribe(env.db, "/status/503");
	await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001"],
	});

	await env.run("2026-12-27T00:05:00Z");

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

	await env.run("2026-12-27T00:05:00Z");

	expect((await subscription(env.db, id))?.last_error).toBeNull();
});

test("初めての確認でフィードを取得できなければ、記録せず、次に取得できたときに初めての確認として扱う", async () => {
	const env = await start();
	const id = await subscribe(env.db, "/status/503", { initialized: false });

	await env.run("2026-12-27T00:05:00Z");

	expect(await subscription(env.db, id)).toMatchObject({
		initialized_at: null,
		title: null,
	});
	expect(await notifiedIds(env.db, id)).toEqual([]);

	// サイトが直って取得できるようになった（URL を差し替えて再現する）
	await env.db
		.prepare("UPDATE subscriptions SET feed_url = ? WHERE id = ?")
		.bind(`${FEEDS}/feeds/gigaviewer.xml`, id)
		.run();
	await env.run("2026-12-27T01:05:00Z");

	expect(env.notify.requests).toEqual([]);
	expect(await notifiedIds(env.db, id)).toEqual([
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

	await env.run("2026-12-27T00:05:00Z");

	expect(env.feeds.requests).toEqual([]);
	expect(env.notify.requests).toEqual([]);
});

test("公開日が未来の記事は通知せず、公開された後の確認で通知する", async () => {
	const env = await start();
	const id = await subscribe(env.db, "/feeds/gigaviewer.xml");

	await env.run("2026-10-01T00:05:00Z");
	expect(env.notify.requests[0]?.body.messages[0]).toContain("[第1話] 作品A");
	expect(env.notify.requests[0]?.body.messages[0]).not.toContain(
		"[第2話] 作品A",
	);
	expect(await notifiedIds(env.db, id)).toEqual(["giga_sample:episode:1001"]);

	await env.run("2026-11-13T03:05:00Z");
	expect(env.notify.requests[1]?.body.messages[0]).toContain("[第2話] 作品A");
});

test("dev では dry run で送り、LINE には届かないようにする", async () => {
	const env = await start({ dryRun: true });
	await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001"],
	});

	await env.run("2026-12-27T00:05:00Z");

	expect(env.notify.requests[0]?.body.dry_run).toBe(true);
});

test("prod では dry run を付けずに送る", async () => {
	const env = await start({ dryRun: false });
	await subscribe(env.db, "/feeds/gigaviewer.xml", {
		notified: ["giga_sample:episode:1001"],
	});

	await env.run("2026-12-27T00:05:00Z");

	expect(env.notify.requests[0]?.body).not.toHaveProperty("dry_run");
});

test("1回の確認で取得するのは、最後に確認した日時が古い順に 40 件まで（まだ確認していない購読が先）", async () => {
	const env = await start();
	// 取得したフィードだけを見るので、通知済みの記事は入れない（D1 への書き込みが減り、テストが速くなる）
	const options = { initialized: false };
	for (let i = 0; i < 40; i++) {
		await subscribe(env.db, `/feeds/gigaviewer.xml?n=${i}`, {
			...options,
			lastCheckedAt: `2026-12-26T${String(i % 24).padStart(2, "0")}:00:00.000Z`,
		});
	}
	await subscribe(env.db, "/feeds/gigaviewer.xml?n=never", options);
	await subscribe(env.db, "/feeds/gigaviewer.xml?n=latest", {
		...options,
		lastCheckedAt: "2026-12-26T23:59:00.000Z",
	});

	await env.run("2026-12-27T00:05:00Z");

	const fetched = env.feeds.requests.map((r) => new URL(r.url).search);
	expect(fetched).toHaveLength(40);
	expect(fetched).toContain("?n=never");
	expect(fetched).not.toContain("?n=latest");
	expect(
		fetchedPaths(env.feeds).every((p) => p === "/feeds/gigaviewer.xml"),
	).toBe(true);
	// 42 件の購読を入れて 40 件を取得するので、既定の 5 秒では足りないことがある
}, 30_000);

test("取得したフィードの作品名が空なら、保存した作品名で通知する", async () => {
	const env = await start();
	const id = await subscribe(env.db, "/feeds/no-title.xml");
	await env.db
		.prepare("UPDATE subscriptions SET title = '保存した作品名' WHERE id = ?")
		.bind(id)
		.run();

	await env.run("2026-12-27T00:05:00Z");

	expect(env.notify.requests[0]?.body.messages[0]).toContain(
		"【保存した作品名】\n第1話",
	);
	expect((await subscription(env.db, id))?.title).toBe("保存した作品名");
});
