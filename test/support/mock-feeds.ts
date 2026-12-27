import { existsSync, readFileSync } from "node:fs";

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
// - /slow-body：ヘッダーと本文の最初だけをすぐに返し、残りを SLOW_RESPONSE_MS 後に返す
// - /redirect：/feeds/gigaviewer.xml への 301
// - /redirect-invalid：URL として解釈できない Location の 301
// - /html：フィードではない HTML
// - /encoding?header=<文字コード>&declaration=<文字コード>：Content-Type の charset と XML の宣言の encoding を指定したフィード（省略したものは付けない）
export function createMockFeeds(): MockFeeds {
	const requests: Request[] = [];
	return {
		requests,
		handle: async (request) => {
			requests.push(request);
			return respond(new URL(request.url));
		},
	};
}

async function respond(url: URL): Promise<Response> {
	const [, kind, name] = url.pathname.split("/");
	switch (kind) {
		case "feeds":
			return feed(name ?? "");
		case "status":
			return new Response(null, { status: Number(name) });
		case "slow":
			await new Promise((resolve) => setTimeout(resolve, SLOW_RESPONSE_MS));
			return feed("gigaviewer.xml");
		case "slow-body":
			return slowBody(await feed("gigaviewer.xml").text());
		case "redirect":
			return new Response(null, {
				status: 301,
				headers: { location: "/feeds/gigaviewer.xml" },
			});
		case "redirect-invalid":
			return new Response(null, {
				status: 301,
				headers: { location: "http://[" },
			});
		case "encoding":
			return encodedFeed(
				url.searchParams.get("header"),
				url.searchParams.get("declaration"),
			);
		case "html":
			return new Response("<html><body>Not a feed</body></html>", {
				headers: { "content-type": "text/html; charset=utf-8" },
			});
		default:
			return new Response(null, { status: 404 });
	}
}

// 本文は ASCII だけにし、宣言した文字コードで読んでも同じ文字になるようにする（判定だけを確かめるため）
function encodedFeed(
	header: string | null,
	declaration: string | null,
): Response {
	const decl = declaration === null ? "" : ` encoding="${declaration}"`;
	const xml = `<?xml version="1.0"${decl}?><rss version="2.0"><channel><title>feed</title><item><title>1</title><link>https://example.com/1</link></item></channel></rss>`;
	const contentType =
		header === null
			? "application/rss+xml"
			: `application/rss+xml; charset=${header}`;
	return new Response(xml, { headers: { "content-type": contentType } });
}

function slowBody(xml: string): Response {
	const encoder = new TextEncoder();
	const half = Math.floor(xml.length / 2);
	const body = new ReadableStream<Uint8Array>({
		async start(controller) {
			controller.enqueue(encoder.encode(xml.slice(0, half)));
			await new Promise((resolve) => setTimeout(resolve, SLOW_RESPONSE_MS));
			controller.enqueue(encoder.encode(xml.slice(half)));
			controller.close();
		},
	});
	return new Response(body, {
		headers: { "content-type": "application/rss+xml; charset=utf-8" },
	});
}

function feed(name: string): Response {
	// パスに ../ を入れて fixtures の外を読まないよう、ファイル名だけを受け付ける
	if (!/^[\w-]+\.xml$/.test(name)) {
		return new Response(null, { status: 404 });
	}
	const path = new URL(`../fixtures/${name}`, import.meta.url);
	if (!existsSync(path)) {
		return new Response(null, { status: 404 });
	}
	const xml = readFileSync(path, "utf8");
	return new Response(xml, {
		headers: { "content-type": "application/rss+xml; charset=utf-8" },
	});
}
