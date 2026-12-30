import { type Feed, FeedParseError, parseFeed } from "./feed.ts";

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export type FetchFeedOptions = {
	timeoutMs?: number;
	// Worker では、東京で動く取得用の Worker に取得させる（src/feed-fetcher.ts）
	fetch?: Fetch;
};

type Downloaded = {
	body: string;
	contentType: string;
	// リダイレクトをたどったときは、最終の URL
	url: string;
};

// リポジトリの URL などを付けると、取得先のサイトにオーナーの GitHub のアカウント名が伝わるので、名前だけにする
const USER_AGENT = "rss-feed-notify";

const DEFAULT_TIMEOUT_MS = 10_000;

// US-ASCII は UTF-8 の一部なので、UTF-8 として読んでも同じ文字になる
const UTF8_COMPATIBLE_ENCODINGS = new Set(["utf-8", "utf8", "us-ascii"]);

export class FeedFetchError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "FeedFetchError";
	}
}

// 取得できなければ FeedFetchError を、フィードとして読めなければ FeedParseError を投げる
export async function fetchFeed(
	url: string,
	{
		timeoutMs = DEFAULT_TIMEOUT_MS,
		fetch = globalThis.fetch,
	}: FetchFeedOptions = {},
): Promise<Feed> {
	return parse(await download(url, timeoutMs, "manual", fetch));
}

// 購読を追加するときに使う。リダイレクトをたどり、最終の URL も返す。
// 最終の URL を保存しておけば、Worker はリダイレクトをたどらずに取得できる（docs/DESIGN.md）
export async function fetchFeedFollowingRedirects(
	url: string,
	{
		timeoutMs = DEFAULT_TIMEOUT_MS,
		fetch = globalThis.fetch,
	}: FetchFeedOptions = {},
): Promise<{ feed: Feed; url: string }> {
	const downloaded = await download(url, timeoutMs, "follow", fetch);
	return { feed: parse(downloaded), url: downloaded.url };
}

function parse({ body, contentType, url }: Downloaded): Feed {
	assertUtf8(contentType, body);
	const feed = parseFeed(body);
	return {
		...feed,
		entries: feed.entries.map((entry) => ({
			...entry,
			url: absoluteUrl(entry.url, url),
		})),
	};
}

// タイムアウトは本文を読み終えるまで効き、ヘッダーの後に本文が途切れることもあるので、本文を読み終えるまでを取得とする
async function download(
	url: string,
	timeoutMs: number,
	redirect: "manual" | "follow",
	fetch: Fetch,
): Promise<Downloaded> {
	let response: Response;
	let body: string;
	try {
		response = await fetch(url, {
			headers: { "user-agent": USER_AGENT },
			// Workers ではリダイレクトの先へのリクエストも、1回の実行の上限（50回）に数えられる。
			// たどると、1件の取得に使う回数が決まらないので、Worker ではたどらない
			redirect,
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
	return {
		body,
		contentType: response.headers.get("content-type") ?? "",
		// response.url は、リダイレクトをたどらなかったときも、取得した URL になる
		url: response.url || url,
	};
}

// response.text() は常に UTF-8 として読む。ほかの文字コードを変換せずにエラーにするのは、
// 文字化けした通知を送るより、購読を追加するときに気づけるほうがよく、対象のサイトはどれも UTF-8 だから
function assertUtf8(contentType: string, body: string): void {
	// RFC 7303 のとおり、Content-Type の charset を XML の宣言より優先する
	const encoding =
		contentType.match(/charset\s*=\s*"?([^";\s]+)/i)?.[1] ??
		body.match(/^\s*<\?xml[^>]*\sencoding\s*=\s*["']([^"']+)["']/i)?.[1];
	if (
		encoding !== undefined &&
		!UTF8_COMPATIBLE_ENCODINGS.has(encoding.toLowerCase())
	) {
		throw new FeedParseError(
			`UTF-8 以外の文字コード（${encoding}）のフィードには対応していません`,
		);
	}
}

// Atom では、記事のリンクがフィードからの相対の URL のことがある。
// Atom の xml:base（相対の URL の基準を要素ごとに変える属性）は見ない。対象のサイトはどれも RSS で、
// xml:base を使うフィードはまれなので、要素ごとに基準を重ねて解決する処理を持たない
function absoluteUrl(entryUrl: string, feedUrl: string): string {
	return URL.canParse(entryUrl, feedUrl)
		? new URL(entryUrl, feedUrl).href
		: entryUrl;
}
