CREATE TABLE `bm_servers` (
	`relay_id` text PRIMARY KEY NOT NULL,
	`bm_id` text NOT NULL,
	`name` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `bm_tracked` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`bm_player_id` text NOT NULL,
	`group_key` text NOT NULL,
	`group_name` text NOT NULL,
	`name` text NOT NULL,
	`last_seen` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `bm_tracked_bm_player_id_group_key_unique` ON `bm_tracked` (`bm_player_id`,`group_key`);