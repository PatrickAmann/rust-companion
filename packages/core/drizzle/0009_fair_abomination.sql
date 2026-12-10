CREATE TABLE `stats_buckets` (
	`member_id` integer NOT NULL,
	`hour` integer NOT NULL,
	`seen_ms` integer DEFAULT 0 NOT NULL,
	`online_ms` integer DEFAULT 0 NOT NULL,
	`afk_ms` integer DEFAULT 0 NOT NULL,
	`meters` real DEFAULT 0 NOT NULL,
	PRIMARY KEY(`member_id`, `hour`)
);
--> statement-breakpoint
CREATE TABLE `stats_deaths` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`member_id` integer NOT NULL,
	`at` integer NOT NULL,
	`x` real,
	`y` real,
	`life_ms` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stats_deaths_key` ON `stats_deaths` (`member_id`,`at`);--> statement-breakpoint
CREATE TABLE `stats_members` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`wipe_id` integer NOT NULL,
	`steam_id` text NOT NULL,
	`name` text NOT NULL,
	`first_at` integer NOT NULL,
	`last_at` integer NOT NULL,
	`last_death_at` integer DEFAULT 0 NOT NULL,
	`last_spawn_at` integer DEFAULT 0 NOT NULL,
	`alive` integer DEFAULT false NOT NULL,
	`online` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stats_members_key` ON `stats_members` (`wipe_id`,`steam_id`);--> statement-breakpoint
CREATE TABLE `stats_track` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`member_id` integer NOT NULL,
	`at` integer NOT NULL,
	`x` integer NOT NULL,
	`y` integer NOT NULL,
	`brk` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `stats_track_member_idx` ON `stats_track` (`member_id`,`at`);--> statement-breakpoint
CREATE TABLE `stats_wipes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`relay_id` text NOT NULL,
	`wipe` text NOT NULL,
	`wipe_at` integer NOT NULL,
	`map_size` integer NOT NULL,
	`first_at` integer NOT NULL,
	`last_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stats_wipes_key` ON `stats_wipes` (`relay_id`,`wipe`);