CREATE TABLE `bm_observed` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`bm_id` text NOT NULL,
	`bm_player_id` text NOT NULL,
	`online` integer NOT NULL,
	`start` integer NOT NULL,
	`end` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `bm_observed_player_idx` ON `bm_observed` (`bm_player_id`,`bm_id`,`end`);