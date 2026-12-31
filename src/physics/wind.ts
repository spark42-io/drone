/**
 * Steady-wind triangle.
 *
 * Wind is stored as meteorological direction (FROM). The air-relative velocity
 * plus the wind velocity equals the ground velocity. For a chosen ground track
 * the along-track ground speed is
 *
 *   Vg = V_tail + sqrt(Va² − V_cross²)
 *
 * provided the crosswind does not exceed airspeed. A negative Vg means the
 * aircraft cannot make progress along that track.
 */

import type { Wind } from "./types.ts";

const DEG = Math.PI / 180;

export interface WindComponents {
  tailwindMps: number;
  crosswindMps: number;
  headwindMps: number;
}

export function windComponents(wind: Wind, trackDeg: number): WindComponents {
  const toRad = ((wind.fromDeg + 180) % 360) * DEG;
  const track = trackDeg * DEG;
  const east = wind.speedMps * Math.sin(toRad);
  const north = wind.speedMps * Math.cos(toRad);
  const trackEast = Math.sin(track);
  const trackNorth = Math.cos(track);
  const tailwindMps = east * trackEast + north * trackNorth;
  const crosswindMps = east * trackNorth - north * trackEast;
  return {
    tailwindMps,
    crosswindMps,
    headwindMps: -tailwindMps,
  };
}

export function groundSpeedMps(
  airspeedMps: number,
  tailwindMps: number,
  crosswindMps: number,
): number | null {
  const remain = airspeedMps * airspeedMps - crosswindMps * crosswindMps;
  if (remain < 0) return null;
  return tailwindMps + Math.sqrt(remain);
}

export function trackGroundSpeed(
  airspeedMps: number,
  wind: Wind,
  trackDeg: number,
): { groundSpeedMps: number | null; components: WindComponents } {
  const components = windComponents(wind, trackDeg);
  return {
    groundSpeedMps: groundSpeedMps(
      airspeedMps,
      components.tailwindMps,
      components.crosswindMps,
    ),
    components,
  };
}

/** Heading the nose must hold so the ground track stays on `trackDeg`. */
export function crabHeadingDeg(
  airspeedMps: number,
  wind: Wind,
  trackDeg: number,
): number | null {
  const { crosswindMps } = windComponents(wind, trackDeg);
  if (Math.abs(crosswindMps) >= airspeedMps) return null;
  // Positive crosswind pushes to the right, so the nose goes to the left of the track.
  const crab = Math.asin(crosswindMps / airspeedMps) / DEG;
  return (trackDeg - crab + 360) % 360;
}

export interface WindLevel {
  /** Height above ground, metres. */
  heightM: number;
  speedMps: number;
  fromDeg: number;
}

/** Power-law exponent for open country in neutral air. */
const SHEAR_EXPONENT = 1 / 7;

/**
 * Wind at a height above ground from forecast levels.
 *
 * Between two levels the wind vector is interpolated, which handles direction
 * across north. Above the top level only a 10 m reading is scaled up with the
 * 1/7 power law, to at most 200 m; a higher top level is used as it stands.
 */
export function windAtHeight(levels: WindLevel[], heightM: number): Wind & { basis: "levels" | "power-law" } {
  const sorted = [...levels].sort((a, b) => a.heightM - b.heightM);
  const top = sorted[sorted.length - 1];
  if (!top) throw new Error("No wind levels.");
  if (heightM <= sorted[0].heightM) {
    return { speedMps: sorted[0].speedMps, fromDeg: sorted[0].fromDeg, basis: "levels" };
  }
  if (heightM >= top.heightM) {
    const scale = top.heightM < 50 ? (Math.min(heightM, 200) / top.heightM) ** SHEAR_EXPONENT : 1;
    return {
      speedMps: top.speedMps * scale,
      fromDeg: top.fromDeg,
      basis: scale > 1 ? "power-law" : "levels",
    };
  }
  const i = sorted.findIndex((level) => level.heightM > heightM);
  const [low, high] = [sorted[i - 1], sorted[i]];
  const t = (heightM - low.heightM) / (high.heightM - low.heightM);
  const mix = (part: (rad: number) => number) =>
    low.speedMps * part(low.fromDeg * DEG) * (1 - t) + high.speedMps * part(high.fromDeg * DEG) * t;
  const east = mix(Math.sin);
  const north = mix(Math.cos);
  return {
    speedMps: Math.hypot(east, north),
    fromDeg: (Math.atan2(east, north) / DEG + 360) % 360,
    basis: "levels",
  };
}
