// エラーを、元になったエラーまでたどって複数行の文字列にする。
// 通信の失敗では、本当の原因（名前解決の失敗、接続の拒否など）が cause の奥や、
// AggregateError の errors にだけ入る。URL を直せばよいのかサイト側の問題なのかを判断できるよう、すべて出す。
// node:util の inspect でも全部出せるが、スタックトレースまで出て、CLI の表示や D1 に残すエラーとしては長すぎるので使わない
export function describeError(error: unknown): string {
	return lines(error, new Set())
		.map((line, i) => (i === 0 ? line : `原因: ${line}`))
		.join("\n");
}

function lines(error: unknown, seen: Set<unknown>): string[] {
	if (error === undefined || seen.has(error)) {
		return [];
	}
	seen.add(error);
	if (!(error instanceof Error)) {
		return [String(error)];
	}
	const head = error.message ? `${error.name}: ${error.message}` : error.name;
	const children =
		error instanceof AggregateError
			? error.errors.flatMap((child) => lines(child, seen))
			: [];
	return [head, ...children, ...lines(error.cause, seen)];
}
