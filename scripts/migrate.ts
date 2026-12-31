// migrations/ の SQL のうち、まだ適用していないものを D1 に適用する（npm run migrate -- --env <dev|prod> [ディレクトリ]）。
// CD が Terraform の apply の後に動かす。手元からも動かせる（docs/deploy.md）

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { describeError } from "../src/describe-error.ts";
import { isUsageError } from "./cli-args.ts";
import { parseEnvironment } from "./cloudflare-api.ts";
import {
	batch,
	type D1Connection,
	query,
	resolveConnection,
} from "./d1-api.ts";

const DEFAULT_DIR = "migrations";

const USAGE = "使い方: npm run migrate -- --env <dev|prod> [ディレクトリ]";

// wrangler と同じ形にする。後で wrangler を使うことになっても、適用の記録をそのまま使えるため
const CREATE_RECORD_TABLE = `CREATE TABLE IF NOT EXISTS d1_migrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE,
  applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
)`;

// テストから main を直接呼べるように、コマンドとして起動したときだけ動かす
// mutator-disable: test/migrate.test.ts が子プロセスで起動して確かめている（変異は子プロセスに伝わらない）
if (import.meta.main) {
	process.exitCode = await main(process.argv.slice(2));
}
// mutator-enable

export async function main(args: string[]): Promise<number> {
	try {
		const { values, positionals } = parseArgs({
			args,
			options: { env: { type: "string" } },
			allowPositionals: true,
		});
		const environment = parseEnvironment(values.env);
		const [dir = DEFAULT_DIR] = positionals;
		await migrate(await resolveConnection(environment, process.env), dir);
		return 0;
	} catch (error) {
		if (isUsageError(error)) {
			console.error(`${error.message}\n${USAGE}`);
			return 2;
		}
		console.error(describeError(error));
		return 1;
	}
}

async function migrate(connection: D1Connection, dir: string): Promise<void> {
	const files = readdirSync(dir).filter((name) => name.endsWith(".sql"));
	// readdirSync の順番は保証されていない
	// mutator-disable-next-line MethodExpression, CallExpression: 実際には名前の順に返るので、並べ替えなくてもテストは通る
	files.sort();

	await query(connection, { sql: CREATE_RECORD_TABLE });
	const rows = await query(connection, {
		sql: "SELECT name FROM d1_migrations ORDER BY id",
	});
	const applied = rows.map((row) => row.name as string);
	const pending = pendingFiles(files, applied);
	if (pending.length === 0) {
		console.log("適用するマイグレーションはありません");
		return;
	}

	for (const name of pending) {
		// ファイルの SQL と適用の記録を1回のリクエストで送る。別々に送ると、SQL だけが適用されて記録されず、
		// 次に動かしたときに同じファイルをもう一度適用しようとするため
		try {
			await batch(connection, [
				{ sql: readFileSync(join(dir, name), "utf8") },
				{ sql: "INSERT INTO d1_migrations (name) VALUES (?)", params: [name] },
			]);
		} catch (error) {
			throw new Error(`${name} の適用に失敗しました`, { cause: error });
		}
		console.log(`適用しました: ${name}`);
	}
}

// 適用済みのファイルは、名前の順の先頭からすき間なく並んでいるはずなので、そうでなければ何も適用しない。
// ファイルの名前を変えたり、適用済みより前に足したりすると、環境ごとにテーブルの形が変わりうるため
function pendingFiles(files: string[], applied: string[]): string[] {
	const missing = applied.filter((name) => !files.includes(name));
	if (missing.length > 0) {
		throw new Error(
			`適用済みのマイグレーションのファイルがありません: ${missing.join("、")}`,
		);
	}
	const skipped = files
		.slice(0, applied.length)
		.filter((name) => !applied.includes(name));
	if (skipped.length > 0) {
		throw new Error(
			`適用済みのファイルより前に、まだ適用していないファイルがあります: ${skipped.join("、")}`,
		);
	}
	return files.slice(applied.length);
}
