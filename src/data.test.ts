import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TILE_SIZE, decodeTerrarium, readHeight, removeSpikes, tileAt, zoomForSpan } from "./terrain.ts";
import { readLevels } from "./weather.ts";

describe("terrain tiles", () => {
  it("decodes metres and treats the sea floor as sea level", () => {
    // 439.5 m = 32768 + 439.5 = 129 * 256 + 183 + 128 / 256
    const heights = decodeTerrarium(new Uint8ClampedArray([129, 183, 128, 255, 120, 0, 0, 255]));
    assert.deepEqual([...heights], [439.5, 0]);
  });

  it("finds the tile and pixel for a known point", () => {
    const tile = tileAt({ lat: 32.817, lon: -117.0243 }, 12);
    assert.deepEqual([tile.x, tile.y, Math.floor(tile.px), Math.floor(tile.py)], [716, 1652, 134, 88]);
  });

  it("interpolates between pixel centres", () => {
    const heights = new Float32Array(TILE_SIZE * TILE_SIZE).map((_, i) => i % TILE_SIZE);
    assert.ok(Math.abs(readHeight(heights, 100.75, 40) - 100.25) < 1e-4);
  });

  it("removes a one-pixel false ridge but keeps a real slope", () => {
    const flat = new Float32Array(TILE_SIZE * TILE_SIZE);
    for (let x = 0; x < TILE_SIZE; x += 1) flat[92 * TILE_SIZE + x] = 294;
    assert.equal(Math.max(...removeSpikes(flat, 514)), 0);
    const slope = new Float32Array(TILE_SIZE * TILE_SIZE).map((_, i) => (i % TILE_SIZE) * 250);
    assert.deepEqual(removeSpikes(slope.slice(), 514), slope);
  });

  it("uses finer tiles for shorter spans", () => {
    assert.equal(zoomForSpan(20_000, 33, 8), 12);
    assert.ok(zoomForSpan(240_000, 33, 3) < zoomForSpan(60_000, 33, 3));
  });
});

describe("forecast wind", () => {
  const time = ["2026-01-01T00:00", "2026-01-01T01:00"];
  it("reads the nearest hour and skips levels with no forecast", () => {
    const levels = readLevels(
      {
        time,
        wind_speed_10m: [1, 4],
        wind_direction_10m: [0, 270],
        wind_speed_120m: [2, null],
        wind_direction_120m: [0, null],
      },
      Date.parse("2026-01-01T00:50Z"),
    );
    assert.deepEqual(levels, [{ heightM: 10, speedMps: 4, fromDeg: 270 }]);
  });
  it("reports an empty forecast as an error", () => {
    assert.throws(() => readLevels({ time }, 0));
  });
});
