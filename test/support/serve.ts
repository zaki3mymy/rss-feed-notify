import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";

export type Server = {
	url: string;
	close: () => Promise<void>;
};

// Fetch API の形のハンドラーを、localhost の HTTP サーバーで動かす。
// テストで fetch を差し替えずに、実際に HTTP で取得するところまで確かめるため。
// port を省くと空いているポートを使う（テストを並べて動かしてもぶつからないため）
export async function serve(
	handle: (request: Request) => Promise<Response>,
	port = 0,
): Promise<Server> {
	const server = createServer((req, res) => {
		// ハンドラーが失敗しても応答を返す。返さないと、クライアントがタイムアウトまで待ち、
		// 未処理の拒否でテストやプロセスが原因の分かりにくい形で止まるため
		void handle(toRequest(req))
			.then((response) => write(res, response))
			.catch((error: unknown) => {
				console.error(error);
				if (!res.headersSent) {
					res.writeHead(500);
				}
				res.end();
			});
	});
	await new Promise<void>((resolve) =>
		server.listen(port, "127.0.0.1", resolve),
	);
	const address = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${address.port}`,
		close: () =>
			new Promise((resolve) => {
				// 応答を待たせているリクエスト（/slow）があっても、すぐに閉じる
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}

function toRequest(req: IncomingMessage): Request {
	const headers = new Headers();
	for (const [name, value] of Object.entries(req.headers)) {
		if (typeof value === "string") {
			headers.set(name, value);
		}
	}
	const hasBody = req.method !== "GET" && req.method !== "HEAD";
	return new Request(`http://${req.headers.host}${req.url}`, {
		method: req.method,
		headers,
		body: hasBody ? (Readable.toWeb(req) as ReadableStream) : undefined,
		// 本文をストリームで渡すときは、Fetch API の決まりで指定が要る
		duplex: "half",
	} as RequestInit);
}

// 本文を読み切ってからまとめて送ると、「ヘッダーの後に本文が遅れて届く」場合を再現できないので、届いた順に送る
async function write(res: ServerResponse, response: Response): Promise<void> {
	res.writeHead(response.status, Object.fromEntries(response.headers));
	res.flushHeaders();
	if (response.body) {
		for await (const chunk of response.body) {
			res.write(chunk);
		}
	}
	res.end();
}
