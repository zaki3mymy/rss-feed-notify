import { expect, test } from "vitest";
import {
	createReport,
	type MutationResult,
} from "../scripts/mutation-report.ts";

function mutant(
	status: string,
	mutatorName: string,
	replacement: string,
	[startLine, startColumn, endLine, endColumn]: [
		number,
		number,
		number,
		number,
	],
) {
	return {
		status,
		mutatorName,
		replacement,
		location: {
			start: { line: startLine, column: startColumn },
			end: { line: endLine, column: endColumn },
		},
	};
}

const SOURCE = `if (a > 0) {
	run();
	log("done");
}
`;

test("検出できなかった変更を、区分ごとに元のコードと並べて載せる", () => {
	const report = createReport({
		files: {
			"src/a.ts": {
				source: SOURCE,
				mutants: [
					mutant("Killed", "ConditionalExpression", "true", [1, 5, 1, 10]),
					mutant("Timeout", "ConditionalExpression", "false", [1, 5, 1, 10]),
					mutant("RuntimeError", "BlockStatement", "{}", [1, 12, 4, 2]),
					mutant("CompileError", "BlockStatement", "{}", [1, 12, 4, 2]),
					mutant("Survived", "EqualityOperator", "a >= 0", [1, 5, 1, 10]),
					mutant("NoCoverage", "BlockStatement", "{}", [1, 12, 4, 2]),
					mutant("Survived", "StringLiteral", '""', [3, 6, 3, 12]),
				],
			},
		},
	});

	expect(report.actionable).toBe(2);
	// 検出 3 件（タイムアウトと実行時エラーを含む）、未検出 3 件。型エラーは数えない
	expect(report.score).toBe("50.0");
	expect(report.summary).toContain("| 1 | 2 | 1 | 1 | 1 | 1 |");
	expect(report.summary.match(/^\| [高中低] \| \d+/gm)).toEqual([
		"| 高 | 1",
		"| 中 | 1",
		"| 低 | 1",
	]);
	const body = report.render();
	expect(body).toContain("<!-- mutation-score:50.0 -->");
	expect(body).toContain(`### 高（1 件）

#### \`src/a.ts\`（1 件）

- 1 行目（EqualityOperator）
  \`\`\`diff
  - a > 0
  + a >= 0
  \`\`\`
`);
	expect(body).toContain(`- 1 行目（BlockStatement、通るテストがない）
  \`\`\`diff
  - {
  - run();
  - log("done");
  - }
  + {}
  \`\`\`
`);
	expect(body).toContain("<details><summary>低（1 件）</summary>");
	expect(body).toContain('  - "done"\n  + ""\n');
	expect(body).not.toContain("省略しました");
});

test("検出できなかった変更がなければ、対応が必要な件数は 0 になる", () => {
	const report = createReport({
		files: {
			"src/a.ts": {
				source: SOURCE,
				mutants: [mutant("Killed", "BlockStatement", "{}", [1, 12, 4, 2])],
			},
		},
	});

	expect(report.actionable).toBe(0);
	expect(report.render()).not.toMatch(/^###/m);
	expect(report.score).toBe("100.0");
});

test("上限を超える分は省き、省いた件数を書く", () => {
	const file = {
		source: SOURCE,
		mutants: [mutant("Survived", "EqualityOperator", "a >= 0", [1, 5, 1, 10])],
	};
	const result: MutationResult = {
		files: Object.fromEntries(
			Array.from({ length: 100 }, (_, i) => [`src/${i}.ts`, file]),
		),
	};

	const body = createReport(result).render(3000);

	// 省いた件数の注記は、上限とは別に足す
	expect(body.split("\n> 本文の長さの上限")[0]?.length).toBeLessThanOrEqual(
		3000,
	);
	const shown = body.match(/^#### /gm)?.length ?? 0;
	expect(shown).toBeGreaterThan(0);
	expect(body).toContain(`${100 - shown} 件を省略しました`);
});
