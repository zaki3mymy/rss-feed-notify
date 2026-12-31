// フィードを取得し、作品名と記事を表示する（npm run feed -- <URL>）。
// 購読する前に、そのフィードを読めるかを手で確かめるため

import { describeError } from "../src/describe-error.ts";
import type { Feed, FeedEntry } from "../src/feed.ts";
import { fetchFeed } from "../src/fetch-feed.ts";
import { formatDate } from "./format-date.ts";

const USAGE = "使い方: npm run feed -- <URL>";

// 「2026-11-13 12:00」と同じ表示の幅（半角 16 文字）にそろえる。全角の 5 文字は半角 10 文字分
const NO_DATE = `公開日なし${" ".repeat(6)}`;

// テストから main を直接呼べるように、コマンドとして起動したときだけ動かす
// mutator-disable: test/commands.test.ts が子プロセスで起動して確かめている（変異は子プロセスに伝わらない）
if (import.meta.main) {
	process.exitCode = await main(process.argv.slice(2));
}
// mutator-enable

export async function main(args: string[]): Promise<number> {
	const [url] = args;
	if (url === undefined) {
		console.error(USAGE);
		return 2;
	}
	try {
		process.stdout.write(format(await fetchFeed(url)));
		return 0;
	} catch (error) {
		console.error(describeError(error));
		return 1;
	}
}

function format(feed: Feed): string {
	const header = `作品名: ${feed.title}\n記事: ${feed.entries.length} 件\n`;
	return [header, ...feed.entries.map(formatEntry)].join("\n");
}

function formatEntry(entry: FeedEntry): string {
	const date = entry.publishedAt ? formatDate(entry.publishedAt) : NO_DATE;
	return `${date}  ${entry.title}\n  ${entry.url}\n  ID: ${entry.id}\n`;
}
