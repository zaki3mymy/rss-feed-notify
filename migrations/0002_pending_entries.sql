-- 見つけたが、まだ LINE に送っていない新着。Queue の受け取り側が書き、送信の Cron が送れたものを消す。
-- 送信の時点でフィードを読み直さずに済むよう、メッセージに入れる内容をここに持つ。購読を消したら、その未送信も消す
CREATE TABLE pending_entries (
  subscription_id INTEGER NOT NULL REFERENCES subscriptions (id) ON DELETE CASCADE,
  entry_id TEXT NOT NULL,
  feed_title TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  -- ISO 8601。公開日のない記事は NULL（送るときは最後にする）
  published_at TEXT,
  found_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (subscription_id, entry_id)
);
