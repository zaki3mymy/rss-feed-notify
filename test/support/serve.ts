import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

export type Server = {
	url: string;
	close: () => Promise<void>;
};

// Fetch API の形のハンドラーを、localhost の HTTP サーバーで動かす。
// テストで fetch を差し替えずに、実際に HTTP で取得するところまで確かめるため
export async function serve(
	handle: (request: Request) => Promise<Response>,
): Promise<Server> {
	const server = createServer((req, res) => {
		void handle(toRequest(req)).then((response) => write(res, response));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${port}`,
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
	return new Request(`http://${req.headers.host}${req.url}`, {
		method: req.method,
		headers,
	});
}

async function write(res: ServerResponse, response: Response): Promise<void> {
	res.writeHead(response.status, Object.fromEntries(response.headers));
	res.end(Buffer.from(await response.arrayBuffer()));
}
