ALTER TABLE vouchers ADD COLUMN code_ciphertext TEXT;
--> statement-breakpoint
ALTER TABLE vouchers ADD COLUMN voided_at TEXT;
--> statement-breakpoint
CREATE TRIGGER voucher_void_lock BEFORE UPDATE ON vouchers WHEN OLD.voided_at IS NOT NULL AND (NEW.voided_at IS NOT OLD.voided_at OR NEW.order_id IS NOT OLD.order_id) BEGIN SELECT RAISE(ABORT,'Voided vouchers cannot be redeemed or restored'); END;
--> statement-breakpoint
CREATE TRIGGER voucher_void_unused BEFORE UPDATE OF voided_at ON vouchers WHEN NEW.voided_at IS NOT NULL AND OLD.order_id IS NOT NULL BEGIN SELECT RAISE(ABORT,'Redeemed vouchers cannot be voided'); END;
