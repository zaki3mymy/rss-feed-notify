// Queue に確認を積む。Worker の振り分けを待たずに、CLI から1件だけ確認させるため

import type { CheckMessage } from "../src/dispatch.ts";
import {
	APP_NAMES,
	type CloudflareAccount,
	type Environment,
	request,
} from "./cloudflare-api.ts";

// Queue の一覧の API が1回に返せる最大の数。名前で絞り込めないので、一覧から探す
const QUEUES_PER_PAGE = 500;

export async function pushCheck(
	account: CloudflareAccount,
	environment: Environment,
	message: CheckMessage,
): Promise<void> {
	const queueId = await findQueueId(account, `${APP_NAMES[environment]}-check`);
	await request(account, `/queues/${queueId}/messages`, {
		method: "POST",
		body: JSON.stringify({ body: message, content_type: "json" }),
	});
}

async function findQueueId(
	account: CloudflareAccount,
	name: string,
): Promise<string> {
	const queues = await request<{ queue_id: string; queue_name: string }[]>(
		account,
		`/queues?per_page=${QUEUES_PER_PAGE}`,
		{ method: "GET" },
	);
	const found = queues.find((q) => q.queue_name === name);
	if (found === undefined) {
		throw new Error(`Queue ${name} が見つかりません`);
	}
	return found.queue_id;
}
