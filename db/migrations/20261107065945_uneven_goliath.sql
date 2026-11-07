-- void:allow-destructive
-- Drops the M0 jobs table, which held only M0 test jobs. The next migration creates the
-- M1 jobs, uploads and upload_parts tables (DECISIONS 2026-11-06).
DROP TABLE `jobs`;