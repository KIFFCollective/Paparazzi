/** R2 as far as upload, sniff and download need it. */
export function memoryBucket() {
  const objects = new Map<string, Uint8Array>();
  const pending = new Map<string, Uint8Array[]>();
  const metadata = new Map<string, Record<string, string>>();
  const describe = (bytes: Uint8Array) => ({ size: bytes.length, httpEtag: '"etag"' });
  const resumeMultipartUpload = (key: string) => ({
    uploadId: key,
    async uploadPart(n: number, body: ReadableStream) {
      const list = pending.get(key) ?? [];
      list[n - 1] = new Uint8Array(await new Response(body).arrayBuffer());
      pending.set(key, list);
      return { etag: `etag-${n}` };
    },
    async complete() {
      const bytes = new Uint8Array(Buffer.concat(pending.get(key) ?? []));
      objects.set(key, bytes);
      return describe(bytes);
    },
    async abort() {},
  });
  return {
    objects,
    metadata,
    put: async (key: string, value: unknown) => {
      // Only text is kept: the one thing written this way that a test reads back.
      if (typeof value === "string") objects.set(key, new TextEncoder().encode(value));
    },
    createMultipartUpload: async (key: string) => resumeMultipartUpload(key),
    resumeMultipartUpload,
    head: async (key: string) => (objects.has(key) ? describe(objects.get(key)!) : null),
    async get(key: string, options?: { range?: { offset: number; length: number } }) {
      const all = objects.get(key);
      if (!all) return null;
      const { offset, length } = options?.range ?? { offset: 0, length: all.length };
      const bytes = all.slice(offset, offset + length);
      return {
        body: new Response(bytes).body,
        customMetadata: metadata.get(key),
        arrayBuffer: async () => bytes.buffer,
        json: async () => JSON.parse(new TextDecoder().decode(bytes)),
      };
    },
    delete: async (key: string) => void objects.delete(key),
  };
}
