import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { FeedParseError, parseFeed } from "../src/feed.ts";

function fixture(name: string): string {
	return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
}

function rss(items: string): string {
	return `<?xml version="1.0"?><rss version="2.0"><channel><title>作品</title>${items}</channel></rss>`;
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("RSS 2.0", () => {
	test("GigaViewer のフィードから、作品名と記事を読み取る", () => {
		const feed = parseFeed(fixture("gigaviewer.xml"));

		expect(feed).toEqual({
			title: "となりのサンプル（作品A）",
			entries: [
				{
					id: "giga_sample:episode:1002",
					title: "[第2話] 作品A",
					url: "https://giga.example.com/episode/1002",
					publishedAt: new Date("2026-11-13T03:00:00Z"),
				},
				{
					id: "giga_sample:episode:1001",
					title: "[第1話] 作品A",
					url: "https://giga.example.com/episode/1001",
					publishedAt: new Date("2026-09-25T03:00:00Z"),
				},
			],
		});
	});

	test("ニコニコ漫画のフィードから、作品名と記事を読み取る（タイムゾーン付きの日時）", () => {
		const feed = parseFeed(fixture("nicomanga.xml"));

		expect(feed.title).toBe("作品B - サンプル静画（マンガ）");
		expect(feed.entries.map((e) => [e.id, e.title, e.publishedAt])).toEqual([
			[
				"bd7529c03a65cd88506ba0f0ef075e53",
				"作品B 第35話",
				new Date("2026-12-24T02:00:00Z"),
			],
			[
				"7363b3c0d777da335df4c1ed654bf294",
				"作品B 第34話",
				new Date("2026-12-03T02:00:00Z"),
			],
		]);
	});

	test("CDATA の作品名とタイトルを読み、URL の &amp; を & に戻す", () => {
		const feed = parseFeed(fixture("comici.xml"));

		expect(feed.title).toBe("作品C");
		expect(feed.entries[0]).toEqual({
			id: "c304",
			title: "4話 「サンプルの話」",
			url: "https://comici.example.com/episodes/c304/?utm_source=rss&utm_medium=referral",
			publishedAt: new Date("2026-12-10T15:00:00Z"),
		});
	});

	test("記事が1つだけでも読み取る", () => {
		const feed = parseFeed(
			rss(
				"<item><title>第1話</title><link>https://example.com/1</link><guid>g1</guid></item>",
			),
		);

		expect(feed.entries.map((e) => e.id)).toEqual(["g1"]);
	});

	test("記事が1つもなければ、記事の一覧は空になる", () => {
		expect(parseFeed(rss("")).entries).toEqual([]);
	});

	test("guid がない記事は、リンクを ID にする", () => {
		const feed = parseFeed(
			rss(
				"<item><title>第1話</title><link>https://example.com/1</link></item>",
			),
		);

		expect(feed.entries[0]?.id).toBe("https://example.com/1");
	});

	test("リンクがない記事は、通知しても開けないので読み飛ばす", () => {
		const feed = parseFeed(
			rss(
				"<item><title>リンクなし</title><guid>g0</guid></item><item><title>第1話</title><link>https://example.com/1</link></item>",
			),
		);

		expect(feed.entries.map((e) => e.title)).toEqual(["第1話"]);
	});

	test("タイトルがない記事も、タイトルを空にして読む（URL があれば通知できるため）", () => {
		const feed = parseFeed(
			rss("<item><link>https://example.com/1</link></item>"),
		);

		expect(feed.entries).toEqual([
			{
				id: "https://example.com/1",
				title: "",
				url: "https://example.com/1",
				publishedAt: null,
			},
		]);
	});

	test("数字だけのタイトルも、文字列のまま読む", () => {
		const feed = parseFeed(
			rss("<item><title>007</title><link>https://example.com/1</link></item>"),
		);

		expect(feed.entries[0]?.title).toBe("007");
	});

	test("定義済みの文字参照と数値の文字参照を戻し、CDATA の中はそのまま読む", () => {
		const feed = parseFeed(
			rss(
				"<item><title>A&#39;s &#x3042; &quot;q&quot; &amp;amp; &lt;b&gt;<![CDATA[ &amp; <i>]]></title><link>https://example.com/1</link></item>",
			),
		);

		expect(feed.entries[0]?.title).toBe(`A's あ "q" &amp; <b> &amp; <i>`);
	});

	test("名前空間の付いた同じ名前の要素（atom:link）を、リンクと取り違えない", () => {
		const feed = parseFeed(
			rss(
				'<item><atom:link href="https://example.com/self" rel="self"/><link>https://example.com/1</link></item>',
			),
		);

		expect(feed.entries[0]?.url).toBe("https://example.com/1");
	});

	test.each([
		[
			"ない",
			"<item><title>第1話</title><link>https://example.com/1</link></item>",
		],
		[
			"空の",
			"<title></title><item><title>第1話</title><link>https://example.com/1</link></item>",
		],
		[
			"記事より後にある",
			"<item><title>第1話</title><link>https://example.com/1</link></item><title>作品</title>",
		],
	])(
		"作品名が%sフィードは、作品名を空にする（記事のタイトルを作品名と取り違えない）",
		(_, channel) => {
			const feed = parseFeed(
				`<rss version="2.0"><channel>${channel}</channel></rss>`,
			);

			expect(feed.title).toBe("");
			expect(feed.entries[0]?.title).toBe("第1話");
		},
	);

	test("文字にできない番号と、定義されていない名前の文字参照は、そのまま残す", () => {
		const feed = parseFeed(
			rss(
				"<item><title>&apos;&#x10FFFF;&#x110000;&nbsp;</title><link>https://example.com/1</link></item>",
			),
		);

		expect(feed.entries[0]?.title).toBe("'\u{10FFFF}&#x110000;&nbsp;");
	});

	test("要素の前後の空白と改行は、取り除く", () => {
		const feed = parseFeed(
			rss(
				"<item><title>\n  第1話\n</title><link>\n  https://example.com/1\n</link></item>",
			),
		);

		expect(feed.entries[0]).toMatchObject({
			title: "第1話",
			url: "https://example.com/1",
		});
	});

	test("公開日がないか読めない記事は、公開日を null にする", () => {
		const feed = parseFeed(
			rss(
				"<item><link>https://example.com/1</link></item><item><link>https://example.com/2</link><pubDate>そのうち</pubDate></item>",
			),
		);

		expect(feed.entries.map((e) => e.publishedAt)).toEqual([null, null]);
	});
});

describe("Atom", () => {
	test("作品名と記事を読み取る。リンクは alternate を使い、公開日は published を updated より優先する", () => {
		const feed = parseFeed(fixture("atom.xml"));

		expect(feed).toEqual({
			title: "サンプルの Atom フィード",
			entries: [
				{
					id: "tag:atom.example.com,2026:entry-2",
					title: "記事2",
					url: "https://atom.example.com/entries/2",
					publishedAt: new Date("2026-12-20T10:00:00Z"),
				},
				{
					id: "tag:atom.example.com,2026:entry-1",
					title: "記事1",
					url: "https://atom.example.com/entries/1",
					publishedAt: new Date("2026-12-10T01:00:00Z"),
				},
			],
		});
	});
});

describe("Atom のリンク", () => {
	function atom(links: string): string {
		return `<feed xmlns="http://www.w3.org/2005/Atom"><title>作品</title><entry><id>e1</id>${links}</entry></feed>`;
	}

	test("alternate のリンクがなく、self や enclosure のリンクだけの記事は、読み飛ばす", () => {
		const feed = parseFeed(
			atom(
				'<link rel="self" href="https://example.com/self"/><link rel="enclosure" href="https://example.com/a.mp3"/>',
			),
		);

		expect(feed.entries).toEqual([]);
	});

	test("href の前後の空白は、取り除く", () => {
		const feed = parseFeed(atom('<link href=" https://example.com/1 "/>'));

		expect(feed.entries[0]?.url).toBe("https://example.com/1");
	});

	test("href のないリンクは使わない", () => {
		expect(parseFeed(atom("<link/>")).entries).toEqual([]);
	});
});

describe("フィードでないもの", () => {
	test("RSS でも Atom でもなければ、FeedParseError を投げる", () => {
		expect(() => parseFeed("<html><body>Not Found</body></html>")).toThrow(
			FeedParseError,
		);
	});

	test("XML として読めなければ、FeedParseError を投げる", () => {
		expect(() => parseFeed("<rss><channel><title>壊れた")).toThrow(
			FeedParseError,
		);
	});
});

describe("外から来るデータ（docs/SECURITY.md）", () => {
	test("外部のエンティティは、読みに行かず、展開もしない", () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		const xml = `<?xml version="1.0"?>
<!DOCTYPE rss [<!ENTITY ext SYSTEM "https://attacker.example.com/secret">]>
<rss version="2.0"><channel><title>作品&ext;</title>
<item><title>第1話</title><link>https://example.com/1</link></item></channel></rss>`;

		expect(parseFeed(xml).title).toBe("作品&ext;");
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	test.each([
		["中身のない DOCTYPE", "<!DOCTYPE rss>"],
		[
			"エンティティの値に別のフィードが入った DOCTYPE",
			`<!DOCTYPE rss [
				<!ENTITY fake "<rss><channel><title>偽の作品</title></channel></rss>">
			] >`,
		],
		[
			"] の直後で閉じ、小文字で書いた DOCTYPE",
			`<!doctype rss [<!ENTITY fake "<rss><channel><title>偽の作品</title></channel></rss>">]>`,
		],
	])("%s があっても、その後のフィードを読む", (_, doctype) => {
		expect(parseFeed(doctype + rss("")).title).toBe("作品");
	});

	test("記事の中に書かれた DOCTYPE は、フィードの DOCTYPE と取り違えて消さない", () => {
		const title = "<!DOCTYPE html [ x ]>";
		const xml = `<!DOCTYPE rss>${rss(`<item><title><![CDATA[${title}]]></title><link>https://example.com/1</link></item>`)}`;

		expect(parseFeed(xml).entries[0]?.title).toBe(title);
	});

	test("エンティティを入れ子にして大量に展開させるフィード（billion laughs）でも、展開しない", () => {
		const lol = Array.from({ length: 9 }, (_, i) =>
			i === 0
				? '<!ENTITY lol0 "lol">'
				: `<!ENTITY lol${i} "${`&lol${i - 1};`.repeat(10)}">`,
		).join("");
		const xml = `<?xml version="1.0"?><!DOCTYPE rss [${lol}]><rss version="2.0"><channel><title>&lol8;</title></channel></rss>`;

		expect(parseFeed(xml).title.length).toBeLessThan(100);
	});
});
