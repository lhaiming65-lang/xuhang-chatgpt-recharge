CREATE TABLE vouchers (
  code_hash TEXT PRIMARY KEY NOT NULL,
  plan TEXT NOT NULL CHECK (plan IN ('ChatGPT Plus', 'ChatGPT Pro')),
  issued_at TEXT NOT NULL,
  order_id TEXT UNIQUE,
  account_email TEXT,
  status TEXT CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  created_at TEXT,
  updated_at TEXT,
  CHECK (
    (order_id IS NULL AND account_email IS NULL AND status IS NULL AND created_at IS NULL AND updated_at IS NULL)
    OR
    (order_id IS NOT NULL AND account_email IS NOT NULL AND status IS NOT NULL AND created_at IS NOT NULL AND updated_at IS NOT NULL)
  )
);
--> statement-breakpoint
CREATE INDEX vouchers_order_date ON vouchers(created_at DESC, order_id DESC)
WHERE order_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX vouchers_order_status_date ON vouchers(status, created_at DESC, order_id DESC)
WHERE order_id IS NOT NULL;
