// Cloudflare の REST API を呼ぶための、D1 と Queue に共通の部分

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { UsageError } from "./cli-args.ts";

export type CloudflareAccount = {
	apiToken: string;
	accountId: string;
	baseUrl: string;
};

export type Environment = "dev" | "prod";

type ApiResponse<T> = {
	success: boolean;
	errors: { code: number; message: string }[];
	result: T;
};

// tf/envs/<環境> の name。Worker と D1 の名前で、Queue の名前の元にもなる
export const APP_NAMES: Record<Environment, string> = {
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

// 値はファイルに保存せず、実行のたびに SSM から読む（docs/SECURITY.md）。
// 環境変数があればそちらを使う（テストで値を渡すため）。dev と prod で同じ値なので、取り違えは起きない
export async function resolveAccount(
	env: NodeJS.ProcessEnv,
): Promise<CloudflareAccount> {
	return {
		apiToken:
			env.CLOUDFLARE_API_TOKEN || (await ssmParameter(SSM_PARAMETERS.apiToken)),
		accountId:
			env.CLOUDFLARE_ACCOUNT_ID ||
			(await ssmParameter(SSM_PARAMETERS.accountId)),
		// テストでモックに向けるため
		baseUrl: env.CLOUDFLARE_API_BASE_URL || DEFAULT_BASE_URL,
	};
}

// path は、アカウントより後ろの部分（/d1/database など）
export async function request<T>(
	account: CloudflareAccount,
	path: string,
	init: { method: "GET" | "POST"; body?: string },
): Promise<T> {
	const response = await fetch(
		`${account.baseUrl}/accounts/${account.accountId}${path}`,
		{
			...init,
			headers: {
				authorization: `Bearer ${account.apiToken}`,
				"content-type": "application/json",
			},
		},
	);
	const text = await response.text();
	let json: ApiResponse<T>;
	try {
		json = JSON.parse(text) as ApiResponse<T>;
	} catch {
		// ゲートウェイの障害などで、Cloudflare の API の形でない応答が返ることがある。ステータスコードがないと、
		// 設定の誤りなのか一時的な障害なのかを見分けられないので、JSON の構文エラーをそのまま投げない
		throw new Error(
			`Cloudflare の API が JSON でない応答を返しました（HTTP ${response.status}）: ${text.slice(0, MAX_ERROR_BODY_LENGTH)}`,
		);
	}
	// result が null かは見ない。Queue に積む API は、成功しても result を返すとは限らない（API の仕様で省略できる）ため
	if (!response.ok || !json.success) {
		const messages = json.errors.map((e) => `${e.message}（${e.code}）`);
		throw new Error(
			`Cloudflare の API がエラーを返しました（HTTP ${response.status}）: ${messages.join("、")}`,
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
