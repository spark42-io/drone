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
  const crab = Math.asin(crosswindMps / airspeedMps) / DEG;
  return (trackDeg + crab + 360) % 360;
}
