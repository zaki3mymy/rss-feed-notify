// テスト用のフィードを返すモックを、localhost で動かす（npm run mock-feeds）。
// 外部のサイトにアクセスせずに、npm run feed などを手で試すため。Ctrl+C で止まる

import { parseArgs } from "node:util";
import { createMockFeeds } from "../test/support/mock-feeds.ts";
import { serve } from "../test/support/serve.ts";

const DEFAULT_PORT = "8787";

const { values } = parseArgs({
	options: { port: { type: "string", default: DEFAULT_PORT } },
});
const server = await serve(createMockFeeds().handle, Number(values.port));

// 最初の行は URL だけにする。テストやほかのスクリプトが読み取れるように
console.log(server.url);
console.log(`例: npm run feed -- ${server.url}/feeds/gigaviewer.xml`);
console.log("使えるパスは test/support/mock-feeds.ts に書いてあります");
