// XML のライブラリを使わず、必要な要素だけを正規表現で取り出す。
// 読むのは作品名と、記事の ID・タイトル・URL・公開日だけで、汎用の XML パーサー（と、その推移的な依存）を
// 本番の Worker に入れて更新し続ける手間に見合わないため。
// DOCTYPE のエンティティは展開しないので、外部のエンティティを読みに行くことも、大量に展開することもない

export type FeedEntry = {
	id: string;
	title: string;
	url: string;
	publishedAt: Date | null;
};

export type Feed = {
	title: string;
	entries: FeedEntry[];
};

type XmlElement = {
	attributes: string;
	content: string;
};

const PREDEFINED_ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
};

export class FeedParseError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "FeedParseError";
	}
}

export function parseFeed(xml: string): Feed {
	// DOCTYPE の中（エンティティの定義の値など）にある <rss> などを、要素と取り違えないため
	const body = xml.replace(/<!DOCTYPE[^[>]*(\[[\s\S]*?\])?\s*>/i, "");
	const channel = firstElement(
		firstElement(body, "rss")?.content ?? "",
		"channel",
	);
	if (channel) {
		return parseRss(channel.content);
	}
	const atom = firstElement(body, "feed");
	if (atom) {
		return parseAtom(atom.content);
	}
	throw new FeedParseError("RSS でも Atom でもありません");
}

function parseRss(channel: string): Feed {
	const entries = elements(channel, "item").flatMap(({ content }) => {
		const url = childText(content, "link");
		if (!url) {
			return [];
		}
		return [
			{
				id: childText(content, "guid") || url,
				title: childText(content, "title"),
				url,
				publishedAt: parseDate(childText(content, "pubDate")),
			},
		];
	});
	return { title: childText(beforeFirst(channel, "item"), "title"), entries };
}

function parseAtom(feed: string): Feed {
	const entries = elements(feed, "entry").flatMap(({ content }) => {
		const url = alternateLink(elements(content, "link"));
		if (!url) {
			return [];
		}
		return [
			{
				id: childText(content, "id") || url,
				title: childText(content, "title"),
				url,
				publishedAt: parseDate(
					childText(content, "published") || childText(content, "updated"),
				),
			},
		];
	});
	return { title: childText(beforeFirst(feed, "entry"), "title"), entries };
}

function alternateLink(links: XmlElement[]): string {
	const link = links.find(({ attributes }) => {
		const rel = attribute(attributes, "rel");
		return rel === "" || rel === "alternate";
	});
	return link ? attribute(link.attributes, "href") : "";
}

function parseDate(value: string): Date | null {
	if (!value) {
		return null;
	}
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? null : date;
}

// チャンネルやフィードの作品名を、記事の <title> と取り違えないように、最初の記事より前だけを見る
function beforeFirst(content: string, name: string): string {
	const index = content.search(openTag(name));
	return index === -1 ? content : content.slice(0, index);
}

function childText(content: string, name: string): string {
	const element = firstElement(content, name);
	return element ? text(element.content) : "";
}

function firstElement(content: string, name: string): XmlElement | undefined {
	return elements(content, name)[0];
}

// 要素の名前は完全に一致させる。<link> を探すときに <atom:link> や <linkx> を拾わないため
function elements(content: string, name: string): XmlElement[] {
	const pattern = new RegExp(
		`<${name}(?=[\\s/>])([^>]*?)(?:/>|>([\\s\\S]*?)</${name}\\s*>)`,
		"g",
	);
	return Array.from(content.matchAll(pattern), (match) => ({
		attributes: match[1] ?? "",
		content: match[2] ?? "",
	}));
}

function openTag(name: string): RegExp {
	return new RegExp(`<${name}(?=[\\s/>])`);
}

function attribute(attributes: string, name: string): string {
	const match = attributes.match(
		new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`),
	);
	return match ? decodeEntities(match[1] ?? match[2] ?? "").trim() : "";
}

// CDATA の中は文字参照を戻さずにそのまま読み、外だけを戻す
function text(content: string): string {
	return content
		.split(/(<!\[CDATA\[[\s\S]*?\]\]>)/)
		.map((part) =>
			part.startsWith("<![CDATA[") ? part.slice(9, -3) : decodeEntities(part),
		)
		.join("")
		.trim();
}

function decodeEntities(value: string): string {
	return value.replace(
		/&(?:#x([0-9a-f]+)|#([0-9]+)|([a-z]+));/gi,
		(
			entity,
			hex: string | undefined,
			dec: string | undefined,
			named: string | undefined,
		) => {
			if (named !== undefined) {
				return PREDEFINED_ENTITIES[named] ?? entity;
			}
			const codePoint =
				hex !== undefined ? Number.parseInt(hex, 16) : Number(dec);
			return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity;
		},
	);
}
