import { expect, test } from "vitest";
import { notifyConfig } from "../src/config.ts";

const BASE = {
	NOTIFY_ENDPOINT: "https://notify.test/notify",
	NOTIFY_API_KEY: "key",
};

test("NOTIFY_DRY_RUN が true なら dry run、false なら実際に送る", () => {
	expect(notifyConfig({ ...BASE, NOTIFY_DRY_RUN: "true" })).toEqual({
		endpoint: "https://notify.test/notify",
		apiKey: "key",
		dryRun: true,
	});
	expect(notifyConfig({ ...BASE, NOTIFY_DRY_RUN: "false" }).dryRun).toBe(false);
});

test.each([
	["設定されていない", undefined],
	["空", ""],
	["true・false 以外（1）", "1"],
	["大文字が混じる（True）", "True"],
])(
	"NOTIFY_DRY_RUN が%sなら、本番の LINE に送らないようエラーにする",
	(_, value) => {
		expect(() => notifyConfig({ ...BASE, NOTIFY_DRY_RUN: value })).toThrow(
			"NOTIFY_DRY_RUN",
		);
	},
);
