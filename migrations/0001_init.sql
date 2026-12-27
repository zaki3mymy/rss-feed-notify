-- 購読しているフィード。CLI が追加・削除・一時停止し、Worker が確認した結果を書く
CREATE TABLE subscriptions (
  id INTEGER PRIMARY KEY,
  feed_url TEXT NOT NULL UNIQUE,
  -- フィードの作品名。一覧の表示と、取得したフィードの作品名が空のときの通知の表示に使う
  title TEXT,
  paused INTEGER NOT NULL DEFAULT 0,
  -- NULL なら、購読を追加してから一度も確認できていない（次の確認では通知せずに記録するだけにする）
  initialized_at TEXT,
  last_checked_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 通知済みの記事。購読を消したら、その記録も消す
CREATE TABLE seen_entries (
  subscription_id INTEGER NOT NULL REFERENCES subscriptions (id) ON DELETE CASCADE,
  entry_id TEXT NOT NULL,
  seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (subscription_id, entry_id)
);
