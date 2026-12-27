import { mapConcurrently } from "./concurrency.ts";
import { describeError } from "./describe-error.ts";
import { fetchFeed } from "./fetch-feed.ts";
import { type Notice, packMessages } from "./message.ts";
import { newEntries, publishedEntries } from "./new-entries.ts";
import { type NotifyConfig, notify } from "./notify.ts";
import {
	type CheckResult,
	type Database,
	dueSubscriptions,
	notifiedEntryIds,
	recordChecked,
	recordNotified,
	type Subscription,
} from "./store.ts";

// Workers の無料プランは、1回の実行で外へのリクエストが 50 回まで。通知の送信の分を残す（docs/DESIGN.md）
export const MAX_SUBSCRIPTIONS_PER_RUN = 40;

// Workers で同時に開ける接続の数（docs/DESIGN.md）
const MAX_CONCURRENT_FETCHES = 6;

type Checked = {
	result: CheckResult;
	// 初めての確認で、通知せずに記録する記事
	initialEntryIds: string[];
	notices: Notice[];
};

// 購読しているフィードを確認し、新着を1回の送信にまとめて通知する（docs/DESIGN.md の「1回の実行の流れ」）
export async function check(
	db: Database,
	notifyConfig: NotifyConfig,
	now: Date,
): Promise<void> {
	const subscriptions = await dueSubscriptions(db, MAX_SUBSCRIPTIONS_PER_RUN);
	// D1 の batch は、空の配列を渡すと失敗する（確認する購読がない、すべて一時停止中など）
	if (subscriptions.length === 0) {
		return;
	}
	const checked = await mapConcurrently(
		subscriptions,
		MAX_CONCURRENT_FETCHES,
		(subscription) => checkOne(db, subscription, now),
	);
	// 確認の結果と初めての確認の記録は、通知の成否に関係なく残す
	await db.batch([
		...checked.map(({ result }) => recordChecked(db, result, now)),
		...checked.flatMap(({ result, initialEntryIds }) =>
			recordNotified(
				db,
				initialEntryIds.map((entryId) => ({
					subscriptionId: result.subscriptionId,
					entryId,
				})),
			),
		),
	]);

	const { messages, sent } = packMessages(checked.flatMap((c) => c.notices));
	if (messages.length === 0) {
		return;
	}
	// 失敗したら通知済みとして記録せずに投げる。次の確認で送り直し、実行の失敗としてログにも残る
	await notify(notifyConfig, messages);
	await db.batch(
		recordNotified(
			db,
			sent.map((n) => ({
				subscriptionId: n.subscriptionId,
				entryId: n.entry.id,
			})),
		),
	);
}

// 1つの購読の失敗で、ほかの購読の確認が止まらないよう、取得と解析の失敗はここで受け止める
async function checkOne(
	db: Database,
	subscription: Subscription,
	now: Date,
): Promise<Checked> {
	try {
		const feed = await fetchFeed(subscription.feedUrl);
		const result: CheckResult = {
			subscriptionId: subscription.id,
			feedTitle: feed.title,
			error: null,
			initialized: true,
		};
		if (!subscription.initialized) {
			return {
				result,
				initialEntryIds: publishedEntries(feed.entries, now).map((e) => e.id),
				notices: [],
			};
		}
		const notified = await notifiedEntryIds(db, subscription.id);
		return {
			result,
			initialEntryIds: [],
			notices: newEntries(feed.entries, notified, now).map((entry) => ({
				subscriptionId: subscription.id,
				// フィードの作品名が空でも、どの作品の新着か分かるように、保存した作品名か URL を使う
				feedTitle: feed.title || subscription.title || subscription.feedUrl,
				entry,
			})),
		};
	} catch (error) {
		return {
			result: {
				subscriptionId: subscription.id,
				feedTitle: null,
				error: describeError(error),
				initialized: false,
			},
			initialEntryIds: [],
			notices: [],
		};
	}
}
