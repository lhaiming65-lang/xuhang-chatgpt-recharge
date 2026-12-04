CREATE TRIGGER vouchers_identity_immutable
BEFORE UPDATE ON vouchers
WHEN NEW.rowid IS NOT OLD.rowid
  OR NEW.code_hash IS NOT OLD.code_hash
  OR NEW.plan IS NOT OLD.plan
  OR NEW.recharge_method IS NOT OLD.recharge_method
  OR NEW.issued_at IS NOT OLD.issued_at
BEGIN
  SELECT RAISE(ABORT, 'Voucher identity and channel are immutable');
END;
--> statement-breakpoint
CREATE TRIGGER vouchers_order_binding_immutable
BEFORE UPDATE OF order_id ON vouchers
WHEN (OLD.order_id IS NOT NULL AND NEW.order_id IS NOT OLD.order_id)
  OR (NEW.order_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM vouchers WHERE order_id = NEW.order_id AND code_hash IS NOT OLD.code_hash
  ))
BEGIN
  SELECT RAISE(ABORT, 'Voucher order binding cannot be reset or replaced');
END;
--> statement-breakpoint
CREATE TRIGGER vouchers_no_delete
BEFORE DELETE ON vouchers
BEGIN
  SELECT RAISE(ABORT, 'Issued vouchers must keep their permanent registration');
END;
--> statement-breakpoint
CREATE TRIGGER vouchers_no_reissue
BEFORE INSERT ON vouchers
WHEN EXISTS (
  SELECT 1 FROM vouchers WHERE code_hash = NEW.code_hash
    OR (NEW.order_id IS NOT NULL AND order_id = NEW.order_id)
    OR (NEW.rowid != -1 AND rowid = NEW.rowid)
)
BEGIN
  SELECT RAISE(ABORT, 'Voucher code or order is already registered');
END;
--> statement-breakpoint
CREATE TRIGGER vouchers_positive_rowid
AFTER INSERT ON vouchers
WHEN NEW.rowid < 1
BEGIN
  SELECT RAISE(ABORT, 'Voucher row identifiers must be positive');
END;
