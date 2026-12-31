/**
 * Does the path clear the ground?
 *
 * Ground heights come from a probe the caller supplies, so this file stays free
 * of network and map code. A probe may answer null while its data is loading;
 * the result then says it is incomplete instead of calling the route clear.
 */

import { destinationPoint } from "./geo.ts";
import { sampleAlong } from "./path.ts";
import type { GroundProbe, LatLon, PathSample, TerrainCheck } from "./types.ts";

/** Gap to keep between path and ground when suggesting a cruise height. */
export const CLEARANCE_M = 30;
/** Path and ground meet at take-off and landing, so the ends are not judged. */
const END_ZONE_M = 150;

export function checkTerrain(path: PathSample[], groundAt: GroundProbe): TerrainCheck {
  const check: TerrainCheck = {
    complete: path.length > 1,
    ground: [],
    maxGroundM: 0,
    hitAtM: null,
    minClearanceM: null,
  };
  if (path.length < 2) return check;
  const lengthM = path[path.length - 1].distanceM;
  const steps = Math.min(1500, Math.max(20, Math.ceil(lengthM / 100)));
  for (let i = 0; i <= steps; i += 1) {
    const distanceM = (lengthM * i) / steps;
    const at = sampleAlong(path, distanceM);
    const groundM = groundAt(at);
    if (groundM === null) {
      check.complete = false;
      continue;
    }
    check.ground.push({ distanceM, groundM });
    check.maxGroundM = Math.max(check.maxGroundM, groundM);
    if (distanceM < END_ZONE_M || distanceM > lengthM - END_ZONE_M) continue;
    const gap = at.altM - groundM;
    if (gap < 0 && check.hitAtM === null) check.hitAtM = distanceM;
    if (at.phase === "cruise") {
      check.minClearanceM = Math.min(check.minClearanceM ?? Infinity, gap);
    }
  }
  return check;
}

/**
 * First distance on a heading where the ground is higher than a level cruise.
 * Null when nothing is in the way, undefined when ground heights are missing.
 */
export function firstGroundAbove(
  launch: LatLon,
  headingDeg: number,
  rangeM: number,
  cruiseAltM: number,
  groundAt: GroundProbe,
): number | null | undefined {
  const steps = Math.min(200, Math.ceil(rangeM / 500));
  for (let i = 1; i <= steps; i += 1) {
    const distanceM = (rangeM * i) / steps;
    const groundM = groundAt(destinationPoint(launch, headingDeg, distanceM));
    if (groundM === null) return undefined;
    if (groundM > cruiseAltM) return distanceM;
  }
  return null;
}
