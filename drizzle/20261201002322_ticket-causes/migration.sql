CREATE TABLE `ticket_causes` (
	`ticketId` integer NOT NULL,
	`jobId` text NOT NULL,
	`status` text NOT NULL,
	`basis` text NOT NULL,
	`category` text,
	`recordedBy` text,
	`createdAt` text NOT NULL,
	`updatedAt` text NOT NULL,
	CONSTRAINT `ticket_causes_pk` PRIMARY KEY(`ticketId`, `jobId`),
	CONSTRAINT `fk_ticket_causes_ticketId_tickets_id_fk` FOREIGN KEY (`ticketId`) REFERENCES `tickets`(`id`),
	CONSTRAINT `fk_ticket_causes_jobId_jobs_id_fk` FOREIGN KEY (`jobId`) REFERENCES `jobs`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `ticket_causes_job_idx` ON `ticket_causes` (`jobId`);