// フィードの取得だけをする Worker の入口。src/worker.ts から Service Binding で呼ばれ、東京に近い場所で動く（tf/ の placement）。
// 分けるのは、海外からのアクセスを拒否するサイトがあり、Cron と Queue で起動した処理は動く場所を選べないため（docs/DESIGN.md）。
// ルートも workers.dev の URL も作らないので、外からは呼べない（docs/SECURITY.md）

export default {
	fetch(request: Request): Promise<Response> {
		// 受け取った request をそのまま渡さない。Worker の間で付いたヘッダーまで、サイトに送るため
		return fetch(request.url, {
			headers: { "user-agent": request.headers.get("user-agent") ?? "" },
			// たどるかどうかは呼び出し側が決めるので、リダイレクトの応答もそのまま返す
			redirect: "manual",
		});
	},
};
