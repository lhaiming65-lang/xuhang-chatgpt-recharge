CREATE TABLE suppliers (
  id TEXT PRIMARY KEY NOT NULL,
  username TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0,1)),
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE supplier_sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  password_version TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX supplier_sessions_expiry ON supplier_sessions(expires_at);
--> statement-breakpoint
CREATE TABLE supplier_login_attempts (
  key TEXT PRIMARY KEY NOT NULL,
  attempts INTEGER NOT NULL,
  reset_at TEXT NOT NULL
);
--> statement-breakpoint
ALTER TABLE vouchers ADD COLUMN supplier_id TEXT REFERENCES suppliers(id);
--> statement-breakpoint
ALTER TABLE vouchers ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'none'
CHECK (delivery_status IN ('none','verifying','verification_failed','completed'));
--> statement-breakpoint
ALTER TABLE vouchers ADD COLUMN evidence_key TEXT;
--> statement-breakpoint
ALTER TABLE vouchers ADD COLUMN evidence_content_type TEXT;
--> statement-breakpoint
ALTER TABLE vouchers ADD COLUMN verification_token TEXT;
--> statement-breakpoint
ALTER TABLE vouchers ADD COLUMN verification_expires_at TEXT;
--> statement-breakpoint
ALTER TABLE vouchers ADD COLUMN verification_message TEXT;
--> statement-breakpoint
ALTER TABLE vouchers ADD COLUMN verify_baseline TEXT;
--> statement-breakpoint
ALTER TABLE vouchers ADD COLUMN baseline_token TEXT;
--> statement-breakpoint
ALTER TABLE vouchers ADD COLUMN baseline_expires_at TEXT;
--> statement-breakpoint
ALTER TABLE vouchers ADD COLUMN baseline_message TEXT;
--> statement-breakpoint
CREATE INDEX vouchers_supplier_queue ON vouchers(supplier_id,status,created_at DESC)
WHERE order_id IS NOT NULL;
