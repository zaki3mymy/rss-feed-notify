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
	const { traceId, spanId, traceFlags } = span.spanContext();
	// 先頭の 0 が省かれることがあるので、決まった桁数まで埋める
	const trace = traceId.padStart(32, "0");
	const parent = spanId.padStart(16, "0");
	// すべて 0 の ID は、W3C Trace Context で無効。
	// 記録しない印（sampled のフラグが 0）の値も付けない。受け取った側は親に合わせて記録しないので、
	// なんでもお知らせくんのトレースまで残らなくなるため
	if (/^0+$/.test(trace) || /^0+$/.test(parent) || (traceFlags & 1) === 0) {
		return undefined;
	}
	return `00-${trace}-${parent}-${traceFlags.toString(16).padStart(2, "0")}`;
}

export function activeSpan(
	context: TracingContext | undefined,
): Span | undefined {
	return context?.tracing?.getActiveSpan();
}
