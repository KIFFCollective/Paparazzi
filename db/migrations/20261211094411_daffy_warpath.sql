CREATE INDEX `idx_jobs_org_status` ON `jobs` (`org_id`,`status`);--> statement-breakpoint
CREATE INDEX `idx_jobs_owner_status` ON `jobs` (`owner`,`status`);