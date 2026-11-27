ALTER TABLE `payable_payments` ADD `op_id` text;
--> statement-breakpoint
CREATE UNIQUE INDEX `payable_payments_op_id_uq` ON `payable_payments` (`op_id`);
