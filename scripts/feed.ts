// フィードを取得し、作品名と記事を表示する（npm run feed -- <URL>）。
// 購読する前に、そのフィードを読めるかを手で確かめるため

import { describeError } from "../src/describe-error.ts";
import type { Feed, FeedEntry } from "../src/feed.ts";
import { fetchFeed } from "../src/fetch-feed.ts";

const USAGE = "使い方: npm run feed -- <URL>";

// 「2026-11-13 12:00」と同じ表示の幅（半角 16 文字）にそろえる。全角の 5 文字は半角 10 文字分
const NO_DATE = `公開日なし${" ".repeat(6)}`;

const DATE_FORMAT = new Intl.DateTimeFormat("en-CA", {
	timeZone: "Asia/Tokyo",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
});

process.exitCode = await main(process.argv.slice(2));

async function main(args: string[]): Promise<number> {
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

function formatDate(date: Date): string {
	const part = Object.fromEntries(
		DATE_FORMAT.formatToParts(date).map(({ type, value }) => [type, value]),
	);
	return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}`;
}
