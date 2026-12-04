ALTER TABLE vouchers ADD COLUMN recharge_method TEXT NOT NULL DEFAULT 'session'
CHECK (recharge_method IN ('session', 'account'));
