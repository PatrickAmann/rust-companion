CREATE TABLE `api_map_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`owner_id` integer NOT NULL,
	`relay_id` text NOT NULL,
	`wipe` text NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`color` text NOT NULL,
	`icon` text NOT NULL,
	`x` real NOT NULL,
	`y` real NOT NULL,
	`x2` real,
	`y2` real,
	`radius` real,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `api_map_items_relay_idx` ON `api_map_items` (`relay_id`,`wipe`);--> statement-breakpoint
CREATE INDEX `api_map_items_owner_idx` ON `api_map_items` (`owner_id`,`relay_id`);--> statement-breakpoint
CREATE TABLE `api_map_wipes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`relay_id` text NOT NULL,
	`wipe` text NOT NULL,
	`since` integer NOT NULL,
	`seen_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `api_map_wipes_user_id_relay_id_unique` ON `api_map_wipes` (`user_id`,`relay_id`);