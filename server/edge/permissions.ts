import type { Permission } from "@kiffcollective/bouncer-core";

/** Named constants for Paparazzi's permission strings. */
export const TEXTURES_READ = "textures:read" as const;
export const TEXTURES_CONVERT = "textures:convert" as const;

/**
 * Every permission the app defines, in `bouncer.permissions.json`'s order. The MCP
 * route's scope check, its `WWW-Authenticate` challenges and the metadata document's
 * `scopes_supported` all read this one list (server/edge/auth.ts, stage P2).
 */
export const ALL_PERMISSIONS: readonly Permission[] = [TEXTURES_READ, TEXTURES_CONVERT];
