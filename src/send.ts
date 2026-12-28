import { packMessages } from "./message.ts";
import { type NotifyConfig, notify } from "./notify.ts";
import { type Database, deletePending, pendingNotices } from "./store.ts";

// 未送信の新着を1回の送信にまとめて送り、送れたものを未送信から消す
export async function send(db: Database, config: NotifyConfig): Promise<void> {
	const pending = await pendingNotices(db);
	const { messages, sent } = packMessages(pending);
	// 送れる量を超えて残した件数も出す。次の送信で送るが、残り続けるなら新着が多すぎることが分かる
	console.log({
		message: "send",
		pending: pending.length,
		sent: sent.length,
		messages: messages.length,
	});
	if (messages.length === 0) {
		return;
	}
	// 失敗したら未送信に残したまま投げる。次の送信で送り直し、実行の失敗としてログにも残る
	await notify(config, messages);
	// 消すのに失敗すると次の送信でもう一度送るが、取りこぼすよりはよい（docs/PRODUCT.md の「大事にすること」の 1）
	await db.batch(deletePending(db, sent));
}
