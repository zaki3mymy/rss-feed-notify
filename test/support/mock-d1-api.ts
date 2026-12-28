import { DatabaseSync } from "node:sqlite";

export type MockD1Api = {
	handle: (request: Request) => Promise<Response>;
	// テストで、マイグレーションの前の状態を作ったり、結果を確かめたりするため
	db: DatabaseSync;
	requests: unknown[];
	// 次のリクエストに、D1 ではなくゲートウェイが返すような HTML のエラーを返す
	failNextWithGatewayError: () => void;
};

type Query = { sql: string; params?: string[] };

export const ACCOUNT_ID = "test-account";
export const DATABASE_ID = "test-database";
export const API_TOKEN = "test-token";

// D1 の REST API（POST /accounts/{account_id}/d1/database/{database_id}/query）を、ローカルの SQLite でまねる。
// batch の文は、Worker の batch() と同じく1つのトランザクションで実行し、どれかが失敗したらすべて巻き戻す。
// REST API が同じく巻き戻すかはドキュメントに書かれていないので、本物の D1 で確かめる（docs/DESIGN.md の「マイグレーション」）
export function createMockD1Api(): MockD1Api {
	const db = new DatabaseSync(":memory:");
	// D1 は外部キーの制約を常に検査する
	db.exec("PRAGMA foreign_keys = ON");
	const requests: unknown[] = [];
	let gatewayError = false;

	async function handle(request: Request): Promise<Response> {
		if (gatewayError) {
			gatewayError = false;
			return new Response("<html><body>502 Bad Gateway</body></html>", {
				status: 502,
				headers: { "content-type": "text/html" },
			});
		}
		const path = new URL(request.url).pathname;
		if (
			request.method !== "POST" ||
			path !== `/accounts/${ACCOUNT_ID}/d1/database/${DATABASE_ID}/query`
		) {
			return failure(404, 7003, "No route for the URI");
		}
		if (request.headers.get("authorization") !== `Bearer ${API_TOKEN}`) {
			return failure(401, 10000, "Authentication error");
		}
		const body = (await request.json()) as Query & { batch?: Query[] };
		requests.push(body);
		const queries = body.batch ?? [body];
		db.exec("BEGIN");
		try {
			const result = queries.map((query) => ({
				results: run(db, query),
				success: true,
			}));
			db.exec("COMMIT");
			return Response.json({ result, success: true, errors: [], messages: [] });
		} catch (error) {
			db.exec("ROLLBACK");
			return failure(400, 7500, (error as Error).message);
		}
	}

	return {
		handle,
		db,
		requests,
		failNextWithGatewayError: () => {
			gatewayError = true;
		},
	};
}

function run(db: DatabaseSync, query: Query): unknown[] {
	// パラメータのない SQL は、マイグレーションのファイルのように複数の文を含むことがあるので、まとめて実行する
	if (query.params === undefined && !/^\s*select/i.test(query.sql)) {
		db.exec(query.sql);
		return [];
	}
	return db.prepare(query.sql).all(...(query.params ?? []));
}

function failure(status: number, code: number, message: string): Response {
	return Response.json(
		{ result: null, success: false, errors: [{ code, message }], messages: [] },
		{ status },
	);
}
