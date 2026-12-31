import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MAX_TILT, tiltAfterZoom, tiltLimit } from "./tilt.ts";

describe("map lean", () => {
  const plan = 300_000;

  it("leaves the view alone while the whole plan fills it", () => {
    assert.equal(tiltLimit(plan, plan), MAX_TILT);
    assert.equal(tiltAfterZoom(48, 48, plan * 0.5, plan, plan), 48);
  });

  it("looks straight down once zoomed well out", () => {
    assert.equal(tiltAfterZoom(48, 48, plan, plan * 3, plan), 0);
    assert.equal(tiltAfterZoom(60, 60, 1_000_000, 5_000_000, 4_000_000), 0);
  });

  it("straightens steadily, without going back on itself", () => {
    let last = Infinity;
    for (let range = plan; range < plan * 4; range *= 1.05) {
      const limit = tiltLimit(range, plan);
      assert.ok(limit <= last);
      last = limit;
    }
  });

  it("leans again on the way back in, to what the user chose", () => {
    assert.equal(tiltAfterZoom(0, 48, plan * 3, plan, plan), 48);
    assert.equal(tiltAfterZoom(0, 0, plan * 3, plan, plan), 0, "stays flat in the view from above");
  });
});
