CREATE TABLE `pin_attempts` (
	`profile_id` text PRIMARY KEY NOT NULL,
	`failed_attempts` integer DEFAULT 0 NOT NULL,
	`locked_until` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `approvals` ADD `consumed_at` text;--> statement-breakpoint
ALTER TABLE `approvals` ADD `consumed_ref` text;--> statement-breakpoint
ALTER TABLE `profiles` ADD `must_change_password` integer DEFAULT false NOT NULL;