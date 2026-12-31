/**
 * Geometric flight path for the 3D view, the altitude chart, and the terrain check.
 *
 * Times and heights come from the flight solver, so the drawn path is the path
 * that was costed: climb to cruise height, cruise, then descend to the arrival
 * height. A short hop turns down before it reaches cruise height.
 */

import { bearingDeg, destinationPoint, haversineM } from "./geo.ts";
import { planLeg, returnRadiusM } from "./plan.ts";
import { trackGroundSpeed } from "./wind.ts";
import type {
  FlightConfig,
  LatLon,
  PathPhase,
  PathSample,
  PerformanceSnapshot,
} from "./types.ts";

interface Leg {
  start: LatLon;
  trackDeg: number;
  distanceM: number;
  timeS: number;
}

/** Place a climb / cruise / descent height profile on one or more straight legs. */
function layOut(
  legs: Leg[],
  heights: { launchM: number; peakM: number; landM: number },
  climbS: number,
  descentS: number,
): PathSample[] {
  const totalS = legs.reduce((sum, leg) => sum + leg.timeS, 0);
  const sinkFromS = totalS - descentS;
  const altitudeAt = (t: number): number => {
    if (t < climbS) return heights.launchM + ((heights.peakM - heights.launchM) * t) / climbS;
    if (t > sinkFromS) return heights.landM + ((heights.peakM - heights.landM) * (totalS - t)) / descentS;
    return heights.peakM;
  };
  const placeAt = (t: number): { point: LatLon; distanceM: number } => {
    let startS = 0;
    let startM = 0;
    for (const leg of legs) {
      if (t <= startS + leg.timeS || leg === legs[legs.length - 1]) {
        const along = leg.distanceM * Math.min(1, (t - startS) / leg.timeS);
        return {
          point: destinationPoint(leg.start, leg.trackDeg, along),
          distanceM: startM + along,
        };
      }
      startS += leg.timeS;
      startM += leg.distanceM;
    }
    return { point: legs[0].start, distanceM: 0 };
  };

  let turnS = 0;
  const turns = legs.map((leg) => (turnS += leg.timeS));
  const marks = [climbS, sinkFromS, ...turns]
    .filter((t) => t > 0.5 && t <= totalS)
    .sort((a, b) => a - b)
    .filter((t, i, all) => i === 0 || t - all[i - 1] > 0.5);

  const samples: PathSample[] = [];
  const push = (t: number, phase: PathPhase): void => {
    const { point, distanceM } = placeAt(t);
    samples.push({ ...point, altM: altitudeAt(t), phase, distanceM });
  };
  push(0, climbS > 0.5 ? "climb" : "cruise");
  let from = 0;
  for (const to of marks) {
    const middle = (from + to) / 2;
    const phase = middle < climbS ? "climb" : middle > sinkFromS ? "descent" : "cruise";
    const steps = phase === "cruise" ? 16 : 8;
    for (let i = 1; i <= steps; i += 1) push(from + ((to - from) * i) / steps, phase);
    from = to;
  }
  return samples;
}

export function buildPointPath(
  config: FlightConfig,
  launch: LatLon,
  dest: LatLon,
  snapshot: PerformanceSnapshot,
): PathSample[] {
  const distanceM = haversineM(launch, dest);
  const trackDeg = bearingDeg(launch, dest);
  const { plan } = snapshot;
  const vg = trackGroundSpeed(plan.speedMps, config.wind, trackDeg).groundSpeedMps;
  // A route that cannot be flown is still drawn, in red, at a stand-in speed.
  const drawSpeed = vg !== null && vg > 0.15 ? vg : plan.speedMps;
  const drawPlan =
    plan.climbRateMps > 0 ? plan : { ...plan, climbRateMps: config.profile.climbRateMps };
  const leg = planLeg(
    drawPlan,
    { launchM: config.launchAltM, cruiseM: config.cruiseAltM, landM: config.destAltM },
    drawSpeed,
    Math.max(distanceM, 1),
  );
  return layOut(
    [{ start: launch, trackDeg, distanceM, timeS: leg.timeS }],
    { launchM: config.launchAltM, peakM: leg.peakM, landM: config.destAltM },
    leg.climbS,
    leg.descentS,
  );
}

/**
 * The longest out-and-back flight, drawn downwind so the way home is upwind.
 *
 * That is the worst direction for a return trip. Its radius is the shortest of
 * all headings, so it must be the radius of this heading and not the largest
 * one on the map. Empty when the aircraft could not come home.
 */
export function buildRangePath(
  config: FlightConfig,
  launch: LatLon,
  snapshot: PerformanceSnapshot,
): PathSample[] {
  const { plan, enduranceS, blocked } = snapshot;
  if (blocked || enduranceS <= 0) return [];
  const outDeg = config.wind.speedMps > 0.2 ? (config.wind.fromDeg + 180) % 360 : 90;
  const out = trackGroundSpeed(plan.speedMps, config.wind, outDeg).groundSpeedMps;
  const back = trackGroundSpeed(plan.speedMps, config.wind, (outDeg + 180) % 360).groundSpeedMps;
  const radiusM = returnRadiusM(enduranceS, out, back);
  if (radiusM <= 0 || out === null || back === null) return [];
  const turn = destinationPoint(launch, outDeg, radiusM);
  const climbM = config.cruiseAltM - config.launchAltM;
  return layOut(
    [
      { start: launch, trackDeg: outDeg, distanceM: radiusM, timeS: radiusM / out },
      { start: turn, trackDeg: bearingDeg(turn, launch), distanceM: radiusM, timeS: radiusM / back },
    ],
    { launchM: config.launchAltM, peakM: config.cruiseAltM, landM: config.launchAltM },
    climbM / plan.climbRateMps,
    climbM / plan.sinkRateMps,
  );
}

export function sampleAlong(path: PathSample[], distanceM: number): PathSample {
  if (path.length === 0) {
    return { lat: 0, lon: 0, altM: 0, phase: "cruise", distanceM: 0 };
  }
  if (distanceM <= path[0].distanceM) return path[0];
  for (let i = 1; i < path.length; i += 1) {
    const prev = path[i - 1];
    const next = path[i];
    if (distanceM <= next.distanceM) {
      const span = Math.max(next.distanceM - prev.distanceM, 1e-6);
      const t = (distanceM - prev.distanceM) / span;
      // Take the short way round so a path over the date line stays put.
      const dLon = ((next.lon - prev.lon + 540) % 360) - 180;
      return {
        lat: prev.lat + (next.lat - prev.lat) * t,
        lon: ((prev.lon + dLon * t + 540) % 360) - 180,
        altM: prev.altM + (next.altM - prev.altM) * t,
        phase: next.phase,
        distanceM,
      };
    }
  }
  return path[path.length - 1];
}
