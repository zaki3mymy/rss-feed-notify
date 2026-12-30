import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	ACCOUNT_ID,
	API_TOKEN,
	createMockD1Api,
	type MockD1Api,
} from "./support/mock-d1-api.ts";
import { createMockFeeds } from "./support/mock-feeds.ts";
import { type Server, serve } from "./support/serve.ts";

type CommandResult = {
	code: number;
	stdout: string;
	stderr: string;
};

type SubscriptionRow = {
	id: number;
	feed_url: string;
	title: string | null;
	paused: number;
	initialized_at: string | null;
};

let api: MockD1Api;
let d1: Server;
let feeds: Server;

beforeEach(async () => {
	api = createMockD1Api();
	applyMigrations();
	d1 = await serve(api.handle);
	feeds = await serve(createMockFeeds().handle);
});

afterEach(async () => {
	await d1.close();
	await feeds.close();
});

// D1_DATABASE_ID は渡さず、--env の名前で D1 を探させる。トークンとアカウント ID は、SSM の代わりに環境変数で渡す
async function sub(
	args: string[],
	env: Record<string, string> = {
		CLOUDFLARE_API_TOKEN: API_TOKEN,
		CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
		CLOUDFLARE_API_BASE_URL: d1.url,
	},
): Promise<CommandResult> {
	try {
		const { stdout, stderr } = await promisify(execFile)(
			process.execPath,
			["scripts/sub.ts", ...args],
			{ encoding: "utf8", env: { PATH: process.env.PATH, ...env } },
		);
		return { code: 0, stdout, stderr };
	} catch (error) {
		const failed = error as { code: number; stdout: string; stderr: string };
		return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
	}
}

function applyMigrations(): void {
	for (const file of readdirSync("migrations").sort()) {
		api.db.exec(readFileSync(`migrations/${file}`, "utf8"));
	}
}

function subscriptions(): SubscriptionRow[] {
	return api.db
		.prepare(
			"SELECT id, feed_url, title, paused, initialized_at FROM subscriptions ORDER BY id",
		)
		.all() as SubscriptionRow[];
}

function seenIds(subscriptionId: number): string[] {
	return (
		api.db
			.prepare(
				"SELECT entry_id FROM seen_entries WHERE subscription_id = ? ORDER BY entry_id",
			)
			.all(subscriptionId) as { entry_id: string }[]
	).map((row) => row.entry_id);
}

function insert(
	feedUrl: string,
	{
		title = null as string | null,
		paused = false,
		lastCheckedAt = null as string | null,
		lastError = null as string | null,
	} = {},
): number {
	const row = api.db
		.prepare(
			"INSERT INTO subscriptions (feed_url, title, paused, last_checked_at, last_error) VALUES (?, ?, ?, ?, ?) RETURNING id",
		)
		.get(feedUrl, title, paused ? 1 : 0, lastCheckedAt, lastError) as {
		id: number;
	};
	return row.id;
}

describe("add", () => {
	test("フィードを取得して読めることを確かめ、作品名とともに購読に足し、今ある記事を記録して初めての確認を済ませる", async () => {
		const url = `${feeds.url}/feeds/gigaviewer.xml`;

		const result = await sub(["add", url, "--env", "dev"]);

		expect(result).toEqual({
			code: 0,
			stderr: "",
			stdout: [
				"購読しました: [1] となりのサンプル（作品A）",
				`    ${url}`,
				"    今ある記事を記録しました: 2 件（最新: [第2話] 作品A）",
				"",
			].join("\n"),
		});
		expect(subscriptions()).toEqual([
			{
				id: 1,
				feed_url: url,
				title: "となりのサンプル（作品A）",
				paused: 0,
				initialized_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
			},
		]);
		// 足した後に出た記事は、Worker の最初の確認で新着として通知される（記録した記事だけが通知済みになる）
		expect(seenIds(1)).toEqual([
			"giga_sample:episode:1001",
			"giga_sample:episode:1002",
		]);
	});

	test("購読を始めた日時は、フィードを取得する前の時刻にする（取得中に公開された記事を、新着として通知できるように）", async () => {
		const mock = createMockFeeds();
		let requestedAt = 0;
		const server = await serve((request) => {
			requestedAt = Date.now();
			return mock.handle(request);
		});
		try {
			// 応答が遅れるフィードを使い、取得の後の時刻なら必ず requestedAt より後になるようにする
			await sub(["add", `${server.url}/slow`, "--env", "dev"]);
		} finally {
			await server.close();
		}

		const initializedAt = Date.parse(subscriptions()[0]?.initialized_at ?? "");
		expect(initializedAt).toBeLessThanOrEqual(requestedAt);
	});

	test("フィードの作品名が空なら、作品名を保存せず、そのことを表示する（Worker と同じく空の作品名は保存しない）", async () => {
		const url = `${feeds.url}/feeds/no-title.xml`;

		const result = await sub(["add", url, "--env", "dev"]);

		expect(result.stdout).toBe(
			[
				"購読しました: [1] （作品名はまだありません）",
				`    ${url}`,
				"    今ある記事を記録しました: 1 件（最新: 第1話）",
				"",
			].join("\n"),
		);
		expect(subscriptions()[0]?.title).toBeNull();
	});

	test("公開日が未来の記事は記録しない（公開された後に、新着として通知するため）", async () => {
		await sub(["add", `${feeds.url}/feeds/future.xml`, "--env", "dev"]);

		expect(seenIds(1)).toEqual(["future-1"]);
	});

	test("記事の記録に失敗したら、購読も足さない（やり直せば足せる）", async () => {
		const url = `${feeds.url}/feeds/gigaviewer.xml`;
		api.failNextBatch();

		const failed = await sub(["add", url, "--env", "dev"]);

		expect(failed.code).toBe(1);
		expect(subscriptions()).toEqual([]);

		const retried = await sub(["add", url, "--env", "dev"]);

		expect(retried.code).toBe(0);
		expect(seenIds(1)).toHaveLength(2);
	});

	test("リダイレクトをたどり、最終の URL を保存する", async () => {
		const result = await sub(["add", `${feeds.url}/redirect`, "--env", "dev"]);

		const final = `${feeds.url}/feeds/gigaviewer.xml`;
		expect(result.code).toBe(0);
		expect(result.stdout).toContain(
			`リダイレクトをたどりました: ${feeds.url}/redirect → ${final}`,
		);
		expect(subscriptions()[0]?.feed_url).toBe(final);
	});

	test("同じ URL（リダイレクトの先が同じものも含む）をすでに購読していれば、足さずに失敗する", async () => {
		const final = `${feeds.url}/feeds/gigaviewer.xml`;
		const id = insert(final, { title: "作品A" });

		const result = await sub(["add", `${feeds.url}/redirect`, "--env", "dev"]);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain(`すでに購読しています: [${id}]`);
		expect(subscriptions()).toHaveLength(1);
		// 既存の購読の記録には手を付けない（未送信の記事を通知済み扱いにしないため）
		expect(seenIds(id)).toEqual([]);
		expect(subscriptions()[0]?.initialized_at).toBeNull();
	});

	test("取得できないか、フィードとして読めなければ、足さずに失敗する", async () => {
		const missing = await sub([
			"add",
			`${feeds.url}/status/404`,
			"--env",
			"dev",
		]);
		const html = await sub(["add", `${feeds.url}/html`, "--env", "dev"]);

		expect(missing.code).toBe(1);
		expect(missing.stderr).toContain("404");
		expect(html.code).toBe(1);
		expect(subscriptions()).toEqual([]);
	});
});

describe("list", () => {
	test("購読ごとに、ID・作品名・一時停止中か・URL・最後に確認した日時（日本時間）・直近のエラーを表示する", async () => {
		insert("https://a.example.com/feed", { title: "作品A" });
		insert("https://b.example.com/feed", {
			title: "作品B",
			paused: true,
			lastCheckedAt: "2026-12-27T00:05:00.000Z",
			lastError:
				"取得できません（ステータスコード 503）: https://b.example.com/feed",
		});

		const result = await sub(["list", "--env", "dev"]);

		expect(result).toEqual({
			code: 0,
			stderr: "",
			stdout: [
				"[1] 作品A",
				"    https://a.example.com/feed",
				"    最後の確認: まだ確認していません",
				"",
				"[2] 作品B（一時停止中）",
				"    https://b.example.com/feed",
				"    最後の確認: 2026-12-27 09:05",
				"    直近のエラー: 取得できません（ステータスコード 503）: https://b.example.com/feed",
				"",
			].join("\n"),
		});
	});

	test("作品名がまだなければ、そのことを表示する", async () => {
		insert("https://a.example.com/feed");

		const result = await sub(["list", "--env", "dev"]);

		expect(result.stdout).toContain("[1] （作品名はまだありません）");
	});

	test("購読がなければ、そのことを表示する", async () => {
		const result = await sub(["list", "--env", "dev"]);

		expect(result).toEqual({
			code: 0,
			stderr: "",
			stdout: "購読はありません\n",
		});
	});
});

describe("remove", () => {
	test("購読を消し、その購読の見つけた記事と未送信も消える", async () => {
		const id = insert("https://a.example.com/feed", { title: "作品A" });
		api.db
			.prepare(
				"INSERT INTO seen_entries (subscription_id, entry_id) VALUES (?, 'e1')",
			)
			.run(id);
		api.db
			.prepare(
				"INSERT INTO pending_entries (subscription_id, entry_id, feed_title, title, url) VALUES (?, 'e1', '作品A', '第1話', 'https://a.example.com/1')",
			)
			.run(id);

		const result = await sub(["remove", String(id), "--env", "dev"]);

		expect(result).toEqual({
			code: 0,
			stderr: "",
			stdout: `消しました: [${id}] 作品A\n    https://a.example.com/feed\n`,
		});
		expect(subscriptions()).toEqual([]);
		expect(api.db.prepare("SELECT * FROM seen_entries").all()).toEqual([]);
		expect(api.db.prepare("SELECT * FROM pending_entries").all()).toEqual([]);
	});

	test("ない ID なら、何も消さずに失敗する", async () => {
		insert("https://a.example.com/feed");

		const result = await sub(["remove", "99", "--env", "dev"]);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("ID 99 の購読はありません");
		expect(subscriptions()).toHaveLength(1);
	});
});

describe("pause と resume", () => {
	test("購読を一時停止し、再開する", async () => {
		const id = insert("https://a.example.com/feed", { title: "作品A" });

		const paused = await sub(["pause", String(id), "--env", "dev"]);
		expect(paused.stdout).toBe(`一時停止しました: [${id}] 作品A\n`);
		expect(subscriptions()[0]?.paused).toBe(1);

		const resumed = await sub(["resume", String(id), "--env", "dev"]);
		expect(resumed.stdout).toBe(`再開しました: [${id}] 作品A\n`);
		expect(subscriptions()[0]?.paused).toBe(0);
	});

	test("ない ID なら、失敗する", async () => {
		const result = await sub(["pause", "99", "--env", "dev"]);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("ID 99 の購読はありません");
	});
});

describe("check", () => {
	// Worker の代わりに、確認した結果を D1 に書く
	function workerRecords(
		checkedAt: (scheduled: string) => string,
		error: string | null,
	): void {
		api.onQueued = (message) => {
			api.db
				.prepare(
					"UPDATE subscriptions SET last_checked_at = ?, last_error = ? WHERE id = ?",
				)
				.run(checkedAt(message.scheduledTime), error, message.subscriptionId);
		};
	}

	test("購読の確認を Queue に1件積み、終わるのを待って、結果を表示する", async () => {
		insert("https://a.example.com/feed", { title: "作品A" });
		const id = insert("https://b.example.com/feed", {
			title: "作品B",
			lastCheckedAt: "2026-12-27T00:05:00.000Z",
			lastError: "前のエラー",
		});
		workerRecords((scheduled) => scheduled, null);

		const result = await sub(["check", String(id), "--env", "dev"]);

		expect(result).toEqual({
			code: 0,
			stderr: "",
			stdout: expect.stringMatching(
				/^確認しました\n\[2\] 作品B\n {4}https:\/\/b\.example\.com\/feed\n {4}最後の確認: \d{4}-\d{2}-\d{2} \d{2}:\d{2}\n$/,
			),
		});
		expect(api.queued).toEqual([
			{
				body: {
					subscriptionId: id,
					scheduledTime: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
				},
				content_type: "json",
			},
		]);
	});

	test("待つ間に毎時の確認が重なり、最後の確認の日時が積んだ時刻より前になっても、終わったとみなす", async () => {
		const id = insert("https://a.example.com/feed");
		workerRecords(
			(scheduled) => new Date(Date.parse(scheduled) - 2_000).toISOString(),
			null,
		);

		const result = await sub(["check", String(id), "--env", "dev"]);

		expect(result.code).toBe(0);
	});

	test("Worker がフィードを取得できなければ、そのエラーを表示して失敗する", async () => {
		const id = insert("https://a.example.com/feed", { title: "作品A" });
		workerRecords(
			(scheduled) => scheduled,
			"取得できません（ステータスコード 403）",
		);

		const result = await sub(["check", String(id), "--env", "dev"]);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("確認に失敗しました");
		expect(result.stderr).toContain(
			"直近のエラー: 取得できません（ステータスコード 403）",
		);
	});

	test("前の確認の結果は、今回の結果として表示しない。待っても終わらなければ失敗する", async () => {
		const id = insert("https://a.example.com/feed", {
			lastCheckedAt: "2026-12-27T00:05:00.000Z",
		});

		const result = await sub(["check", String(id), "--env", "dev"], {
			CLOUDFLARE_API_TOKEN: API_TOKEN,
			CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
			CLOUDFLARE_API_BASE_URL: d1.url,
			CHECK_TIMEOUT_MS: "100",
		});

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("確認が終わりませんでした");
		expect(api.queued).toHaveLength(1);
	});

	test("ない ID か、一時停止中の購読なら、Queue に積まずに失敗する", async () => {
		const id = insert("https://a.example.com/feed", { paused: true });

		const missing = await sub(["check", "99", "--env", "dev"]);
		const paused = await sub(["check", String(id), "--env", "dev"]);

		expect(missing.code).toBe(1);
		expect(missing.stderr).toContain("ID 99 の購読はありません");
		expect(paused.code).toBe(1);
		expect(paused.stderr).toContain("一時停止中です");
		expect(api.queued).toEqual([]);
	});
});

describe("環境の選び方と使い方", () => {
	test("--env がなければ、何もせずに使い方を表示して終わる（prod を誤って操作しないよう、既定値を置かない）", async () => {
		const result = await sub(["list"]);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("--env");
	});

	test("--env が dev・prod 以外なら、使い方を表示して終わる", async () => {
		const result = await sub(["list", "--env", "staging"]);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("--env");
	});

	test("prod では prod-rss-feed-notify の D1 を使い、dev の D1 は使わない", async () => {
		insert("https://a.example.com/feed", { title: "dev の購読" });

		const result = await sub(["list", "--env", "prod"]);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain(
			"D1 のデータベース prod-rss-feed-notify が見つかりません",
		);
		expect(result.stdout).not.toContain("dev の購読");
	});

	test("環境変数の D1_DATABASE_ID は使わず、--env の名前で D1 を探す（別の環境の ID が残っていても、取り違えないため）", async () => {
		insert("https://a.example.com/feed", { title: "dev の購読" });

		const result = await sub(["list", "--env", "dev"], {
			CLOUDFLARE_API_TOKEN: API_TOKEN,
			CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
			CLOUDFLARE_API_BASE_URL: d1.url,
			D1_DATABASE_ID: "another-environment",
		});

		expect(result.code).toBe(0);
		expect(result.stdout).toContain("dev の購読");
	});

	test("余分な引数があれば、何もせずに使い方を表示して終わる（一部だけを処理したことに気づけないため）", async () => {
		const add = await sub([
			"add",
			`${feeds.url}/feeds/gigaviewer.xml`,
			`${feeds.url}/feeds/nicomanga.xml`,
			"--env",
			"dev",
		]);
		const list = await sub(["list", "extra", "--env", "dev"]);

		expect(add.code).toBe(2);
		expect(list.code).toBe(2);
		expect(subscriptions()).toEqual([]);
	});

	test("知らないサブコマンドや、ID が数でないときは、使い方を表示して終わる", async () => {
		const unknown = await sub(["unknown", "--env", "dev"]);
		const notNumber = await sub(["remove", "abc", "--env", "dev"]);

		expect(unknown.code).toBe(2);
		expect(unknown.stderr).toContain("使い方");
		expect(notNumber.code).toBe(2);
	});
});
