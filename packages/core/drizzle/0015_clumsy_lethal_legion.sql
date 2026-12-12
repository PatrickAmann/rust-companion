CREATE TABLE `api_team_reports` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`relay_id` text NOT NULL,
	`server_name` text NOT NULL,
	`reported_at` integer NOT NULL,
	`members` text NOT NULL,
	`leader` text,
	`self_name` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `api_team_reports_relay_idx` ON `api_team_reports` (`relay_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `api_team_reports_user_id_relay_id_unique` ON `api_team_reports` (`user_id`,`relay_id`);--> statement-breakpoint
CREATE TABLE `api_users` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`steam_id` text NOT NULL,
	`admitted_at` integer NOT NULL,
	`last_seen` integer,
	`blocked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `api_users_steam_id_unique` ON `api_users` (`steam_id`);--> statement-breakpoint
ALTER TABLE `api_tokens` ADD `user_id` integer;