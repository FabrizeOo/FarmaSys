ALTER TABLE `cash_movements` ADD `op_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `cash_movements_op_uq` ON `cash_movements` (`op_id`);