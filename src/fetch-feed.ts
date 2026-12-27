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
	return parseFeed(await download(url, timeoutMs));
}

// タイムアウトは本文を読み終えるまで効き、ヘッダーの後に本文が途切れることもあるので、本文を読み終えるまでを取得とする
async function download(url: string, timeoutMs: number): Promise<string> {
	let response: Response;
	let body: string;
	try {
		response = await fetch(url, {
			headers: { "user-agent": USER_AGENT },
			// Workers ではリダイレクトの先へのリクエストも、1回の実行の上限（50回）に数えられる。
			// たどると、1件の取得に使う回数が決まらず、通知の送信まで上限で失敗しうるので、たどらない
			redirect: "manual",
			signal: AbortSignal.timeout(timeoutMs),
		});
		body = await response.text();
	} catch (error) {
		throw new FeedFetchError(`取得できません: ${url}`, { cause: error });
	}
	const location = response.headers.get("location");
	if (location !== null && response.status >= 300 && response.status < 400) {
		// 相対の Location は絶対の URL にして見せる。解釈できない値は、そのまま見せる
		const target = URL.canParse(location, url)
			? new URL(location, url).href
			: location;
		throw new FeedFetchError(
			`移転しています（ステータスコード ${response.status}、移転先 ${target}）: ${url}`,
		);
	}
	if (!response.ok) {
		throw new FeedFetchError(
			`取得できません（ステータスコード ${response.status}）: ${url}`,
		);
	}
	return body;
}
