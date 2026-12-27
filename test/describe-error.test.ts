import { expect, test } from "vitest";
import { describeError } from "../src/describe-error.ts";

test("エラーの種類とメッセージを1行にする", () => {
	expect(describeError(new TypeError("壊れた"))).toBe("TypeError: 壊れた");
});

test("元になったエラー（cause）を最後までたどり、「原因:」の行として足す", () => {
	const error = new Error("取得できません", {
		cause: new TypeError("fetch failed", {
			cause: new Error("getaddrinfo ENOTFOUND example.invalid"),
		}),
	});

	expect(describeError(error)).toBe(
		[
			"Error: 取得できません",
			"原因: TypeError: fetch failed",
			"原因: Error: getaddrinfo ENOTFOUND example.invalid",
		].join("\n"),
	);
});

test("複数のアドレスへの接続の失敗をまとめた AggregateError は、errors の中身も原因として出す", () => {
	const error = new Error("取得できません", {
		cause: new TypeError("fetch failed", {
			cause: new AggregateError([
				new Error("connect ECONNREFUSED ::1:8787"),
				new Error("connect ECONNREFUSED 127.0.0.1:8787"),
			]),
		}),
	});

	expect(describeError(error)).toBe(
		[
			"Error: 取得できません",
			"原因: TypeError: fetch failed",
			"原因: AggregateError",
			"原因: Error: connect ECONNREFUSED ::1:8787",
			"原因: Error: connect ECONNREFUSED 127.0.0.1:8787",
		].join("\n"),
	);
});

test("Error でない値が投げられたら、文字列にして出す", () => {
	expect(describeError(new Error("失敗", { cause: "タイムアウト" }))).toBe(
		"Error: 失敗\n原因: タイムアウト",
	);
});

test("cause がたどった先で循環していても、止まる", () => {
	const a = new Error("a");
	const b = new Error("b", { cause: a });
	a.cause = b;

	expect(describeError(a)).toBe("Error: a\n原因: Error: b");
});
