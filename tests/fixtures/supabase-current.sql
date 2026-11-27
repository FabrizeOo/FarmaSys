-- GENERADO por tests/unit/supabase-schema.test.ts desde el esquema Drizzle local. No editar a mano.
-- Espejo de las tablas sincronizables. Sin claves foráneas (las operaciones de distintas PCs llegan en cualquier orden;
-- la integridad referencial se valida en la PC). Nadie escribe directo: solo sync_push (SECURITY DEFINER).

CREATE TABLE public.approvals (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  action text NOT NULL,
  payload_hash text NOT NULL,
  approver_id text NOT NULL,
  requested_by text NOT NULL,
  terminal_id text,
  method text NOT NULL,
  status text NOT NULL,
  approved_at text NOT NULL,
  reviewed_by text,
  reviewed_at text,
  review_notes text,
  consumed_at text,
  consumed_ref text
);
CREATE INDEX approvals_status_idx ON public.approvals (status);
ALTER TABLE public.approvals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.approvals FROM anon, authenticated;

CREATE TABLE public.audit_log (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  user_id text,
  action text NOT NULL,
  entity text NOT NULL,
  entity_id text,
  before jsonb,
  after jsonb,
  terminal_id text,
  machine_name text,
  occurred_at text NOT NULL
);
CREATE INDEX audit_log_entity_idx ON public.audit_log (entity, entity_id);
CREATE INDEX audit_log_occurred_idx ON public.audit_log (occurred_at);
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.audit_log FROM anon, authenticated;

CREATE TABLE public.branches (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  code text NOT NULL,
  name text NOT NULL,
  address text,
  district text,
  phone text,
  sanitary_authorization text,
  is_main boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX branches_code_uq ON public.branches (code);
ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.branches FROM anon, authenticated;

CREATE TABLE public.cash_counts (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  session_id text NOT NULL,
  method text NOT NULL,
  expected_cents bigint NOT NULL DEFAULT 0,
  counted_cents bigint NOT NULL DEFAULT 0,
  difference_cents bigint NOT NULL DEFAULT 0,
  notes text
);
CREATE UNIQUE INDEX cash_counts_session_method_uq ON public.cash_counts (session_id, method);
ALTER TABLE public.cash_counts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cash_counts FROM anon, authenticated;

CREATE TABLE public.cash_movements (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  session_id text NOT NULL,
  type text NOT NULL,
  method text NOT NULL DEFAULT 'efectivo',
  amount_cents bigint NOT NULL DEFAULT 0,
  reason text NOT NULL,
  user_id text NOT NULL,
  occurred_at text NOT NULL,
  op_id text
);
CREATE INDEX cash_movements_session_idx ON public.cash_movements (session_id);
CREATE UNIQUE INDEX cash_movements_op_uq ON public.cash_movements (op_id);
ALTER TABLE public.cash_movements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cash_movements FROM anon, authenticated;

CREATE TABLE public.cash_sessions (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  terminal_id text NOT NULL,
  user_id text NOT NULL,
  status text NOT NULL DEFAULT 'abierta',
  opened_at text NOT NULL,
  opening_cents bigint NOT NULL DEFAULT 0,
  closed_at text,
  closed_by text,
  closing_notes text,
  reopened_at text,
  reopen_approval_id text
);
CREATE INDEX cash_sessions_terminal_idx ON public.cash_sessions (terminal_id, status);
ALTER TABLE public.cash_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cash_sessions FROM anon, authenticated;

CREATE TABLE public.categories (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  name text NOT NULL,
  margin_bp bigint NOT NULL DEFAULT 3000
);
CREATE UNIQUE INDEX categories_name_uq ON public.categories (name);
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.categories FROM anon, authenticated;

CREATE TABLE public.controlled_records (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  sale_id text NOT NULL,
  sale_item_id text NOT NULL,
  prescription_id text NOT NULL,
  product_id text NOT NULL,
  lot_id text NOT NULL,
  qty_base bigint NOT NULL,
  approved_by text NOT NULL,
  approval_id text NOT NULL,
  recorded_at text NOT NULL
);
CREATE INDEX controlled_records_product_idx ON public.controlled_records (product_id, recorded_at);
ALTER TABLE public.controlled_records ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.controlled_records FROM anon, authenticated;

CREATE TABLE public.customers (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  doc_type text NOT NULL,
  doc_number text,
  name text NOT NULL,
  address text,
  phone text,
  email text,
  notes text
);
CREATE UNIQUE INDEX customers_doc_uq ON public.customers (doc_type, doc_number);
CREATE INDEX customers_name_idx ON public.customers (name);
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customers FROM anon, authenticated;

CREATE TABLE public.document_series (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  terminal_id text NOT NULL,
  doc_type text NOT NULL,
  series text NOT NULL,
  next_number bigint NOT NULL DEFAULT 1,
  active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX document_series_type_series_uq ON public.document_series (doc_type, series);
ALTER TABLE public.document_series ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.document_series FROM anon, authenticated;

CREATE TABLE public.einvoice_documents (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  sale_id text NOT NULL,
  doc_key text NOT NULL,
  content_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pendiente',
  channel text NOT NULL DEFAULT 'individual',
  provider text NOT NULL,
  environment text NOT NULL,
  attempts bigint NOT NULL DEFAULT 0,
  next_attempt_at text,
  last_error text,
  hash text,
  qr_text text,
  xml_path text,
  cdr_path text,
  sent_at text,
  accepted_at text,
  deadline_at text
);
CREATE UNIQUE INDEX einvoice_doc_key_uq ON public.einvoice_documents (doc_key);
CREATE UNIQUE INDEX einvoice_sale_uq ON public.einvoice_documents (sale_id);
CREATE INDEX einvoice_status_idx ON public.einvoice_documents (status, next_attempt_at);
ALTER TABLE public.einvoice_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.einvoice_documents FROM anon, authenticated;

CREATE TABLE public.inventory_movements (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  product_id text NOT NULL,
  lot_id text NOT NULL,
  type text NOT NULL,
  qty_base bigint NOT NULL,
  op_id text,
  ref_type text,
  ref_id text,
  reason text,
  user_id text,
  approval_id text,
  terminal_id text,
  occurred_at text NOT NULL
);
CREATE INDEX inv_mov_lot_idx ON public.inventory_movements (branch_id, lot_id);
CREATE INDEX inv_mov_product_idx ON public.inventory_movements (branch_id, product_id, occurred_at);
CREATE INDEX inv_mov_ref_idx ON public.inventory_movements (ref_type, ref_id);
ALTER TABLE public.inventory_movements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inventory_movements FROM anon, authenticated;

CREATE TABLE public.laboratories (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  name text NOT NULL
);
CREATE UNIQUE INDEX laboratories_name_uq ON public.laboratories (name);
ALTER TABLE public.laboratories ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.laboratories FROM anon, authenticated;

CREATE TABLE public.lots (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  product_id text NOT NULL,
  lot_code text NOT NULL,
  lot_code_norm text NOT NULL,
  expiry_date text NOT NULL
);
CREATE UNIQUE INDEX lots_identity_uq ON public.lots (product_id, lot_code_norm, expiry_date);
CREATE INDEX lots_expiry_idx ON public.lots (expiry_date);
ALTER TABLE public.lots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lots FROM anon, authenticated;

CREATE TABLE public.movement_costs (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  movement_id text NOT NULL,
  unit_cost_micro_provisional bigint,
  unit_cost_micro_final bigint
);
CREATE UNIQUE INDEX movement_costs_movement_uq ON public.movement_costs (movement_id);
ALTER TABLE public.movement_costs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.movement_costs FROM anon, authenticated;

CREATE TABLE public.payable_payments (
  op_id text,
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  payable_id text NOT NULL,
  amount_cents bigint NOT NULL DEFAULT 0,
  method text NOT NULL,
  reference text,
  paid_at text NOT NULL,
  user_id text NOT NULL
);
CREATE UNIQUE INDEX payable_payments_op_id_uq ON public.payable_payments (op_id);
ALTER TABLE public.payable_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payable_payments FROM anon, authenticated;

CREATE TABLE public.payables (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  purchase_id text NOT NULL,
  supplier_id text NOT NULL,
  total_cents bigint NOT NULL DEFAULT 0,
  due_date text
);
CREATE UNIQUE INDEX payables_purchase_uq ON public.payables (purchase_id);
ALTER TABLE public.payables ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payables FROM anon, authenticated;

CREATE TABLE public.prescriptions (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  sale_id text NOT NULL,
  doctor_name text NOT NULL,
  doctor_cmp text NOT NULL,
  patient_name text NOT NULL,
  patient_doc_number text,
  prescription_date text NOT NULL,
  special_prescription_number text,
  notes text
);
CREATE INDEX prescriptions_sale_idx ON public.prescriptions (sale_id);
ALTER TABLE public.prescriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.prescriptions FROM anon, authenticated;

CREATE TABLE public.price_history (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  product_id text NOT NULL,
  unit_id text NOT NULL,
  old_price_cents bigint,
  new_price_cents bigint NOT NULL,
  changed_by text,
  reason text,
  changed_at text NOT NULL
);
CREATE INDEX price_history_product_idx ON public.price_history (product_id, changed_at);
CREATE INDEX price_history_unit_idx ON public.price_history (unit_id, changed_at, id);
ALTER TABLE public.price_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.price_history FROM anon, authenticated;

CREATE TABLE public.product_barcodes (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  product_id text NOT NULL,
  unit_id text,
  barcode text NOT NULL
);
CREATE UNIQUE INDEX product_barcodes_barcode_uq ON public.product_barcodes (barcode);
ALTER TABLE public.product_barcodes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.product_barcodes FROM anon, authenticated;

CREATE TABLE public.product_units (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  product_id text NOT NULL,
  name text NOT NULL,
  factor bigint NOT NULL,
  price_cents bigint NOT NULL DEFAULT 0,
  is_base boolean NOT NULL DEFAULT false,
  is_default boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  sort_order bigint NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX product_units_uq ON public.product_units (product_id, name);
ALTER TABLE public.product_units ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.product_units FROM anon, authenticated;

CREATE TABLE public.products (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  internal_code text NOT NULL,
  name text NOT NULL,
  dci text,
  concentration text,
  dosage_form text,
  presentation text,
  laboratory_id text,
  category_id text,
  sanitary_registration text,
  digemid_code text,
  sale_condition text NOT NULL DEFAULT 'libre',
  tax_affectation text NOT NULL DEFAULT 'gravado',
  base_unit_name text NOT NULL DEFAULT 'unidad',
  min_stock_base bigint NOT NULL DEFAULT 0,
  shelf_location text,
  equivalence_key text,
  is_generic boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  notes text
);
CREATE UNIQUE INDEX products_internal_code_uq ON public.products (internal_code);
CREATE INDEX products_equivalence_idx ON public.products (equivalence_key);
CREATE INDEX products_name_idx ON public.products (name);
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.products FROM anon, authenticated;

CREATE TABLE public.profiles (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  auth_user_id text,
  username text NOT NULL,
  full_name text NOT NULL,
  email text,
  role_id text NOT NULL,
  pin_hash text,
  cqfp text,
  active boolean NOT NULL DEFAULT true,
  must_change_password boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX profiles_username_uq ON public.profiles (username);
CREATE INDEX profiles_branch_idx ON public.profiles (branch_id);
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.profiles FROM anon, authenticated;

CREATE TABLE public.purchase_item_costs (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  purchase_item_id text NOT NULL,
  unit_cost_cents bigint NOT NULL DEFAULT 0,
  discount_cents bigint NOT NULL DEFAULT 0,
  line_total_cents bigint NOT NULL DEFAULT 0,
  base_unit_cost_micro bigint NOT NULL
);
CREATE UNIQUE INDEX purchase_item_costs_item_uq ON public.purchase_item_costs (purchase_item_id);
ALTER TABLE public.purchase_item_costs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.purchase_item_costs FROM anon, authenticated;

CREATE TABLE public.purchase_items (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  purchase_id text NOT NULL,
  line_no bigint NOT NULL,
  product_id text NOT NULL,
  unit_id text NOT NULL,
  unit_factor bigint NOT NULL,
  qty_units bigint NOT NULL,
  bonus_units bigint NOT NULL DEFAULT 0,
  qty_base bigint NOT NULL,
  lot_id text NOT NULL,
  lot_code text NOT NULL,
  expiry_date text NOT NULL
);
CREATE INDEX purchase_items_purchase_idx ON public.purchase_items (purchase_id);
ALTER TABLE public.purchase_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.purchase_items FROM anon, authenticated;

CREATE TABLE public.purchases (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  supplier_id text NOT NULL,
  doc_type text NOT NULL,
  doc_series text,
  doc_number text NOT NULL,
  issue_date text NOT NULL,
  received_at text NOT NULL,
  payment_condition text NOT NULL DEFAULT 'contado',
  due_date text,
  subtotal_cents bigint NOT NULL DEFAULT 0,
  igv_cents bigint NOT NULL DEFAULT 0,
  total_cents bigint NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'borrador',
  user_id text NOT NULL,
  confirmed_at text,
  notes text
);
CREATE UNIQUE INDEX purchases_doc_uq ON public.purchases (supplier_id, doc_type, doc_series, doc_number);
CREATE INDEX purchases_date_idx ON public.purchases (branch_id, issue_date);
ALTER TABLE public.purchases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.purchases FROM anon, authenticated;

CREATE TABLE public.role_permissions (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  role_id text NOT NULL,
  permission text NOT NULL
);
CREATE UNIQUE INDEX role_permissions_uq ON public.role_permissions (role_id, permission);
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.role_permissions FROM anon, authenticated;

CREATE TABLE public.roles (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  key text NOT NULL,
  name text NOT NULL,
  is_system boolean NOT NULL DEFAULT false,
  max_discount_bp bigint NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX roles_key_uq ON public.roles (key);
ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roles FROM anon, authenticated;

CREATE TABLE public.sale_item_costs (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  sale_item_id text NOT NULL,
  cost_micro_provisional bigint,
  cost_micro_final bigint
);
CREATE UNIQUE INDEX sale_item_costs_item_uq ON public.sale_item_costs (sale_item_id);
ALTER TABLE public.sale_item_costs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sale_item_costs FROM anon, authenticated;

CREATE TABLE public.sale_item_lots (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  sale_item_id text NOT NULL,
  lot_id text NOT NULL,
  qty_base bigint NOT NULL,
  movement_id text NOT NULL
);
CREATE INDEX sale_item_lots_item_idx ON public.sale_item_lots (sale_item_id);
ALTER TABLE public.sale_item_lots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sale_item_lots FROM anon, authenticated;

CREATE TABLE public.sale_items (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  sale_id text NOT NULL,
  line_no bigint NOT NULL,
  product_id text NOT NULL,
  unit_id text NOT NULL,
  product_name text NOT NULL,
  unit_name text NOT NULL,
  unit_factor bigint NOT NULL,
  qty_units bigint NOT NULL,
  qty_base bigint NOT NULL,
  unit_price_cents bigint NOT NULL DEFAULT 0,
  line_discount_cents bigint NOT NULL DEFAULT 0,
  global_discount_cents bigint NOT NULL DEFAULT 0,
  base_cents bigint NOT NULL DEFAULT 0,
  igv_cents bigint NOT NULL DEFAULT 0,
  total_cents bigint NOT NULL DEFAULT 0,
  tax_affectation text NOT NULL,
  sunat_affectation_code text NOT NULL,
  igv_rate_bp bigint NOT NULL,
  sale_condition text NOT NULL
);
CREATE INDEX sale_items_sale_idx ON public.sale_items (sale_id);
CREATE INDEX sale_items_product_idx ON public.sale_items (product_id);
ALTER TABLE public.sale_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sale_items FROM anon, authenticated;

CREATE TABLE public.sale_payments (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  sale_id text NOT NULL,
  method text NOT NULL,
  amount_cents bigint NOT NULL DEFAULT 0,
  received_cents bigint,
  reference text
);
CREATE INDEX sale_payments_sale_idx ON public.sale_payments (sale_id);
ALTER TABLE public.sale_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sale_payments FROM anon, authenticated;

CREATE TABLE public.sale_return_items (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  return_id text NOT NULL,
  sale_item_lot_id text NOT NULL,
  qty_base bigint NOT NULL,
  refund_cents bigint NOT NULL DEFAULT 0,
  movement_id text
);
CREATE INDEX sale_return_items_return_idx ON public.sale_return_items (return_id);
ALTER TABLE public.sale_return_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sale_return_items FROM anon, authenticated;

CREATE TABLE public.sale_returns (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  sale_id text NOT NULL,
  reason text NOT NULL,
  user_id text NOT NULL,
  approval_id text,
  terminal_id text NOT NULL,
  cash_session_id text,
  refund_cents bigint NOT NULL DEFAULT 0,
  refund_method text,
  credit_note_sale_id text,
  returned_at text NOT NULL
);
CREATE INDEX sale_returns_sale_idx ON public.sale_returns (sale_id);
ALTER TABLE public.sale_returns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sale_returns FROM anon, authenticated;

CREATE TABLE public.sale_voids (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  sale_id text NOT NULL,
  reason text NOT NULL,
  user_id text NOT NULL,
  approval_id text,
  terminal_id text NOT NULL,
  cash_session_id text,
  refund_cents bigint NOT NULL DEFAULT 0,
  refund_method text,
  credit_note_sale_id text,
  voided_at text NOT NULL
);
CREATE UNIQUE INDEX sale_voids_sale_uq ON public.sale_voids (sale_id);
ALTER TABLE public.sale_voids ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sale_voids FROM anon, authenticated;

CREATE TABLE public.sales (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  terminal_id text NOT NULL,
  cash_session_id text,
  doc_type text NOT NULL,
  series text NOT NULL,
  number bigint NOT NULL,
  issued_at text NOT NULL,
  issue_date text NOT NULL,
  customer_id text,
  customer_doc_type text,
  customer_doc_number text,
  customer_name text,
  customer_address text,
  currency text NOT NULL DEFAULT 'PEN',
  gross_cents bigint NOT NULL DEFAULT 0,
  discount_cents bigint NOT NULL DEFAULT 0,
  op_gravadas_cents bigint NOT NULL DEFAULT 0,
  op_exoneradas_cents bigint NOT NULL DEFAULT 0,
  op_inafectas_cents bigint NOT NULL DEFAULT 0,
  igv_cents bigint NOT NULL DEFAULT 0,
  total_cents bigint NOT NULL DEFAULT 0,
  igv_rate_bp bigint NOT NULL,
  paid_cents bigint NOT NULL DEFAULT 0,
  change_cents bigint NOT NULL DEFAULT 0,
  user_id text NOT NULL,
  ref_sale_id text,
  credit_note_reason_code text,
  credit_note_reason text,
  approval_id text,
  op_id text
);
CREATE UNIQUE INDEX sales_doc_uq ON public.sales (doc_type, series, number);
CREATE INDEX sales_date_idx ON public.sales (branch_id, issue_date);
CREATE INDEX sales_customer_idx ON public.sales (customer_id);
CREATE INDEX sales_session_idx ON public.sales (cash_session_id);
ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sales FROM anon, authenticated;

CREATE TABLE public.settings (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  key text NOT NULL,
  value text NOT NULL
);
CREATE UNIQUE INDEX settings_branch_key_uq ON public.settings (branch_id, key);
ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.settings FROM anon, authenticated;

CREATE TABLE public.stock_count_items (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  count_id text NOT NULL,
  product_id text NOT NULL,
  lot_id text NOT NULL,
  expected_base bigint NOT NULL,
  counted_base bigint,
  difference_base bigint
);
CREATE UNIQUE INDEX stock_count_items_uq ON public.stock_count_items (count_id, lot_id);
ALTER TABLE public.stock_count_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.stock_count_items FROM anon, authenticated;

CREATE TABLE public.stock_counts (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  status text NOT NULL DEFAULT 'en_curso',
  scope text,
  started_by text NOT NULL,
  started_at text NOT NULL,
  confirmed_by text,
  confirmed_at text,
  approval_id text,
  notes text
);
ALTER TABLE public.stock_counts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.stock_counts FROM anon, authenticated;

CREATE TABLE public.stock_discrepancies (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  product_id text NOT NULL,
  lot_id text,
  qty_base bigint NOT NULL,
  detected_at text NOT NULL,
  status text NOT NULL DEFAULT 'abierta',
  resolution text,
  resolved_by text,
  resolved_at text
);
CREATE INDEX stock_discrepancies_status_idx ON public.stock_discrepancies (status);
ALTER TABLE public.stock_discrepancies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.stock_discrepancies FROM anon, authenticated;

CREATE TABLE public.suppliers (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  ruc text NOT NULL,
  business_name text NOT NULL,
  trade_name text,
  contact_name text,
  phone text,
  email text,
  address text,
  payment_terms_days bigint NOT NULL DEFAULT 0,
  notes text,
  active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX suppliers_ruc_uq ON public.suppliers (ruc);
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.suppliers FROM anon, authenticated;

CREATE TABLE public.terminals (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  name text NOT NULL,
  hardware_fingerprint text,
  status text NOT NULL DEFAULT 'activa',
  enrolled_at text NOT NULL,
  last_seen_at text
);
CREATE INDEX terminals_branch_idx ON public.terminals (branch_id);
ALTER TABLE public.terminals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.terminals FROM anon, authenticated;

CREATE TABLE public.transfer_items (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  transfer_id text NOT NULL,
  product_id text NOT NULL,
  lot_id text NOT NULL,
  qty_base bigint NOT NULL
);
ALTER TABLE public.transfer_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.transfer_items FROM anon, authenticated;

CREATE TABLE public.transfers (
  id text PRIMARY KEY,
  branch_id text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  from_branch_id text NOT NULL,
  to_branch_id text NOT NULL,
  status text NOT NULL DEFAULT 'enviada',
  sent_by text NOT NULL,
  sent_at text NOT NULL,
  received_by text,
  received_at text,
  notes text
);
ALTER TABLE public.transfers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.transfers FROM anon, authenticated;
