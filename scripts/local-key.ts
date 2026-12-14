// Makes a one-day API key with both Paparazzi permissions on a LOCAL Bouncer, for
// running the smoke scripts against a local Paparazzi in Bouncer mode. Manual script.
// The key is printed to stdout and nothing else is: treat the output as a secret.
//
//   export PAPARAZZI_API_KEY="$(SETUP_TOKEN=... node scripts/local-key.ts)"
//
// Settings are in scripts/local-bouncer.ts. On a deployed auth server, create the key
// on its keys page instead.

import { ALL_PERMISSIONS } from "../server/edge/permissions.ts";
import { createKey, signIn } from "./local-bouncer.ts";

const created = await createKey(await signIn(), [...ALL_PERMISSIONS]);
console.log(created.key);
