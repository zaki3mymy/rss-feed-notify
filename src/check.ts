import { describeError } from "./describe-error.ts";
import { fetchFeed } from "./fetch-feed.ts";
import { newEntries, publishedEntries } from "./new-entries.ts";
import {
	activeSubscription,
	type Database,
	recordChecked,
	recordPending,
	recordSeen,
	type Statement,
	seenEntryIds,
} from "./store.ts";

// 1つの購読のフィードを確認し、新着を見つけた記事と未送信に記録する。通知は送信の Cron がまとめて送る
export async function checkSubscription(
	db: Database,
	subscriptionId: number,
	now: Date,
): Promise<void> {
	const subscription = await activeSubscription(db, subscriptionId);
	if (subscription === null) {
		return;
	}
	let statements: Statement[];
	// 記録が成功した後に出す。先に出すと、D1 への書き込みに失敗して Queue が送り直したときに、同じ新着を何度も数えるため
	let log: () => void;
	try {
		const feed = await fetchFeed(subscription.feedUrl);
		const checked = recordChecked(
			db,
			{
				subscriptionId,
				feedTitle: feed.title,
				error: null,
				initialized: true,
			},
			now,
		);
		if (!subscription.initialized) {
			// 初めての確認では通知せず、今ある記事を見つけた記事として記録するだけにする
			const ids = publishedEntries(feed.entries, now).map((e) => e.id);
			statements = [checked, ...recordSeen(db, subscriptionId, ids)];
			log = () =>
				console.log({
					message: "initialized",
					subscriptionId,
					entries: ids.length,
				});
		} else {
			const seen = await seenEntryIds(db, subscriptionId);
			const found = newEntries(feed.entries, seen, now);
			// フィードの作品名が空でも、どの作品の新着か分かるように、保存した作品名か URL を使う
			const feedTitle =
				feed.title || subscription.title || subscription.feedUrl;
			statements = [
				checked,
				...recordSeen(
					db,
					subscriptionId,
					found.map((e) => e.id),
				),
				...recordPending(db, subscriptionId, feedTitle, found),
			];
			log = () =>
				console.log({
					message: "checked",
					subscriptionId,
					newEntries: found.length,
				});
		}
	} catch (error) {
		// 取得と解析の失敗は、購読の直近のエラーとして残す。投げると Queue が送り直し、同じ失敗をくり返すため
		log = () =>
			console.warn({
				message: "check failed",
				subscriptionId,
				error: describeError(error),
			});
		statements = [
			recordChecked(
				db,
				{
					subscriptionId,
					feedTitle: null,
					error: describeError(error),
					initialized: false,
				},
				now,
			),
		];
	}
	// 見つけた記事と未送信を1つの batch で書く。片方だけが残ると、通知されない記事か、二重に送る記事ができるため
	await db.batch(statements);
	log();
}
