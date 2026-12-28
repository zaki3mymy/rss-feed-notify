// なんでもお知らせくんの POST /notify のモック。Fetch API の形にし、Miniflare の outboundService から呼ぶ

export type NotifyRequest = {
	apiKey: string | null;
	traceparent: string | null;
	body: { messages: string[]; dry_run?: boolean };
};

export type MockNotify = {
	handle: (request: Request) => Promise<Response>;
	requests: NotifyRequest[];
	// 次からの応答のステータスコード（送信の失敗を確かめるため）
	respondWith: (status: number) => void;
};

export function createMockNotify(): MockNotify {
	const requests: NotifyRequest[] = [];
	let status = 200;
	return {
		requests,
		respondWith: (next) => {
			status = next;
		},
		handle: async (request) => {
			requests.push({
				apiKey: request.headers.get("x-api-key"),
				traceparent: request.headers.get("traceparent"),
				body: (await request.json()) as NotifyRequest["body"],
			});
			return Response.json(
				status === 200
					? { message: "Successfully sent" }
					: { error: "mock error" },
				{ status },
			);
		},
	};
}
