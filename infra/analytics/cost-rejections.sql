-- How often does the cost check stop people, and at which quality?
-- A rejected job is also a failed job, so `jobs` includes the rejected ones.
SELECT
  if(index1 = 'job_rejected_cost', blob1, 'all jobs') AS quality,
  SUM(_sample_interval) AS jobs
FROM paparazzi_events
WHERE (index1 = 'job_rejected_cost' OR (index1 = 'job_finished' AND blob5 = '0'))
  AND timestamp > now() - INTERVAL '30' DAY
GROUP BY quality
ORDER BY jobs DESC
