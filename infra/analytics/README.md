# Saved metrics queries

One Workers Analytics Engine SQL query per question, for a deployment that turned metrics
on (README "Metrics"). The dataset names are the ones the README suggests; change the
`FROM` line if yours differ. Each query looks back 30 days.

| File                  | Question                                                         | Dataset            |
| --------------------- | ---------------------------------------------------------------- | ------------------ |
| `formats.sql`         | Which output formats and inputs matter, and which fail?          | `paparazzi_events` |
| `cost-rejections.sql` | How often does the cost check stop people, and at which quality? | `paparazzi_events` |
| `queue-wait.sql`      | Are we short of sandboxes?                                       | `paparazzi_ops`    |

Run one with an API token that has Account Analytics Read:

```sh
curl "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/analytics_engine/sql" \
  --header "Authorization: Bearer $API_TOKEN" --data-binary @infra/analytics/formats.sql
```

Columns (the order of `server/services/metrics/events.ts`):

| Event               | blob1   | blob2  | blob3       | blob4 | blob5  | double1     |
| ------------------- | ------- | ------ | ----------- | ----- | ------ | ----------- |
| `job_finished`      | status  | format | source_kind | via   | output | duration_ms |
| `job_rejected_cost` | quality |        |             |       |        |             |
| `queue_wait`        | result  |        |             |       |        | seconds     |

- `index1` is the event name.
- `job_finished` has one data point per requested output. `blob5 = '0'` counts jobs.
  `duration_ms` is the whole job's, repeated on each of its points.
- A job the sweeper failed has an empty `via` and no duration.
- Analytics Engine samples at high volume, so count with `SUM(_sample_interval)`. It keeps
  data for three months.
