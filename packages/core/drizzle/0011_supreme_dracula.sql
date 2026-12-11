CREATE TABLE `base_codes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`base_id` integer NOT NULL,
	`label` text NOT NULL,
	`code` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`base_id`) REFERENCES `bases`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `base_codes_base_idx` ON `base_codes` (`base_id`);--> statement-breakpoint
CREATE TABLE `bases` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`relay_id` text NOT NULL,
	`wipe` text NOT NULL,
	`name` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`marker_id` integer,
	`devices` text DEFAULT '[]' NOT NULL,
	`cameras` text DEFAULT '[]' NOT NULL,
	`visibility` text DEFAULT 'own' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `bases_relay_idx` ON `bases` (`relay_id`,`wipe`);