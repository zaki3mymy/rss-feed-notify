// なんでもお知らせくんの POST /notify で、メッセージを送る。宛先（Slack・LINE）は endpoint の URL で決まる

export type NotifyConfig = {
	endpoint: string;
	apiKey: string;
	// true なら、なんでもお知らせくんが宛先に送らずに形式だけを確かめる（dev 用）
	dryRun: boolean;
};

// なんでもお知らせくんは Lambda で、宛先への送信を待ってから応答する
const TIMEOUT_MS = 30_000;

// 失敗の応答の本文は原因を知る手がかりになるが、長すぎるとログが読みにくいので切る
const MAX_ERROR_BODY_LENGTH = 500;

export class NotifyError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "NotifyError";
	}
}

export type NotifyOptions = {
	// 送信の実行のトレースにつなげるための W3C Trace Context の値
	traceparent?: string;
};

export async function notify(
	config: NotifyConfig,
	messages: string[],
	{ traceparent }: NotifyOptions = {},
): Promise<void> {
	let response: Response;
	let body: string;
	try {
		response = await fetch(config.endpoint, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-api-key": config.apiKey,
				...(traceparent === undefined ? {} : { traceparent }),
			},
			body: JSON.stringify(
				config.dryRun ? { messages, dry_run: true } : { messages },
			),
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		body = await response.text();
	} catch (error) {
		// API キーを含むので、リクエストの中身はメッセージに入れない
		throw new NotifyError("通知を送れません", { cause: error });
	}
	if (!response.ok) {
		throw new NotifyError(
			`通知を送れません（ステータスコード ${response.status}）: ${body.slice(0, MAX_ERROR_BODY_LENGTH)}`,
		);
	}
}
