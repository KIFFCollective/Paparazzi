# R2 lifecycle rules

Retention for the two buckets (`docs/SPEC.md` 6.1). Void does not manage lifecycle
rules, so they are applied by hand after the buckets exist:

```sh
npx wrangler r2 bucket lifecycle set paparazzi-uploads --file infra/r2/paparazzi-uploads.lifecycle.json
npx wrangler r2 bucket lifecycle set paparazzi-outputs --file infra/r2/paparazzi-outputs.lifecycle.json
npx wrangler r2 bucket lifecycle list paparazzi-uploads
```

The files use the body of Cloudflare's put-lifecycle API. VERIFY in M0: the field
names and the `maxAge` unit (seconds is assumed here) against
https://developers.cloudflare.com/r2/buckets/object-lifecycles/ before applying.
Periods are proposals: uploads 2 days, incomplete multipart uploads 1 day, outputs
7 days.
