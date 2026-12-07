ALTER TABLE product_pricing ADD COLUMN currency TEXT NOT NULL DEFAULT 'CNY' CHECK(currency IN ('CNY','USD'));
--> statement-breakpoint
ALTER TABLE supplier_rates ADD COLUMN currency TEXT NOT NULL DEFAULT 'CNY' CHECK(currency IN ('CNY','USD'));
--> statement-breakpoint
ALTER TABLE order_profit ADD COLUMN currency TEXT NOT NULL DEFAULT 'CNY' CHECK(currency IN ('CNY','USD'));
--> statement-breakpoint
ALTER TABLE supplier_earnings ADD COLUMN currency TEXT NOT NULL DEFAULT 'CNY' CHECK(currency IN ('CNY','USD'));
--> statement-breakpoint
DROP TRIGGER supplier_completion_earning;
--> statement-breakpoint
DROP TRIGGER order_profit_completion;
--> statement-breakpoint
CREATE TRIGGER supplier_completion_earning AFTER UPDATE OF status ON vouchers WHEN NEW.status='completed' AND OLD.status!='completed' AND NEW.supplier_id IS NOT NULL BEGIN
INSERT INTO supplier_earnings(order_id,supplier_id,order_type,completed_at,business_day,amount_cents,currency) VALUES(NEW.order_id,NEW.supplier_id,NEW.recharge_method||':'||NEW.plan,NEW.updated_at,date(NEW.updated_at,'+8 hours'),(SELECT amount_cents FROM supplier_rates WHERE supplier_id=NEW.supplier_id AND order_type=NEW.recharge_method||':'||NEW.plan),coalesce((SELECT currency FROM supplier_rates WHERE supplier_id=NEW.supplier_id AND order_type=NEW.recharge_method||':'||NEW.plan),'CNY'));
END;
--> statement-breakpoint
CREATE TRIGGER order_profit_completion AFTER UPDATE OF status ON vouchers WHEN NEW.status='completed' AND OLD.status!='completed' BEGIN
INSERT INTO order_profit(order_id,business_day,sale_cents,extra_cost_cents,supplier_cost_cents,currency) VALUES(NEW.order_id,date(NEW.updated_at,'+8 hours'),(SELECT sale_cents FROM product_pricing WHERE order_type=NEW.recharge_method||':'||NEW.plan),(SELECT extra_cost_cents FROM product_pricing WHERE order_type=NEW.recharge_method||':'||NEW.plan),CASE WHEN NEW.supplier_id IS NULL THEN 0 ELSE (SELECT amount_cents FROM supplier_rates WHERE supplier_id=NEW.supplier_id AND order_type=NEW.recharge_method||':'||NEW.plan AND currency=(SELECT currency FROM product_pricing WHERE order_type=NEW.recharge_method||':'||NEW.plan)) END,coalesce((SELECT currency FROM product_pricing WHERE order_type=NEW.recharge_method||':'||NEW.plan),'CNY'));
END;
