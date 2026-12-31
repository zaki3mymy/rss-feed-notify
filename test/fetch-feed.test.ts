import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FeedParseError } from "../src/feed.ts";
import {
	FeedFetchError,
	fetchFeed,
	fetchFeedFollowingRedirects,
} from "../src/fetch-feed.ts";
import { createMockFeeds, type MockFeeds } from "./support/mock-feeds.ts";
import { type Server, serve } from "./support/serve.ts";

function encodingUrl(
	header: string | null,
	declaration: string | null,
): string {
	const url = new URL("/encoding", server.url);
	if (header !== null) url.searchParams.set("header", header);
	if (declaration !== null) url.searchParams.set("declaration", declaration);
	return url.href;
}

let mock: MockFeeds;
let server: Server;

beforeEach(async () => {
	mock = createMockFeeds();
	server = await serve(mock.handle);
});

afterEach(async () => {
	await server.close();
});

test("フィードを HTTP で取得して解析する", async () => {
	const feed = await fetchFeed(`${server.url}/feeds/gigaviewer.xml`);

	expect(feed.title).toBe("となりのサンプル（作品A）");
	expect(feed.entries.map((e) => e.id)).toEqual([
		"giga_sample:episode:1002",
		"giga_sample:episode:1001",
	]);
});

test("User-Agent に rss-feed-notify を付けて取得する（オーナーを特定できる情報は送らない）", async () => {
	await fetchFeed(`${server.url}/feeds/gigaviewer.xml`);

	expect(mock.requests[0]?.headers.get("user-agent")).toBe("rss-feed-notify");
});

test("200 番台以外の応答は、ステータスコードを含む FeedFetchError にする", async () => {
	const result = fetchFeed(`${server.url}/status/503`);

	await expect(result).rejects.toThrow(FeedFetchError);
	await expect(result).rejects.toThrow("503");
});

test("リダイレクトはたどらず、移転先を含む FeedFetchError にする（1件の取得に使うリクエストを1回にするため）", async () => {
	const result = fetchFeed(`${server.url}/redirect`);

	await expect(result).rejects.toThrow(FeedFetchError);
	await expect(result).rejects.toThrow(`${server.url}/feeds/gigaviewer.xml`);
	expect(mock.requests.map((r) => new URL(r.url).pathname)).toEqual([
		"/redirect",
	]);
});

test("移転先が URL として解釈できなくても、Location の値をそのまま含む FeedFetchError にする", async () => {
	const result = fetchFeed(`${server.url}/redirect-invalid`);

	await expect(result).rejects.toThrow(FeedFetchError);
	await expect(result).rejects.toThrow("http://[");
});

test("ないフィードを指定すると、404 の FeedFetchError にする（モックがエラーで止まらない）", async () => {
	const result = fetchFeed(`${server.url}/feeds/missing.xml`, {
		timeoutMs: 1_000,
	});

	await expect(result).rejects.toThrow(FeedFetchError);
	await expect(result).rejects.toThrow("404");
});

test("Location のない 3xx は、ステータスコードを含む FeedFetchError にする", async () => {
	const result = fetchFeed(`${server.url}/status/300`);

	await expect(result).rejects.toThrow(FeedFetchError);
	await expect(result).rejects.toThrow("300");
});

test("URL として解釈できない文字列は、FeedFetchError にする", async () => {
	await expect(fetchFeed("not a url")).rejects.toThrow(FeedFetchError);
});

test("時間内に応答がなければ、FeedFetchError にする", async () => {
	await expect(
		fetchFeed(`${server.url}/slow`, { timeoutMs: 100 }),
	).rejects.toThrow(FeedFetchError);
});

test("ヘッダーの後、本文が時間内に届ききらなければ、FeedFetchError にする", async () => {
	await expect(
		fetchFeed(`${server.url}/slow-body`, { timeoutMs: 100 }),
	).rejects.toThrow(FeedFetchError);
});

test("接続できなければ、FeedFetchError にする", async () => {
	const url = `${server.url}/feeds/gigaviewer.xml`;
	await server.close();

	await expect(fetchFeed(url)).rejects.toThrow(FeedFetchError);
});

test("フィードではない応答は、FeedParseError にする", async () => {
	await expect(fetchFeed(`${server.url}/html`)).rejects.toThrow(FeedParseError);
});

test("記事の相対の URL を、フィードの URL を基準に絶対の URL にする", async () => {
	const feed = await fetchFeed(`${server.url}/feeds/atom-relative.xml`);

	expect(feed.entries.map((e) => e.url)).toEqual([
		`${server.url}/entries/1`,
		`${server.url}/feeds/entries/2`,
		"https://other.example.com/entries/3",
	]);
});

describe("文字コード", () => {
	test.each([
		["Content-Type も宣言も UTF-8", "utf-8", "UTF-8"],
		["どちらも書かれていない（XML の既定の UTF-8）", null, null],
		["宣言だけが UTF-8", null, "utf-8"],
		[
			"Content-Type が UTF-8 なら、宣言が Shift_JIS でも Content-Type を優先する",
			"UTF-8",
			"Shift_JIS",
		],
		["US-ASCII は UTF-8 の一部なので読む", "us-ascii", null],
	])("%s なら読む", async (_, header, declaration) => {
		const feed = await fetchFeed(encodingUrl(header, declaration));

		expect(feed.entries).toHaveLength(1);
	});

	test.each([
		["Content-Type が Shift_JIS", "Shift_JIS", null],
		["Content-Type がなく、宣言が EUC-JP", null, "EUC-JP"],
	])(
		"%s なら、文字化けした通知を送らないよう FeedParseError にする",
		async (_, header, declaration) => {
			const result = fetchFeed(encodingUrl(header, declaration));

			await expect(result).rejects.toThrow(FeedParseError);
			await expect(result).rejects.toThrow(header ?? declaration ?? "");
		},
	);
});

describe("文字コードの書き方", () => {
	const RSS =
		"<rss><channel><title>作品</title><item><link>https://example.com/1</link></item></channel></rss>";

	function fetchBody(body: string, contentType = "application/xml") {
		return fetchFeed("https://feeds.test/feed", {
			fetch: async () =>
				new Response(body, { headers: { "content-type": contentType } }),
		});
	}

	test.each(["text/xml; Charset=Shift_JIS", 'text/xml; charset = "Shift_JIS"'])(
		"Content-Type が %s でも、文字コードを読み取る",
		async (contentType) => {
			await expect(fetchBody(RSS, contentType)).rejects.toThrow("Shift_JIS");
		},
	);

	test.each([
		["= の前後に空白がある", '<?xml version="1.0" encoding = "Shift_JIS"?>'],
		["前に改行がある", '\n<?xml version="1.0" encoding="Shift_JIS"?>'],
		["大文字で書かれている", '<?XML VERSION="1.0" ENCODING="Shift_JIS"?>'],
	])("宣言が%sときも、文字コードを読み取る", async (_, declaration) => {
		await expect(fetchBody(declaration + RSS)).rejects.toThrow("Shift_JIS");
	});

	test("記事の中にある XML の宣言は、フィードの文字コードと取り違えない", async () => {
		const item =
			'<item><title><![CDATA[<?xml version="1.0" encoding="Shift_JIS"?>]]></title><link>https://example.com/1</link></item>';

		const feed = await fetchBody(
			`<rss><channel><title>作品</title>${item}</channel></rss>`,
		);

		expect(feed.entries).toHaveLength(1);
	});
});

test("記事の URL が解釈できなければ、そのまま残す（ほかの記事まで読めなくならないように）", async () => {
	const feed = await fetchFeed("https://feeds.test/feed", {
		fetch: async () =>
			new Response(
				"<rss><channel><item><link>http://[</link></item><item><link>/2</link></item></channel></rss>",
			),
	});

	expect(feed.entries.map((e) => e.url)).toEqual([
		"http://[",
		"https://feeds.test/2",
	]);
});

test("購読を追加するときは、リダイレクトをたどり、最終の URL とフィードを返す", async () => {
	const result = await fetchFeedFollowingRedirects(`${server.url}/redirect`);

	expect(result.url).toBe(`${server.url}/feeds/gigaviewer.xml`);
	expect(result.feed.title).toBe("となりのサンプル（作品A）");
});

test("リダイレクトがなければ、渡した URL をそのまま返す", async () => {
	const result = await fetchFeedFollowingRedirects(
		`${server.url}/feeds/gigaviewer.xml`,
	);

	expect(result.url).toBe(`${server.url}/feeds/gigaviewer.xml`);
});

test("Location のある 300 も、移転として扱う", async () => {
	const result = fetchFeed("https://feeds.test/feed", {
		fetch: async () =>
			new Response(null, {
				status: 300,
				headers: { location: "https://feeds.test/moved" },
			}),
	});

	await expect(result).rejects.toThrow("移転先 https://feeds.test/moved");
});

test.each([
	[200, true],
	[400, false],
	[404, false],
])(
	"Location があっても、3xx でない応答（%d）は移転として扱わない",
	async (status, ok) => {
		const result = fetchFeed("https://feeds.test/feed", {
			fetch: async () =>
				new Response("<rss><channel><title>作品</title></channel></rss>", {
					status,
					headers: { location: "https://feeds.test/moved" },
				}),
		});

		if (ok) {
			expect((await result).title).toBe("作品");
		} else {
			await expect(result).rejects.toThrow(
				`取得できません（ステータスコード ${status}）`,
			);
		}
	},
);
