// D1 の読み書き。@cloudflare/workers-types を入れると Node の型と衝突するので、使う分だけの型を書く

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
	initialized: boolean;
};

export type CheckResult = {
	subscriptionId: number;
	// 取得に失敗したときは null（作品名は前のまま残す）
	feedTitle: string | null;
	error: string | null;
	// 初めての確認を終えたら true（initialized_at を記録する）
	initialized: boolean;
};

export async function dueSubscriptions(
	db: Database,
	limit: number,
): Promise<Subscription[]> {
	// まだ確認していない購読を先に、確認した日時が古い順にする。limit を超えても、すべての購読が順に確認されるように
	const { results } = await db
		.prepare(
			`SELECT id, feed_url, title, initialized_at IS NOT NULL AS initialized
			FROM subscriptions
			WHERE paused = 0
			ORDER BY last_checked_at IS NOT NULL, last_checked_at, id
			LIMIT ?`,
		)
		.bind(limit)
		.all<{
			id: number;
			feed_url: string;
			title: string | null;
			initialized: number;
		}>();
	return results.map((row) => ({
		id: row.id,
		feedUrl: row.feed_url,
		title: row.title,
		initialized: row.initialized === 1,
	}));
}

export async function notifiedEntryIds(
	db: Database,
	subscriptionId: number,
): Promise<Set<string>> {
	const { results } = await db
		.prepare("SELECT entry_id FROM seen_entries WHERE subscription_id = ?")
		.bind(subscriptionId)
		.all<{ entry_id: string }>();
	return new Set(results.map((row) => row.entry_id));
}

// 記録の失敗で再送になったときも、同じ記事の記録がぶつからないように INSERT OR IGNORE にする
export function recordNotified(
	db: Database,
	entries: { subscriptionId: number; entryId: string }[],
): Statement[] {
	return entries.map(({ subscriptionId, entryId }) =>
		db
			.prepare(
				"INSERT OR IGNORE INTO seen_entries (subscription_id, entry_id) VALUES (?, ?)",
			)
			.bind(subscriptionId, entryId),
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
