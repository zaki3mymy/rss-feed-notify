import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { main } from "../scripts/migrate.ts";
import {
	ACCOUNT_ID,
	API_TOKEN,
	createMockD1Api,
	type MockD1Api,
} from "./support/mock-d1-api.ts";
import {
	type CommandResult,
	runMain,
	runProcess,
} from "./support/run-command.ts";
import { type Server, serve } from "./support/serve.ts";

let api: MockD1Api;
let server: Server;
let dir: string;

beforeEach(async () => {
	api = createMockD1Api();
	server = await serve(api.handle);
	dir = mkdtempSync(join(tmpdir(), "migrations-"));
});

afterEach(async () => {
	await server.close();
	rmSync(dir, { recursive: true, force: true });
});

function migrate(
	args: string[] = ["--env", "dev", dir],
	env: Record<string, string> = {},
): Promise<CommandResult> {
	return runMain(main, args, { ...connection(), ...env });
}

function connection(): Record<string, string> {
	return {
		CLOUDFLARE_API_TOKEN: API_TOKEN,
		CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
		CLOUDFLARE_API_BASE_URL: server.url,
	};
}

function writeMigration(name: string, sql: string): void {
	writeFileSync(join(dir, name), sql);
}

function applied(): string[] {
	return api.db
		.prepare("SELECT name FROM d1_migrations ORDER BY id")
		.all()
		.map((row) => row.name as string);
}

function tables(): string[] {
	return api.db
		.prepare(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('d1_migrations', 'sqlite_sequence') ORDER BY name",
		)
		.all()
		.map((row) => row.name as string);
}

function createAppliedRecord(names: string[]): void {
	api.db.exec(
		"CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)",
	);
	for (const name of names) {
		api.db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(name);
	}
}

test("まだ適用していないファイルを、名前の順に適用し、適用したことを記録する", async () => {
	writeMigration("0002_b.sql", "CREATE TABLE b (id INTEGER);");
	writeMigration("0001_a.sql", "CREATE TABLE a (id INTEGER);");
	writeMigration("README.md", "SQL ではないファイル");

	const result = await migrate();

	expect(result).toEqual({
		code: 0,
		stderr: "",
		stdout: "適用しました: 0001_a.sql\n適用しました: 0002_b.sql\n",
	});
	expect(tables()).toEqual(["a", "b"]);
	expect(applied()).toEqual(["0001_a.sql", "0002_b.sql"]);
});

test("適用済みのファイルは、もう一度適用せず、テーブルのデータを残す", async () => {
	writeMigration("0001_a.sql", "CREATE TABLE a (id INTEGER);");
	await migrate();
	api.db.exec("INSERT INTO a (id) VALUES (1)");
	writeMigration("0002_b.sql", "CREATE TABLE b (id INTEGER);");

	const result = await migrate();

	expect(result.code).toBe(0);
	expect(result.stdout).toBe("適用しました: 0002_b.sql\n");
	expect(api.db.prepare("SELECT id FROM a").all()).toEqual([{ id: 1 }]);
});

test("適用するファイルがなければ、データベースを変えずにそのことを表示する", async () => {
	writeMigration("0001_a.sql", "CREATE TABLE a (id INTEGER);");
	await migrate();
	const requestsBefore = api.requests.length;

	const result = await migrate();

	expect(result).toEqual({
		code: 0,
		stderr: "",
		stdout: "適用するマイグレーションはありません\n",
	});
	const sent = api.requests.slice(requestsBefore);
	expect(
		sent.some((request) => Object.hasOwn(request as object, "batch")),
	).toBe(false);
});

test("適用の記録がないのにテーブルがあるときは、失敗して止まり、テーブルのデータを残す", async () => {
	// ダッシュボードで手でテーブルを作り、購読を入れた後に動かした場合
	api.db.exec("CREATE TABLE a (id INTEGER); INSERT INTO a (id) VALUES (1);");
	writeMigration("0001_a.sql", "CREATE TABLE a (id INTEGER);");

	const result = await migrate();

	expect(result.code).toBe(1);
	expect(result.stderr).toContain("0001_a.sql の適用に失敗しました");
	expect(result.stderr).toContain("table a already exists");
	expect(api.db.prepare("SELECT id FROM a").all()).toEqual([{ id: 1 }]);
	expect(applied()).toEqual([]);
});

test("ファイルの途中の文が失敗したら、そのファイルを記録せず、後のファイルも適用しない", async () => {
	writeMigration("0001_a.sql", "CREATE TABLE a (id INTEGER);");
	writeMigration(
		"0002_b.sql",
		"CREATE TABLE b (id INTEGER);\nINSERT INTO missing (id) VALUES (1);",
	);
	writeMigration("0003_c.sql", "CREATE TABLE c (id INTEGER);");

	const result = await migrate();

	expect(result.code).toBe(1);
	expect(result.stdout).toBe("適用しました: 0001_a.sql\n");
	expect(result.stderr).toContain("0002_b.sql の適用に失敗しました");
	expect(result.stderr).toContain("no such table: missing");
	expect(applied()).toEqual(["0001_a.sql"]);
	expect(tables()).toEqual(["a"]);
});

test("適用の記録にあるファイルがないときは、何も適用せずに止まる", async () => {
	// 適用済みのファイルの名前を変えたり消したりした場合
	createAppliedRecord(["0001_old.sql"]);
	writeMigration("0002_b.sql", "CREATE TABLE b (id INTEGER);");

	const result = await migrate();

	expect(result.code).toBe(1);
	expect(result.stderr).toContain("0001_old.sql");
	expect(tables()).toEqual([]);
});

test("適用済みのファイルより名前が前のファイルが、まだ適用されていないときは、何も適用せずに止まる", async () => {
	// 名前の順と適用の順が食い違うと、環境ごとにテーブルの形が変わりうるため
	createAppliedRecord(["0002_b.sql"]);
	writeMigration("0001_a.sql", "CREATE TABLE a (id INTEGER);");
	writeMigration("0002_b.sql", "CREATE TABLE b (id INTEGER);");
	writeMigration("0003_c.sql", "CREATE TABLE c (id INTEGER);");

	const result = await migrate();

	expect(result.code).toBe(1);
	expect(result.stderr).toContain("0001_a.sql");
	expect(tables()).toEqual([]);
});

test("D1 の API がエラーを返したら、その内容を表示して止まる", async () => {
	writeMigration("0001_a.sql", "CREATE TABLE a (id INTEGER);");

	const result = await migrate(["--env", "dev", dir], {
		CLOUDFLARE_API_TOKEN: "wrong-token",
	});

	expect(result.code).toBe(1);
	expect(result.stderr).toContain("Authentication error");
	expect(tables()).toEqual([]);
});

test("D1 の API が JSON でない応答を返したら、ステータスコードと本文の先頭を表示して止まる", async () => {
	// Cloudflare の手前のゲートウェイの障害などで、D1 の API の形でない応答が返る場合
	writeMigration("0001_a.sql", "CREATE TABLE a (id INTEGER);");
	api.failNextWithGatewayError();

	const result = await migrate();

	expect(result.code).toBe(1);
	expect(result.stderr).toContain("502");
	expect(result.stderr).toContain("Bad Gateway");
	expect(result.stderr).not.toContain("</html>");
	expect(tables()).toEqual([]);
});

test("--env がなければ、使い方を表示して終わる", async () => {
	const result = await migrate([dir]);

	expect(result.code).toBe(2);
	expect(result.stderr).toContain("--env に dev か prod を指定してください");
	expect(result.stderr).toContain("使い方: npm run migrate");
	expect(tables()).toEqual([]);
});

test("D1 は --env の名前で探し、環境変数の D1_DATABASE_ID は使わない（別の環境を操作しないため）", async () => {
	writeMigration("0001_a.sql", "CREATE TABLE a (id INTEGER);");

	const result = await migrate(["--env", "dev", dir], {
		D1_DATABASE_ID: "another-environment",
	});

	expect(result.code).toBe(0);
	expect(tables()).toEqual(["a"]);
});

test("ディレクトリを指定しなければ、リポジトリの migrations/ を適用する", async () => {
	const result = await migrate(["--env", "dev"]);

	expect(result.code).toBe(0);
	expect(result.stdout).toBe(
		"適用しました: 0001_init.sql\n適用しました: 0002_pending_entries.sql\n",
	);
	expect(tables()).toEqual([
		"pending_entries",
		"seen_entries",
		"subscriptions",
	]);
});

test("コマンドとして起動すると、引数を受け取り、適用に失敗したら終了コード 1 で終わる（CD を止めるため）", async () => {
	writeMigration("0001_a.sql", "CREATE TABLE a (id INTEGER);");
	writeMigration("0002_b.sql", "INSERT INTO missing (id) VALUES (1);");

	const result = await runProcess(
		"scripts/migrate.ts",
		["--env", "dev", dir],
		connection(),
	);

	expect(result.code).toBe(1);
	expect(result.stdout).toBe("適用しました: 0001_a.sql\n");
	expect(result.stderr).toContain("0002_b.sql の適用に失敗しました");
	expect(tables()).toEqual(["a"]);
});
