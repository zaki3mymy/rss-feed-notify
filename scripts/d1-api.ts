// D1 の REST API（Query D1 Database）を呼ぶ。マイグレーションと、購読を管理する CLI が使う。
// wrangler を使わないのは、D1 の ID などを wrangler の設定と Terraform の両方に書くことになるため（docs/DESIGN.md）

export type D1Query = { sql: string; params?: string[] };

export type D1Connection = {
	apiToken: string;
	accountId: string;
	databaseId: string;
	baseUrl: string;
};

type QueryResponse = {
	success: boolean;
	errors: { code: number; message: string }[];
	result: { results?: Record<string, unknown>[] }[] | null;
};

const CONNECTION_ENV = [
	"CLOUDFLARE_API_TOKEN",
	"CLOUDFLARE_ACCOUNT_ID",
	"D1_DATABASE_ID",
] as const;

const DEFAULT_BASE_URL = "https://api.cloudflare.com/client/v4";

const MAX_ERROR_BODY_LENGTH = 200;

export class MissingEnvError extends Error {}

export function connectionFromEnv(env: NodeJS.ProcessEnv): D1Connection {
	const missing = CONNECTION_ENV.filter((name) => !env[name]);
	if (missing.length > 0) {
		throw new MissingEnvError(
			`環境変数 ${missing.join("・")} を設定してください`,
		);
	}
	return {
		apiToken: env.CLOUDFLARE_API_TOKEN as string,
		accountId: env.CLOUDFLARE_ACCOUNT_ID as string,
		databaseId: env.D1_DATABASE_ID as string,
		// テストでモックに向けるため
		baseUrl: env.CLOUDFLARE_API_BASE_URL || DEFAULT_BASE_URL,
	};
}

// 1つの文を実行し、結果の行を返す
export async function query(
	connection: D1Connection,
	statement: D1Query,
): Promise<Record<string, unknown>[]> {
	const [result] = await post(connection, statement);
	return result?.results ?? [];
}

// 複数の文を1回のリクエストで実行する
export async function batch(
	connection: D1Connection,
	statements: D1Query[],
): Promise<void> {
	await post(connection, { batch: statements });
}

async function post(
	connection: D1Connection,
	body: D1Query | { batch: D1Query[] },
): Promise<NonNullable<QueryResponse["result"]>> {
	const url = `${connection.baseUrl}/accounts/${connection.accountId}/d1/database/${connection.databaseId}/query`;
	const response = await fetch(url, {
		method: "POST",
		headers: {
			authorization: `Bearer ${connection.apiToken}`,
			"content-type": "application/json",
		},
		body: JSON.stringify(body),
	});
	const text = await response.text();
	let json: QueryResponse;
	try {
		json = JSON.parse(text) as QueryResponse;
	} catch {
		// ゲートウェイの障害などで、D1 の API の形でない応答が返ることがある。ステータスコードがないと、
		// 設定の誤りなのか一時的な障害なのかを見分けられないので、JSON の構文エラーをそのまま投げない
		throw new Error(
			`D1 の API が JSON でない応答を返しました（HTTP ${response.status}）: ${text.slice(0, MAX_ERROR_BODY_LENGTH)}`,
		);
	}
	if (!response.ok || !json.success || json.result === null) {
		const messages = json.errors.map((e) => `${e.message}（${e.code}）`);
		throw new Error(
			`D1 の API がエラーを返しました（HTTP ${response.status}）: ${messages.join("、")}`,
		);
	}
	return json.result;
}
