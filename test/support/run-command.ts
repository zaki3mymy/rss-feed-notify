import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { vi } from "vitest";

export type CommandResult = {
	code: number;
	stdout: string;
	stderr: string;
};

// CLI の main をテストのプロセスの中で動かし、終了コードと出力を返す。
// プロセスを起動すると1回に 0.1 秒ほどかかり、CLI のテストの時間のほとんどを占めるため。
// 出力は console と process.stdout を差し替えて集めるので、1つのファイルの中で並べて動かさない
export async function runMain(
	main: (args: string[]) => Promise<number>,
	args: string[],
	env: Record<string, string> = {},
): Promise<CommandResult> {
	let stdout = "";
	let stderr = "";
	const spies = [
		vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
			stdout += chunk;
			return true;
		}),
		vi.spyOn(console, "log").mockImplementation((line) => {
			stdout += `${line}\n`;
		}),
		vi.spyOn(console, "error").mockImplementation((line) => {
			stderr += `${line}\n`;
		}),
	];
	for (const [name, value] of Object.entries(env)) {
		vi.stubEnv(name, value);
	}
	try {
		const code = await main(args);
		return { code, stdout, stderr };
	} finally {
		vi.unstubAllEnvs();
		for (const spy of spies) {
			spy.mockRestore();
		}
	}
}

// 本番と同じく、コマンドとしてプロセスを起動する。引数の受け取りと終了コードまでを確かめるため
export async function runProcess(
	script: string,
	args: string[],
	env: Record<string, string> = {},
): Promise<CommandResult> {
	try {
		const { stdout, stderr } = await promisify(execFile)(
			process.execPath,
			[script, ...args],
			{ encoding: "utf8", env: { PATH: process.env.PATH, ...env } },
		);
		return { code: 0, stdout, stderr };
	} catch (error) {
		const failed = error as { code: number; stdout: string; stderr: string };
		return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
	}
}
