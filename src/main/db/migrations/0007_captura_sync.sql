CREATE TABLE `sync_capture` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`op_id` text,
	`tbl` text NOT NULL,
	`row_id` text NOT NULL,
	`data` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `sync_capture_op_idx` ON `sync_capture` (`op_id`,`seq`);--> statement-breakpoint
CREATE TABLE `sync_envelope` (
	`op_id` text PRIMARY KEY NOT NULL,
	`op_type` text NOT NULL,
	`author_id` text,
	`terminal_id` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sync_inbox` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`scope` text NOT NULL,
	`seq` integer NOT NULL,
	`tbl` text NOT NULL,
	`row_id` text NOT NULL,
	`data` text NOT NULL,
	`error` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `sync_inbox_seq_idx` ON `sync_inbox` (`seq`);--> statement-breakpoint
CREATE TABLE `sync_row_versions` (
	`tbl` text NOT NULL,
	`row_id` text NOT NULL,
	`seq` integer NOT NULL,
	PRIMARY KEY(`tbl`, `row_id`)
);
