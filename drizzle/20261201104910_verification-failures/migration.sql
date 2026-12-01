CREATE TABLE `verification_failures` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`runId` integer NOT NULL,
	`checkId` text NOT NULL,
	`file` text NOT NULL,
	`name` text NOT NULL,
	`changed` integer,
	CONSTRAINT `fk_verification_failures_runId_verification_runs_id_fk` FOREIGN KEY (`runId`) REFERENCES `verification_runs`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `verification_failures_run_test_idx` ON `verification_failures` (`runId`,`checkId`,`file`,`name`);