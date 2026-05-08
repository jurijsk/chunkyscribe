import { expect, test } from "vite-plus/test";

import { formatTimestamp } from "../src/index.ts";

test("formatTimestamp is re-exported from the public entry", () => {
  expect(formatTimestamp(0)).toBe("0:00");
});
