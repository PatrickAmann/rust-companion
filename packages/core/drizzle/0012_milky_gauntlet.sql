CREATE TABLE `fight_deaths` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`relay_id` text NOT NULL,
	`at` integer NOT NULL,
	`epoch` integer NOT NULL,
	`name` text,
	`steam_id` text,
	`cause` text,
	`opponent` text
);
--> statement-breakpoint
CREATE INDEX `fight_deaths_relay_idx` ON `fight_deaths` (`relay_id`,`at`);--> statement-breakpoint
CREATE UNIQUE INDEX `fight_deaths_at` ON `fight_deaths` (`at`);--> statement-breakpoint
CREATE TABLE `fight_hits` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`relay_id` text NOT NULL,
	`at` integer NOT NULL,
	`epoch` integer NOT NULL,
	`opponent` text NOT NULL,
	`out` integer NOT NULL,
	`weapon` text NOT NULL,
	`ammo` text NOT NULL,
	`area` text NOT NULL,
	`distance` real,
	`old_hp` real NOT NULL,
	`new_hp` real NOT NULL,
	`info` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `fight_hits_at_idx` ON `fight_hits` (`at`);--> statement-breakpoint
CREATE INDEX `fight_hits_relay_idx` ON `fight_hits` (`relay_id`,`at`);--> statement-breakpoint
CREATE TABLE `fight_opponents` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`relay_id` text NOT NULL,
	`epoch` integer NOT NULL,
	`opponent` text NOT NULL,
	`nr` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fight_opponents_key` ON `fight_opponents` (`relay_id`,`epoch`,`opponent`);