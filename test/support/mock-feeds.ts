import { readFileSync } from "node:fs";

// Fetch API の形（Request を受けて Response を返す）にしておく。テストでは Node の HTTP サーバーに載せ、
// E2E では Miniflare の outboundService にそのまま渡せるようにするため

export type MockFeeds = {
	handle: (request: Request) => Promise<Response>;
	requests: Request[];
};

const SLOW_RESPONSE_MS = 1_000;

// パスで返すものを選ぶ
// - /feeds/<名前>：test/fixtures/<名前> のフィード
// - /status/<コード>：そのステータスコードの空の応答
// - /slow：SLOW_RESPONSE_MS 待ってから応答する（タイムアウトを確かめるため）
// - /html：フィードではない HTML
export function createMockFeeds(): MockFeeds {
	const requests: Request[] = [];
	return {
		requests,
		handle: async (request) => {
			requests.push(request);
			return respond(new URL(request.url).pathname);
		},
	};
}

async function respond(path: string): Promise<Response> {
	const [, kind, name] = path.split("/");
	switch (kind) {
		case "feeds":
			return feed(name ?? "");
		case "status":
			return new Response(null, { status: Number(name) });
		case "slow":
			await new Promise((resolve) => setTimeout(resolve, SLOW_RESPONSE_MS));
			return feed("gigaviewer.xml");
		case "html":
			return new Response("<html><body>Not a feed</body></html>", {
				headers: { "content-type": "text/html; charset=utf-8" },
			});
		default:
			return new Response(null, { status: 404 });
	}
}

function feed(name: string): Response {
	// パスに ../ を入れて fixtures の外を読まないよう、ファイル名だけを受け付ける
	if (!/^[\w-]+\.xml$/.test(name)) {
		return new Response(null, { status: 404 });
	}
	const xml = readFileSync(
		new URL(`../fixtures/${name}`, import.meta.url),
		"utf8",
	);
	return new Response(xml, {
		headers: { "content-type": "application/rss+xml; charset=utf-8" },
	});
}
