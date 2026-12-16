import { afterEach, beforeEach, expect, vi } from "vite-plus/test";

// Every test runs with outbound fetch blocked, so that "metrics off sends nothing" is
// checked across the whole suite (README "Metrics"). Calls are counted as well as refused,
// because a caller may swallow the error. A test that needs `fetch` stubs its own.
const network = vi.fn(() => {
  throw new Error("network is blocked in tests");
});

beforeEach(() => {
  network.mockClear();
  vi.stubGlobal("fetch", network);
});

afterEach(() => {
  expect(network).not.toHaveBeenCalled();
});
