// Workers のトレースの API（ハンドラーの ctx.tracing）のうち、使う分だけの型。
// @cloudflare/workers-types を入れると Node の型と衝突するので、自分で書く（src/store.ts の D1 と同じ）

export type SpanContext = {
	traceId: string;
	spanId: string;
	traceFlags: number;
};

export type Span = {
	setAttributes(
		attributes: Record<string, string | number | boolean | undefined>,
	): unknown;
	recordException(exception: { name?: string; message: string }): void;
	setStatus(status: {
		code: "unset" | "ok" | "error";
		message?: string;
	}): unknown;
	spanContext(): SpanContext;
};

export type Tracing = {
	getActiveSpan(): Span | undefined;
};

export type TracingContext = {
	// トレースが無効なときや、Miniflare のテストでは無い
	tracing?: Tracing;
};

// W3C Trace Context の traceparent。なんでもお知らせくんへのリクエストに付け、そのトレースにつなげる。
// Workers は外へのリクエストに traceparent を自動では付けないため（docs/DESIGN.md）
export function traceparent(
	span: Pick<Span, "spanContext"> | undefined,
): string | undefined {
	if (span === undefined) {
		return undefined;
	}
	// traceFlags は見ない。Workers の traceFlags はサンプリングされたかを表さない（Cloudflare の Custom spans の
	// ドキュメント）。Cron の起動では 0 になる（workerd のソースの既定値）。0 を付けると受け取った側も記録しないので、
	// 01 に固定する。トレースを有効にし、サンプリングの率を 1 にしている前提（tf/modules/rss_feed_notify/main.tf）。
	// トレースを無効にしたり率を下げたりしても、ログが有効なら 0 でない ID が返り、保存されない親を指す値が付き続けるので、
	// そのときはここも直す
	const { traceId, spanId } = span.spanContext();
	// 先頭の 0 が省かれることがあるので、決まった桁数まで埋める
	const trace = traceId.padStart(32, "0");
	const parent = spanId.padStart(16, "0");
	// すべて 0 の ID は、W3C Trace Context で無効（Observability 全体が無効なときは、この値になる）
	if (/^0+$/.test(trace) || /^0+$/.test(parent)) {
		return undefined;
	}
	return `00-${trace}-${parent}-01`;
}

export function activeSpan(
	context: TracingContext | undefined,
): Span | undefined {
	return context?.tracing?.getActiveSpan();
}
