CREATE TABLE product_pricing(order_type TEXT PRIMARY KEY,sale_cents INTEGER NOT NULL CHECK(sale_cents>=0),extra_cost_cents INTEGER NOT NULL CHECK(extra_cost_cents>=0));
--> statement-breakpoint
CREATE TABLE order_profit(order_id TEXT PRIMARY KEY,business_day TEXT NOT NULL,sale_cents INTEGER,extra_cost_cents INTEGER,supplier_cost_cents INTEGER);
--> statement-breakpoint
CREATE TRIGGER order_profit_completion AFTER UPDATE OF status ON vouchers WHEN NEW.status='completed' AND OLD.status!='completed' BEGIN
INSERT INTO order_profit(order_id,business_day,sale_cents,extra_cost_cents,supplier_cost_cents) VALUES(NEW.order_id,date(NEW.updated_at,'+8 hours'),(SELECT sale_cents FROM product_pricing WHERE order_type=NEW.recharge_method||':'||NEW.plan),(SELECT extra_cost_cents FROM product_pricing WHERE order_type=NEW.recharge_method||':'||NEW.plan),CASE WHEN NEW.supplier_id IS NULL THEN 0 ELSE (SELECT amount_cents FROM supplier_rates WHERE supplier_id=NEW.supplier_id AND order_type=NEW.recharge_method||':'||NEW.plan) END);
END;
--> statement-breakpoint
INSERT INTO order_profit(order_id,business_day) SELECT order_id,date(updated_at,'+8 hours') FROM vouchers WHERE status='completed';
