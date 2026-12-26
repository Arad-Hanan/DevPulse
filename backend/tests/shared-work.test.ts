import { setImmediate as tick } from "node:timers/promises";
import { expect, it } from "vitest";
import { createSharedWork } from "../src/lib/shared-work.js";

/** Work that ends when the test says so. */
function controlled() {
  const ends: PromiseWithResolvers<number>[] = [];
  const work = () => {
    const end = Promise.withResolvers<number>();
    ends.push(end);
    return end.promise;
  };
  return { ends, work };
}

it("lets requests share work that has not started, but not work that has", async () => {
  const share = createSharedWork(5);
  const { ends, work } = controlled();
  const first = share("a", work);
  await tick();
  const second = share("a", work);
  const third = share("a", work);
  await tick();
  expect(ends).toHaveLength(1);

  ends[0]!.resolve(1);
  expect(await first).toBe(1);
  await tick();
  expect(ends).toHaveLength(2);
  ends[1]!.resolve(2);
  expect(await Promise.all([second, third])).toEqual([2, 2]);
});

it("runs no more than the limit at once, and goes on after a failure", async () => {
  const share = createSharedWork(2);
  const { ends, work } = controlled();
  const results = ["a", "b", "c"].map((key) => share(key, work));
  await tick();
  expect(ends).toHaveLength(2);

  ends[0]!.reject(new Error("failed"));
  await expect(results[0]).rejects.toThrow("failed");
  await tick();
  expect(ends).toHaveLength(3);
  ends[1]!.resolve(2);
  ends[2]!.resolve(3);
  expect(await Promise.all(results.slice(1))).toEqual([2, 3]);
});
