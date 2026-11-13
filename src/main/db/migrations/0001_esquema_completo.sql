CREATE TABLE `branches` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`address` text,
	`district` text,
	`phone` text,
	`sanitary_authorization` text,
	`is_main` integer DEFAULT false NOT NULL,
	`active` integer DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `branches_code_uq` ON `branches` (`code`);--> statement-breakpoint
CREATE TABLE `document_series` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`terminal_id` text NOT NULL,
	`doc_type` text NOT NULL,
	`series` text NOT NULL,
	`next_number` integer DEFAULT 1 NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	FOREIGN KEY (`terminal_id`) REFERENCES `terminals`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `document_series_type_series_uq` ON `document_series` (`doc_type`,`series`);--> statement-breakpoint
CREATE TABLE `terminals` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`name` text NOT NULL,
	`hardware_fingerprint` text,
	`status` text DEFAULT 'activa' NOT NULL,
	`enrolled_at` text NOT NULL,
	`last_seen_at` text
);
--> statement-breakpoint
CREATE INDEX `terminals_branch_idx` ON `terminals` (`branch_id`);--> statement-breakpoint
CREATE TABLE `approvals` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`action` text NOT NULL,
	`payload_hash` text NOT NULL,
	`approver_id` text NOT NULL,
	`requested_by` text NOT NULL,
	`terminal_id` text,
	`method` text NOT NULL,
	`status` text NOT NULL,
	`approved_at` text NOT NULL,
	`reviewed_by` text,
	`reviewed_at` text,
	`review_notes` text,
	FOREIGN KEY (`approver_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requested_by`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`terminal_id`) REFERENCES `terminals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reviewed_by`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `approvals_status_idx` ON `approvals` (`status`);--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`user_id` text,
	`action` text NOT NULL,
	`entity` text NOT NULL,
	`entity_id` text,
	`before` text,
	`after` text,
	`terminal_id` text,
	`machine_name` text,
	`occurred_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `audit_log_entity_idx` ON `audit_log` (`entity`,`entity_id`);--> statement-breakpoint
CREATE INDEX `audit_log_occurred_idx` ON `audit_log` (`occurred_at`);--> statement-breakpoint
CREATE TABLE `local_credentials` (
	`profile_id` text PRIMARY KEY NOT NULL,
	`password_hash` text NOT NULL,
	`permissions_snapshot` text NOT NULL,
	`role_key` text NOT NULL,
	`valid_until` text NOT NULL,
	`failed_attempts` integer DEFAULT 0 NOT NULL,
	`locked_until` text,
	`last_online_auth_at` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`auth_user_id` text,
	`username` text NOT NULL,
	`full_name` text NOT NULL,
	`email` text,
	`role_id` text NOT NULL,
	`pin_hash` text,
	`cqfp` text,
	`active` integer DEFAULT true NOT NULL,
	FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `profiles_username_uq` ON `profiles` (`username`);--> statement-breakpoint
CREATE INDEX `profiles_branch_idx` ON `profiles` (`branch_id`);--> statement-breakpoint
CREATE TABLE `role_permissions` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`role_id` text NOT NULL,
	`permission` text NOT NULL,
	FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `role_permissions_uq` ON `role_permissions` (`role_id`,`permission`);--> statement-breakpoint
CREATE TABLE `roles` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`key` text NOT NULL,
	`name` text NOT NULL,
	`is_system` integer DEFAULT false NOT NULL,
	`max_discount_bp` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `roles_key_uq` ON `roles` (`key`);--> statement-breakpoint
CREATE TABLE `categories` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`name` text NOT NULL,
	`margin_bp` integer DEFAULT 3000 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `categories_name_uq` ON `categories` (`name`);--> statement-breakpoint
CREATE TABLE `laboratories` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`name` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `laboratories_name_uq` ON `laboratories` (`name`);--> statement-breakpoint
CREATE TABLE `price_history` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`product_id` text NOT NULL,
	`unit_id` text NOT NULL,
	`old_price_cents` integer,
	`new_price_cents` integer NOT NULL,
	`changed_by` text,
	`reason` text,
	`changed_at` text NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `product_units`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`changed_by`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `price_history_product_idx` ON `price_history` (`product_id`,`changed_at`);--> statement-breakpoint
CREATE TABLE `product_barcodes` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`product_id` text NOT NULL,
	`unit_id` text,
	`barcode` text NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `product_units`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `product_barcodes_barcode_uq` ON `product_barcodes` (`barcode`);--> statement-breakpoint
CREATE TABLE `product_units` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`product_id` text NOT NULL,
	`name` text NOT NULL,
	`factor` integer NOT NULL,
	`price_cents` integer DEFAULT 0 NOT NULL,
	`is_base` integer DEFAULT false NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `product_units_uq` ON `product_units` (`product_id`,`name`);--> statement-breakpoint
CREATE TABLE `products` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`internal_code` text NOT NULL,
	`name` text NOT NULL,
	`dci` text,
	`concentration` text,
	`dosage_form` text,
	`presentation` text,
	`laboratory_id` text,
	`category_id` text,
	`sanitary_registration` text,
	`digemid_code` text,
	`sale_condition` text DEFAULT 'libre' NOT NULL,
	`tax_affectation` text DEFAULT 'gravado' NOT NULL,
	`base_unit_name` text DEFAULT 'unidad' NOT NULL,
	`min_stock_base` integer DEFAULT 0 NOT NULL,
	`shelf_location` text,
	`equivalence_key` text,
	`is_generic` integer DEFAULT false NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`notes` text,
	FOREIGN KEY (`laboratory_id`) REFERENCES `laboratories`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `products_internal_code_uq` ON `products` (`internal_code`);--> statement-breakpoint
CREATE INDEX `products_equivalence_idx` ON `products` (`equivalence_key`);--> statement-breakpoint
CREATE INDEX `products_name_idx` ON `products` (`name`);--> statement-breakpoint
CREATE TABLE `inventory_movements` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`product_id` text NOT NULL,
	`lot_id` text NOT NULL,
	`type` text NOT NULL,
	`qty_base` integer NOT NULL,
	`op_id` text,
	`ref_type` text,
	`ref_id` text,
	`reason` text,
	`user_id` text,
	`approval_id` text,
	`terminal_id` text,
	`occurred_at` text NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lot_id`) REFERENCES `lots`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`approval_id`) REFERENCES `approvals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`terminal_id`) REFERENCES `terminals`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `inv_mov_lot_idx` ON `inventory_movements` (`branch_id`,`lot_id`);--> statement-breakpoint
CREATE INDEX `inv_mov_product_idx` ON `inventory_movements` (`branch_id`,`product_id`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `inv_mov_ref_idx` ON `inventory_movements` (`ref_type`,`ref_id`);--> statement-breakpoint
CREATE TABLE `lots` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`product_id` text NOT NULL,
	`lot_code` text NOT NULL,
	`lot_code_norm` text NOT NULL,
	`expiry_date` text NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `lots_identity_uq` ON `lots` (`product_id`,`lot_code_norm`,`expiry_date`);--> statement-breakpoint
CREATE INDEX `lots_expiry_idx` ON `lots` (`expiry_date`);--> statement-breakpoint
CREATE TABLE `movement_costs` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`movement_id` text NOT NULL,
	`unit_cost_micro_provisional` integer,
	`unit_cost_micro_final` integer,
	FOREIGN KEY (`movement_id`) REFERENCES `inventory_movements`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `movement_costs_movement_uq` ON `movement_costs` (`movement_id`);--> statement-breakpoint
CREATE TABLE `stock_balances` (
	`branch_id` text NOT NULL,
	`lot_id` text NOT NULL,
	`product_id` text NOT NULL,
	`qty_base` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`branch_id`, `lot_id`),
	FOREIGN KEY (`lot_id`) REFERENCES `lots`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `stock_balances_product_idx` ON `stock_balances` (`branch_id`,`product_id`);--> statement-breakpoint
CREATE TABLE `stock_count_items` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`count_id` text NOT NULL,
	`product_id` text NOT NULL,
	`lot_id` text NOT NULL,
	`expected_base` integer NOT NULL,
	`counted_base` integer,
	`difference_base` integer,
	FOREIGN KEY (`count_id`) REFERENCES `stock_counts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lot_id`) REFERENCES `lots`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stock_count_items_uq` ON `stock_count_items` (`count_id`,`lot_id`);--> statement-breakpoint
CREATE TABLE `stock_counts` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`status` text DEFAULT 'en_curso' NOT NULL,
	`scope` text,
	`started_by` text NOT NULL,
	`started_at` text NOT NULL,
	`confirmed_by` text,
	`confirmed_at` text,
	`approval_id` text,
	`notes` text,
	FOREIGN KEY (`started_by`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`confirmed_by`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`approval_id`) REFERENCES `approvals`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `stock_discrepancies` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`product_id` text NOT NULL,
	`lot_id` text,
	`qty_base` integer NOT NULL,
	`detected_at` text NOT NULL,
	`status` text DEFAULT 'abierta' NOT NULL,
	`resolution` text,
	`resolved_by` text,
	`resolved_at` text,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lot_id`) REFERENCES `lots`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`resolved_by`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `stock_discrepancies_status_idx` ON `stock_discrepancies` (`status`);--> statement-breakpoint
CREATE TABLE `transfer_items` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`transfer_id` text NOT NULL,
	`product_id` text NOT NULL,
	`lot_id` text NOT NULL,
	`qty_base` integer NOT NULL,
	FOREIGN KEY (`transfer_id`) REFERENCES `transfers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lot_id`) REFERENCES `lots`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `transfers` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`from_branch_id` text NOT NULL,
	`to_branch_id` text NOT NULL,
	`status` text DEFAULT 'enviada' NOT NULL,
	`sent_by` text NOT NULL,
	`sent_at` text NOT NULL,
	`received_by` text,
	`received_at` text,
	`notes` text,
	FOREIGN KEY (`sent_by`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`received_by`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `payable_payments` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`payable_id` text NOT NULL,
	`amount_cents` integer DEFAULT 0 NOT NULL,
	`method` text NOT NULL,
	`reference` text,
	`paid_at` text NOT NULL,
	`user_id` text NOT NULL,
	FOREIGN KEY (`payable_id`) REFERENCES `payables`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `payables` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`purchase_id` text NOT NULL,
	`supplier_id` text NOT NULL,
	`total_cents` integer DEFAULT 0 NOT NULL,
	`due_date` text,
	FOREIGN KEY (`purchase_id`) REFERENCES `purchases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payables_purchase_uq` ON `payables` (`purchase_id`);--> statement-breakpoint
CREATE TABLE `purchase_item_costs` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`purchase_item_id` text NOT NULL,
	`unit_cost_cents` integer DEFAULT 0 NOT NULL,
	`discount_cents` integer DEFAULT 0 NOT NULL,
	`line_total_cents` integer DEFAULT 0 NOT NULL,
	`base_unit_cost_micro` integer NOT NULL,
	FOREIGN KEY (`purchase_item_id`) REFERENCES `purchase_items`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `purchase_item_costs_item_uq` ON `purchase_item_costs` (`purchase_item_id`);--> statement-breakpoint
CREATE TABLE `purchase_items` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`purchase_id` text NOT NULL,
	`line_no` integer NOT NULL,
	`product_id` text NOT NULL,
	`unit_id` text NOT NULL,
	`unit_factor` integer NOT NULL,
	`qty_units` integer NOT NULL,
	`bonus_units` integer DEFAULT 0 NOT NULL,
	`qty_base` integer NOT NULL,
	`lot_id` text NOT NULL,
	`lot_code` text NOT NULL,
	`expiry_date` text NOT NULL,
	FOREIGN KEY (`purchase_id`) REFERENCES `purchases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `product_units`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lot_id`) REFERENCES `lots`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `purchase_items_purchase_idx` ON `purchase_items` (`purchase_id`);--> statement-breakpoint
CREATE TABLE `purchases` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`supplier_id` text NOT NULL,
	`doc_type` text NOT NULL,
	`doc_series` text,
	`doc_number` text NOT NULL,
	`issue_date` text NOT NULL,
	`received_at` text NOT NULL,
	`payment_condition` text DEFAULT 'contado' NOT NULL,
	`due_date` text,
	`subtotal_cents` integer DEFAULT 0 NOT NULL,
	`igv_cents` integer DEFAULT 0 NOT NULL,
	`total_cents` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'borrador' NOT NULL,
	`user_id` text NOT NULL,
	`confirmed_at` text,
	`notes` text,
	FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `purchases_doc_uq` ON `purchases` (`supplier_id`,`doc_type`,`doc_series`,`doc_number`);--> statement-breakpoint
CREATE INDEX `purchases_date_idx` ON `purchases` (`branch_id`,`issue_date`);--> statement-breakpoint
CREATE TABLE `suppliers` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`ruc` text NOT NULL,
	`business_name` text NOT NULL,
	`trade_name` text,
	`contact_name` text,
	`phone` text,
	`email` text,
	`address` text,
	`payment_terms_days` integer DEFAULT 0 NOT NULL,
	`notes` text,
	`active` integer DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `suppliers_ruc_uq` ON `suppliers` (`ruc`);--> statement-breakpoint
CREATE TABLE `cash_counts` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`session_id` text NOT NULL,
	`method` text NOT NULL,
	`expected_cents` integer DEFAULT 0 NOT NULL,
	`counted_cents` integer DEFAULT 0 NOT NULL,
	`difference_cents` integer DEFAULT 0 NOT NULL,
	`notes` text,
	FOREIGN KEY (`session_id`) REFERENCES `cash_sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `cash_counts_session_method_uq` ON `cash_counts` (`session_id`,`method`);--> statement-breakpoint
CREATE TABLE `cash_movements` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`session_id` text NOT NULL,
	`type` text NOT NULL,
	`method` text DEFAULT 'efectivo' NOT NULL,
	`amount_cents` integer DEFAULT 0 NOT NULL,
	`reason` text NOT NULL,
	`user_id` text NOT NULL,
	`occurred_at` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `cash_sessions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `cash_movements_session_idx` ON `cash_movements` (`session_id`);--> statement-breakpoint
CREATE TABLE `cash_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`terminal_id` text NOT NULL,
	`user_id` text NOT NULL,
	`status` text DEFAULT 'abierta' NOT NULL,
	`opened_at` text NOT NULL,
	`opening_cents` integer DEFAULT 0 NOT NULL,
	`closed_at` text,
	`closed_by` text,
	`closing_notes` text,
	`reopened_at` text,
	`reopen_approval_id` text,
	FOREIGN KEY (`terminal_id`) REFERENCES `terminals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`closed_by`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reopen_approval_id`) REFERENCES `approvals`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `cash_sessions_terminal_idx` ON `cash_sessions` (`terminal_id`,`status`);--> statement-breakpoint
CREATE TABLE `controlled_records` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`sale_id` text NOT NULL,
	`sale_item_id` text NOT NULL,
	`prescription_id` text NOT NULL,
	`product_id` text NOT NULL,
	`lot_id` text NOT NULL,
	`qty_base` integer NOT NULL,
	`approved_by` text NOT NULL,
	`approval_id` text NOT NULL,
	`recorded_at` text NOT NULL,
	FOREIGN KEY (`sale_id`) REFERENCES `sales`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sale_item_id`) REFERENCES `sale_items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`prescription_id`) REFERENCES `prescriptions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lot_id`) REFERENCES `lots`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`approved_by`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`approval_id`) REFERENCES `approvals`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `controlled_records_product_idx` ON `controlled_records` (`product_id`,`recorded_at`);--> statement-breakpoint
CREATE TABLE `customers` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`doc_type` text NOT NULL,
	`doc_number` text,
	`name` text NOT NULL,
	`address` text,
	`phone` text,
	`email` text,
	`notes` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `customers_doc_uq` ON `customers` (`doc_type`,`doc_number`);--> statement-breakpoint
CREATE INDEX `customers_name_idx` ON `customers` (`name`);--> statement-breakpoint
CREATE TABLE `held_sales` (
	`id` text PRIMARY KEY NOT NULL,
	`terminal_id` text NOT NULL,
	`user_id` text NOT NULL,
	`label` text NOT NULL,
	`payload` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `prescriptions` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`sale_id` text NOT NULL,
	`doctor_name` text NOT NULL,
	`doctor_cmp` text NOT NULL,
	`patient_name` text NOT NULL,
	`patient_doc_number` text,
	`prescription_date` text NOT NULL,
	`special_prescription_number` text,
	`notes` text,
	FOREIGN KEY (`sale_id`) REFERENCES `sales`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `prescriptions_sale_idx` ON `prescriptions` (`sale_id`);--> statement-breakpoint
CREATE TABLE `sale_item_costs` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`sale_item_id` text NOT NULL,
	`cost_micro_provisional` integer,
	`cost_micro_final` integer,
	FOREIGN KEY (`sale_item_id`) REFERENCES `sale_items`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sale_item_costs_item_uq` ON `sale_item_costs` (`sale_item_id`);--> statement-breakpoint
CREATE TABLE `sale_item_lots` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`sale_item_id` text NOT NULL,
	`lot_id` text NOT NULL,
	`qty_base` integer NOT NULL,
	`movement_id` text NOT NULL,
	FOREIGN KEY (`sale_item_id`) REFERENCES `sale_items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`lot_id`) REFERENCES `lots`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`movement_id`) REFERENCES `inventory_movements`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sale_item_lots_item_idx` ON `sale_item_lots` (`sale_item_id`);--> statement-breakpoint
CREATE TABLE `sale_items` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`sale_id` text NOT NULL,
	`line_no` integer NOT NULL,
	`product_id` text NOT NULL,
	`unit_id` text NOT NULL,
	`product_name` text NOT NULL,
	`unit_name` text NOT NULL,
	`unit_factor` integer NOT NULL,
	`qty_units` integer NOT NULL,
	`qty_base` integer NOT NULL,
	`unit_price_cents` integer DEFAULT 0 NOT NULL,
	`line_discount_cents` integer DEFAULT 0 NOT NULL,
	`global_discount_cents` integer DEFAULT 0 NOT NULL,
	`base_cents` integer DEFAULT 0 NOT NULL,
	`igv_cents` integer DEFAULT 0 NOT NULL,
	`total_cents` integer DEFAULT 0 NOT NULL,
	`tax_affectation` text NOT NULL,
	`sunat_affectation_code` text NOT NULL,
	`igv_rate_bp` integer NOT NULL,
	`sale_condition` text NOT NULL,
	FOREIGN KEY (`sale_id`) REFERENCES `sales`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `product_units`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sale_items_sale_idx` ON `sale_items` (`sale_id`);--> statement-breakpoint
CREATE INDEX `sale_items_product_idx` ON `sale_items` (`product_id`);--> statement-breakpoint
CREATE TABLE `sale_payments` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`sale_id` text NOT NULL,
	`method` text NOT NULL,
	`amount_cents` integer DEFAULT 0 NOT NULL,
	`received_cents` integer,
	`reference` text,
	FOREIGN KEY (`sale_id`) REFERENCES `sales`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sale_payments_sale_idx` ON `sale_payments` (`sale_id`);--> statement-breakpoint
CREATE TABLE `sale_return_items` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`return_id` text NOT NULL,
	`sale_item_lot_id` text NOT NULL,
	`qty_base` integer NOT NULL,
	`refund_cents` integer DEFAULT 0 NOT NULL,
	`movement_id` text,
	FOREIGN KEY (`return_id`) REFERENCES `sale_returns`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sale_item_lot_id`) REFERENCES `sale_item_lots`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`movement_id`) REFERENCES `inventory_movements`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sale_return_items_return_idx` ON `sale_return_items` (`return_id`);--> statement-breakpoint
CREATE TABLE `sale_returns` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`sale_id` text NOT NULL,
	`reason` text NOT NULL,
	`user_id` text NOT NULL,
	`approval_id` text,
	`terminal_id` text NOT NULL,
	`cash_session_id` text,
	`refund_cents` integer DEFAULT 0 NOT NULL,
	`refund_method` text,
	`credit_note_sale_id` text,
	`returned_at` text NOT NULL,
	FOREIGN KEY (`sale_id`) REFERENCES `sales`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`approval_id`) REFERENCES `approvals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`terminal_id`) REFERENCES `terminals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`cash_session_id`) REFERENCES `cash_sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sale_returns_sale_idx` ON `sale_returns` (`sale_id`);--> statement-breakpoint
CREATE TABLE `sale_voids` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`sale_id` text NOT NULL,
	`reason` text NOT NULL,
	`user_id` text NOT NULL,
	`approval_id` text,
	`terminal_id` text NOT NULL,
	`cash_session_id` text,
	`refund_cents` integer DEFAULT 0 NOT NULL,
	`refund_method` text,
	`credit_note_sale_id` text,
	`voided_at` text NOT NULL,
	FOREIGN KEY (`sale_id`) REFERENCES `sales`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`approval_id`) REFERENCES `approvals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`terminal_id`) REFERENCES `terminals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`cash_session_id`) REFERENCES `cash_sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sale_voids_sale_uq` ON `sale_voids` (`sale_id`);--> statement-breakpoint
CREATE TABLE `sales` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`terminal_id` text NOT NULL,
	`cash_session_id` text,
	`doc_type` text NOT NULL,
	`series` text NOT NULL,
	`number` integer NOT NULL,
	`issued_at` text NOT NULL,
	`issue_date` text NOT NULL,
	`customer_id` text,
	`customer_doc_type` text,
	`customer_doc_number` text,
	`customer_name` text,
	`customer_address` text,
	`currency` text DEFAULT 'PEN' NOT NULL,
	`gross_cents` integer DEFAULT 0 NOT NULL,
	`discount_cents` integer DEFAULT 0 NOT NULL,
	`op_gravadas_cents` integer DEFAULT 0 NOT NULL,
	`op_exoneradas_cents` integer DEFAULT 0 NOT NULL,
	`op_inafectas_cents` integer DEFAULT 0 NOT NULL,
	`igv_cents` integer DEFAULT 0 NOT NULL,
	`total_cents` integer DEFAULT 0 NOT NULL,
	`igv_rate_bp` integer NOT NULL,
	`paid_cents` integer DEFAULT 0 NOT NULL,
	`change_cents` integer DEFAULT 0 NOT NULL,
	`user_id` text NOT NULL,
	`ref_sale_id` text,
	`credit_note_reason_code` text,
	`credit_note_reason` text,
	`approval_id` text,
	`op_id` text,
	FOREIGN KEY (`terminal_id`) REFERENCES `terminals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`cash_session_id`) REFERENCES `cash_sessions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`approval_id`) REFERENCES `approvals`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sales_doc_uq` ON `sales` (`doc_type`,`series`,`number`);--> statement-breakpoint
CREATE INDEX `sales_date_idx` ON `sales` (`branch_id`,`issue_date`);--> statement-breakpoint
CREATE INDEX `sales_customer_idx` ON `sales` (`customer_id`);--> statement-breakpoint
CREATE INDEX `sales_session_idx` ON `sales` (`cash_session_id`);--> statement-breakpoint
CREATE TABLE `einvoice_documents` (
	`id` text PRIMARY KEY NOT NULL,
	`branch_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`synced_at` text,
	`sale_id` text NOT NULL,
	`doc_key` text NOT NULL,
	`content_hash` text NOT NULL,
	`status` text DEFAULT 'pendiente' NOT NULL,
	`channel` text DEFAULT 'individual' NOT NULL,
	`provider` text NOT NULL,
	`environment` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` text,
	`last_error` text,
	`hash` text,
	`qr_text` text,
	`xml_path` text,
	`cdr_path` text,
	`sent_at` text,
	`accepted_at` text,
	`deadline_at` text,
	FOREIGN KEY (`sale_id`) REFERENCES `sales`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `einvoice_doc_key_uq` ON `einvoice_documents` (`doc_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `einvoice_sale_uq` ON `einvoice_documents` (`sale_id`);--> statement-breakpoint
CREATE INDEX `einvoice_status_idx` ON `einvoice_documents` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE TABLE `outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`op_type` text NOT NULL,
	`payload` text NOT NULL,
	`payload_hash` text NOT NULL,
	`hmac` text,
	`status` text DEFAULT 'pendiente' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` text,
	`last_error` text,
	`created_at` text NOT NULL,
	`confirmed_at` text
);
--> statement-breakpoint
CREATE INDEX `outbox_status_idx` ON `outbox` (`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `sync_cursors` (
	`scope` text PRIMARY KEY NOT NULL,
	`cursor` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL
);
