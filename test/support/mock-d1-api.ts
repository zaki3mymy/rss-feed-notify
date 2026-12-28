import { DatabaseSync } from "node:sqlite";

export type MockD1Api = {
	handle: (request: Request) => Promise<Response>;
	// テストで、マイグレーションの前の状態を作ったり、結果を確かめたりするため
	db: DatabaseSync;
	requests: unknown[];
	// 次のリクエストに、D1 ではなくゲートウェイが返すような HTML のエラーを返す
	failNextWithGatewayError: () => void;
	// 次の batch を、すべての文を実行した後に失敗させる（巻き戻ることを確かめるため。本物の D1 も巻き戻る）
	failNextBatch: () => void;
};

type Query = { sql: string; params?: string[] };

export const ACCOUNT_ID = "test-account";
export const DATABASE_ID = "test-database";
// dev の D1 の名前。prod の D1（prod-rss-feed-notify）は作らない
export const DATABASE_NAME = "dev-rss-feed-notify";
export const API_TOKEN = "test-token";

// D1 の REST API（POST /accounts/{account_id}/d1/database/{database_id}/query）を、ローカルの SQLite でまねる。
// batch の文は1つのトランザクションで実行し、どれかが失敗したらすべて巻き戻す。
// 本物の D1 の REST API も巻き戻すことを、dev で確かめた（docs/DESIGN.md の「マイグレーション」）
export function createMockD1Api(): MockD1Api {
	const db = new DatabaseSync(":memory:");
	// D1 は外部キーの制約を常に検査する
	db.exec("PRAGMA foreign_keys = ON");
	const requests: unknown[] = [];
	let gatewayError = false;
	let batchError = false;

	async function handle(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (
			request.method === "GET" &&
			url.pathname === `/accounts/${ACCOUNT_ID}/d1/database`
		) {
			return listDatabases(request, url.searchParams.get("name") ?? "");
		}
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
			if (body.batch !== undefined && batchError) {
				batchError = false;
				throw new Error("D1_ERROR: mock batch failure");
			}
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
		failNextBatch: () => {
			batchError = true;
		},
	};
}

// 名前での絞り込みは、部分一致として返す。名前の一部が同じ別の D1 を先に返し、
// CLI が完全に一致するものだけを選ぶことを確かめる（選び間違えると、どのテストも別の D1 を操作して失敗する）
function listDatabases(request: Request, name: string): Response {
	if (request.headers.get("authorization") !== `Bearer ${API_TOKEN}`) {
		return failure(401, 10000, "Authentication error");
	}
	const databases = [
		{ uuid: "another-database", name: `${DATABASE_NAME}-backup` },
		{ uuid: DATABASE_ID, name: DATABASE_NAME },
	];
	return Response.json({
		result: databases.filter((d) => d.name.includes(name)),
		success: true,
		errors: [],
		messages: [],
	});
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
