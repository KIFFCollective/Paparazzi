import { defineHandler } from "void";
import { listPresets } from "../../server/services/plan/presets.ts";

// GET /api/presets   the named defaults an output may ask for with `preset`. Public, like
// /api/formats: it describes the service and touches no data.
export const GET = defineHandler(() => listPresets());
