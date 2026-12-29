import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { Database, Statement } from "../../src/store.ts";

// src/store.ts の Database（D1 のうち使う分）を、Node の組み込みの SQLite で動かす。
// Worker の入口を Miniflare を使わずに動かし、ハンドラーに偽の ctx（トレース）を渡して確かめるため
export function createSqliteDatabase(): {
	db: DatabaseSync;
	database: Database;
} {
	const db = new DatabaseSync(":memory:");
	// D1 は外部キーの制約を常に検査する
	db.exec("PRAGMA foreign_keys = ON");
	for (const file of readdirSync("migrations").sort()) {
		db.exec(readFileSync(`migrations/${file}`, "utf8"));
	}
	const statement = (sql: string, params: unknown[] = []) => {
		const s = {
			sql,
			params,
			bind: (...values: unknown[]) => statement(sql, values),
			all: async <T>() => ({
				results: db.prepare(sql).all(...(params as never[])) as T[],
			}),
		};
		return s;
	};
	const database: Database = {
		prepare: (sql) => statement(sql) as Statement,
		// D1 の batch と同じく、1つのトランザクションで実行する
		batch: async (statements) => {
			db.exec("BEGIN");
			try {
				for (const s of statements as unknown as ReturnType<
					typeof statement
				>[]) {
					db.prepare(s.sql).all(...(s.params as never[]));
				}
				db.exec("COMMIT");
			} catch (error) {
				db.exec("ROLLBACK");
				throw error;
			}
			return [];
		},
	};
	return { db, database };
}
