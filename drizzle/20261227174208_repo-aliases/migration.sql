CREATE TABLE `repo_aliases` (
	`repo` text PRIMARY KEY,
	`alias` text NOT NULL,
	`repoPath` text,
	`assignedAt` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `repo_aliases_alias_idx` ON `repo_aliases` (`alias`);