DROP INDEX `bm_tracked_bm_player_id_group_key_unique`;--> statement-breakpoint
ALTER TABLE `bm_tracked` ADD `owner_id` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `bm_tracked` ADD `relay_id` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `bm_tracked` ADD `origin` text DEFAULT 'bot' NOT NULL;--> statement-breakpoint
CREATE INDEX `bm_tracked_relay_idx` ON `bm_tracked` (`relay_id`,`owner_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `bm_tracked_owner_relay_player_group_unique` ON `bm_tracked` (`owner_id`,`relay_id`,`bm_player_id`,`group_key`);