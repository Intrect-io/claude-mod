-- Slack button decisions on auto-claude's wait messages (POST /slack/interact), one per decision
-- token: the first tap wins (INSERT OR IGNORE). The driver reads them by token through
-- GET /v1/decisions; the cron deletes rows older than 30 days. decided_at is epoch ms.
CREATE TABLE IF NOT EXISTS slack_decisions (
  token TEXT PRIMARY KEY,
  choice TEXT NOT NULL CHECK (choice IN ('keep', 'model', 'hold')),
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL DEFAULT '',
  decided_at INTEGER NOT NULL
);
