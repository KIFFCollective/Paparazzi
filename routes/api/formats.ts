import { defineHandler } from "void";
import { listFormats } from "../../server/services/plan/catalog.ts";

// GET /api/formats   every output format, its containers, accepted inputs and the
// usage presets. Public: it describes the service and touches no data.
export const GET = defineHandler(() => listFormats());
