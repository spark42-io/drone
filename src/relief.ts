/**
 * The look of the ground: an aeronautical-chart relief painted from the same
 * height tiles the route check uses, by day and by night.
 */

import {
  Color,
  Credit,
  CustomHeightmapTerrainProvider,
  Event as CesiumEvent,
  Material,
  WebMercatorTilingScheme,
  type ImageryProvider,
} from "cesium";
import { TILE_SIZE, type Terrain } from "./terrain.ts";

export type Theme = "light" | "dark";
type Rgb = [number, number, number];

/** Finest height tiles used for drawing. Closer views stretch these. */
const MAX_LEVEL = 13;
const MESH = 65;

const RAMPS: Record<Theme, { sea: Rgb; land: Array<[number, Rgb]>; shade: number }> = {
  light: {
    sea: [158, 200, 226],
    land: [
      [0, [214, 228, 190]],
      [150, [226, 232, 194]],
      [500, [242, 229, 182]],
      [1000, [233, 206, 150]],
      [1800, [210, 170, 118]],
      [2800, [186, 145, 110]],
      [4000, [240, 236, 232]],
    ],
    shade: 0.8,
  },
  dark: {
    sea: [10, 22, 44],
    land: [
      [0, [28, 48, 66]],
      [500, [40, 62, 80]],
      [1200, [58, 78, 98]],
      [2500, [92, 108, 128]],
      [4000, [170, 184, 200]],
    ],
    shade: 1.25,
  },
};

function tint(ramp: Array<[number, Rgb]>, metres: number): Rgb {
  for (let i = 1; i < ramp.length; i += 1) {
    const [high, to] = ramp[i];
    if (metres > high) continue;
    const [low, from] = ramp[i - 1];
    const t = (metres - low) / (high - low);
    return [0, 1, 2].map((k) => from[k] + (to[k] - from[k]) * t) as Rgb;
  }
  return ramp[ramp.length - 1][1];
}

/** Shade one height tile, lit from the north-west as printed relief maps are. */
export function paintRelief(heights: Float32Array, metresPerPixel: number, theme: Theme): Uint8ClampedArray<ArrayBuffer> {
  const { sea, land, shade } = RAMPS[theme];
  const pixels = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
  // Wide views smooth real slopes away, so relief is strengthened to match.
  const boost = Math.min(9, Math.max(1.6, 0.34 * metresPerPixel ** 0.55)) / metresPerPixel;
  const last = TILE_SIZE - 1;
  for (let y = 0; y < TILE_SIZE; y += 1) {
    for (let x = 0; x < TILE_SIZE; x += 1) {
      const i = y * TILE_SIZE + x;
      const metres = heights[i];
      const left = x > 0 ? x - 1 : 0;
      const right = x < last ? x + 1 : last;
      const up = y > 0 ? y - 1 : 0;
      const down = y < last ? y + 1 : last;
      const dx = ((heights[y * TILE_SIZE + right] - heights[y * TILE_SIZE + left]) / (right - left)) * boost;
      const dy = ((heights[down * TILE_SIZE + x] - heights[up * TILE_SIZE + x]) / (down - up)) * boost;
      const light = (0.5 * dx + 0.5 * dy + 0.707) / Math.sqrt(dx * dx + dy * dy + 1);
      const wet = metres < 0.4 && dx === 0 && dy === 0;
      const color = wet ? sea : tint(land, metres);
      const level = wet ? 1 : 1 + (light - 0.707) * shade;
      pixels[i * 4] = color[0] * level;
      pixels[i * 4 + 1] = color[1] * level;
      pixels[i * 4 + 2] = color[2] * (wet ? 1 : 1 + (light - 0.707) * shade * 0.8);
      pixels[i * 4 + 3] = 255;
    }
  }
  return pixels;
}

const tileWidthM = (level: number, y: number): number => {
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** level)));
  return (40_075_017 * Math.cos(lat)) / 2 ** level;
};

const CREDIT = () =>
  new Credit(
    '<a href="https://registry.opendata.aws/terrain-tiles" target="_blank" rel="noopener">Terrain Tiles: Mapzen, USGS, NOAA and others</a>',
    true,
  );

export function reliefImagery(terrain: Terrain, theme: Theme): ImageryProvider {
  const provider = {
    tilingScheme: new WebMercatorTilingScheme(),
    rectangle: new WebMercatorTilingScheme().rectangle,
    tileWidth: TILE_SIZE,
    tileHeight: TILE_SIZE,
    minimumLevel: 0,
    maximumLevel: MAX_LEVEL,
    tileDiscardPolicy: undefined,
    errorEvent: new CesiumEvent(),
    credit: CREDIT(),
    proxy: undefined,
    hasAlphaChannel: false,
    getTileCredits: () => [],
    pickFeatures: () => undefined,
    requestImage: async (x: number, y: number, level: number) => {
      const heights = await terrain.load(level, x, y);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = TILE_SIZE;
      const pixels = paintRelief(heights, tileWidthM(level, y) / TILE_SIZE, theme);
      canvas.getContext("2d")?.putImageData(new ImageData(pixels, TILE_SIZE), 0, 0);
      return canvas;
    },
  };
  return provider as unknown as ImageryProvider;
}

export function reliefTerrain(terrain: Terrain): CustomHeightmapTerrainProvider {
  return new CustomHeightmapTerrainProvider({
    width: MESH,
    height: MESH,
    tilingScheme: new WebMercatorTilingScheme(),
    credit: CREDIT(),
    callback: async (x: number, y: number, level: number) => {
      // Past the finest tiles, stretch the part of the ancestor under this tile.
      const deeper = Math.max(0, level - MAX_LEVEL);
      const share = 2 ** deeper;
      const mesh = new Float32Array(MESH * MESH);
      let heights: Float32Array;
      try {
        heights = await terrain.load(level - deeper, Math.floor(x / share), Math.floor(y / share));
      } catch {
        return mesh; // No data: a flat patch keeps the map usable.
      }
      const span = (TILE_SIZE - 1) / share;
      const left = (x % share) * span;
      const top = (y % share) * span;
      const last = TILE_SIZE - 1;
      for (let row = 0; row < MESH; row += 1) {
        const py = top + (row / (MESH - 1)) * span;
        const y0 = Math.min(last - 1, Math.floor(py));
        for (let col = 0; col < MESH; col += 1) {
          const px = left + (col / (MESH - 1)) * span;
          const x0 = Math.min(last - 1, Math.floor(px));
          const i = y0 * TILE_SIZE + x0;
          const fx = px - x0;
          const fy = py - y0;
          mesh[row * MESH + col] =
            (heights[i] * (1 - fx) + heights[i + 1] * fx) * (1 - fy) +
            (heights[i + TILE_SIZE] * (1 - fx) + heights[i + TILE_SIZE + 1] * fx) * fy;
        }
      }
      return mesh;
    },
  });
}

/**
 * Drawn on the graphics card over whatever map is showing: a wash on ground
 * higher than cruise height, a line at exactly that height, and fine contours
 * that fade in close to the ground. The card sees heights as drawn, so both
 * uniforms are in drawn metres, not real ones.
 */
export function heightOverlay(heightScale: number): Material {
  return new Material({
    translucent: false,
    fabric: {
      type: "CruiseHeight",
      uniforms: {
        cruiseM: 125 * heightScale,
        contourM: 25 * heightScale,
        contourAlpha: 0,
        contourColor: Color.fromCssColorString("#5b4a33"),
        highColor: Color.fromCssColorString("#d9481c"),
        highAlpha: 0.2,
      },
      source: `
        float lineAt(float offset, float grade, float width) {
          return 1.0 - smoothstep(width - 0.5, width + 0.5, abs(offset) / max(grade, 1e-5));
        }
        czm_material czm_getMaterial(czm_materialInput materialInput) {
          czm_material material = czm_getDefaultMaterial(materialInput);
          float metres = materialInput.height;
          float grade = fwidth(metres);
          float nearest = metres - contourM * floor(metres / contourM + 0.5);
          float contour = metres > 1.0 ? lineAt(nearest, grade, 0.5) * contourAlpha : 0.0;
          float high = step(cruiseM, metres) * highAlpha;
          float edge = lineAt(metres - cruiseM, grade, 1.0) * step(0.01, grade) * 0.9;
          // Tiles hang a vertical skirt to hide gaps. It is not ground, so leave it plain.
          vec3 at = -materialInput.positionToEyeEC;
          vec3 up = normalize((czm_view * vec4(normalize((czm_inverseView * vec4(at, 1.0)).xyz), 0.0)).xyz);
          float level = step(0.08, abs(dot(normalize(cross(dFdx(at), dFdy(at))), up)));
          contour *= level;
          float wash = max(high, edge) * level;
          float alpha = wash + contour * (1.0 - wash);
          material.diffuse = alpha > 0.0
            ? (highColor.rgb * wash + contourColor.rgb * contour * (1.0 - wash)) / alpha
            : vec3(0.0);
          material.alpha = alpha;
          return material;
        }`,
    },
  });
}
