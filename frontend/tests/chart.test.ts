import { expect, it } from "vitest";
import { axisTicks } from "../src/lib/chart.js";

it.each([
  [0, [0, 1]],
  [1, [0, 1]],
  [3, [0, 2, 4]],
  [5, [0, 3, 6]],
  [10, [0, 5, 10]],
  [11, [0, 10, 20]],
  [950, [0, 500, 1_000]],
  [12_345, [0, 10_000, 20_000]],
])("fits %i with round whole numbers", (max, ticks) => {
  expect(axisTicks(max)).toEqual(ticks);
});
