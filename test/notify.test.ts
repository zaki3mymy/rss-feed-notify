import { afterEach, beforeEach, expect, test } from "vitest";
import { notify } from "../src/notify.ts";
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
