import type { FeedEntry } from "./feed.ts";

// 公開済みの記事を返す。購読を追加して初めての確認では、これをすべて通知済みとして記録する。
// 公開日が未来の記事を記録すると、公開されても通知されなくなるので含めない。
// 公開日のない記事は、いつ公開されたか分からないので、公開済みとみなす
export function publishedEntries(entries: FeedEntry[], now: Date): FeedEntry[] {
	const seen = new Set<string>();
	return entries.filter((entry) => {
		if (entry.publishedAt !== null && entry.publishedAt > now) {
			return false;
		}
		// 同じ ID が2つあると、通知済みの記録（購読と ID の組が主キー）がぶつかるので、最初の1つだけにする。
		// 公開日で絞った後に除くのは、1つ目が未来の記事のときに、公開済みの2つ目まで捨てないため
		if (seen.has(entry.id)) {
			return false;
		}
		seen.add(entry.id);
		return true;
	});
}

export function unseenEntries(
	entries: FeedEntry[],
	seenIds: ReadonlySet<string>,
	now: Date,
): FeedEntry[] {
	return publishedEntries(entries, now).filter(
		(entry) => !seenIds.has(entry.id),
	);
}

// 購読を始める前に公開された記事を除く。サイトが過去の話を後からフィードに載せることがあり、記録にないだけでは
// 新着と言えないため。「公開から何日以内」で絞らないのは、一時停止や取得の失敗が長引いた間の記事を取りこぼすため
export function newEntries(
	unseen: FeedEntry[],
	subscribedAt: Date,
): FeedEntry[] {
	return unseen.filter(
		(entry) => entry.publishedAt === null || entry.publishedAt >= subscribedAt,
	);
}
