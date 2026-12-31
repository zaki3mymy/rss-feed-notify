import { DatabaseSync } from "node:sqlite";
import type { CheckMessage } from "../../src/dispatch.ts";

export type MockD1Api = {
	handle: (request: Request) => Promise<Response>;
	// テストで、マイグレーションの前の状態を作ったり、結果を確かめたりするため
	db: DatabaseSync;
	requests: unknown[];
	// Queue に積まれたメッセージ
	queued: unknown[];
	// Queue にメッセージが積まれたときに呼ぶ。Worker が確認した結果を、テストで D1 に書くため
	onQueued: (message: CheckMessage) => void;
	// 次のリクエストに、D1 ではなくゲートウェイが返すような HTML のエラーを返す
	failNextWithGatewayError: () => void;
	// 次に Queue に積むリクエストを失敗させる
	failNextPush: () => void;
	// 次の batch を、すべての文を実行した後に失敗させる（巻き戻ることを確かめるため。本物の D1 も巻き戻る）
	failNextBatch: () => void;
};

type Query = { sql: string; params?: string[] };

export const ACCOUNT_ID = "test-account";
export const DATABASE_ID = "test-database";
// dev の D1 の名前。prod の D1（prod-rss-feed-notify）は作らない
export const DATABASE_NAME = "dev-rss-feed-notify";
export const API_TOKEN = "test-token";

const QUEUE_ID = "test-queue";

// D1 の REST API（POST /accounts/{account_id}/d1/database/{database_id}/query）を、ローカルの SQLite でまねる。
// Queue に積む API（POST /accounts/{account_id}/queues/{queue_id}/messages）も、受け取るところだけをまねる。
// batch の文は1つのトランザクションで実行し、どれかが失敗したらすべて巻き戻す。
// 本物の D1 の REST API も巻き戻すことを、dev で確かめた（docs/DESIGN.md の「マイグレーション」）
export function createMockD1Api(): MockD1Api {
	const db = new DatabaseSync(":memory:");
	// D1 は外部キーの制約を常に検査する
	db.exec("PRAGMA foreign_keys = ON");
	const requests: unknown[] = [];
	const queued: unknown[] = [];
	let gatewayError = false;
	let batchError = false;
	let pushError = false;

	async function handle(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (
			request.method === "GET" &&
			url.pathname === `/accounts/${ACCOUNT_ID}/d1/database`
		) {
			return listDatabases(request, url.searchParams.get("name") ?? "");
		}
		if (url.pathname.startsWith(`/accounts/${ACCOUNT_ID}/queues`)) {
			return handleQueue(request, url.pathname);
		}
		if (gatewayError) {
			gatewayError = false;
			return new Response(
				`<html><body>502 Bad Gateway</body>${" ".repeat(1_000)}</html>`,
				{
					status: 502,
					headers: { "content-type": "text/html" },
				},
			);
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

	async function handleQueue(
		request: Request,
		path: string,
	): Promise<Response> {
		if (request.headers.get("authorization") !== `Bearer ${API_TOKEN}`) {
			return failure(401, 10000, "Authentication error");
		}
		const root = `/accounts/${ACCOUNT_ID}/queues`;
		if (request.method === "GET" && path === root) {
			return success([
				{ queue_id: "another-queue", queue_name: DATABASE_NAME },
				{ queue_id: QUEUE_ID, queue_name: `${DATABASE_NAME}-check` },
			]);
		}
		if (request.method === "POST" && path === `${root}/${QUEUE_ID}/messages`) {
			if (pushError) {
				pushError = false;
				return failure(500, 10002, "mock push failure");
			}
			const message = (await request.json()) as { body: CheckMessage };
			queued.push(message);
			api.onQueued(message.body);
			// 仕様では result を省略できるので、中身のない応答でも CLI が動くことを確かめる
			return success(null);
		}
		return failure(404, 7003, "No route for the URI");
	}

	const api: MockD1Api = {
		handle,
		db,
		requests,
		queued,
		onQueued: () => {},
		failNextWithGatewayError: () => {
			gatewayError = true;
		},
		failNextPush: () => {
			pushError = true;
		},
		failNextBatch: () => {
			batchError = true;
		},
	};
	return api;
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
	return success(databases.filter((d) => d.name.includes(name)));
}

function run(db: DatabaseSync, query: Query): unknown[] {
	// パラメータのない SQL は、マイグレーションのファイルのように複数の文を含むことがあるので、まとめて実行する
	if (query.params === undefined && !/^\s*select/i.test(query.sql)) {
		db.exec(query.sql);
		return [];
	}
	return db.prepare(query.sql).all(...(query.params ?? []));
}

function success(result: unknown): Response {
	return Response.json({ result, success: true, errors: [], messages: [] });
}

function failure(status: number, code: number, message: string): Response {
	return Response.json(
		{ result: null, success: false, errors: [{ code, message }], messages: [] },
		{ status },
	);
}
