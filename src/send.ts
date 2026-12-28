import { packMessages } from "./message.ts";
import { type NotifyConfig, notify } from "./notify.ts";
import { type Database, deletePending, pendingNotices } from "./store.ts";

// 未送信の新着を1回の送信にまとめて送り、送れたものを未送信から消す
export async function send(db: Database, config: NotifyConfig): Promise<void> {
	const pending = await pendingNotices(db);
	const { messages, sent } = packMessages(pending);
	if (messages.length === 0) {
		console.log({ message: "send", pending: 0, sent: 0 });
		return;
	}
	// 失敗したら未送信に残したまま投げる。次の送信で送り直し、実行の失敗としてログにも残る
	await notify(config, messages);
	// 消すのに失敗すると次の送信でもう一度送るが、取りこぼすよりはよい（docs/PRODUCT.md の「大事にすること」の 1）
	await db.batch(deletePending(db, sent));
	// 送った後に出す（失敗した実行で、送った件数が残らないように）。送れる量を超えて残した件数も出し、
	// 残り続けるなら新着が多すぎることが分かるようにする
	console.log({
		message: "send",
		pending: pending.length,
		sent: sent.length,
		messages: messages.length,
	});
}
