/**
 * The one flight model behind every answer in the app.
 *
 * A flight is climb, cruise, descent. Climb and descent rates are fixed, so
 * their cost depends only on height. Cruise takes whatever budget is left.
 * The range shape, the out-and-back radius and the point-to-point check all
 * call the functions here, so they cannot disagree with each other.
 *
 * "Budget" means watt-hours for electric aircraft and kilograms for fuel.
 */

import {
  G0,
  batteryTempFactor,
  sampleAtmosphere,
} from "./atmosphere.ts";
import { evaluateCruise, shaftPowerAvailableW } from "./aero.ts";
import type {
  CruisePoint,
  FlightConfig,
  FlightHeights,
  FlightPlan,
  LegPlan,
  LimitFactor,
} from "./types.ts";

/** Descent power as a share of cruise power. No gravity credit is taken. */
const DESCENT_POWER = 0.55;
/** Below this the climb is not worth calling a climb. */
const MIN_CLIMB_MPS = 0.3;

export function energyMassKg(config: FlightConfig): number {
  const p = config.profile;
  if (p.propulsion === "fuel") return Math.max(0, p.fuelMassKg);
  const density = Math.max(p.batteryWhPerKg, 50);
  return Math.max(0, p.batteryWh) / density;
}

export function grossMassKg(config: FlightConfig): number {
  const p = config.profile;
  return p.emptyMassKg + p.payloadKg + energyMassKg(config);
}

export function usableBudget(config: FlightConfig, temperatureC: number) {
  const p = config.profile;
  const electric = p.propulsion === "electric";
  const tempFactor = electric ? batteryTempFactor(temperatureC, config.tempDerate) : 1;
  const usable = electric
    ? p.batteryWh * p.usableFraction * tempFactor
    : p.fuelMassKg * p.usableFraction;
  const reserved = usable * config.reserveFraction;
  return { tempFactor, usable, reserved, available: usable - reserved };
}

/**
 * Cruise burn for an aircraft that gets lighter as it flies.
 *
 * At a fixed airspeed shaft power is A + B m², so dm/dt = −κ (A + B m²), which
 * integrates exactly to atan(m √(B/A)) falling linearly with time. Using the
 * closed form both ways makes "time for this fuel" and "fuel for this time"
 * exact inverses.
 */
function fuelCruise(
  shaftAt: (massKg: number) => number,
  kgPerWattSecond: number,
  startMassKg: number,
) {
  const a = shaftAt(0);
  const b = (shaftAt(startMassKg) - a) / (startMassKg * startMassKg);
  const root = Math.sqrt(b / a);
  const rate = Math.sqrt(a * b) * kgPerWattSecond;
  const angle0 = Math.atan(startMassKg * root);
  return {
    timeS: (burnKg: number) => (angle0 - Math.atan((startMassKg - burnKg) * root)) / rate,
    burnKg: (timeS: number) => startMassKg - Math.tan(angle0 - rate * timeS) / root,
  };
}

export interface PlanOutcome {
  plan: FlightPlan;
  cruise: CruisePoint;
  /** Why this speed cannot be flown, or null. */
  block: { factor: LimitFactor; reason: string } | null;
}

/** Work out everything about flying at one airspeed except where to go. */
export function planAtSpeed(config: FlightConfig, speedMps: number): PlanOutcome {
  const p = config.profile;
  const massKg = grossMassKg(config);
  const electric = p.propulsion === "electric";
  const atm = sampleAtmosphere(config.cruiseAltM, config.temperatureC, config.pressureHpa);
  const powerAvailable = shaftPowerAvailableW(p, atm.densityRatio);
  const cruise = evaluateCruise(p, massKg, atm.densityKgM3, speedMps, powerAvailable);
  const { available } = usableBudget(config, atm.temperatureK - 273.15);
  const climbM = Math.max(0, config.cruiseAltM - config.launchAltM);

  // Spare shaft power sets the steepest climb. It is smallest at cruise height,
  // where a piston engine makes the least power.
  const spareClimbMps = (cruise.powerMarginW * p.propEfficiency) / (massKg * G0);
  const climbRateMps = Math.max(Math.min(p.climbRateMps, spareClimbMps), 0);
  const sinkRateMps = Math.max(p.climbRateMps, 0.4);

  const midAtm = sampleAtmosphere(
    (config.launchAltM + config.cruiseAltM) / 2,
    config.temperatureC,
    config.pressureHpa,
  );
  const midShaftW = evaluateCruise(p, massKg, midAtm.densityKgM3, speedMps, powerAvailable).shaftPowerW;
  const climbShaftW = midShaftW + (massKg * G0 * climbRateMps) / p.propEfficiency;
  const kgPerWattSecond = p.bsfcGPerKwh / 1000 / 1000 / 3600;
  const climbPerS = electric
    ? (climbShaftW / p.motorEscEfficiency + p.hotelPowerW) / 3600
    : climbShaftW * kgPerWattSecond;
  const cruisePerS = electric ? cruise.electricPowerW / 3600 : cruise.fuelFlowKgS;

  const climbS = climbRateMps > 0 ? climbM / climbRateMps : 0;
  const cruiseStartKg = Math.max(massKg - (electric ? 0 : climbPerS * climbS), 0.01);
  const burn = electric
    ? null
    : fuelCruise(
        (m) => evaluateCruise(p, m, atm.densityKgM3, speedMps, powerAvailable).shaftPowerW,
        kgPerWattSecond,
        cruiseStartKg,
      );

  const cruiseTimeS = (budget: number): number =>
    budget <= 0 ? 0 : burn ? burn.timeS(budget) : budget / cruisePerS;
  const plan: FlightPlan = {
    speedMps,
    climbRateMps,
    sinkRateMps,
    available,
    climbPerS,
    descentPerS: cruisePerS * DESCENT_POWER,
    cruiseTimeS,
    cruiseUse: (timeS) => {
      if (!burn) return timeS * cruisePerS;
      // Past an empty tank the exact solution has no meaning, so carry on at the
      // starting burn. This only sizes the shortfall message.
      const limitS = cruiseTimeS(available);
      return timeS <= limitS ? burn.burnKg(timeS) : available + (timeS - limitS) * cruisePerS;
    },
  };

  let block: PlanOutcome["block"] = null;
  if (speedMps < cruise.stallSpeedMps) {
    block = {
      factor: "stall",
      reason: `Cruise ${speedMps.toFixed(1)} m/s is below the ${cruise.stallSpeedMps.toFixed(1)} m/s stall speed at this weight and density. The wing cannot hold it up.`,
    };
  } else if (cruise.powerMarginW < 0) {
    block = {
      factor: "power",
      reason: `Shaft power required ${cruise.shaftPowerW.toFixed(0)} W exceeds ${powerAvailable.toFixed(0)} W available at this density altitude.`,
    };
  } else if (config.cruiseAltM < config.launchAltM) {
    block = { factor: "terrain", reason: "Cruise height is below the launch point." };
  } else if (climbM > 1 && climbRateMps < MIN_CLIMB_MPS) {
    block = {
      factor: "power",
      reason: `Only ${cruise.powerMarginW.toFixed(0)} W is spare at cruise height, which is not enough to climb there.`,
    };
  } else if (available <= (electric ? 1 : 0.005)) {
    block = {
      factor: "energy",
      reason: electric
        ? "No usable battery energy remains after reserve and derating."
        : "No usable fuel remains after the reserve.",
    };
  } else if (climbPerS * climbS + (plan.descentPerS * climbM) / sinkRateMps >= available) {
    block = {
      factor: "energy",
      reason: "Climbing to cruise height and coming back down uses everything above the reserve.",
    };
  }
  return { plan, cruise, block };
}

/** Time and energy to fly a known distance at a known ground speed. */
export function planLeg(
  plan: FlightPlan,
  heights: FlightHeights,
  groundSpeedMps: number,
  distanceM: number,
): LegPlan {
  const { launchM, cruiseM, landM } = heights;
  const up = plan.climbRateMps;
  const down = plan.sinkRateMps;
  const straightS = distanceM / groundSpeedMps;
  // A short hop turns down before it reaches cruise height.
  const reachable = (straightS + launchM / up + landM / down) / (1 / up + 1 / down);
  const peakM = Math.max(Math.min(cruiseM, reachable), launchM, landM);
  const climbS = (peakM - launchM) / up;
  const descentS = (peakM - landM) / down;
  // If the landing point is too high to reach in a straight climb, the extra
  // time is spent circling, so the flight lasts longer than the straight line.
  const cruiseS = Math.max(0, straightS - climbS - descentS);
  return {
    peakM,
    climbS,
    cruiseS,
    descentS,
    timeS: climbS + cruiseS + descentS,
    used: plan.climbPerS * climbS + plan.descentPerS * descentS + plan.cruiseUse(cruiseS),
  };
}

/** Longest flight, take-off to landing, that keeps the reserve. */
export function maxFlightTimeS(plan: FlightPlan, heights: FlightHeights): number {
  const climbS = (heights.cruiseM - heights.launchM) / plan.climbRateMps;
  const descentS = (heights.cruiseM - heights.landM) / plan.sinkRateMps;
  const budget = plan.available - plan.climbPerS * climbS - plan.descentPerS * descentS;
  if (budget >= 0) return climbS + descentS + plan.cruiseTimeS(budget);
  // Not enough to reach cruise height and land: climb only as high as it can afford.
  const perClimbM = plan.climbPerS / plan.climbRateMps;
  const perDescentM = plan.descentPerS / plan.sinkRateMps;
  const peakM =
    (plan.available + perClimbM * heights.launchM + perDescentM * heights.landM) /
    (perClimbM + perDescentM);
  if (peakM < Math.max(heights.launchM, heights.landM)) return 0;
  return (peakM - heights.launchM) / plan.climbRateMps + (peakM - heights.landM) / plan.sinkRateMps;
}

/**
 * Out-and-back radius: the whole flight time shared between the two ground
 * speeds. Climb and descent are fixed times flown at the same airspeed, so they
 * need no separate term.
 */
export function returnRadiusM(
  flightTimeS: number,
  outMps: number | null,
  backMps: number | null,
): number {
  if (outMps === null || backMps === null || outMps <= 0.15 || backMps <= 0.15) return 0;
  return flightTimeS / (1 / outMps + 1 / backMps);
}
