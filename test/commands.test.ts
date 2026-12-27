import { type ChildProcess, execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createMockFeeds } from "./support/mock-feeds.ts";
import { type Server, serve } from "./support/serve.ts";

type CommandResult = {
	code: number;
	stdout: string;
	stderr: string;
};

async function run(script: string, args: string[]): Promise<CommandResult> {
	try {
		const { stdout, stderr } = await promisify(execFile)(
			process.execPath,
			[script, ...args],
			{ encoding: "utf8" },
		);
		return { code: 0, stdout, stderr };
	} catch (error) {
		const failed = error as { code: number; stdout: string; stderr: string };
		return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
	}
}

// 標準出力の最初の行（mock-feeds が表示する URL）を待つ
function firstLine(child: ChildProcess): Promise<string> {
	return new Promise((resolve, reject) => {
		let output = "";
		child.stdout?.on("data", (chunk: Buffer) => {
			output += chunk.toString();
			const newline = output.indexOf("\n");
			if (newline !== -1) {
				resolve(output.slice(0, newline));
			}
		});
		child.on("exit", (code) => reject(new Error(`終了しました: ${code}`)));
	});
}

describe("npm run feed", () => {
	let server: Server;

	beforeEach(async () => {
		server = await serve(createMockFeeds().handle);
	});

	afterEach(async () => {
		await server.close();
	});

	test("フィードの作品名と、記事ごとの公開日（日本時間）・タイトル・URL・ID を表示する", async () => {
		const result = await run("scripts/feed.ts", [
			`${server.url}/feeds/gigaviewer.xml`,
		]);

		expect(result).toEqual({
			code: 0,
			stderr: "",
			stdout: `作品名: となりのサンプル（作品A）
記事: 2 件

2026-11-13 12:00  [第2話] 作品A
  https://giga.example.com/episode/1002
  ID: giga_sample:episode:1002

2026-09-25 12:00  [第1話] 作品A
  https://giga.example.com/episode/1001
  ID: giga_sample:episode:1001
`,
		});
	});

	test("公開日のない記事は、公開日の代わりにそのことを表示する", async () => {
		const result = await run("scripts/feed.ts", [`${server.url}/encoding`]);

		expect(result.code).toBe(0);
		expect(result.stdout).toContain("公開日なし        1\n");
	});

	test("取得できなければ、エラーの種類とメッセージを標準エラー出力に表示し、終了コード 1 で終わる", async () => {
		const result = await run("scripts/feed.ts", [`${server.url}/status/503`]);

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("FeedFetchError");
		expect(result.stderr).toContain("503");
	});

	test("通信の段階で失敗したら、元になったエラー（cause）を最後までたどって原因を表示する", async () => {
		const url = `${server.url}/feeds/gigaviewer.xml`;
		await server.close();

		const result = await run("scripts/feed.ts", [url]);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("FeedFetchError");
		expect(result.stderr).toContain("ECONNREFUSED");
	});

	test("URL を渡さなければ、使い方を表示し、終了コード 2 で終わる", async () => {
		const result = await run("scripts/feed.ts", []);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("npm run feed -- <URL>");
	});
});

describe("npm run mock-feeds", () => {
	let child: ChildProcess;

	afterEach(() => {
		child.kill();
	});

	test("テスト用のフィードを localhost で返し、最初の行に URL を表示する", async () => {
		child = spawn(process.execPath, ["scripts/mock-feeds.ts", "--port", "0"]);
		const url = await firstLine(child);

		const response = await fetch(`${url}/feeds/gigaviewer.xml`);

		expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
		expect(response.status).toBe(200);
		expect(await response.text()).toContain("となりのサンプル（作品A）");
	});
});
