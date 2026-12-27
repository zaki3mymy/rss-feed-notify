import { expect, test } from "vitest";
import type { FeedEntry } from "../src/feed.ts";
import { newEntries, publishedEntries } from "../src/new-entries.ts";

const NOW = new Date("2026-12-27T12:00:00Z");

function entry(
	id: string,
	publishedAt: string | null = "2026-12-01T00:00:00Z",
): FeedEntry {
	return {
		id,
		title: `記事 ${id}`,
		url: `https://example.com/${id}`,
		publishedAt: publishedAt === null ? null : new Date(publishedAt),
	};
}

function ids(entries: FeedEntry[]): string[] {
	return entries.map((e) => e.id);
}

test("通知済みでない記事だけを、新着として返す", () => {
	const entries = [entry("a"), entry("b"), entry("c")];

	expect(ids(newEntries(entries, new Set(["b"]), NOW))).toEqual(["a", "c"]);
});

test("公開日が未来の記事は、新着にしない（公開された後の確認で通知する）", () => {
	const entries = [
		entry("past", "2026-12-27T11:59:59Z"),
		entry("now", "2026-12-27T12:00:00Z"),
		entry("future", "2026-12-27T12:00:01Z"),
	];

	expect(ids(newEntries(entries, new Set(), NOW))).toEqual(["past", "now"]);
});

test("公開日のない記事は、公開済みとみなす", () => {
	expect(ids(newEntries([entry("a", null)], new Set(), NOW))).toEqual(["a"]);
});

test("同じ ID の記事が2つあれば、最初の1つだけを新着にする（通知済みの記録の主キーがぶつからないように）", () => {
	const first = { ...entry("a"), title: "最初" };
	const second = { ...entry("a"), title: "2つ目" };

	expect(newEntries([first, second], new Set(), NOW)).toEqual([first]);
});

test("購読を追加して初めての確認で記録する記事は、公開済みのものだけ（未来の記事は、公開されたら通知する）", () => {
	const entries = [
		entry("a"),
		entry("future", "2027-01-01T00:00:00Z"),
		entry("a"),
	];

	expect(ids(publishedEntries(entries, NOW))).toEqual(["a"]);
});

test("同じ ID の1つ目が未来の記事でも、公開済みの2つ目を新着にする", () => {
	const future = entry("a", "2026-12-28T00:00:00Z");
	const published = entry("a", "2026-12-26T00:00:00Z");

	expect(newEntries([future, published], new Set(), NOW)).toEqual([published]);
	expect(publishedEntries([future, published], NOW)).toEqual([published]);
});
