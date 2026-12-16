# Where the business logic lives

New service files go in the folder for their flow.

| Folder     | What belongs there                                                                                                |
| ---------- | ----------------------------------------------------------------------------------------------------------------- |
| `plan/`    | Checking a request and deciding what to run: schemas, presets, formats, limits, commands, cost, warnings. No I/O. |
| `uploads/` | Taking a file in: multipart upload, sniffing its bytes, answering what is in it.                                  |
| `results/` | Giving a file back: downloads, byte ranges, previews, signed links, how long files are kept.                      |
| `jobs/`    | Running a job: submit, status changes, views, the sandbox run, the sweeper.                                       |
| `data/`    | Rows, owners, the primary database, IDs and the error shape.                                                      |
| `metrics/` | The opt-in metrics events. Never billing figures.                                                                 |
| `probes/`  | The M0 foundation probes, kept as a regression check.                                                             |

Outside this folder: `server/mcp/` holds the MCP tools and `server/edge/` the parts that face
a request (the auth gate, error responses, bindings, permission names).

`vp check` enforces the layout (the `lint` block in `vite.config.ts`):

- No import cycles, type-only imports included.
- Services import nothing from `server/edge/`, `server/mcp/` or `routes/`. The one exception
  is `edge/buckets.ts`, which the job consumer uses to reach R2.
- `plan/` imports nothing from `void` or `cloudflare:workers`.
