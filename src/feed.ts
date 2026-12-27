import { XMLParser, XMLValidator } from "fast-xml-parser";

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

type XmlNode = Record<string, unknown>;

const ARRAY_PATHS = new Set([
	"rss.channel.item",
	"feed.entry",
	"feed.entry.link",
]);

const parser = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: "@_",
	// 既定では "007" のような値が数値になり、タイトルの先頭の 0 が消えるため
	parseTagValue: false,
	// 要素が1つだけのときに、配列ではなくオブジェクトになるのを防ぐ
	isArray: (_name, jpath) => ARRAY_PATHS.has(String(jpath)),
});

export class FeedParseError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "FeedParseError";
	}
}

export function parseFeed(xml: string): Feed {
	const doc = parseXml(xml);
	const channel = child(child(doc, "rss"), "channel");
	if (channel) {
		return parseRss(channel);
	}
	const atom = child(doc, "feed");
	if (atom) {
		return parseAtom(atom);
	}
	throw new FeedParseError("RSS でも Atom でもありません");
}

function parseXml(xml: string): XmlNode {
	const validation = XMLValidator.validate(xml);
	if (validation !== true) {
		throw new FeedParseError(`XML として読めません: ${validation.err.msg}`);
	}
	try {
		return parser.parse(xml) as XmlNode;
	} catch (error) {
		// 外部のエンティティを含むときや、エンティティの展開の上限を超えたときは、パーサーが例外を投げる。
		// ほかのフィードの確認を続けられるよう、呼び出し元が見分けられる FeedParseError にする
		throw new FeedParseError("XML として読めません", { cause: error });
	}
}

function parseRss(channel: XmlNode): Feed {
	const entries = children(channel, "item").flatMap((item) => {
		const url = text(item.link);
		if (!url) {
			return [];
		}
		return [
			{
				id: text(item.guid) || url,
				title: text(item.title),
				url,
				publishedAt: parseDate(text(item.pubDate)),
			},
		];
	});
	return { title: text(channel.title), entries };
}

function parseAtom(feed: XmlNode): Feed {
	const entries = children(feed, "entry").flatMap((entry) => {
		const url = alternateLink(children(entry, "link"));
		if (!url) {
			return [];
		}
		return [
			{
				id: text(entry.id) || url,
				title: text(entry.title),
				url,
				publishedAt: parseDate(text(entry.published) || text(entry.updated)),
			},
		];
	});
	return { title: text(feed.title), entries };
}

function alternateLink(links: XmlNode[]): string {
	const link = links.find((l) => {
		const rel = text(l["@_rel"]);
		return rel === "" || rel === "alternate";
	});
	return link ? text(link["@_href"]) : "";
}

function parseDate(value: string): Date | null {
	if (!value) {
		return null;
	}
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? null : date;
}

// 属性のある要素（<guid isPermaLink="false">…</guid> など）は、本文が "#text" に入る
function text(value: unknown): string {
	if (typeof value === "string") {
		return value.trim();
	}
	if (isNode(value)) {
		return text(value["#text"]);
	}
	return "";
}

function child(node: XmlNode | undefined, name: string): XmlNode | undefined {
	const value = node?.[name];
	return isNode(value) ? value : undefined;
}

function children(node: XmlNode, name: string): XmlNode[] {
	const value = node[name];
	return Array.isArray(value) ? value.filter(isNode) : [];
}

function isNode(value: unknown): value is XmlNode {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
