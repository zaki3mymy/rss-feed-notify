// CLI（npm run sub・npm run migrate）の引数の誤り。使い方を表示して、終了コード 2 で終える

export class UsageError extends Error {}

// parseArgs は、知らないオプションなどを code 付きの TypeError で投げるので、それも引数の誤りとして扱う
export function isUsageError(error: unknown): error is Error {
	return (
		error instanceof UsageError ||
		(error instanceof TypeError &&
			String((error as { code?: unknown }).code).startsWith("ERR_PARSE_ARGS"))
	);
}
