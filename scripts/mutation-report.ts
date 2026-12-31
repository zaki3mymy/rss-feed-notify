import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

// mutator の結果（JSON。Stryker と同じ形式）から、週次の issue に載せる Markdown のレポートを作る（.github/workflows/mutation-test.yml が使う）。
// npm run mutation-test の後に、リポジトリのルートで動かす:
//   node scripts/mutation-report.ts --out report.md

const RESULT_FILE = ".mutator/report/mutation.json";

// GitHub の issue の本文の上限は 65,536 文字。ワークフローが足す目印やリンクの分の余裕を残す
const BODY_LIMIT = 60_000;

type Mutant = {
	mutatorName: string;
	replacement?: string;
	status: string;
	location: {
		start: { line: number; column: number };
		end: { line: number; column: number };
	};
};

export type MutationResult = {
	files: Record<string, { source: string; mutants: Mutant[] }>;
};

const LEVELS = ["高", "中", "低"] as const;
type Level = (typeof LEVELS)[number];

type Survivor = Mutant & { file: string; level: Level; original: string };

const HIGH = new Set([
	"ArithmeticOperator",
	"AssignmentOperator",
	"BooleanLiteral",
	"ConditionalExpression",
	"EqualityOperator",
	"LogicalOperator",
	"UnaryOperator",
	"UpdateOperator",
]);

function levelOf(mutatorName: string): Level {
	if (HIGH.has(mutatorName)) {
		return "高";
	}
	return mutatorName === "StringLiteral" ? "低" : "中";
}

// 変異した範囲の、元のコードを取り出す（位置は 1 始まり）
function originalCode(source: string, { start, end }: Mutant["location"]) {
	const lines = source.split("\n").slice(start.line - 1, end.line);
	const last = lines.length - 1;
	lines[last] = (lines[last] ?? "").slice(0, end.column - 1);
	lines[0] = (lines[0] ?? "").slice(start.column - 1);
	return lines.join("\n");
}

function diffLines(sign: "-" | "+", code: string): string {
	// 関数の本体を丸ごと消す変異などは長くなるので、先頭だけを載せる
	const lines = code.split("\n");
	const shown = lines.slice(0, 5).map((line) => `  ${sign} ${line.trim()}`);
	return [...shown, ...(lines.length > 5 ? [`  ${sign} ...`] : [])].join("\n");
}

function renderSurvivor(s: Survivor): string {
	const note = s.status === "NoCoverage" ? "、通るテストがない" : "";
	return [
		`- ${s.location.start.line} 行目（${s.mutatorName}${note}）`,
		"  ```diff",
		diffLines("-", s.original),
		diffLines("+", s.replacement ?? ""),
		"  ```",
		"",
	].join("\n");
}

export function createReport(result: MutationResult) {
	const mutants = Object.entries(result.files).flatMap(
		([file, { source, mutants }]) =>
			mutants.map((mutant) => ({ ...mutant, file, source })),
	);
	const count = (...statuses: string[]) =>
		mutants.filter((m) => statuses.includes(m.status)).length;
	const survivors: Survivor[] = mutants
		.filter((m) => m.status === "Survived" || m.status === "NoCoverage")
		.map((m) => ({
			...m,
			level: levelOf(m.mutatorName),
			original: originalCode(m.source, m.location),
		}));
	const byLevel = (level: Level) => survivors.filter((s) => s.level === level);

	// 実行時エラーは、変異のせいでテストのファイルを読み込めなかったもの。mutator と同じく検出に数える
	const detected = count("Killed", "Timeout", "RuntimeError");
	const judged = detected + survivors.length;
	const score = (judged === 0 ? 100 : (100 * detected) / judged).toFixed(1);
	const actionable = byLevel("高").length + byLevel("中").length;

	// スコアと件数の表。issue の本文と、クローズするときのコメントに使う
	const summary = `スコア **${score}%**（前回 {{PREVIOUS_SCORE}}） / 対応が必要（高・中）**${actionable} 件**

| 検出 | 未検出 | 通るテストがない | タイムアウト（検出に数える） | 実行時エラー（検出に数える） | 型エラー（スコアに入れない） |
|---:|---:|---:|---:|---:|---:|
| ${count("Killed")} | ${count("Survived")} | ${count("NoCoverage")} | ${count("Timeout")} | ${count("RuntimeError")} | ${count("CompileError")} |

| 区分 | 件数 | 内容 |
|---|---:|---|
| 高 | ${byLevel("高").length} | 演算子・条件・真偽値の変更 |
| 中 | ${byLevel("中").length} | 処理や引数の削除、await の外し忘れ、正規表現の変更など |
| 低 | ${byLevel("低").length} | 文字列リテラルだけの変更 |
`;

	// limit を超える分は、区分ごと・ファイルごとのまとまりで省く
	const render = (limit = Number.POSITIVE_INFINITY): string => {
		let body = `<!-- mutation-score:${score} -->
## ミューテーションテストの結果

${summary}
高・中が 0 件になると、この issue は自動でクローズされます。テストを足すか、変えても振る舞いが同じなら、該当行の前に \`// mutator-disable-next-line <変異の種類>: <理由>\` を付けてください。
E2E（\`test/worker.e2e.test.ts\`）と、子プロセスで動かすテスト（\`runProcess\`）では検出できないので、それらで確かめている変更も載ります。その場合も、同じコメントで外してください。複数行をまとめて外すときは、\`// mutator-disable: <理由>\` と \`// mutator-enable\` で囲みます。

`;
		let omitted = 0;
		for (const level of LEVELS) {
			const items = byLevel(level);
			if (items.length === 0) {
				continue;
			}
			// 低は件数が多く、対応も要らないので折りたたむ
			const [open, close] =
				level === "低"
					? [
							`<details><summary>低（${items.length} 件）</summary>\n\n`,
							"</details>\n",
						]
					: [`### ${level}（${items.length} 件）\n\n`, ""];
			body += open;
			for (const [file, group] of Map.groupBy(items, (s) => s.file)) {
				const section = `#### \`${file}\`（${group.length} 件）\n\n${group.map(renderSurvivor).join("")}\n`;
				if (body.length + section.length > limit) {
					omitted += group.length;
				} else {
					body += section;
				}
			}
			body += close;
		}
		if (omitted > 0) {
			body += `\n> 本文の長さの上限のため、${omitted} 件を省略しました。全件は、ワークフローの artifact（mutation-report）にあります。\n`;
		}
		return body;
	};

	return { score, actionable, summary, render };
}

// テストから main を直接呼べるように、コマンドとして起動したときだけ動かす
// mutator-disable: test/mutation-report.test.ts が子プロセスで起動して確かめている（変異は子プロセスに伝わらない）
if (import.meta.main) {
	main(process.argv.slice(2));
}
// mutator-enable

export function main(args: string[]): void {
	const { values } = parseArgs({
		args,
		options: {
			// テストで、別の結果を読ませるため
			result: { type: "string", default: RESULT_FILE },
			out: { type: "string" },
			full: { type: "string" },
			summary: { type: "string" },
		},
	});
	const report = createReport(JSON.parse(readFileSync(values.result, "utf8")));
	const outputs = [
		[values.out, report.render(BODY_LIMIT)],
		[values.full, report.render()],
		[values.summary, report.summary],
	] as const;
	for (const [path, text] of outputs) {
		if (path !== undefined) {
			writeFileSync(path, text);
		}
	}
	console.log(`score=${report.score}% actionable=${report.actionable}`);
	if (process.env.GITHUB_OUTPUT) {
		appendFileSync(
			process.env.GITHUB_OUTPUT,
			`actionable=${report.actionable}\n`,
		);
	}
}
