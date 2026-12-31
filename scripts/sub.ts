// 購読を追加・一覧・削除・一時停止・再開し、すぐに確認させる（npm run sub -- <サブコマンド> --env <dev|prod>）。
// Cloudflare の REST API を呼ぶ。接続先は --env で決める（scripts/d1-api.ts の resolveConnection）

import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { describeError } from "../src/describe-error.ts";
import type { FeedEntry } from "../src/feed.ts";
import { fetchFeedFollowingRedirects } from "../src/fetch-feed.ts";
import { publishedEntries } from "../src/new-entries.ts";
import { isUsageError, UsageError } from "./cli-args.ts";
import { type Environment, parseEnvironment } from "./cloudflare-api.ts";
import {
	batch,
	type D1Connection,
	query,
	resolveConnection,
} from "./d1-api.ts";
import { formatDate } from "./format-date.ts";
import { pushCheck } from "./queue-api.ts";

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
  npm run sub -- resume <ID> --env <dev|prod>
  npm run sub -- check <ID> --env <dev|prod>`;

const INDENT = "    ";

const NO_TITLE = "（作品名はまだありません）";

const COLUMNS = "id, feed_url, title, paused, last_checked_at, last_error";

const DEFAULT_CHECK_TIMEOUT_MS = 60_000;

const DEFAULT_CHECK_POLL_INTERVAL_MS = 1_000;

// テストから main を直接呼べるように、コマンドとして起動したときだけ動かす
// mutator-disable: test/sub.test.ts が子プロセスで起動して確かめている（変異は子プロセスに伝わらない）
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
		const [command, argument, ...rest] = positionals;
		// 接続先を決める前に引数を確かめる（SSM を読んでから引数の誤りに気づかないように）
		const run = commandFor(command, argument);
		// 余分な引数を捨てると、一部だけを処理したことに気づけない（add に URL を2つ渡したときなど）
		if (rest.length > 0 || (command === "list" && argument !== undefined)) {
			throw new UsageError("引数が多すぎます");
		}
		const environment = parseEnvironment(values.env);
		process.stdout.write(
			await run(await resolveConnection(environment, process.env), environment),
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
): (connection: D1Connection, environment: Environment) => Promise<string> {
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
		case "check": {
			const id = parseId(argument);
			return (connection, environment) => check(connection, environment, id);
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
	// 取得した後の時刻にすると、取得中に公開された記事が、購読を始める前の記事とみなされて通知されなくなる
	const subscribedAt = new Date();
	const { feed, url: finalUrl } = await fetchFeedFollowingRedirects(url);
	const [existing] = await query(connection, {
		sql: "SELECT id, title FROM subscriptions WHERE feed_url = ?",
		params: [finalUrl],
	});
	if (existing !== undefined) {
		// 既存の購読の記録には手を付けない（未送信の記事を通知済みとして扱わないため）
		throw new Error(
			`すでに購読しています: [${existing.id}] ${existing.title ?? ""}\n${INDENT}${finalUrl}`,
		);
	}
	// 購読を足し、今ある記事を記録して、初めての確認をここで済ませる。Worker の最初の確認に任せると、足してから
	// 最初の確認までに出た記事も「今ある記事」として記録され、通知されないため。公開日が未来の記事は、公開された後に
	// 通知するので記録しない。
	// 1つの batch で送るのは、途中で失敗したときに購読ごと巻き戻し、add をやり直すだけで済むようにするため。
	// 記録の文は、購読の ID を feed_url から引く。ON CONFLICT を付けないのは、先の確認の後に同じ URL が足されていたら、
	// 既存の購読に記録せず、UNIQUE の違反で全体を失敗させるため
	const entries = publishedEntries(feed.entries, subscribedAt);
	const [inserted] = await batch(connection, [
		{
			sql: `INSERT INTO subscriptions (feed_url, title, initialized_at)
				VALUES (?, NULLIF(?, ''), ?)
				RETURNING id`,
			params: [finalUrl, feed.title, subscribedAt.toISOString()],
		},
		...entries.map((entry) => ({
			sql: `INSERT OR IGNORE INTO seen_entries (subscription_id, entry_id)
				SELECT id, ? FROM subscriptions WHERE feed_url = ?`,
			params: [entry.id, finalUrl],
		})),
	]);
	const lines = [
		`購読しました: [${inserted?.[0]?.id}] ${feed.title || NO_TITLE}`,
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
		sql: `SELECT ${COLUMNS} FROM subscriptions ORDER BY id`,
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

// フィードの取得は、手元ではなく Worker にさせる。手元から取得できても、Worker からは拒否されることがあるため
async function check(
	connection: D1Connection,
	environment: Environment,
	id: number,
): Promise<string> {
	const row = await findRow(connection, id);
	if (row.paused) {
		// Worker は一時停止中の購読を確認しないので、積んでも終わりを待ち続けることになる
		throw new Error(
			`一時停止中です: [${id}] ${row.title ?? ""}\n${INDENT}resume で再開してから確認してください`,
		);
	}
	await pushCheck(connection, environment, {
		subscriptionId: id,
		scheduledTime: new Date().toISOString(),
	});
	const checked = await waitForCheck(connection, row);
	if (checked.last_error !== null) {
		throw new Error(`確認に失敗しました\n${formatRow(checked).trimEnd()}`);
	}
	return `確認しました\n${formatRow(checked)}`;
}

async function waitForCheck(
	connection: D1Connection,
	before: Row,
): Promise<Row> {
	// テストで、待ち時間を短くするため
	const timeoutMs =
		Number(process.env.CHECK_TIMEOUT_MS) || DEFAULT_CHECK_TIMEOUT_MS;
	const intervalMs =
		Number(process.env.CHECK_POLL_INTERVAL_MS) ||
		DEFAULT_CHECK_POLL_INTERVAL_MS;
	const deadline = Date.now() + timeoutMs;
	// mutator-disable-next-line EqualityOperator: 期限とちょうど同じ時刻に、もう1回確かめるかだけの違いになる
	while (Date.now() < deadline) {
		await sleep(intervalMs);
		const row = await findRow(connection, before.id);
		// 積んだ時刻とは比べない。毎時の確認は Cron の予定の時刻（毎時5分ちょうど）を書くので、直後に重なると、
		// 積んだ時刻より前の日時に書き換わり、終わったことに気づけないため
		if (row.last_checked_at !== before.last_checked_at) {
			return row;
		}
	}
	throw new Error(
		`${timeoutMs / 1000} 秒待ちましたが、確認が終わりませんでした。Queue には積んだので、後で終わることがあります。list で最後の確認の日時を見てください`,
	);
}

async function findRow(connection: D1Connection, id: number): Promise<Row> {
	const [row] = (await query(connection, {
		sql: `SELECT ${COLUMNS} FROM subscriptions WHERE id = ?`,
		params: [String(id)],
	})) as Row[];
	if (row === undefined) {
		throw new Error(`ID ${id} の購読はありません`);
	}
	return row;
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
