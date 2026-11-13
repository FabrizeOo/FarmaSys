-- Tablas append-only (kardex, auditoría, ventas y eventos financieros). Generado por
-- scripts/gen-append-only-triggers.cjs. Solo pueden cambiar updated_at y synced_at; cualquier otra
-- columna es inmutable. Borrar (incluido INSERT OR REPLACE, con recursive_triggers activo) solo se
-- permite durante el borrado de datos de prueba (bandera allow_demo_wipe en local_meta).
CREATE TRIGGER inventory_movements_no_update BEFORE UPDATE ON inventory_movements
WHEN NOT (
  OLD.id IS NEW.id
  AND OLD.branch_id IS NEW.branch_id
  AND OLD.created_at IS NEW.created_at
  AND OLD.deleted_at IS NEW.deleted_at
  AND OLD.product_id IS NEW.product_id
  AND OLD.lot_id IS NEW.lot_id
  AND OLD.type IS NEW.type
  AND OLD.qty_base IS NEW.qty_base
  AND OLD.op_id IS NEW.op_id
  AND OLD.ref_type IS NEW.ref_type
  AND OLD.ref_id IS NEW.ref_id
  AND OLD.reason IS NEW.reason
  AND OLD.user_id IS NEW.user_id
  AND OLD.approval_id IS NEW.approval_id
  AND OLD.terminal_id IS NEW.terminal_id
  AND OLD.occurred_at IS NEW.occurred_at
)
BEGIN
  SELECT RAISE(ABORT, 'el kardex es de solo inserción');
END;
--> statement-breakpoint
CREATE TRIGGER inventory_movements_no_delete BEFORE DELETE ON inventory_movements
WHEN (SELECT value FROM local_meta WHERE key = 'allow_demo_wipe') IS NOT '1'
BEGIN
  SELECT RAISE(ABORT, 'el kardex es de solo inserción');
END;
--> statement-breakpoint
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
WHEN NOT (
  OLD.id IS NEW.id
  AND OLD.branch_id IS NEW.branch_id
  AND OLD.created_at IS NEW.created_at
  AND OLD.deleted_at IS NEW.deleted_at
  AND OLD.user_id IS NEW.user_id
  AND OLD.action IS NEW.action
  AND OLD.entity IS NEW.entity
  AND OLD.entity_id IS NEW.entity_id
  AND OLD.before IS NEW.before
  AND OLD.after IS NEW.after
  AND OLD.terminal_id IS NEW.terminal_id
  AND OLD.machine_name IS NEW.machine_name
  AND OLD.occurred_at IS NEW.occurred_at
)
BEGIN
  SELECT RAISE(ABORT, 'la auditoría es de solo inserción');
END;
--> statement-breakpoint
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
WHEN (SELECT value FROM local_meta WHERE key = 'allow_demo_wipe') IS NOT '1'
BEGIN
  SELECT RAISE(ABORT, 'la auditoría es de solo inserción');
END;
--> statement-breakpoint
CREATE TRIGGER sales_no_update BEFORE UPDATE ON sales
WHEN NOT (
  OLD.id IS NEW.id
  AND OLD.branch_id IS NEW.branch_id
  AND OLD.created_at IS NEW.created_at
  AND OLD.deleted_at IS NEW.deleted_at
  AND OLD.terminal_id IS NEW.terminal_id
  AND OLD.cash_session_id IS NEW.cash_session_id
  AND OLD.doc_type IS NEW.doc_type
  AND OLD.series IS NEW.series
  AND OLD.number IS NEW.number
  AND OLD.issued_at IS NEW.issued_at
  AND OLD.issue_date IS NEW.issue_date
  AND OLD.customer_id IS NEW.customer_id
  AND OLD.customer_doc_type IS NEW.customer_doc_type
  AND OLD.customer_doc_number IS NEW.customer_doc_number
  AND OLD.customer_name IS NEW.customer_name
  AND OLD.customer_address IS NEW.customer_address
  AND OLD.currency IS NEW.currency
  AND OLD.gross_cents IS NEW.gross_cents
  AND OLD.discount_cents IS NEW.discount_cents
  AND OLD.op_gravadas_cents IS NEW.op_gravadas_cents
  AND OLD.op_exoneradas_cents IS NEW.op_exoneradas_cents
  AND OLD.op_inafectas_cents IS NEW.op_inafectas_cents
  AND OLD.igv_cents IS NEW.igv_cents
  AND OLD.total_cents IS NEW.total_cents
  AND OLD.igv_rate_bp IS NEW.igv_rate_bp
  AND OLD.paid_cents IS NEW.paid_cents
  AND OLD.change_cents IS NEW.change_cents
  AND OLD.user_id IS NEW.user_id
  AND OLD.ref_sale_id IS NEW.ref_sale_id
  AND OLD.credit_note_reason_code IS NEW.credit_note_reason_code
  AND OLD.credit_note_reason IS NEW.credit_note_reason
  AND OLD.approval_id IS NEW.approval_id
  AND OLD.op_id IS NEW.op_id
)
BEGIN
  SELECT RAISE(ABORT, 'las ventas no se modifican: se anulan con un evento');
END;
--> statement-breakpoint
CREATE TRIGGER sales_no_delete BEFORE DELETE ON sales
WHEN (SELECT value FROM local_meta WHERE key = 'allow_demo_wipe') IS NOT '1'
BEGIN
  SELECT RAISE(ABORT, 'las ventas no se modifican: se anulan con un evento');
END;
--> statement-breakpoint
CREATE TRIGGER sale_items_no_update BEFORE UPDATE ON sale_items
WHEN NOT (
  OLD.id IS NEW.id
  AND OLD.branch_id IS NEW.branch_id
  AND OLD.created_at IS NEW.created_at
  AND OLD.deleted_at IS NEW.deleted_at
  AND OLD.sale_id IS NEW.sale_id
  AND OLD.line_no IS NEW.line_no
  AND OLD.product_id IS NEW.product_id
  AND OLD.unit_id IS NEW.unit_id
  AND OLD.product_name IS NEW.product_name
  AND OLD.unit_name IS NEW.unit_name
  AND OLD.unit_factor IS NEW.unit_factor
  AND OLD.qty_units IS NEW.qty_units
  AND OLD.qty_base IS NEW.qty_base
  AND OLD.unit_price_cents IS NEW.unit_price_cents
  AND OLD.line_discount_cents IS NEW.line_discount_cents
  AND OLD.global_discount_cents IS NEW.global_discount_cents
  AND OLD.base_cents IS NEW.base_cents
  AND OLD.igv_cents IS NEW.igv_cents
  AND OLD.total_cents IS NEW.total_cents
  AND OLD.tax_affectation IS NEW.tax_affectation
  AND OLD.sunat_affectation_code IS NEW.sunat_affectation_code
  AND OLD.igv_rate_bp IS NEW.igv_rate_bp
  AND OLD.sale_condition IS NEW.sale_condition
)
BEGIN
  SELECT RAISE(ABORT, 'las líneas de venta no se modifican');
END;
--> statement-breakpoint
CREATE TRIGGER sale_items_no_delete BEFORE DELETE ON sale_items
WHEN (SELECT value FROM local_meta WHERE key = 'allow_demo_wipe') IS NOT '1'
BEGIN
  SELECT RAISE(ABORT, 'las líneas de venta no se modifican');
END;
--> statement-breakpoint
CREATE TRIGGER sale_item_lots_no_update BEFORE UPDATE ON sale_item_lots
WHEN NOT (
  OLD.id IS NEW.id
  AND OLD.branch_id IS NEW.branch_id
  AND OLD.created_at IS NEW.created_at
  AND OLD.deleted_at IS NEW.deleted_at
  AND OLD.sale_item_id IS NEW.sale_item_id
  AND OLD.lot_id IS NEW.lot_id
  AND OLD.qty_base IS NEW.qty_base
  AND OLD.movement_id IS NEW.movement_id
)
BEGIN
  SELECT RAISE(ABORT, 'la asignación de lotes de una venta no se modifica');
END;
--> statement-breakpoint
CREATE TRIGGER sale_item_lots_no_delete BEFORE DELETE ON sale_item_lots
WHEN (SELECT value FROM local_meta WHERE key = 'allow_demo_wipe') IS NOT '1'
BEGIN
  SELECT RAISE(ABORT, 'la asignación de lotes de una venta no se modifica');
END;
--> statement-breakpoint
CREATE TRIGGER sale_payments_no_update BEFORE UPDATE ON sale_payments
WHEN NOT (
  OLD.id IS NEW.id
  AND OLD.branch_id IS NEW.branch_id
  AND OLD.created_at IS NEW.created_at
  AND OLD.deleted_at IS NEW.deleted_at
  AND OLD.sale_id IS NEW.sale_id
  AND OLD.method IS NEW.method
  AND OLD.amount_cents IS NEW.amount_cents
  AND OLD.received_cents IS NEW.received_cents
  AND OLD.reference IS NEW.reference
)
BEGIN
  SELECT RAISE(ABORT, 'los pagos de una venta no se modifican');
END;
--> statement-breakpoint
CREATE TRIGGER sale_payments_no_delete BEFORE DELETE ON sale_payments
WHEN (SELECT value FROM local_meta WHERE key = 'allow_demo_wipe') IS NOT '1'
BEGIN
  SELECT RAISE(ABORT, 'los pagos de una venta no se modifican');
END;
--> statement-breakpoint
CREATE TRIGGER sale_voids_no_update BEFORE UPDATE ON sale_voids
WHEN NOT (
  OLD.id IS NEW.id
  AND OLD.branch_id IS NEW.branch_id
  AND OLD.created_at IS NEW.created_at
  AND OLD.deleted_at IS NEW.deleted_at
  AND OLD.sale_id IS NEW.sale_id
  AND OLD.reason IS NEW.reason
  AND OLD.user_id IS NEW.user_id
  AND OLD.approval_id IS NEW.approval_id
  AND OLD.terminal_id IS NEW.terminal_id
  AND OLD.cash_session_id IS NEW.cash_session_id
  AND OLD.refund_cents IS NEW.refund_cents
  AND OLD.refund_method IS NEW.refund_method
  AND OLD.credit_note_sale_id IS NEW.credit_note_sale_id
  AND OLD.voided_at IS NEW.voided_at
)
BEGIN
  SELECT RAISE(ABORT, 'las anulaciones no se modifican');
END;
--> statement-breakpoint
CREATE TRIGGER sale_voids_no_delete BEFORE DELETE ON sale_voids
WHEN (SELECT value FROM local_meta WHERE key = 'allow_demo_wipe') IS NOT '1'
BEGIN
  SELECT RAISE(ABORT, 'las anulaciones no se modifican');
END;
--> statement-breakpoint
CREATE TRIGGER sale_returns_no_update BEFORE UPDATE ON sale_returns
WHEN NOT (
  OLD.id IS NEW.id
  AND OLD.branch_id IS NEW.branch_id
  AND OLD.created_at IS NEW.created_at
  AND OLD.deleted_at IS NEW.deleted_at
  AND OLD.sale_id IS NEW.sale_id
  AND OLD.reason IS NEW.reason
  AND OLD.user_id IS NEW.user_id
  AND OLD.approval_id IS NEW.approval_id
  AND OLD.terminal_id IS NEW.terminal_id
  AND OLD.cash_session_id IS NEW.cash_session_id
  AND OLD.refund_cents IS NEW.refund_cents
  AND OLD.refund_method IS NEW.refund_method
  AND OLD.credit_note_sale_id IS NEW.credit_note_sale_id
  AND OLD.returned_at IS NEW.returned_at
)
BEGIN
  SELECT RAISE(ABORT, 'las devoluciones no se modifican');
END;
--> statement-breakpoint
CREATE TRIGGER sale_returns_no_delete BEFORE DELETE ON sale_returns
WHEN (SELECT value FROM local_meta WHERE key = 'allow_demo_wipe') IS NOT '1'
BEGIN
  SELECT RAISE(ABORT, 'las devoluciones no se modifican');
END;
--> statement-breakpoint
CREATE TRIGGER sale_return_items_no_update BEFORE UPDATE ON sale_return_items
WHEN NOT (
  OLD.id IS NEW.id
  AND OLD.branch_id IS NEW.branch_id
  AND OLD.created_at IS NEW.created_at
  AND OLD.deleted_at IS NEW.deleted_at
  AND OLD.return_id IS NEW.return_id
  AND OLD.sale_item_lot_id IS NEW.sale_item_lot_id
  AND OLD.qty_base IS NEW.qty_base
  AND OLD.refund_cents IS NEW.refund_cents
  AND OLD.movement_id IS NEW.movement_id
)
BEGIN
  SELECT RAISE(ABORT, 'las devoluciones no se modifican');
END;
--> statement-breakpoint
CREATE TRIGGER sale_return_items_no_delete BEFORE DELETE ON sale_return_items
WHEN (SELECT value FROM local_meta WHERE key = 'allow_demo_wipe') IS NOT '1'
BEGIN
  SELECT RAISE(ABORT, 'las devoluciones no se modifican');
END;
--> statement-breakpoint
CREATE TRIGGER controlled_records_no_update BEFORE UPDATE ON controlled_records
WHEN NOT (
  OLD.id IS NEW.id
  AND OLD.branch_id IS NEW.branch_id
  AND OLD.created_at IS NEW.created_at
  AND OLD.deleted_at IS NEW.deleted_at
  AND OLD.sale_id IS NEW.sale_id
  AND OLD.sale_item_id IS NEW.sale_item_id
  AND OLD.prescription_id IS NEW.prescription_id
  AND OLD.product_id IS NEW.product_id
  AND OLD.lot_id IS NEW.lot_id
  AND OLD.qty_base IS NEW.qty_base
  AND OLD.approved_by IS NEW.approved_by
  AND OLD.approval_id IS NEW.approval_id
  AND OLD.recorded_at IS NEW.recorded_at
)
BEGIN
  SELECT RAISE(ABORT, 'el registro de controlados es de solo inserción');
END;
--> statement-breakpoint
CREATE TRIGGER controlled_records_no_delete BEFORE DELETE ON controlled_records
WHEN (SELECT value FROM local_meta WHERE key = 'allow_demo_wipe') IS NOT '1'
BEGIN
  SELECT RAISE(ABORT, 'el registro de controlados es de solo inserción');
END;
