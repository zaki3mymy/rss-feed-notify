// D1 の読み書き。@cloudflare/workers-types を入れると Node の型と衝突するので、使う分だけの型を書く

import type { FeedEntry } from "./feed.ts";
import type { Notice } from "./message.ts";

export type Database = {
	prepare(query: string): Statement;
	batch(statements: Statement[]): Promise<unknown>;
};

export type Statement = {
	bind(...values: unknown[]): Statement;
	all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
};

export type Subscription = {
	id: number;
	feedUrl: string;
	title: string | null;
	// 購読を始めた日時（今ある記事を取得する前の時刻）。これより前に公開された記事は新着にしない。
	// まだ今ある記事を記録していなければ null
	initializedAt: Date | null;
};

export type CheckResult = {
	subscriptionId: number;
	// 取得に失敗したときは null（作品名は前のまま残す）
	feedTitle: string | null;
	error: string | null;
	// 初めての確認を終えたら true（initialized_at を記録する）
	initialized: boolean;
};

export async function activeSubscriptionIds(db: Database): Promise<number[]> {
	const { results } = await db
		.prepare("SELECT id FROM subscriptions WHERE paused = 0 ORDER BY id")
		.all<{ id: number }>();
	return results.map((row) => row.id);
}

// 一時停止中か、消された購読は null にする。Queue に積んでから受け取るまでの間に変わることがあるため
export async function activeSubscription(
	db: Database,
	id: number,
): Promise<Subscription | null> {
	const { results } = await db
		.prepare(
			`SELECT id, feed_url, title, initialized_at
			FROM subscriptions
			WHERE id = ? AND paused = 0`,
		)
		.bind(id)
		.all<{
			id: number;
			feed_url: string;
			title: string | null;
			initialized_at: string | null;
		}>();
	const row = results[0];
	if (row === undefined) {
		return null;
	}
	return {
		id: row.id,
		feedUrl: row.feed_url,
		title: row.title,
		initializedAt:
			row.initialized_at === null ? null : new Date(row.initialized_at),
	};
}

export async function seenEntryIds(
	db: Database,
	subscriptionId: number,
): Promise<Set<string>> {
	const { results } = await db
		.prepare("SELECT entry_id FROM seen_entries WHERE subscription_id = ?")
		.bind(subscriptionId)
		.all<{ entry_id: string }>();
	return new Set(results.map((row) => row.entry_id));
}

export function recordSeen(
	db: Database,
	subscriptionId: number,
	entryIds: string[],
): Statement[] {
	return entryIds.map((entryId) =>
		db
			.prepare(
				"INSERT OR IGNORE INTO seen_entries (subscription_id, entry_id) VALUES (?, ?)",
			)
			.bind(subscriptionId, entryId),
	);
}

export function recordPending(
	db: Database,
	subscriptionId: number,
	feedTitle: string,
	entries: FeedEntry[],
): Statement[] {
	return entries.map((entry) =>
		db
			.prepare(
				`INSERT OR IGNORE INTO pending_entries
				(subscription_id, entry_id, feed_title, title, url, published_at)
				VALUES (?, ?, ?, ?, ?, ?)`,
			)
			.bind(
				subscriptionId,
				entry.id,
				feedTitle,
				entry.title,
				entry.url,
				entry.publishedAt?.toISOString() ?? null,
			),
	);
}

export async function pendingNotices(db: Database): Promise<Notice[]> {
	const { results } = await db
		.prepare(
			"SELECT subscription_id, entry_id, feed_title, title, url, published_at FROM pending_entries",
		)
		.all<{
			subscription_id: number;
			entry_id: string;
			feed_title: string;
			title: string;
			url: string;
			published_at: string | null;
		}>();
	return results.map((row) => ({
		subscriptionId: row.subscription_id,
		feedTitle: row.feed_title,
		entry: {
			id: row.entry_id,
			title: row.title,
			url: row.url,
			publishedAt:
				row.published_at === null ? null : new Date(row.published_at),
		},
	}));
}

export function deletePending(db: Database, notices: Notice[]): Statement[] {
	return notices.map((notice) =>
		db
			.prepare(
				"DELETE FROM pending_entries WHERE subscription_id = ? AND entry_id = ?",
			)
			.bind(notice.subscriptionId, notice.entry.id),
	);
}

export function recordChecked(
	db: Database,
	result: CheckResult,
	now: Date,
): Statement {
	const checkedAt = now.toISOString();
	return db
		.prepare(
			`UPDATE subscriptions
			SET last_checked_at = ?,
				last_error = ?,
				title = COALESCE(NULLIF(?, ''), title),
				initialized_at = COALESCE(initialized_at, ?)
			WHERE id = ?`,
		)
		.bind(
			checkedAt,
			result.error,
			result.feedTitle,
			result.initialized ? checkedAt : null,
			result.subscriptionId,
		);
}
