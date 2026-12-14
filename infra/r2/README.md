# R2 lifecycle rules

Retention for the two buckets (`docs/SPEC.md` 6.1). The periods live in
`server/services/results/retention.ts`; the JSON files here are generated from it. To change
a period, edit that file, regenerate, and apply (`test/retention.test.ts` fails until
the files are regenerated):

```sh
node scripts/r2-lifecycle.ts
```

Void does not manage lifecycle rules, so they are applied by hand after the buckets
exist:

```sh
npx wrangler r2 bucket lifecycle set paparazzi-uploads --file infra/r2/paparazzi-uploads.lifecycle.json
npx wrangler r2 bucket lifecycle set paparazzi-outputs --file infra/r2/paparazzi-outputs.lifecycle.json
npx wrangler r2 bucket lifecycle list paparazzi-uploads
```

Void does not create the buckets either (see `docs/ISSUES.md`), so create them first:

```sh
npx wrangler r2 bucket create paparazzi-uploads
npx wrangler r2 bucket create paparazzi-outputs
```

If your login can see more than one Cloudflare account, set `CLOUDFLARE_ACCOUNT_ID` to
the `account_id` in `void.lock.json` first, or wrangler stops and asks which one to use.

The files use the body of Cloudflare's put-lifecycle API, as the object lifecycles page
says (https://developers.cloudflare.com/r2/buckets/object-lifecycles/). `maxAge` is in
seconds: verified on 2026-11-06, when `lifecycle list` read the rules back as 2 days,
1 day and 7 days. Those periods were confirmed on 2026-11-07. The sweeper
(`server/services/jobs/sweep.ts`) reads the same file to mark rows `expired` in D1.
