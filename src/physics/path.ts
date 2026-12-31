/**
 * Geometric flight path for the 3D view.
 *
 * The energy model already charges for climb and gives no credit for descent.
 * This module only places that profile in space: climb to cruise altitude,
 * cruise, then descend to the arrival height. Distances use the same climb
 * rate as the performance model.
 */

import { bearingDeg, destinationPoint, haversineM } from "./geo.ts";
import { trackGroundSpeed } from "./wind.ts";
import type { FlightConfig, LatLon } from "./types.ts";

export type PathPhase = "climb" | "cruise" | "descent";

export interface PathSample {
  lat: number;
  lon: number;
  altM: number;
  phase: PathPhase;
  distanceM: number;
}

function groundSpeed(config: FlightConfig, airspeedMps: number, trackDeg: number): number {
  const track = trackGroundSpeed(airspeedMps, config.wind, trackDeg);
  if (track.groundSpeedMps === null || track.groundSpeedMps < 1) return Math.max(airspeedMps * 0.35, 4);
  return track.groundSpeedMps;
}

function pushLeg(
  samples: PathSample[],
  start: LatLon,
  trackDeg: number,
  fromM: number,
  toM: number,
  alt0: number,
  alt1: number,
  phase: PathPhase,
  steps: number,
): void {
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const distanceM = fromM + (toM - fromM) * t;
    const point = destinationPoint(start, trackDeg, distanceM);
    samples.push({
      lat: point.lat,
      lon: point.lon,
      altM: alt0 + (alt1 - alt0) * t,
      phase,
      distanceM,
    });
  }
}

export function buildPointPath(
  config: FlightConfig,
  launch: LatLon,
  dest: LatLon,
  airspeedMps: number,
): PathSample[] {
  const distanceM = haversineM(launch, dest);
  const track = bearingDeg(launch, dest);
  const vg = groundSpeed(config, airspeedMps, track);
  const climbRate = Math.max(config.profile.climbRateMps, 0.4);
  const climbM = Math.max(0, config.cruiseAltM - config.launchAltM);
  const descentM = Math.max(0, config.cruiseAltM - config.destAltM);
  let climbDist = (climbM / climbRate) * vg;
  let descentDist = (descentM / climbRate) * vg;
  if (climbDist + descentDist > distanceM && distanceM > 0) {
    const scale = distanceM / (climbDist + descentDist);
    climbDist *= scale;
    descentDist *= scale;
  }
  const cruiseEnd = Math.max(climbDist, distanceM - descentDist);

  const samples: PathSample[] = [
    {
      lat: launch.lat,
      lon: launch.lon,
      altM: config.launchAltM,
      phase: climbM > 1 ? "climb" : "cruise",
      distanceM: 0,
    },
  ];
  if (climbDist > 1) {
    pushLeg(samples, launch, track, 0, climbDist, config.launchAltM, config.cruiseAltM, "climb", 8);
  }
  if (cruiseEnd - climbDist > 1) {
    pushLeg(
      samples,
      launch,
      track,
      climbDist,
      cruiseEnd,
      config.cruiseAltM,
      config.cruiseAltM,
      "cruise",
      16,
    );
  }
  if (distanceM - cruiseEnd > 1) {
    pushLeg(
      samples,
      launch,
      track,
      cruiseEnd,
      distanceM,
      config.cruiseAltM,
      config.destAltM,
      "descent",
      8,
    );
  } else {
    samples.push({
      lat: dest.lat,
      lon: dest.lon,
      altM: config.destAltM,
      phase: "descent",
      distanceM,
    });
  }
  const last = samples[samples.length - 1];
  last.lat = dest.lat;
  last.lon = dest.lon;
  last.altM = config.destAltM;
  return samples;
}

/** Out-and-back sample so range mode still shows a climb and a sink. */
export function buildRangePath(
  config: FlightConfig,
  launch: LatLon,
  airspeedMps: number,
  outDistanceM: number,
): PathSample[] {
  const heading = config.wind.speedMps > 0.2 ? (config.wind.fromDeg + 180) % 360 : 90;
  const turn = destinationPoint(launch, heading, Math.max(outDistanceM, 1500));
  const outbound = buildPointPath(
    { ...config, destAltM: config.cruiseAltM },
    launch,
    turn,
    airspeedMps,
  );
  const inbound = buildPointPath(
    { ...config, launchAltM: config.cruiseAltM, destAltM: config.launchAltM },
    turn,
    launch,
    airspeedMps,
  );
  const offset = outbound[outbound.length - 1]?.distanceM ?? 0;
  return [
    ...outbound,
    ...inbound.slice(1).map((sample) => ({
      ...sample,
      distanceM: sample.distanceM + offset,
    })),
  ];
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
      return {
        lat: prev.lat + (next.lat - prev.lat) * t,
        lon: prev.lon + (next.lon - prev.lon) * t,
        altM: prev.altM + (next.altM - prev.altM) * t,
        phase: next.phase,
        distanceM,
      };
    }
  }
  return path[path.length - 1];
}
