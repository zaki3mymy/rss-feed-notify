import { packMessages } from "./message.ts";
import { type NotifyConfig, type NotifyOptions, notify } from "./notify.ts";
import { type Database, deletePending, pendingNotices } from "./store.ts";

export type SendResult = {
	pending: number;
	sent: number;
	messages: number;
};

// 未送信の新着を1回の送信にまとめて送り、送れたものを未送信から消す。
// 件数は送り終えた後に返す（失敗した実行で、送った件数が残らないように）
export async function send(
	db: Database,
	config: NotifyConfig,
	options: NotifyOptions = {},
): Promise<SendResult> {
	const pending = await pendingNotices(db);
	const { messages, sent } = packMessages(pending);
	if (messages.length === 0) {
		return { pending: 0, sent: 0, messages: 0 };
	}
	// 失敗したら未送信に残したまま投げる。次の送信で送り直し、実行の失敗としてログにも残る
	await notify(config, messages, options);
	// 消すのに失敗すると次の送信でもう一度送るが、取りこぼすよりはよい（docs/PRODUCT.md の「大事にすること」の 1）
	await db.batch(deletePending(db, sent));
	// 送れる量を超えて残した件数も返す。残り続けるなら、新着が多すぎることが分かる
	return {
		pending: pending.length,
		sent: sent.length,
		messages: messages.length,
	};
}
