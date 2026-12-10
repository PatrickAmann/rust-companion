CREATE TABLE `accounts` (
	`fingerprint` text PRIMARY KEY NOT NULL,
	`steam_id` text NOT NULL,
	`steam_name` text NOT NULL,
	`token` text NOT NULL,
	`expires_at` integer NOT NULL,
	`push` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`reminded` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `accounts_steam_id_unique` ON `accounts` (`steam_id`);