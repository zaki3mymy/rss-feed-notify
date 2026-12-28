// D1 の REST API（Query D1 Database）を呼ぶ。マイグレーションと、購読を管理する CLI が使う。
// wrangler を使わないのは、D1 の ID などを wrangler の設定と Terraform の両方に書くことになるため（docs/DESIGN.md）

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { UsageError } from "./cli-args.ts";

export type D1Query = { sql: string; params?: string[] };

export type D1Connection = {
	apiToken: string;
	accountId: string;
	databaseId: string;
	baseUrl: string;
};

export type Environment = "dev" | "prod";

type ApiResponse<T> = {
	success: boolean;
	errors: { code: number; message: string }[];
	result: T | null;
};

type QueryResult = { results?: Record<string, unknown>[] }[];

// tf/envs/<環境> の Worker と D1 の名前
const DATABASE_NAMES: Record<Environment, string> = {
	dev: "dev-rss-feed-notify",
	prod: "prod-rss-feed-notify",
};

// トークンとアカウント ID を置いている SSM のパラメータ（リポジトリの外で作っている）
const SSM_PARAMETERS = {
	apiToken: "/app/rss-feed-notify/cloudflare-api-token",
	accountId: "/app/rss-feed-notify/cloudflare-account-id",
};

const DEFAULT_BASE_URL = "https://api.cloudflare.com/client/v4";

const MAX_ERROR_BODY_LENGTH = 200;

export function parseEnvironment(value: string | undefined): Environment {
	if (value === "dev" || value === "prod") {
		return value;
	}
	throw new UsageError("--env に dev か prod を指定してください");
}

// 接続先を、SSM と D1 の名前から決める。値はファイルに保存せず、実行のたびに読む（docs/SECURITY.md）。
// トークンとアカウント ID は、環境変数があればそちらを使う（テストで値を渡すため）。dev と prod で同じ値なので、取り違えは起きない。
// D1 の ID は環境ごとに違うので、環境変数では受けず、必ず --env の名前で探す。別の環境の ID がシェルに残っていても、
// --env と違う環境を操作しないようにするため
export async function resolveConnection(
	environment: Environment,
	env: NodeJS.ProcessEnv,
): Promise<D1Connection> {
	const apiToken =
		env.CLOUDFLARE_API_TOKEN || (await ssmParameter(SSM_PARAMETERS.apiToken));
	const accountId =
		env.CLOUDFLARE_ACCOUNT_ID || (await ssmParameter(SSM_PARAMETERS.accountId));
	// テストでモックに向けるため
	const baseUrl = env.CLOUDFLARE_API_BASE_URL || DEFAULT_BASE_URL;
	const databaseId = await findDatabaseId(
		apiToken,
		accountId,
		baseUrl,
		DATABASE_NAMES[environment],
	);
	return { apiToken, accountId, databaseId, baseUrl };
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
		connection.apiToken,
		`${connection.baseUrl}/accounts/${connection.accountId}/d1/database/${connection.databaseId}/query`,
		{ method: "POST", body: JSON.stringify(body) },
	);
}

async function findDatabaseId(
	apiToken: string,
	accountId: string,
	baseUrl: string,
	name: string,
): Promise<string> {
	const url = new URL(`${baseUrl}/accounts/${accountId}/d1/database`);
	url.searchParams.set("name", name);
	const databases = await request<{ uuid: string; name: string }[]>(
		apiToken,
		url.href,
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

async function request<T>(
	apiToken: string,
	url: string,
	init: { method: "GET" | "POST"; body?: string },
): Promise<T> {
	const response = await fetch(url, {
		...init,
		headers: {
			authorization: `Bearer ${apiToken}`,
			"content-type": "application/json",
		},
	});
	const text = await response.text();
	let json: ApiResponse<T>;
	try {
		json = JSON.parse(text) as ApiResponse<T>;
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

// AWS SDK を入れずに済むよう、手元の aws コマンドで読む（AWS の認証は AWS_PROFILE などで渡す）
async function ssmParameter(name: string): Promise<string> {
	try {
		const { stdout } = await promisify(execFile)("aws", [
			"ssm",
			"get-parameter",
			"--region",
			"ap-northeast-1",
			"--name",
			name,
			"--with-decryption",
			"--query",
			"Parameter.Value",
			"--output",
			"text",
		]);
		return stdout.trim();
	} catch (error) {
		throw new Error(
			`SSM のパラメータ ${name} を読めません。AWS の認証（AWS_PROFILE など）を確かめてください`,
			{ cause: error },
		);
	}
}
