/**
 * Ground heights from the open Terrain Tiles set on AWS.
 *
 * Each tile is a 256 px PNG in web-mercator layout whose colour encodes metres
 * above sea level. The set is global, needs no key, and allows browser access.
 * Sea floor depths are treated as sea level.
 */

import type { GroundProbe, LatLon } from "./physics/index.ts";

export const TILE_SIZE = 256;
const MAX_CACHED_TILES = 400;
const RETRY_AFTER_MS = 30_000;

export function decodeTerrarium(rgba: Uint8ClampedArray): Float32Array {
  const heights = new Float32Array(rgba.length / 4);
  for (let i = 0; i < heights.length; i += 1) {
    const metres = rgba[i * 4] * 256 + rgba[i * 4 + 1] + rgba[i * 4 + 2] / 256 - 32768;
    heights[i] = Math.max(0, metres);
  }
  return heights;
}

/**
 * Remove false spikes from a decoded tile, in place.
 *
 * Coarse tiles carry one-pixel ridges where two source surveys were joined,
 * mostly along coasts. A pixel is replaced by the median of its neighbourhood
 * only when it stands far above it. An even slope sits on its own median, so
 * real hillsides are left alone.
 */
export function removeSpikes(heights: Float32Array, metresPerPixel: number): Float32Array {
  const limitM = Math.max(60, metresPerPixel * 0.4);
  const source = heights.slice();
  for (let y = 0; y < TILE_SIZE; y += 1) {
    for (let x = 0; x < TILE_SIZE; x += 1) {
      const i = y * TILE_SIZE + x;
      const near: number[] = [];
      let lowest = Infinity;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= TILE_SIZE || ny >= TILE_SIZE) continue;
          const value = source[ny * TILE_SIZE + nx];
          near.push(value);
          if (value < lowest) lowest = value;
        }
      }
      if (source[i] - lowest <= limitM) continue;
      near.sort((a, b) => a - b);
      const median = near[near.length >> 1];
      if (source[i] - median > limitM) heights[i] = median;
    }
  }
  return heights;
}

/** Web-mercator tile holding a point, with the pixel position inside it. */
export function tileAt(point: LatLon, zoom: number): { x: number; y: number; px: number; py: number } {
  const n = 2 ** zoom;
  const lat = Math.min(85, Math.max(-85, point.lat)) * (Math.PI / 180);
  const fx = ((((point.lon + 180) / 360) % 1) + 1) % 1 * n;
  const fy = ((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2) * n;
  const x = Math.min(n - 1, Math.floor(fx));
  const y = Math.min(n - 1, Math.floor(fy));
  return { x, y, px: (fx - x) * TILE_SIZE, py: (fy - y) * TILE_SIZE };
}

/** Finest zoom that covers a distance with about `tiles` tiles end to end. */
export function zoomForSpan(spanM: number, lat: number, tiles: number): number {
  const worldM = 40_075_017 * Math.cos(lat * (Math.PI / 180));
  const zoom = Math.floor(Math.log2((worldM * tiles) / Math.max(spanM, 1)));
  return Math.min(12, Math.max(5, zoom));
}

export function readHeight(heights: Float32Array, px: number, py: number): number {
  const limit = TILE_SIZE - 1;
  const cx = Math.min(limit, Math.max(0, px - 0.5));
  const cy = Math.min(limit, Math.max(0, py - 0.5));
  const x = Math.min(limit - 1, Math.floor(cx));
  const y = Math.min(limit - 1, Math.floor(cy));
  const fx = cx - x;
  const fy = cy - y;
  const at = (dx: number, dy: number) => heights[(y + dy) * TILE_SIZE + x + dx];
  return (
    (at(0, 0) * (1 - fx) + at(1, 0) * fx) * (1 - fy) + (at(0, 1) * (1 - fx) + at(1, 1) * fx) * fy
  );
}

async function fetchTile(zoom: number, x: number, y: number): Promise<Float32Array> {
  const response = await fetch(
    `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${zoom}/${x}/${y}.png`,
  );
  if (!response.ok) throw new Error(`Terrain tile ${response.status}`);
  // Colour management would change the encoded heights, so it is switched off.
  const bitmap = await createImageBitmap(await response.blob(), {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none",
  });
  const canvas = new OffscreenCanvas(TILE_SIZE, TILE_SIZE);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("No canvas");
  context.drawImage(bitmap, 0, 0);
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** zoom)));
  const metresPerPixel = (40_075_017 * Math.cos(lat)) / 2 ** zoom / TILE_SIZE;
  return removeSpikes(
    decodeTerrarium(context.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data),
    metresPerPixel,
  );
}

interface CachedTile {
  heights: Float32Array | null;
  promise: Promise<Float32Array>;
  failedAt: number;
  /** An answer is waiting on this tile, so its arrival matters beyond the map. */
  probed: boolean;
}

export interface Terrain {
  load: (zoom: number, x: number, y: number) => Promise<Float32Array>;
  /** Heights at one zoom. Answers null and starts loading when a tile is missing. */
  probe: (zoom: number) => GroundProbe;
  /** True when a recent tile request failed, so missing heights are not on their way. */
  failing: () => boolean;
}

export function createTerrain(onChange: () => void): Terrain {
  const tiles = new Map<string, CachedTile>();
  let queued = false;
  function changed(): void {
    if (queued) return;
    queued = true;
    setTimeout(() => {
      queued = false;
      onChange();
    }, 60);
  }

  function entry(zoom: number, x: number, y: number): CachedTile {
    const key = `${zoom}/${x}/${y}`;
    const known = tiles.get(key);
    if (known && (!known.failedAt || Date.now() - known.failedAt < RETRY_AFTER_MS)) {
      tiles.delete(key);
      tiles.set(key, known);
      return known;
    }
    const tile: CachedTile = { heights: null, failedAt: 0, probed: false, promise: fetchTile(zoom, x, y) };
    tiles.set(key, tile);
    tile.promise.then(
      (heights) => {
        tile.heights = heights;
        if (tile.probed) changed();
      },
      () => {
        tile.failedAt = Date.now();
        if (tile.probed) changed();
      },
    );
    if (tiles.size > MAX_CACHED_TILES) tiles.delete(tiles.keys().next().value as string);
    return tile;
  }

  return {
    load: (zoom, x, y) => entry(zoom, x, y).promise,
    probe: (zoom) => (point) => {
      const { x, y, px, py } = tileAt(point, zoom);
      const tile = entry(zoom, x, y);
      tile.probed = true;
      const { heights } = tile;
      return heights ? readHeight(heights, px, py) : null;
    },
    failing: () =>
      [...tiles.values()].some((tile) => tile.failedAt && Date.now() - tile.failedAt < RETRY_AFTER_MS),
  };
}
