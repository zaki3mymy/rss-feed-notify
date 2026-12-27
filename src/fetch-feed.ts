import { type Feed, parseFeed } from "./feed.ts";

export type FetchFeedOptions = {
	timeoutMs?: number;
};

// リポジトリの URL などを付けると、取得先のサイトにオーナーの GitHub のアカウント名が伝わるので、名前だけにする
const USER_AGENT = "rss-feed-notify";

const DEFAULT_TIMEOUT_MS = 10_000;

export class FeedFetchError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "FeedFetchError";
	}
}

// 取得できなければ FeedFetchError を、フィードとして読めなければ FeedParseError を投げる
export async function fetchFeed(
	url: string,
	{ timeoutMs = DEFAULT_TIMEOUT_MS }: FetchFeedOptions = {},
): Promise<Feed> {
	let response: Response;
	try {
		response = await fetch(url, {
			headers: { "user-agent": USER_AGENT },
			signal: AbortSignal.timeout(timeoutMs),
		});
	} catch (error) {
		throw new FeedFetchError(`取得できません: ${url}`, { cause: error });
	}
	if (!response.ok) {
		throw new FeedFetchError(
			`取得できません（ステータスコード ${response.status}）: ${url}`,
		);
	}
	return parseFeed(await response.text());
}
