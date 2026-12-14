import { createStorage } from "void/storage";

// The two R2 buckets are declared under `cloudflare.r2_buckets` in void.config.ts.
// Void types only its own inferred bindings, so custom bindings arrive as `unknown`.
// These helpers check the binding once and return Void's typed storage wrapper.

type Storage = ReturnType<typeof createStorage>;

function asBucket(binding: unknown, name: string): R2Bucket {
  const looksLikeBucket =
    typeof binding === "object" &&
    binding !== null &&
    "put" in binding &&
    "get" in binding &&
    "createMultipartUpload" in binding;
  if (!looksLikeBucket) {
    throw new Error(
      `R2 binding ${name} is missing. Check cloudflare.r2_buckets in void.config.ts.`,
    );
  }
  return binding as R2Bucket;
}

/** Source files (`paparazzi-uploads`). Pass `c.env.UPLOADS`. */
export function uploadsBucket(binding: unknown): Storage {
  return createStorage(asBucket(binding, "UPLOADS"));
}

/** Results and logs (`paparazzi-outputs`). Pass `c.env.OUTPUTS`. */
export function outputsBucket(binding: unknown): Storage {
  return createStorage(asBucket(binding, "OUTPUTS"));
}
