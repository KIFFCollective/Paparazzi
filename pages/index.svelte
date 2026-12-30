<svelte:head>
  <title>Paparazzi: texture conversion on your own Cloudflare account</title>
  <meta
    name="description"
    content="Paparazzi converts images into GPU-compressed textures (BC, ASTC, ETC) as DDS or KTX2, over an HTTP API and MCP. Self-hosted on Cloudflare. AGPL-3.0-or-later."
  />
  <meta name="color-scheme" content="light dark" />
</svelte:head>

<a class="skip" href="#main">Skip to content</a>

<header class="bar">
  <div class="wrap bar-inner">
    <span class="brand">Paparazzi</span>
    <nav aria-label="Page sections">
      <a href="#today">Status</a>
      <a href="#how">How it works</a>
      <a href="#self-host">Self-host</a>
      <a href="https://github.com/KIFFCollective/Paparazzi">GitHub</a>
    </nav>
  </div>
</header>

<main id="main" class="wrap">
  <section class="hero">
    <h1>Paparazzi</h1>
    <p class="lead">
      Paparazzi converts an image into a GPU-compressed texture (BC1 to BC7, BC6H, ASTC, ETC, ASTC
      HDR) as a DDS or KTX2 file, over an HTTP API or MCP, on your own Cloudflare account.
    </p>
    <p class="status">
      <strong>Status: early.</strong> It runs end to end and is deployed, but there is no tagged
      release yet, so the version is 0.0.0 (the MCP server reports the same). Expect changes. Free
      software under AGPL-3.0-or-later.
    </p>
    <p class="links">
      <a class="button" href="#self-host">Self-host it</a>
      <a class="button plain" href="https://github.com/KIFFCollective/Paparazzi">
        Source on GitHub
      </a>
      <a class="button plain" href="https://kiff.website/projects/paparazzi/">KIFF project page</a>
    </p>
  </section>

  <section aria-labelledby="problem">
    <h2 id="problem">The problem</h2>
    <p>
      Game engines load textures that are already compressed for the GPU. Making them means running
      encoders such as ctt (most formats) and basisu (HDR into ASTC), plus an image library for
      animated and newer source formats. Those are command-line programs, so using them means
      installing them, matching versions and running them somewhere with enough CPU and disk.
    </p>
    <p>
      Paparazzi puts those tools behind one API. A job picks the right tool for the requested
      format, runs it in a container with no network access, and returns the file. Because it also
      speaks MCP, an AI client can upload an image, start a conversion and fetch the result without
      shell access.
    </p>
    <p>
      It does not overlap much with Cloudflare Images. That product makes web images for browsers
      and, as of the research in <code>docs/research/</code> (2026-12-09), has no GPU texture
      formats. Paparazzi makes textures for engines and does not deliver images to browsers.
    </p>
  </section>

  <section id="today" aria-labelledby="today-h">
    <h2 id="today-h">What works today, and what does not</h2>
    <p>
      Taken from the milestone checklists in <code>docs/roadmap/</code>, which record unit tests,
      smoke cases run against a real deployment, and a golden-output corpus for the conversion
      lanes.
    </p>
    <div class="cols">
      <div class="panel">
        <h3>Works</h3>
        <ul>
          <li>
            Output as DDS or KTX2: BC1 to BC7, BC6H, ETC and EAC, ASTC (LDR block sizes), and ASTC
            HDR 4x4 and 6x6. <a href="/api/formats">The live list</a> is generated from the code.
          </li>
          <li>
            Inputs sniffed from bytes: PNG, JPEG, TIFF, BMP, WebP, GIF, EXR, Radiance HDR, AVIF,
            JPEG XL, animated WebP and GIF (as texture arrays).
          </li>
          <li>
            Prepare step: resize, round to a power of two, swizzle channels, normal-map layouts,
            cubemaps from equirectangular panoramas. HDR sources cannot be resized.
          </li>
          <li>
            Presets <code>unity</code>, <code>godot</code> and <code>web-ktx2</code> (<a
              href="/api/presets"
            >
              list
            </a>), up to four outputs from one upload, optional LZMA wrapping.
          </li>
          <li>Upload inspection and a small preview image of a result.</li>
          <li>
            HTTP API and an MCP server, including signed links so an MCP client that cannot set
            headers can still upload and download.
          </li>
          <li>
            Sign-in through <a href="https://kiff.website/projects/bouncer/">Bouncer</a> (API keys,
            OAuth for MCP), or tokens signed with your own secret. Each caller sees only their own
            uploads and jobs, with a per-owner cap on concurrent jobs.
          </li>
          <li>
            Uploads are kept 2 days and results 7 days, then deleted. These periods are one constant
            in the code.
          </li>
          <li>Metrics are off unless you turn them on. There is no analytics on this page.</li>
        </ul>
      </div>
      <div class="panel">
        <h3>Planned, or not built</h3>
        <ul>
          <li>Pricing and billing (milestone M3). Nothing is metered for money today.</li>
          <li>A tagged release and a versioning policy.</li>
          <li>Crunch output. Deferred; it would be an opt-in for Unity.</li>
          <li>Basis Universal outputs. Only if users ask.</li>
          <li>
            A <code>resonite-like</code> preset. It waits for a hand test of how Resonite imports
            DDS.
          </li>
          <li>
            TGA and already-compressed DDS or KTX2 inputs. They are rejected until ctt can read them
            (upstream issues drafted, not yet filed).
          </li>
          <li>A web interface. This page is the only page; everything else is the API.</li>
        </ul>
        <h3>Known rough edges</h3>
        <ul>
          <li>
            ctt's ETC1 encoder reads uninitialised memory, so <code>etc1</code> and
            <code>etc2_rgb</code> output can differ between runs. The golden tests allow for it.
          </li>
          <li>
            BC7 output differs slightly between CPUs with and without AVX-512, so byte-exact
            comparison across machines needs per-CPU reference files.
          </li>
          <li>
            <code>mipFilter</code> has no effect on the basisu HDR formats, and
            <code>r8unorm</code> and <code>rg8unorm</code> fail in DDS from sRGB sources. Both are
            open decisions in <code>docs/TODO.md</code>.
          </li>
          <li>
            A job has a 13-minute budget. A request the cost check judges unable to finish is
            refused up front with advice rather than failing late.
          </li>
        </ul>
      </div>
    </div>
  </section>

  <section id="how" aria-labelledby="how-h">
    <h2 id="how-h">How it works</h2>
    <ol class="flow" aria-label="Architecture, in order">
      <li>
        <span class="node">Client</span>
        <span class="note">HTTP or MCP</span>
      </li>
      <li>
        <span class="node">Worker</span>
        <span class="note">
          Checks the caller, takes the upload in parts, stores a job row in D1
        </span>
      </li>
      <li>
        <span class="node">R2 bucket: uploads</span>
        <span class="note">Source image</span>
      </li>
      <li>
        <span class="node">Queue consumer</span>
        <span class="note">Takes one job per batch</span>
      </li>
      <li>
        <span class="node">Sandbox container, no network</span>
        <span class="note">ctt, basisu, libvips, djxl</span>
      </li>
      <li>
        <span class="node">R2 bucket: outputs</span>
        <span class="note">Finished texture, served as an attachment</span>
      </li>
    </ol>
    <p>
      A cron job fails stuck jobs and marks old files expired. R2 lifecycle rules delete the bytes.
      The design, routes and tool list are in
      <a href="https://github.com/KIFFCollective/Paparazzi/blob/main/docs/SPEC.md">
        <code>docs/SPEC.md</code>
      </a>.
    </p>
    <p>
      Input files are treated as untrusted. Their type is read from the bytes, the sandbox has no
      internet access, tools are always started with an argument list and never a shell string, and
      outputs are served with <code>nosniff</code>.
    </p>
  </section>

  <section id="self-host" aria-labelledby="self-host-h">
    <h2 id="self-host-h">Self-host</h2>
    <p>
      You need Node.js 24.22 or later 24.x (or 26.12 or later), Docker (Void builds the converter
      image with it), and a Cloudflare account on Workers Paid with Containers access. On Windows,
      local development also needs WSL.
    </p>
    <ol class="steps">
      <li>
        Install and check, then run locally with a <code>JWT_SECRET</code> of at least 32 random
        bytes in <code>.env</code>.
        <pre><code>npm install
npm run check
npm test
npm run dev</code></pre>
      </li>
      <li>
        In <code>void.config.ts</code>, change the <code>routes</code> pattern from KIFF's hostname
        to your own. It must match <code>BOUNCER_APP_URL</code> if you use Bouncer. Set
        <code>account_id</code> to your Cloudflare account and delete <code>void.lock.json</code>,
        which records KIFF's resources.
      </li>
      <li>
        Create the buckets (Void does not), then set secrets.
        <pre><code>npx wrangler r2 bucket create paparazzi-uploads
npx wrangler r2 bucket create paparazzi-outputs
npx void secret put JWT_SECRET
npx void secret put LINK_SIGNING_SECRET</code></pre>
      </li>
      <li>
        Deploy. The README notes that the image push sometimes fails once and works on retry.
        <pre><code>npm run deploy</code></pre>
      </li>
      <li>
        Apply the R2 lifecycle rules from <code>infra/r2/</code>, then check
        <code>/api/health</code> and run <code>scripts/smoke-convert.ts</code> against your URL.
      </li>
    </ol>
    <p>
      The README has the full text, including Bouncer mode, signed links and the log settings you
      need if you turn Workers Logs on:
      <a href="https://github.com/KIFFCollective/Paparazzi#readme">README</a>.
    </p>
  </section>

  <section aria-labelledby="licence">
    <h2 id="licence">Licence and contact</h2>
    <p>
      <a href="https://github.com/KIFFCollective/Paparazzi/blob/main/LICENSE.md">
        AGPL-3.0-or-later
      </a>. If you run a modified copy as a network service, you must offer its source to your
      users. Please open an issue before starting anything larger than a bug fix (<a
        href="https://github.com/KIFFCollective/Paparazzi/blob/main/CONTRIBUTING.md"
      >
        CONTRIBUTING
      </a>). Report vulnerabilities privately, as
      <a href="https://github.com/KIFFCollective/Paparazzi/blob/main/SECURITY.md">SECURITY</a>
      describes.
    </p>
    <p>
      KIFF runs a deployment at this address. Its conversion routes need sign-in; only health,
      formats and presets are open.
    </p>
  </section>
</main>

<footer class="bar foot">
  <div class="wrap">
    <p>
      Paparazzi is part of <a href="https://kiff.website">KIFF</a>. Other projects:
      <a href="https://hoard.kiff.website">Hoard</a>,
      <a href="https://postarella.kiff.website">Postarella</a>,
      <a href="https://bouncer.kiff.website">Bouncer</a>.
    </p>
  </div>
</footer>

<style>
  :global(:root) {
    color-scheme: light dark;
    --bg: oklch(0.99 0 0);
    --fg: oklch(0.21 0 0);
    --muted: oklch(0.45 0 0);
    --card: oklch(1 0 0);
    --border: oklch(0.87 0 0);
    --brand: oklch(0.373 0.034 260.2);
    --code: oklch(0.96 0 0);
    --primary: oklch(0.145 0 0);
    --on-primary: oklch(0.97 0 0);
  }
  @media (prefers-color-scheme: dark) {
    :global(:root) {
      --bg: oklch(0.16 0 0);
      --fg: oklch(0.95 0 0);
      --muted: oklch(0.72 0 0);
      --card: oklch(0.2 0 0);
      --border: oklch(0.34 0 0);
      --brand: oklch(0.8 0.03 260);
      --code: oklch(0.25 0 0);
      --primary: oklch(0.95 0 0);
      --on-primary: oklch(0.16 0 0);
    }
  }
  :global(body) {
    margin: 0;
    background: var(--bg);
    color: var(--fg);
    font-family:
      ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial,
      sans-serif;
    font-size: 1rem;
    line-height: 1.6;
  }
  :global(a) {
    color: var(--fg);
    text-underline-offset: 3px;
  }
  :global(a:focus-visible) {
    outline: 3px solid var(--brand);
    outline-offset: 2px;
  }
  code,
  pre {
    font-family: ui-monospace, "Cascadia Code", "JetBrains Mono", Menlo, Consolas, monospace;
    font-size: 0.9em;
  }
  code {
    background: var(--code);
    padding: 0.1em 0.3em;
    border-radius: 4px;
    overflow-wrap: anywhere;
  }
  pre {
    background: var(--code);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 0.75rem 1rem;
    overflow-x: auto;
    margin: 0.5rem 0 0;
  }
  pre code {
    background: none;
    padding: 0;
    overflow-wrap: normal;
  }
  .wrap {
    max-width: 62rem;
    margin: 0 auto;
    /* Inline only, so that main keeps its own top padding below the header. */
    padding-inline: 1rem;
  }
  .skip {
    position: absolute;
    left: -999px;
  }
  .skip:focus {
    left: 1rem;
    top: 1rem;
    background: var(--bg);
    padding: 0.5rem 0.75rem;
    z-index: 10;
  }
  .bar {
    border-bottom: 1px solid var(--border);
  }
  .bar-inner {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1.5rem;
    align-items: center;
    justify-content: space-between;
    padding-top: 0.75rem;
    padding-bottom: 0.75rem;
  }
  .brand {
    font-weight: 600;
  }
  nav {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 1.25rem;
  }
  nav a {
    color: var(--muted);
    text-decoration: none;
  }
  nav a:hover {
    color: var(--fg);
    text-decoration: underline;
  }
  .foot {
    border-top: 1px solid var(--border);
    border-bottom: 0;
    margin-top: 3rem;
    padding: 1.25rem 0;
    color: var(--muted);
    font-size: 0.9rem;
  }
  .foot p {
    margin: 0;
  }
  .foot a {
    color: var(--muted);
  }
  main {
    padding-top: 2.5rem;
  }
  h1 {
    font-size: clamp(2rem, 6vw, 2.75rem);
    line-height: 1.15;
    margin: 0 0 0.75rem;
  }
  h2 {
    font-size: 1.5rem;
    margin: 1.5rem 0 0.75rem;
  }
  h3 {
    font-size: 1.05rem;
    margin: 0 0 0.5rem;
  }
  .lead {
    font-size: 1.2rem;
    max-width: 44rem;
    margin: 0 0 1rem;
  }
  .status {
    max-width: 44rem;
    border-left: 3px solid var(--brand);
    padding-left: 0.9rem;
    color: var(--muted);
  }
  .status strong {
    color: var(--fg);
  }
  p,
  li {
    max-width: 46rem;
  }
  .links {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    margin-top: 1.25rem;
  }
  .button {
    display: inline-block;
    padding: 0.6rem 1rem;
    border-radius: 8px;
    border: 1px solid var(--primary);
    background: var(--primary);
    color: var(--on-primary);
    text-decoration: none;
    font-weight: 500;
  }
  .button.plain {
    background: transparent;
    color: var(--fg);
    border-color: var(--border);
  }
  .button:hover {
    text-decoration: underline;
  }
  .cols {
    display: grid;
    gap: 1rem;
    grid-template-columns: 1fr;
  }
  @media (min-width: 52rem) {
    .cols {
      grid-template-columns: 1fr 1fr;
      align-items: start;
    }
  }
  .panel {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 1rem 1.1rem;
  }
  .panel ul {
    margin: 0 0 1.25rem;
    padding-left: 1.2rem;
  }
  .panel ul:last-child {
    margin-bottom: 0;
  }
  .panel li {
    margin-bottom: 0.5rem;
  }
  .flow {
    list-style: none;
    margin: 1rem 0;
    padding: 0;
    display: grid;
    gap: 0.5rem;
    max-width: none;
    counter-reset: step;
  }
  .flow li {
    position: relative;
    max-width: none;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 0.6rem 0.9rem;
    display: flex;
    flex-direction: column;
    counter-increment: step;
  }
  .flow li::before {
    content: counter(step);
    position: absolute;
    top: 0.6rem;
    right: 0.8rem;
    color: var(--muted);
    font-size: 0.85rem;
  }
  .node {
    font-weight: 600;
    padding-right: 1.5rem;
  }
  .note {
    color: var(--muted);
    font-size: 0.92rem;
  }
  @media (min-width: 52rem) {
    .flow {
      grid-template-columns: repeat(3, 1fr);
    }
  }
  .steps {
    padding-left: 1.3rem;
  }
  .steps li {
    margin-bottom: 1rem;
  }
</style>
