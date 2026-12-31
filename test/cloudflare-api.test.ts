import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { request, resolveAccount } from "../scripts/cloudflare-api.ts";
import { serve } from "./support/serve.ts";

afterEach(() => {
	vi.unstubAllEnvs();
});

test.each([
	["ステータスコードは 200 だが、success が false", 200, false],
	["success は true だが、ステータスコードが 500", 500, true],
])("%s の応答も、エラーにする", async (_, status, success) => {
	const server = await serve(async () =>
		Response.json(
			{ result: null, success, errors: [{ code: 1, message: "mock error" }] },
			{ status },
		),
	);
	try {
		await expect(
			request(
				{ apiToken: "token", accountId: "account", baseUrl: server.url },
				"/path",
				{ method: "GET" },
			),
		).rejects.toThrow("mock error（1）");
	} finally {
		await server.close();
	}
});

test("SSM から読んだ値は、aws コマンドが付ける末尾の改行を取り除く", async () => {
	const bin = mkdtempSync(join(tmpdir(), "bin-"));
	try {
		writeFileSync(join(bin, "aws"), "#!/bin/sh\necho value\n", { mode: 0o755 });
		vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);

		expect(await resolveAccount({})).toMatchObject({
			apiToken: "value",
			accountId: "value",
		});
	} finally {
		rmSync(bin, { recursive: true, force: true });
	}
});
