import { afterEach, beforeEach, expect, test } from "vitest";
import { FeedParseError } from "../src/feed.ts";
import { FeedFetchError, fetchFeed } from "../src/fetch-feed.ts";
import { createMockFeeds, type MockFeeds } from "./support/mock-feeds.ts";
import { type Server, serve } from "./support/serve.ts";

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
	await expect(result).rejects.toThrow("/feeds/gigaviewer.xml");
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
