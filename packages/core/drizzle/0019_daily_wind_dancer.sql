CREATE TABLE `api_base_code_views` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`code_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`at` integer NOT NULL,
	FOREIGN KEY (`code_id`) REFERENCES `api_base_codes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `api_base_code_views_code_idx` ON `api_base_code_views` (`code_id`);--> statement-breakpoint
CREATE TABLE `api_base_codes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`base_id` integer NOT NULL,
	`label` text NOT NULL,
	`secret` blob NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` integer NOT NULL,
	FOREIGN KEY (`base_id`) REFERENCES `api_bases`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `api_base_codes_base_idx` ON `api_base_codes` (`base_id`);--> statement-breakpoint
CREATE TABLE `api_bases` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`owner_id` integer NOT NULL,
	`relay_id` text NOT NULL,
	`wipe` text NOT NULL,
	`name` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`marker_id` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `api_bases_relay_idx` ON `api_bases` (`relay_id`,`wipe`);--> statement-breakpoint
CREATE INDEX `api_bases_owner_idx` ON `api_bases` (`owner_id`,`relay_id`);--> statement-breakpoint
ALTER TABLE `bases` ADD `remote_id` integer;