import { expect, test } from "vitest";
import { traceparent } from "../src/tracing.ts";

function span(context: {
	traceId: string;
	spanId: string;
	traceFlags: number;
}) {
	return { spanContext: () => context };
}

test("スパンのトレース ID・スパン ID・フラグから、W3C Trace Context の traceparent を作る", () => {
	const value = traceparent(
		span({
			traceId: "081b7a99be0930318af0391fb89001b3",
			spanId: "9d3db859184a4f2c",
			traceFlags: 1,
		}),
	);

	expect(value).toBe("00-081b7a99be0930318af0391fb89001b3-9d3db859184a4f2c-01");
});

test("先頭の 0 が省かれた ID は、決まった桁数まで 0 で埋める", () => {
	const value = traceparent(
		span({
			traceId: "81b7a99be0930318af0391fb89001b3",
			spanId: "d3db859184a4f2c",
			traceFlags: 1,
		}),
	);

	expect(value).toBe("00-081b7a99be0930318af0391fb89001b3-0d3db859184a4f2c-01");
});

test("スパンがない（トレースが無効な）ときや、ID がすべて 0 のときは、作らない", () => {
	expect(traceparent(undefined)).toBeUndefined();
	expect(
		traceparent(
			span({ traceId: "0".repeat(32), spanId: "0".repeat(16), traceFlags: 0 }),
		),
	).toBeUndefined();
});

test("Worker のトレースが記録されない（サンプリングで外れた）ときは、作らない", () => {
	// 記録しない印（フラグ 00）の値を付けると、なんでもお知らせくんも親に合わせて記録せず、そのトレースまで残らないため
	expect(
		traceparent(
			span({
				traceId: "081b7a99be0930318af0391fb89001b3",
				spanId: "9d3db859184a4f2c",
				traceFlags: 0,
			}),
		),
	).toBeUndefined();
});
