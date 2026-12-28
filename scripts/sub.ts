// 購読を追加・一覧・削除・一時停止・再開する（npm run sub -- <サブコマンド> --env <dev|prod>）。
// D1 の REST API を呼ぶ。接続先は --env で決める（scripts/d1-api.ts の resolveConnection）

import { parseArgs } from "node:util";
import { describeError } from "../src/describe-error.ts";
import type { FeedEntry } from "../src/feed.ts";
import { fetchFeedFollowingRedirects } from "../src/fetch-feed.ts";
import { publishedEntries } from "../src/new-entries.ts";
import { isUsageError, UsageError } from "./cli-args.ts";
import {
	batch,
	type D1Connection,
	parseEnvironment,
	query,
	resolveConnection,
} from "./d1-api.ts";
import { formatDate } from "./format-date.ts";

type Row = {
	id: number;
	feed_url: string;
	title: string | null;
	paused: number;
	last_checked_at: string | null;
	last_error: string | null;
};

const USAGE = `使い方:
  npm run sub -- add <フィードの URL> --env <dev|prod>
  npm run sub -- list --env <dev|prod>
  npm run sub -- remove <ID> --env <dev|prod>
  npm run sub -- pause <ID> --env <dev|prod>
  npm run sub -- resume <ID> --env <dev|prod>`;

const INDENT = "    ";

const NO_TITLE = "（作品名はまだありません）";

process.exitCode = await main(process.argv.slice(2));

async function main(args: string[]): Promise<number> {
	try {
		const { values, positionals } = parseArgs({
			args,
			options: { env: { type: "string" } },
			allowPositionals: true,
		});
		const [command, argument, ...rest] = positionals;
		// 接続先を決める前に引数を確かめる（SSM を読んでから引数の誤りに気づかないように）
		const run = commandFor(command, argument);
		// 余分な引数を捨てると、一部だけを処理したことに気づけない（add に URL を2つ渡したときなど）
		if (rest.length > 0 || (command === "list" && argument !== undefined)) {
			throw new UsageError("引数が多すぎます");
		}
		const environment = parseEnvironment(values.env);
		process.stdout.write(
			await run(await resolveConnection(environment, process.env)),
		);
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

function commandFor(
	command: string | undefined,
	argument: string | undefined,
): (connection: D1Connection) => Promise<string> {
	switch (command) {
		case "add": {
			if (argument === undefined) {
				throw new UsageError("フィードの URL を指定してください");
			}
			return (connection) => add(connection, argument);
		}
		case "list":
			return list;
		case "remove": {
			const id = parseId(argument);
			return (connection) => remove(connection, id);
		}
		case "pause": {
			const id = parseId(argument);
			return (connection) => setPaused(connection, id, true);
		}
		case "resume": {
			const id = parseId(argument);
			return (connection) => setPaused(connection, id, false);
		}
		default:
			throw new UsageError(
				command === undefined
					? "サブコマンドを指定してください"
					: `知らないサブコマンドです: ${command}`,
			);
	}
}

async function add(connection: D1Connection, url: string): Promise<string> {
	const { feed, url: finalUrl } = await fetchFeedFollowingRedirects(url);
	// 同じ URL の購読は、テーブルの UNIQUE で足されない。足されなかったときは、既存の購読を伝える
	const [inserted] = await query(connection, {
		// 作品名が空なら保存しない（Worker の recordChecked と同じ扱い）
		sql: `INSERT INTO subscriptions (feed_url, title) VALUES (?, NULLIF(?, ''))
			ON CONFLICT (feed_url) DO NOTHING
			RETURNING id`,
		params: [finalUrl, feed.title],
	});
	if (inserted === undefined) {
		const [existing] = await query(connection, {
			sql: "SELECT id, title FROM subscriptions WHERE feed_url = ?",
			params: [finalUrl],
		});
		throw new Error(
			`すでに購読しています: [${existing?.id}] ${existing?.title ?? ""}\n${INDENT}${finalUrl}`,
		);
	}
	const id = String(inserted.id);
	// 今ある記事を記録し、初めての確認をここで済ませる。Worker の最初の確認に任せると、足してから最初の確認までに
	// 出た記事も「今ある記事」として記録され、通知されないため。公開日が未来の記事は、公開された後に通知するので記録しない。
	// 購読を足すのと別のリクエストになるので、ここで失敗しても initialized_at は空のまま残り、Worker の最初の確認が記録する
	const entries = publishedEntries(feed.entries, new Date());
	await batch(connection, [
		...entries.map((entry) => ({
			sql: "INSERT OR IGNORE INTO seen_entries (subscription_id, entry_id) VALUES (?, ?)",
			params: [id, entry.id],
		})),
		{
			sql: "UPDATE subscriptions SET initialized_at = ? WHERE id = ?",
			params: [new Date().toISOString(), id],
		},
	]);
	const lines = [
		`購読しました: [${inserted.id}] ${feed.title || NO_TITLE}`,
		`${INDENT}${finalUrl}`,
		`${INDENT}今ある記事を記録しました: ${describeRecorded(entries)}`,
	];
	if (finalUrl !== url) {
		lines.push(`リダイレクトをたどりました: ${url} → ${finalUrl}`);
	}
	return `${lines.join("\n")}\n`;
}

async function list(connection: D1Connection): Promise<string> {
	const rows = (await query(connection, {
		sql: "SELECT id, feed_url, title, paused, last_checked_at, last_error FROM subscriptions ORDER BY id",
	})) as Row[];
	if (rows.length === 0) {
		return "購読はありません\n";
	}
	return rows.map(formatRow).join("\n");
}

async function remove(connection: D1Connection, id: number): Promise<string> {
	// 見つけた記事と未送信は、ON DELETE CASCADE で一緒に消える
	const [row] = await query(connection, {
		sql: "DELETE FROM subscriptions WHERE id = ? RETURNING id, title, feed_url",
		params: [String(id)],
	});
	if (row === undefined) {
		throw new Error(`ID ${id} の購読はありません`);
	}
	return `消しました: [${row.id}] ${row.title ?? ""}\n${INDENT}${row.feed_url}\n`;
}

async function setPaused(
	connection: D1Connection,
	id: number,
	paused: boolean,
): Promise<string> {
	const [row] = await query(connection, {
		sql: "UPDATE subscriptions SET paused = ? WHERE id = ? RETURNING id, title",
		params: [paused ? "1" : "0", String(id)],
	});
	if (row === undefined) {
		throw new Error(`ID ${id} の購読はありません`);
	}
	const action = paused ? "一時停止しました" : "再開しました";
	return `${action}: [${row.id}] ${row.title ?? ""}\n`;
}

function describeRecorded(entries: FeedEntry[]): string {
	// 公開日のない記事は、いつのものか分からないので、最新を選ぶときには使わない
	const latest = entries
		.filter((e) => e.publishedAt !== null)
		.reduce<FeedEntry | undefined>(
			(a, b) =>
				a === undefined || (b.publishedAt ?? 0) > (a.publishedAt ?? 0) ? b : a,
			undefined,
		);
	return latest === undefined
		? `${entries.length} 件`
		: `${entries.length} 件（最新: ${latest.title}）`;
}

function parseId(value: string | undefined): number {
	if (value === undefined || !/^\d+$/.test(value)) {
		throw new UsageError("購読の ID（数）を指定してください");
	}
	return Number(value);
}

function formatRow(row: Row): string {
	const title = row.title ?? NO_TITLE;
	const lines = [
		`[${row.id}] ${title}${row.paused ? "（一時停止中）" : ""}`,
		`${INDENT}${row.feed_url}`,
		`${INDENT}最後の確認: ${row.last_checked_at === null ? "まだ確認していません" : formatDate(new Date(row.last_checked_at))}`,
	];
	if (row.last_error !== null) {
		lines.push(`${INDENT}直近のエラー: ${row.last_error}`);
	}
	return `${lines.join("\n")}\n`;
}
