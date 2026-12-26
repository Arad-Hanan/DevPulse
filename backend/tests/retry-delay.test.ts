import { expect, it } from "vitest";
import { retryDelay } from "../src/queue/event-queue.js";

it("starts at a second and never waits more than a minute", () => {
  expect([1, 2, 3, 6, 7, 3_000].map(retryDelay)).toEqual([1_000, 2_000, 4_000, 32_000, 60_000, 60_000]);
});
