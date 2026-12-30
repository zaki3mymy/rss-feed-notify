// D1 の REST API（Query D1 Database）を呼ぶ。マイグレーションと、購読を管理する CLI が使う。
// wrangler を使わないのは、D1 の ID などを wrangler の設定と Terraform の両方に書くことになるため（docs/DESIGN.md）

import {
	APP_NAMES,
	type CloudflareAccount,
	type Environment,
	request,
	resolveAccount,
} from "./cloudflare-api.ts";

export type D1Query = { sql: string; params?: string[] };

export type D1Connection = CloudflareAccount & { databaseId: string };

type QueryResult = { results?: Record<string, unknown>[] }[];

// 接続先を、アカウントと D1 の名前から決める。
// D1 の ID は環境ごとに違うので、環境変数では受けず、必ず --env の名前で探す。別の環境の ID がシェルに残っていても、
// --env と違う環境を操作しないようにするため
export async function resolveConnection(
	environment: Environment,
	env: NodeJS.ProcessEnv,
): Promise<D1Connection> {
	const account = await resolveAccount(env);
	const databaseId = await findDatabaseId(account, APP_NAMES[environment]);
	return { ...account, databaseId };
}

// 1つの文を実行し、結果の行を返す
export async function query(
	connection: D1Connection,
	statement: D1Query,
): Promise<Record<string, unknown>[]> {
	const [result] = await queryRequest(connection, statement);
	return result?.results ?? [];
}

// 複数の文を1回のリクエストで実行し、文ごとの結果の行を返す。
// 途中の文が失敗すると、前の文も巻き戻る（docs/DESIGN.md の「マイグレーション」）
export async function batch(
	connection: D1Connection,
	statements: D1Query[],
): Promise<Record<string, unknown>[][]> {
	const results = await queryRequest(connection, { batch: statements });
	return results.map((result) => result.results ?? []);
}

function queryRequest(
	connection: D1Connection,
	body: D1Query | { batch: D1Query[] },
): Promise<QueryResult> {
	return request<QueryResult>(
		connection,
		`/d1/database/${connection.databaseId}/query`,
		{ method: "POST", body: JSON.stringify(body) },
	);
}

async function findDatabaseId(
	account: CloudflareAccount,
	name: string,
): Promise<string> {
	const databases = await request<{ uuid: string; name: string }[]>(
		account,
		`/d1/database?name=${encodeURIComponent(name)}`,
		{ method: "GET" },
	);
	// 名前での絞り込みは、名前の一部が同じものも返しうる（dev-rss-feed-notify で探すと dev-rss-feed-notify-backup も返るなど）。
	// 別の D1 を操作しないよう、完全に一致するものだけを使う
	const found = databases.find((d) => d.name === name);
	if (found === undefined) {
		throw new Error(`D1 のデータベース ${name} が見つかりません`);
	}
	return found.uuid;
}
