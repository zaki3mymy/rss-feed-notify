import { describeError } from "./describe-error.ts";
import { type Fetch, fetchFeed } from "./fetch-feed.ts";
import { newEntries, publishedEntries, unseenEntries } from "./new-entries.ts";
import {
	activeSubscription,
	type Database,
	recordChecked,
	recordPending,
	recordSeen,
	type Statement,
	seenEntryIds,
} from "./store.ts";

// 確認の結果。Worker の入口が、トレースのスパンの属性と、失敗のログに使う
export type CheckOutcome =
	// Queue に積んだ後に、購読が消されたか一時停止された
	| { status: "skipped" }
	// 初めての確認で、今ある記事を記録した
	| { status: "initialized"; recorded: number }
	| { status: "checked"; newEntries: number }
	// フィードの取得か解析に失敗した
	| { status: "failed"; error: string };

// 1つの購読のフィードを確認し、新着を見つけた記事と未送信に記録する。通知は送信の Cron がまとめて送る。
// 結果は、記録が成功した後に返す（D1 への書き込みに失敗して Queue が送り直したときに、同じ新着を何度も数えないように）
export async function checkSubscription(
	db: Database,
	subscriptionId: number,
	now: Date,
	fetch: Fetch,
): Promise<CheckOutcome> {
	const subscription = await activeSubscription(db, subscriptionId);
	if (subscription === null) {
		return { status: "skipped" };
	}
	let statements: Statement[];
	let outcome: CheckOutcome;
	try {
		const feed = await fetchFeed(subscription.feedUrl, { fetch });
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
		if (subscription.initializedAt === null) {
			// 初めての確認では通知せず、今ある記事を見つけた記事として記録するだけにする
			const ids = publishedEntries(feed.entries, now).map((e) => e.id);
			statements = [checked, ...recordSeen(db, subscriptionId, ids)];
			outcome = { status: "initialized", recorded: ids.length };
		} else {
			const seen = await seenEntryIds(db, subscriptionId);
			const unseen = unseenEntries(feed.entries, seen, now);
			const found = newEntries(unseen, subscription.initializedAt);
			// フィードの作品名が空でも、どの作品の新着か分かるように、保存した作品名か URL を使う
			const feedTitle =
				feed.title || subscription.title || subscription.feedUrl;
			statements = [
				checked,
				...recordSeen(
					db,
					subscriptionId,
					unseen.map((e) => e.id),
				),
				...recordPending(db, subscriptionId, feedTitle, found),
			];
			outcome = { status: "checked", newEntries: found.length };
		}
	} catch (error) {
		// 取得と解析の失敗は、購読の直近のエラーとして残す。投げると Queue が送り直し、同じ失敗をくり返すため
		outcome = { status: "failed", error: describeError(error) };
		statements = [
			recordChecked(
				db,
				{
					subscriptionId,
					feedTitle: null,
					error: outcome.error,
					initialized: false,
				},
				now,
			),
		];
	}
	// 見つけた記事と未送信を1つの batch で書く。片方だけが残ると、通知されない記事か、二重に送る記事ができるため
	await db.batch(statements);
	return outcome;
}
