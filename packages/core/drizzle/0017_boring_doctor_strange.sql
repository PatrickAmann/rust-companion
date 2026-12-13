ALTER TABLE `api_users` ADD `admitted_by` text DEFAULT 'code' NOT NULL;--> statement-breakpoint
ALTER TABLE `bm_tracked` ADD `created_at` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `bm_tracked` SET `created_at` = CAST(strftime('%s', 'now') AS INTEGER) * 1000 WHERE `owner_id` <> 0 AND `origin` <> 'bot';
