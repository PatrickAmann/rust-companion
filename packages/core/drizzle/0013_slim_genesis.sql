CREATE TABLE `fight_assignments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`relay_id` text NOT NULL,
	`opponent` text NOT NULL,
	`name` text NOT NULL,
	`ref_kind` text,
	`ref_id` text,
	`anchor_at` integer NOT NULL,
	`wipe_at` integer,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `fight_assignments_relay_idx` ON `fight_assignments` (`relay_id`,`opponent`);