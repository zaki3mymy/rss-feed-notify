import { expect, test } from "vitest";
import { mapConcurrently } from "../src/concurrency.ts";

function deferred(): { promise: Promise<void>; resolve: () => void } {
	let resolve = () => {};
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

test("同時に動かすのは limit 件までで、1件が終わると次を始める", async () => {
	const gates = Array.from({ length: 5 }, deferred);
	const started: number[] = [];

	const result = mapConcurrently([0, 1, 2, 3, 4], 2, async (i) => {
		started.push(i);
		await gates[i]?.promise;
		return i;
	});

	await Promise.resolve();
	expect(started).toEqual([0, 1]);

	gates[1]?.resolve();
	await new Promise((r) => setTimeout(r, 0));
	expect(started).toEqual([0, 1, 2]);

	for (const gate of gates) gate.resolve();
	await result;
	expect(started).toEqual([0, 1, 2, 3, 4]);
});

test("結果は、終わった順ではなく、渡した順に返す", async () => {
	const result = await mapConcurrently([30, 10, 20], 3, async (ms) => {
		await new Promise((r) => setTimeout(r, ms));
		return ms;
	});

	expect(result).toEqual([30, 10, 20]);
});

test("空の配列なら、空の配列を返す", async () => {
	expect(await mapConcurrently([], 6, async (x) => x)).toEqual([]);
});
