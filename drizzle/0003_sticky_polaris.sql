CREATE TABLE `devices` (
	`relay_id` text NOT NULL,
	`entity_id` text NOT NULL,
	`type` text NOT NULL,
	`name` text NOT NULL,
	PRIMARY KEY(`relay_id`, `entity_id`)
);
--> statement-breakpoint
CREATE TABLE `rust_state` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `server_players` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`fingerprint` text NOT NULL,
	`relay_id` text NOT NULL,
	`player_id` text NOT NULL,
	`player_token` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `server_players_fingerprint_relay_id_unique` ON `server_players` (`fingerprint`,`relay_id`);--> statement-breakpoint
CREATE TABLE `servers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`relay_id` text NOT NULL,
	`name` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `servers_relay_id_unique` ON `servers` (`relay_id`);