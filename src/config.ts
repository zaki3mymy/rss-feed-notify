import type { NotifyConfig } from "./notify.ts";

export type NotifyEnv = {
	NOTIFY_ENDPOINT: string;
	NOTIFY_API_KEY: string;
	// Terraform のバインディングは文字列なので、真偽値ではなく文字列で受ける
	NOTIFY_DRY_RUN?: string;
};

// NOTIFY_DRY_RUN は "true" か "false" だけを受け付ける。"true" 以外をすべて実際の送信にすると、
// dev で設定を付け忘れたり書き間違えたりしたときに、何も言わずに本番の LINE に届き、送信数も減るため
export function notifyConfig(env: NotifyEnv): NotifyConfig {
	const dryRun = env.NOTIFY_DRY_RUN;
	if (dryRun !== "true" && dryRun !== "false") {
		throw new Error(
			`NOTIFY_DRY_RUN には "true" か "false" を設定してください（今の値: ${JSON.stringify(dryRun)}）`,
		);
	}
	return {
		endpoint: env.NOTIFY_ENDPOINT,
		apiKey: env.NOTIFY_API_KEY,
		dryRun: dryRun === "true",
	};
}
