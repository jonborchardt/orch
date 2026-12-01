ALTER TABLE `tickets` ADD `origin` text;--> statement-breakpoint
ALTER TABLE `tickets` ADD `originJob` text;--> statement-breakpoint
ALTER TABLE `tickets` ADD `originTicket` integer;--> statement-breakpoint
ALTER TABLE `tickets` ADD `originCommit` text;--> statement-breakpoint
ALTER TABLE `tickets` ADD `originRole` text;--> statement-breakpoint
DROP INDEX IF EXISTS `tickets_import_idx`;--> statement-breakpoint
CREATE INDEX `tickets_origin_job_idx` ON `tickets` (`originJob`);--> statement-breakpoint
ALTER TABLE `tickets` DROP COLUMN `importSource`;--> statement-breakpoint
ALTER TABLE `tickets` DROP COLUMN `importId`;