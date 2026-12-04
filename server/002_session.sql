ALTER TABLE vouchers ADD COLUMN session_ciphertext TEXT;
--> statement-breakpoint
ALTER TABLE vouchers ADD COLUMN session_expires_at TEXT;
--> statement-breakpoint
CREATE INDEX vouchers_session_expiry ON vouchers(session_expires_at)
WHERE session_expires_at IS NOT NULL;
