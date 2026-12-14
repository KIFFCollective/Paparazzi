# Where the business logic lives

New service files go in the folder for their flow.

| Folder     | What belongs there                                                                                                |
| ---------- | ----------------------------------------------------------------------------------------------------------------- |
| `plan/`    | Checking a request and deciding what to run: schemas, presets, formats, limits, commands, cost, warnings. No I/O. |
| `uploads/` | Taking a file in: multipart upload, sniffing its bytes, answering what is in it.                                  |
| `results/` | Giving a file back: downloads, byte ranges, previews, signed links, how long files are kept.                      |

The files still directly in this folder have not been grouped yet.

`vp check` enforces the layout (the `lint` block in `vite.config.ts`):

- No import cycles, type-only imports included.
- `plan/` imports nothing from `void` or `cloudflare:workers`.
