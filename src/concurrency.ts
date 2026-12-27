// items を、同時に limit 件までだけ動かして処理し、結果を渡した順に返す。
// 全件を一度に始めないのは、Workers では同時に開ける接続が6本までで、7本目からは空きを待つ間も
// タイムアウトの時間に数えられ、応答しないサイトがあると関係のない購読まで失敗するため
export async function mapConcurrently<T, R>(
	items: readonly T[],
	limit: number,
	fn: (item: T) => Promise<R>,
): Promise<R[]> {
	const results: R[] = new Array(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const index = next++;
			results[index] = await fn(items[index] as T);
		}
	};
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, worker),
	);
	return results;
}
