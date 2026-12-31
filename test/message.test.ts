import { expect, test } from "vitest";
import { type Notice, packMessages } from "../src/message.ts";

function notice(
	id: string,
	{
		feedTitle = "作品",
		title = `第${id}話`,
		url = `https://example.com/${id}`,
		publishedAt = "2026-12-01T00:00:00Z" as string | null,
	} = {},
): Notice {
	return {
		subscriptionId: 1,
		feedTitle,
		entry: {
			id,
			title,
			url,
			publishedAt: publishedAt === null ? null : new Date(publishedAt),
		},
	};
}

function sentIds(notices: Notice[]): string[] {
	return notices.map((n) => n.entry.id);
}

test("新着がなければ、メッセージを作らない", () => {
	expect(packMessages([])).toEqual({ messages: [], sent: [] });
});

test("先頭に件数を書き、記事ごとに作品名・タイトル・URL を並べる", () => {
	const notices = [
		notice("1", { feedTitle: "作品A" }),
		notice("2", { feedTitle: "作品B", publishedAt: "2026-12-02T00:00:00Z" }),
	];

	expect(packMessages(notices)).toEqual({
		messages: [
			[
				"新着 2 件",
				"",
				"【作品A】",
				"第1話",
				"https://example.com/1",
				"",
				"【作品B】",
				"第2話",
				"https://example.com/2",
			].join("\n"),
		],
		sent: notices,
	});
});

test("公開日の古い記事から順に並べ、公開日のない記事は最後にする", () => {
	const notices = [
		notice("new", { publishedAt: "2026-12-03T00:00:00Z" }),
		notice("none", { publishedAt: null }),
		notice("old", { publishedAt: "2026-12-01T00:00:00Z" }),
	];

	expect(sentIds(packMessages(notices).sent)).toEqual(["old", "new", "none"]);
});

test("1件の上限を超えないよう、記事の途中では分けずに、次のメッセージに分けて詰める", () => {
	const notices = ["1", "2", "3"].map((id) =>
		notice(id, { title: "あ".repeat(150) }),
	);

	const { messages, sent } = packMessages(notices, { maxLength: 300 });

	expect(sent).toHaveLength(3);
	expect(messages.length).toBeGreaterThan(1);
	for (const message of messages) {
		expect(message.length).toBeLessThanOrEqual(300);
	}
	expect(messages.join("\n")).toContain("https://example.com/3");
});

test("メッセージは5件まで。収まらなかった記事は送らず、件数の後に次の確認で送ることを書く", () => {
	const notices = Array.from({ length: 8 }, (_, i) =>
		notice(String(i), {
			title: "あ".repeat(150),
			publishedAt: `2026-12-0${i + 1}T00:00:00Z`,
		}),
	);

	const { messages, sent } = packMessages(notices, { maxLength: 300 });

	expect(messages).toHaveLength(5);
	expect(sentIds(sent)).toEqual(["0", "1", "2", "3", "4"]);
	expect(
		messages[0]?.startsWith(
			"新着 5 件\n（ほかに 3 件は、次の確認で送ります）\n\n",
		),
	).toBe(true);
});

test("1件だけで上限を超える記事は、作品名とタイトルを切り詰め、URL は残す", () => {
	const url = "https://example.com/long";
	const notices = [
		notice("1", { feedTitle: "作".repeat(100), title: "題".repeat(200), url }),
	];

	const { messages, sent } = packMessages(notices, { maxLength: 300 });

	expect(sent).toEqual(notices);
	expect(messages).toHaveLength(1);
	expect(messages[0]?.length).toBeLessThanOrEqual(300);
	expect(messages[0]?.endsWith(`\n${url}`)).toBe(true);
	// 件数の行のために空ける 100 文字と、URL と改行の分を除いた残りいっぱいまで、作品名とタイトルを残す
	const kept = 300 - 100 - url.length - "\n".length;
	expect(messages[0]).toBe(
		`新着 1 件\n\n${`【${"作".repeat(100)}】\n${"題".repeat(200)}`.slice(0, kept - 1)}…\n${url}`,
	);
});

test("切り詰めるときに、絵文字などの2つの UTF-16 の単位からなる文字を途中で切らない", () => {
	const notices = [notice("1", { title: "😀".repeat(200) })];

	const [message] = packMessages(notices, { maxLength: 300 }).messages;

	expect(message).toBeDefined();
	expect(message?.length).toBeLessThanOrEqual(300);
	expect(message).not.toMatch(
		/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
	);
});

test("既定では、LINE の上限（1件 5000 文字、5件まで）で詰める", () => {
	const notices = Array.from({ length: 200 }, (_, i) =>
		notice(String(i), { title: "あ".repeat(100), publishedAt: null }),
	);

	const { messages, sent } = packMessages(notices);

	expect(messages).toHaveLength(5);
	for (const message of messages) {
		expect(message.length).toBeLessThanOrEqual(5000);
	}
	// 記事1件は区切りを含めて 130 文字ほどなので、上限が 5000 なら2件目以降は 4800 文字を超えるまで詰まる
	for (const message of messages.slice(1)) {
		expect(message.length).toBeGreaterThan(4800);
	}
	expect(sent.length).toBeLessThan(200);
});

test("URL だけで上限を超える記事は、作品名とタイトルを残し、URL の代わりに省略したことを書く", () => {
	const notices = [
		notice("1", {
			feedTitle: "作品X",
			url: `https://example.com/${"a".repeat(300)}`,
		}),
	];

	const { messages, sent } = packMessages(notices, { maxLength: 300 });

	expect(sent).toEqual(notices);
	expect(messages[0]?.length).toBeLessThanOrEqual(300);
	expect(messages[0]).toContain("【作品X】\n第1話\n（URL が長すぎるため省略）");
	expect(messages[0]).not.toContain("https://");
});

test("作品名とタイトルが上限ちょうどに収まる記事は、切り詰めない", () => {
	const url = "https://example.com/1";
	const titles = "【作品】\n";
	const title = "題".repeat(
		300 - 100 - titles.length - "\n".length - url.length,
	);

	const [message] = packMessages([notice("1", { title })], {
		maxLength: 300,
	}).messages;

	expect(message).toBe(`新着 1 件\n\n${titles}${title}\n${url}`);
});

test.each([
	{ room: 2, link: "URL", omitted: false },
	{ room: 1, link: "省略したこと", omitted: true },
])(
	"URL と改行を除いて $room 文字しか残らないときは、$link を書く（作品名が「…」だけになるなら、URL より作品名を残す）",
	({ room, omitted }) => {
		const base = "https://example.com/";
		const url = base + "a".repeat(300 - 100 - "\n".length - room - base.length);

		const [message] = packMessages([notice("1", { url })], {
			maxLength: 300,
		}).messages;

		expect(message).toBe(
			omitted
				? "新着 1 件\n\n【作品】\n第1話\n（URL が長すぎるため省略）"
				: `新着 1 件\n\n【…\n${url}`,
		);
	},
);
