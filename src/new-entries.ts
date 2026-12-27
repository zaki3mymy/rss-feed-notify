import type { FeedEntry } from "./feed.ts";

// 公開済みの記事を返す。購読を追加して初めての確認では、これをすべて通知済みとして記録する。
// 公開日が未来の記事を記録すると、公開されても通知されなくなるので含めない。
// 公開日のない記事は、いつ公開されたか分からないので、公開済みとみなす
export function publishedEntries(entries: FeedEntry[], now: Date): FeedEntry[] {
	const seen = new Set<string>();
	return entries.filter((entry) => {
		// 同じ ID が2つあると、通知済みの記録（購読と ID の組が主キー）がぶつかるので、最初の1つだけにする
		if (seen.has(entry.id)) {
			return false;
		}
		seen.add(entry.id);
		return entry.publishedAt === null || entry.publishedAt <= now;
	});
}

export function newEntries(
	entries: FeedEntry[],
	notifiedIds: ReadonlySet<string>,
	now: Date,
): FeedEntry[] {
	return publishedEntries(entries, now).filter(
		(entry) => !notifiedIds.has(entry.id),
	);
}
