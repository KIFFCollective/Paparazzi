-- Are we short of sandboxes?
-- Seconds from submit until a job got a sandbox, per day. A `gave_up` row is a job that
-- waited past the queue timeout and never got one.
SELECT
  toStartOfInterval(timestamp, INTERVAL '1' DAY) AS day,
  blob1 AS result,
  SUM(_sample_interval) AS jobs,
  quantileExactWeighted(0.5)(double1, _sample_interval) AS median_seconds,
  quantileExactWeighted(0.95)(double1, _sample_interval) AS p95_seconds
FROM paparazzi_ops
WHERE index1 = 'queue_wait' AND timestamp > now() - INTERVAL '30' DAY
GROUP BY day, result
ORDER BY day DESC, result
