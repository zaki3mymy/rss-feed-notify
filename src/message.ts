import type { FeedEntry } from "./feed.ts";

export type Notice = {
	subscriptionId: number;
	feedTitle: string;
	entry: FeedEntry;
};

export type PackOptions = {
	maxMessages?: number;
	maxLength?: number;
};

export type Packed = {
	messages: string[];
	// メッセージに入った記事。送信に成功したら、これだけを通知済みとして記録する
	sent: Notice[];
};

// なんでもお知らせくんは、1回のリクエストのメッセージが5件までなら、1回の送信として LINE に送る
const MAX_MESSAGES = 5;

// LINE のテキストメッセージの上限。文字数は UTF-16 の単位（string.length）で数える。
// LINE の数え方が文字単位でも、絵文字などは2つの単位になるので、上限を超えることはない
const MAX_LENGTH = 5000;

// 1件目のメッセージの先頭に付ける件数の行の分を、あらかじめ空けておく。
// 件数は詰め終わるまで決まらないので、最も長い場合（「新着 9999 件」と「ほかに 9999 件は…」の2行）より多めにとる
const HEADER_RESERVE = 100;

const BLOCK_SEPARATOR = "\n\n";

const ELLIPSIS = "…";

const URL_OMITTED = "（URL が長すぎるため省略）";

export function packMessages(
	notices: Notice[],
	{ maxMessages = MAX_MESSAGES, maxLength = MAX_LENGTH }: PackOptions = {},
): Packed {
	if (notices.length === 0) {
		return { messages: [], sent: [] };
	}
	const bodies: string[][] = [[]];
	const lengths = [HEADER_RESERVE];
	const sent: Notice[] = [];
	for (const notice of oldestFirst(notices)) {
		const block = formatBlock(notice, maxLength - HEADER_RESERVE);
		const last = bodies.length - 1;
		const added =
			(bodies[last]?.length ? BLOCK_SEPARATOR.length : 0) + block.length;
		if ((lengths[last] ?? 0) + added <= maxLength) {
			bodies[last]?.push(block);
			lengths[last] = (lengths[last] ?? 0) + added;
		} else if (bodies.length < maxMessages) {
			bodies.push([block]);
			lengths.push(block.length);
		} else {
			break;
		}
		sent.push(notice);
	}
	const messages = bodies.map((blocks) => blocks.join(BLOCK_SEPARATOR));
	messages[0] = `${header(sent.length, notices.length - sent.length)}${BLOCK_SEPARATOR}${messages[0]}`;
	return { messages, sent };
}

// 公開日のない記事は、いつのものか分からないので最後にする。同じ公開日なら、元の順番のまま
function oldestFirst(notices: Notice[]): Notice[] {
	const time = (n: Notice) =>
		n.entry.publishedAt?.getTime() ?? Number.POSITIVE_INFINITY;
	return [...notices].sort((a, b) => time(a) - time(b));
}

function header(sentCount: number, restCount: number): string {
	const lines = [`新着 ${sentCount} 件`];
	if (restCount > 0) {
		lines.push(`（ほかに ${restCount} 件は、次の確認で送ります）`);
	}
	return lines.join("\n");
}

// 1件で上限を超える記事は、作品名とタイトルを切り詰めて、どのメッセージにも収まるようにする。
// 収まらない記事を残すと、毎回送れずに残り続けるため。URL は切り詰めると開けなくなるので切り詰めず、
// URL だけで上限を超えるときは、URL の代わりに省略したことを書く（どの作品の新着かは分かるように）
function formatBlock(notice: Notice, limit: number): string {
	const titles = `【${notice.feedTitle}】\n${notice.entry.title}`;
	const url = notice.entry.url;
	const link =
		limit - url.length - "\n".length > ELLIPSIS.length ? url : URL_OMITTED;
	const truncated = truncate(titles, limit - link.length - "\n".length);
	return truncated ? `${truncated}\n${link}` : link;
}

function truncate(text: string, limit: number): string {
	if (text.length <= limit) {
		return text;
	}
	if (limit <= ELLIPSIS.length) {
		return "";
	}
	let result = "";
	// 絵文字などの2つの単位からなる文字を途中で切らないよう、文字ごとに足す
	for (const char of text) {
		if (result.length + char.length + ELLIPSIS.length > limit) {
			break;
		}
		result += char;
	}
	return result + ELLIPSIS;
}
