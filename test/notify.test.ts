import { afterEach, beforeEach, expect, test } from "vitest";
import { describeError } from "../src/describe-error.ts";
import { NotifyError, notify } from "../src/notify.ts";
import { createMockNotify, type MockNotify } from "./support/mock-notify.ts";
import { type Server, serve } from "./support/serve.ts";

let mock: MockNotify;
let server: Server;

beforeEach(async () => {
	mock = createMockNotify();
	server = await serve(mock.handle);
});

afterEach(async () => {
	await server.close();
});

function config() {
	return { endpoint: `${server.url}/notify`, apiKey: "key", dryRun: true };
}

test("traceparent を渡すと、なんでもお知らせくんへのリクエストに付け、そのトレースにつなげる", async () => {
	const value = "00-081b7a99be0930318af0391fb89001b3-9d3db859184a4f2c-01";

	await notify(config(), ["本文"], { traceparent: value });

	expect(mock.requests[0]?.traceparent).toBe(value);
});

test("traceparent がなければ、ヘッダーを付けない", async () => {
	await notify(config(), ["本文"]);

	expect(mock.requests[0]?.traceparent).toBeNull();
});

test("本文は JSON として送る", async () => {
	await notify(config(), ["本文"]);

	expect(mock.requests[0]?.contentType).toBe("application/json");
});

test("エラーの応答は、ステータスコードと本文の先頭だけを含む NotifyError にする", async () => {
	mock.respondWith(400, `messages が不正です${"x".repeat(1_000)}`);

	const error = await notify(config(), ["本文"]).catch((e: unknown) => e);

	expect(error).toBeInstanceOf(NotifyError);
	const { message } = error as NotifyError;
	expect(message).toContain("ステータスコード 400");
	expect(message).toContain("messages が不正です");
	expect(message.length).toBeLessThan(600);
});

test("接続できなければ、原因を持つ NotifyError にし、API キーは含めない", async () => {
	const unreachable = { ...config(), apiKey: "secret-api-key" };
	await server.close();

	const error = await notify(unreachable, ["本文"]).catch((e: unknown) => e);

	expect(error).toBeInstanceOf(NotifyError);
	const text = describeError(error);
	expect(text).toContain("NotifyError: 通知を送れません");
	expect(text).toContain("ECONNREFUSED");
	expect(text).not.toContain("secret-api-key");
});

test.each([
	[true, { messages: ["本文"], dry_run: true }],
	[false, { messages: ["本文"] }],
])("dryRun が %s なら、本文は %j にする", async (dryRun, body) => {
	await notify({ ...config(), dryRun }, ["本文"]);

	expect(mock.requests[0]?.body).toEqual(body);
});
