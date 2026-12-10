CREATE TABLE `map_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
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
	`visibility` text DEFAULT 'own' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `map_items_relay_idx` ON `map_items` (`relay_id`,`wipe`);