// A stand-in for a person's browser on a LOCAL Bouncer, shared by the manual scripts
// (smoke-mcp-oauth, local-key). Never used by the Worker.
//
// It signs in as Bouncer's bootstrap administrator (creating that account on the first
// run), makes sure there is an organization, and creates or revokes API keys. These are
// real writes, so it refuses any auth server that is not on this machine.
//
// Settings (environment variables):
//   BOUNCER_URL         default http://localhost:5180
//   BOOTSTRAP_EMAIL     must match the server's AUTH_BOOTSTRAP_EMAIL; default owner@example.com
//   BOOTSTRAP_PASSWORD  default smoke-test-password (a local throwaway)
//   SETUP_TOKEN         the server's AUTH_SETUP_TOKEN; needed only on the first run

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

export const bouncerUrl = localUrl(process.env.BOUNCER_URL ?? "http://localhost:5180");
export const bootstrapEmail = process.env.BOOTSTRAP_EMAIL ?? "owner@example.com";
export const bootstrapPassword = process.env.BOOTSTRAP_PASSWORD ?? "smoke-test-password";

/** The origin of a URL on this machine; anything else is refused. */
export function localUrl(value: string): string {
  const url = new URL(value);
  if (!LOOPBACK_HOSTS.includes(url.hostname)) {
    throw new Error(`${value} is not on this machine: these scripts are for local servers only.`);
  }
  return url.origin;
}

/** Keeps cookies between requests and never follows a redirect on its own. */
export class Browser {
  private readonly cookies = new Map<string, string>();

  async request(
    method: string,
    path: string,
    body: { json?: unknown; form?: Record<string, string> } = {},
  ): Promise<Response> {
    const headers = new Headers({ accept: "text/html", origin: bouncerUrl });
    if (this.cookies.size > 0) {
      headers.set(
        "cookie",
        [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
      );
    }
    let payload: string | null = null;
    if (body.json !== undefined) {
      headers.set("content-type", "application/json");
      payload = JSON.stringify(body.json);
    } else if (body.form !== undefined) {
      headers.set("content-type", "application/x-www-form-urlencoded");
      payload = new URLSearchParams(body.form).toString();
    }
    const response = await fetch(new URL(path, bouncerUrl), {
      method,
      headers,
      body: payload,
      redirect: "manual",
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair = ""] = cookie.split(";");
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      if (value === "" || /max-age=0/i.test(cookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return response;
  }

  /**
   * Follows redirects until the browser would render a page of the auth server, or
   * leave it (back to the OAuth client). Returns that URL, or null if the chain ends
   * without one.
   */
  async follow(response: Response): Promise<URL | null> {
    for (let hop = 0; hop < 8; hop++) {
      const location = await redirectTarget(response);
      if (location === null) return null;
      const next = new URL(location, bouncerUrl);
      if (next.origin !== bouncerUrl || !next.pathname.startsWith("/api/")) return next;
      response = await this.request("GET", next.pathname + next.search);
    }
    return null;
  }

  async json<T>(path: string): Promise<T> {
    const response = await this.request("GET", path);
    if (response.status !== 200) throw new Error(`GET ${path} answered ${response.status}`);
    return (await response.json()) as T;
  }
}

/** The Location header, or the `{ url }` JSON the OAuth endpoints answer to fetch. */
async function redirectTarget(response: Response): Promise<string | null> {
  const header = response.headers.get("location");
  if (header !== null || response.status !== 200) return header;
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { url?: unknown } | null;
  return typeof body?.url === "string" ? body.url : null;
}

/** A browser signed in as the bootstrap administrator. */
export async function signIn(): Promise<Browser> {
  const browser = new Browser();
  const credentials = { email: bootstrapEmail, password: bootstrapPassword };
  let response = await browser.request("POST", "/login", { json: credentials });
  if (response.status !== 303 && process.env.SETUP_TOKEN) {
    response = await browser.request("POST", "/sign-up", {
      json: { ...credentials, name: "Owner", setupToken: process.env.SETUP_TOKEN },
    });
  }
  if (response.status !== 303) {
    throw new Error(
      `Could not sign in to ${bouncerUrl} (${response.status}). On the first run set ` +
        "SETUP_TOKEN to the server's AUTH_SETUP_TOKEN.",
    );
  }
  return browser;
}

/** The id of one organization the signed-in person belongs to, made if there is none. */
export async function organizationId(browser: Browser): Promise<string> {
  const list = () => browser.json<Array<{ id: string }>>("/api/auth/organization/list");
  let organizations = await list();
  if (organizations.length === 0) {
    const slug = `paparazzi-smoke-${Date.now().toString(36)}`;
    await browser.request("POST", "/account?createOrganization", { json: { name: slug, slug } });
    organizations = await list();
  }
  const first = organizations[0];
  if (first === undefined) throw new Error("Could not create an organization.");
  return first.id;
}

/** Creates a one-day user API key. The returned `key` is a secret: never log it. */
export async function createKey(
  browser: Browser,
  permissions: string[],
): Promise<{ id: string; key: string }> {
  const response = await browser.request("POST", "/api/keys", {
    json: {
      owner: "user",
      organizationId: await organizationId(browser),
      name: `smoke-${Date.now().toString(36)}`,
      permissions,
      expiresInDays: 1,
    },
  });
  if (response.status !== 201) {
    throw new Error(`creating a key answered ${response.status} ${await response.text()}`);
  }
  return (await response.json()) as { id: string; key: string };
}

export async function revokeKey(browser: Browser, keyId: string): Promise<void> {
  const response = await browser.request("POST", "/keys?revoke", { json: { keyId } });
  if (response.status >= 400) throw new Error(`revoking the key answered ${response.status}`);
}
