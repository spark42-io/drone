/**
 * Mission performance: endurance, wind envelope, and point-to-point feasibility.
 *
 * All three are read off the same flight plan (see plan.ts): climb to cruise
 * height, cruise on what is left above the reserve, descend at reduced power.
 * Distance on a heading is ground speed times flight time. The out-and-back
 * radius uses the harmonic combination of outbound and return ground speeds.
 */

import { bestLd, aspectRatio } from "./aero.ts";
import { sampleAtmosphere } from "./atmosphere.ts";
import { bearingDeg, destinationPoint, haversineM } from "./geo.ts";
import { buildPointPath } from "./path.ts";
import {
  energyMassKg,
  grossMassKg,
  maxFlightTimeS,
  planAtSpeed,
  planLeg,
  returnRadiusM,
  usableBudget,
  type PlanOutcome,
} from "./plan.ts";
import { CLEARANCE_M, checkTerrain } from "./terrain.ts";
import { trackGroundSpeed } from "./wind.ts";
import type {
  CruisePoint,
  EnvelopeResult,
  EnvelopeSample,
  FlightConfig,
  GroundProbe,
  LatLon,
  LimitFactor,
  PerformanceSnapshot,
  PointToPointResult,
  ReachResult,
  WarningItem,
} from "./types.ts";

/** Ground speed below this is no progress. */
const MIN_GROUND_MPS = 0.15;
/** Speed margin over stall that automatic speed keeps. */
const STALL_MARGIN = 1.2;

function landingHeights(config: FlightConfig, landM: number) {
  return { launchM: config.launchAltM, cruiseM: config.cruiseAltM, landM };
}

/** Distance that automatic speed tries to stretch, for one candidate speed. */
function goalDistanceM(config: FlightConfig, { plan, block }: PlanOutcome): number {
  if (block) return -1;
  const goal = config.speedGoal ?? { kind: "return" };
  const along = (trackDeg: number) =>
    trackGroundSpeed(plan.speedMps, config.wind, trackDeg).groundSpeedMps;
  if (goal.kind === "track") {
    const timeS = maxFlightTimeS(plan, landingHeights(config, config.destAltM));
    return Math.max(0, along(goal.trackDeg) ?? 0) * timeS;
  }
  // Along the wind axis is the worst direction for coming home.
  const timeS = maxFlightTimeS(plan, landingHeights(config, config.launchAltM));
  return returnRadiusM(timeS, along(config.wind.fromDeg + 180), along(config.wind.fromDeg));
}

export function selectSpeed(config: FlightConfig): number {
  if (!config.autoSpeed) return config.cruiseSpeedMps;
  const stall = planAtSpeed(config, config.cruiseSpeedMps).cruise.stallSpeedMps;
  let bestV = config.cruiseSpeedMps;
  let bestM = 0;
  for (let v = Math.max(stall * STALL_MARGIN, 8); v <= config.profile.maxSpeedMps + 1e-6; v += 0.25) {
    const distanceM = goalDistanceM(config, planAtSpeed(config, v));
    if (distanceM > bestM) {
      bestM = distanceM;
      bestV = v;
    }
  }
  return bestV;
}

export function evaluatePerformance(config: FlightConfig): PerformanceSnapshot {
  const warnings: WarningItem[] = [];
  const speed = selectSpeed(config);
  const { plan, cruise, block } = planAtSpeed(config, speed);
  const { profile } = config;
  const atm = sampleAtmosphere(config.cruiseAltM, config.temperatureC, config.pressureHpa);
  const massKg = grossMassKg(config);
  const electric = profile.propulsion === "electric";
  const budget = usableBudget(config, atm.temperatureK - 273.15);

  if (block) warnings.push({ code: block.factor, message: block.reason });
  if (massKg > profile.recommendedMassKg) {
    warnings.push({
      code: "mass",
      message: `Gross mass ${massKg.toFixed(2)} kg is above the ${profile.recommendedMassKg.toFixed(1)} kg advisory. Foam wings are often flown heavier; stall speed and power both rise.`,
    });
  }
  if (block?.factor !== "stall" && speed < cruise.stallSpeedMps * 1.15) {
    warnings.push({
      code: "stall",
      message: `Cruise ${speed.toFixed(1)} m/s is close to the ${cruise.stallSpeedMps.toFixed(1)} m/s stall speed at this weight and density.`,
    });
  }
  if (!block && config.cruiseAltM - config.launchAltM > 1 && plan.climbRateMps < profile.climbRateMps * 0.99) {
    warnings.push({
      code: "climb",
      message: `There is only enough spare power to climb at ${plan.climbRateMps.toFixed(1)} m/s, not the usual ${profile.climbRateMps.toFixed(1)} m/s.`,
    });
  }
  if (config.wind.speedMps >= speed) {
    warnings.push({
      code: "wind",
      message: `Wind ${config.wind.speedMps.toFixed(1)} m/s is at or above cruise airspeed. Upwind progress is impossible, so it could not come home.`,
    });
  }

  const enduranceS = block ? 0 : maxFlightTimeS(plan, landingHeights(config, config.launchAltM));
  return {
    atmosphere: atm,
    massKg,
    energyMassKg: energyMassKg(config),
    usableEnergyWh: electric ? budget.usable : 0,
    reservedEnergyWh: electric ? budget.reserved : 0,
    tempFactor: budget.tempFactor,
    cruise,
    plan,
    enduranceS,
    stillAirRangeM: speed * enduranceS,
    bestLd: bestLd(profile.cd0, profile.oswald, aspectRatio(profile.wingspanM, profile.wingAreaM2)),
    warnings,
    blocked: block !== null,
    blockFactor: block?.factor ?? null,
    blockReason: block?.reason ?? null,
  };
}

export function headingRange(
  config: FlightConfig,
  snapshot: PerformanceSnapshot,
  headingDeg: number,
): EnvelopeSample {
  const { enduranceS } = snapshot;
  const speed = snapshot.cruise.speedMps;
  const vg = trackGroundSpeed(speed, config.wind, headingDeg).groundSpeedMps;
  if (vg === null || vg <= MIN_GROUND_MPS || enduranceS <= 0) {
    return { headingDeg, groundSpeedMps: vg, oneWayRangeM: 0, returnRangeM: 0, reachable: false };
  }
  const back = trackGroundSpeed(speed, config.wind, (headingDeg + 180) % 360).groundSpeedMps;
  return {
    headingDeg,
    groundSpeedMps: vg,
    oneWayRangeM: vg * enduranceS,
    returnRangeM: returnRadiusM(enduranceS, vg, back),
    reachable: true,
  };
}

export function buildEnvelope(
  config: FlightConfig,
  snapshot: PerformanceSnapshot,
  headings = 120,
): EnvelopeResult {
  const samples: EnvelopeSample[] = [];
  for (let i = 0; i < headings; i += 1) {
    samples.push(headingRange(config, snapshot, (i * 360) / headings));
  }
  const ranges = samples.map((sample) => sample.oneWayRangeM);
  const returns = samples.map((sample) => sample.returnRangeM);
  const windFrom = config.wind.fromDeg;
  const head = headingRange(config, snapshot, windFrom);
  const tail = headingRange(config, snapshot, (windFrom + 180) % 360);
  const cross = headingRange(config, snapshot, (windFrom + 90) % 360);

  return {
    samples,
    stillAirRangeM: snapshot.stillAirRangeM,
    maxOneWayM: Math.max(...ranges, 0),
    minOneWayM: Math.min(...ranges),
    maxReturnM: Math.max(...returns, 0),
    minReturnM: Math.min(...returns, tail.returnRangeM),
    headwindRangeM: head.oneWayRangeM,
    tailwindRangeM: tail.oneWayRangeM,
    crosswindRangeM: cross.oneWayRangeM,
    enduranceS: snapshot.enduranceS,
    windLimited: samples.some((sample) => !sample.reachable),
  };
}

export function envelopePolygon(
  launch: LatLon,
  samples: EnvelopeSample[],
  key: "oneWayRangeM" | "returnRangeM",
): LatLon[] {
  return samples.map((sample) =>
    destinationPoint(launch, sample.headingDeg, sample[key]),
  );
}

function fail(
  partial: Omit<PointToPointResult, "feasible">,
  limitingFactor: LimitFactor,
  limitingDetail: string,
): PointToPointResult {
  return { ...partial, feasible: false, limitingFactor, limitingDetail };
}

/**
 * Lowest tested cruise height that clears the ground and still arrives, or null.
 * The whole flight is worked out again, because climbing higher costs energy.
 */
function clearingCruiseAltM(
  config: FlightConfig,
  launch: LatLon,
  dest: LatLon,
  maxGroundM: number,
  groundAt: GroundProbe,
): number | null {
  const aboveLaunchM = Math.ceil((maxGroundM + CLEARANCE_M - config.launchAltM) / 10) * 10;
  const cruiseAltM = config.launchAltM + aboveLaunchM;
  if (cruiseAltM <= config.cruiseAltM) return null;
  const higher = { ...config, cruiseAltM };
  const result = evaluateRoute(higher, launch, dest, evaluatePerformance(higher), groundAt);
  return result.feasible ? cruiseAltM : null;
}

/**
 * Can it get there? Supply `groundAt` to check the path against the ground.
 * Without it, or while its data is incomplete, only energy and wind are judged.
 */
export function evaluatePointToPoint(
  config: FlightConfig,
  launch: LatLon,
  dest: LatLon,
  snapshot: PerformanceSnapshot,
  groundAt?: GroundProbe,
): PointToPointResult {
  const result = evaluateRoute(config, launch, dest, snapshot, groundAt);
  if (result.limitingFactor !== "terrain" || !groundAt || !result.terrain?.complete) return result;
  const clearM = clearingCruiseAltM(config, launch, dest, result.terrain.maxGroundM, groundAt);
  const advice =
    clearM === null
      ? " Cruising higher does not solve it on this route."
      : ` Cruising ${(clearM - config.launchAltM).toFixed(0)} m above launch would clear it by ${CLEARANCE_M} m. Check the local height limit.`;
  return {
    ...result,
    limitingDetail: result.limitingDetail + advice,
    clearingHeightM: clearM === null ? null : clearM - config.launchAltM,
  };
}

function evaluateRoute(
  config: FlightConfig,
  launch: LatLon,
  dest: LatLon,
  snapshot: PerformanceSnapshot,
  groundAt?: GroundProbe,
): PointToPointResult {
  const { profile } = config;
  const { plan } = snapshot;
  const electric = profile.propulsion === "electric";
  const distanceM = haversineM(launch, dest);
  const bearing = bearingDeg(launch, dest);
  const track = trackGroundSpeed(plan.speedMps, config.wind, bearing);
  const vg = track.groundSpeedMps;
  const { available, reserved } = usableBudget(config, snapshot.atmosphere.temperatureK - 273.15);
  const terrain = groundAt
    ? checkTerrain(buildPointPath(config, launch, dest, snapshot), groundAt)
    : null;

  const base: PointToPointResult = {
    distanceM,
    bearingDeg: bearing,
    feasible: false,
    flightTimeS: 0,
    groundSpeedMps: vg,
    airspeedMps: plan.speedMps,
    energyUsedWh: 0,
    energyRemainingWh: electric ? available : 0,
    fuelUsedKg: 0,
    fuelRemainingKg: electric ? 0 : available,
    arrivalReserveHeld: false,
    shortfallM: distanceM,
    achievableM: 0,
    limitingFactor: "none",
    limitingDetail: "",
    clearingHeightM: null,
    headwindMps: track.components.headwindMps,
    crosswindMps: track.components.crosswindMps,
    climbTimeS: 0,
    cruiseTimeS: 0,
    terrain,
  };

  if (snapshot.blocked) {
    return fail(
      base,
      snapshot.blockFactor ?? "energy",
      snapshot.blockReason ?? "The aircraft cannot sustain cruise.",
    );
  }
  if (vg === null) {
    return fail(
      base,
      "wind",
      `Crosswind ${Math.abs(track.components.crosswindMps).toFixed(1)} m/s exceeds cruise airspeed, so this track cannot be held.`,
    );
  }
  if (vg <= MIN_GROUND_MPS) {
    return fail(
      base,
      "wind",
      `Headwind ${track.components.headwindMps.toFixed(1)} m/s leaves no useful ground speed on this track.`,
    );
  }
  if (config.destAltM > config.cruiseAltM) {
    return fail(
      base,
      "terrain",
      `The finish is ${(config.destAltM - config.cruiseAltM).toFixed(0)} m higher than cruise height.`,
    );
  }

  const heights = landingHeights(config, config.destAltM);
  const leg = planLeg(plan, heights, vg, distanceM);
  const achievableM = vg * maxFlightTimeS(plan, heights);
  const remaining = available - leg.used + reserved;
  const flown: PointToPointResult = {
    ...base,
    flightTimeS: leg.timeS,
    climbTimeS: leg.climbS,
    cruiseTimeS: leg.cruiseS,
    energyUsedWh: electric ? leg.used : 0,
    energyRemainingWh: electric ? remaining : 0,
    fuelUsedKg: electric ? 0 : leg.used,
    fuelRemainingKg: electric ? 0 : Math.max(0, remaining),
  };

  if (leg.used > available + 1e-6) {
    const heavy = snapshot.massKg > profile.recommendedMassKg;
    const amount = (value: number) => (electric ? `${value.toFixed(0)} Wh` : `${value.toFixed(2)} kg of fuel`);
    return fail(
      { ...flown, achievableM, shortfallM: Math.max(0, distanceM - achievableM) },
      heavy ? "mass" : "energy",
      `Needs ${amount(leg.used)} including climb and descent, but only ${amount(available)} is available once the reserve is held.${heavy ? " Extra mass raised power required." : ""}`,
    );
  }
  if (terrain && terrain.hitAtM !== null) {
    return fail(
      { ...flown, achievableM: terrain.hitAtM, shortfallM: distanceM - terrain.hitAtM },
      "terrain",
      `The ground rises above the flight path ${(terrain.hitAtM / 1000).toFixed(1)} km out. The highest ground on the way is ${terrain.maxGroundM.toFixed(0)} m above sea level.`,
    );
  }

  return {
    ...flown,
    feasible: true,
    arrivalReserveHeld: true,
    shortfallM: 0,
    achievableM: distanceM,
    limitingDetail: "Arrival keeps the selected reserve.",
  };
}

/**
 * How a single spot stands: there and back, one way, or not at all.
 * Uses the same solver as the range shapes and the route check.
 */
export function evaluateReach(
  config: FlightConfig,
  launch: LatLon,
  spot: LatLon,
  snapshot: PerformanceSnapshot,
  groundAt?: GroundProbe,
): ReachResult {
  const landM = groundAt?.(spot) ?? config.launchAltM;
  const there = evaluateRoute({ ...config, destAltM: landM }, launch, spot, snapshot, groundAt);
  const result = {
    distanceM: there.distanceM,
    timeS: there.flightTimeS,
    shortfallM: there.shortfallM,
    hitAtM: there.terrain?.hitAtM ?? null,
    complete: there.terrain?.complete ?? false,
  };
  if (snapshot.blocked) return { ...result, verdict: "grounded" };
  if (!there.feasible) {
    return { ...result, verdict: there.limitingFactor === "terrain" ? "hill" : "too-far" };
  }
  const { returnRangeM } = headingRange(config, snapshot, there.bearingDeg);
  return { ...result, verdict: there.distanceM <= returnRangeM ? "return" : "one-way" };
}

export function stillAirCircle(launch: LatLon, rangeM: number, n = 90): LatLon[] {
  const points: LatLon[] = [];
  for (let i = 0; i < n; i += 1) {
    points.push(destinationPoint(launch, (i * 360) / n, rangeM));
  }
  return points;
}

export { energyMassKg, grossMassKg, usableBudget } from "./plan.ts";
export type { CruisePoint };
