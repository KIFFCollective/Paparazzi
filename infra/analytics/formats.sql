-- Which output formats and inputs matter, and which fail?
SELECT
  blob2 AS format,
  blob3 AS source_kind,
  blob4 AS via,
  SUM(_sample_interval) AS outputs,
  sumIf(_sample_interval, blob1 = 'failed') AS failed,
  quantileExactWeighted(0.5)(double1, _sample_interval) AS median_job_ms
FROM paparazzi_events
WHERE index1 = 'job_finished' AND timestamp > now() - INTERVAL '30' DAY
GROUP BY format, source_kind, via
ORDER BY outputs DESC
