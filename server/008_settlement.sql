CREATE TABLE supplier_rates(supplier_id TEXT NOT NULL REFERENCES suppliers(id),order_type TEXT NOT NULL,amount_cents INTEGER NOT NULL CHECK(amount_cents>=0 AND amount_cents<=100000000),PRIMARY KEY(supplier_id,order_type));
--> statement-breakpoint
CREATE TABLE supplier_earnings(order_id TEXT PRIMARY KEY,supplier_id TEXT NOT NULL REFERENCES suppliers(id),order_type TEXT NOT NULL,completed_at TEXT NOT NULL,business_day TEXT NOT NULL,amount_cents INTEGER,paid_at TEXT,payment_reference TEXT);
--> statement-breakpoint
CREATE TRIGGER supplier_completion_earning AFTER UPDATE OF status ON vouchers WHEN NEW.status='completed' AND OLD.status!='completed' AND NEW.supplier_id IS NOT NULL BEGIN
INSERT INTO supplier_earnings(order_id,supplier_id,order_type,completed_at,business_day,amount_cents) VALUES(NEW.order_id,NEW.supplier_id,NEW.recharge_method||':'||NEW.plan,NEW.updated_at,date(NEW.updated_at,'+8 hours'),(SELECT amount_cents FROM supplier_rates WHERE supplier_id=NEW.supplier_id AND order_type=NEW.recharge_method||':'||NEW.plan));
END;
--> statement-breakpoint
INSERT INTO supplier_earnings(order_id,supplier_id,order_type,completed_at,business_day,amount_cents) SELECT order_id,supplier_id,recharge_method||':'||plan,updated_at,date(updated_at,'+8 hours'),NULL FROM vouchers WHERE status='completed' AND supplier_id IS NOT NULL;
