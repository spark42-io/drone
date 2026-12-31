/**
 * Mission performance: endurance, wind envelope, and point-to-point feasibility.
 *
 * Electric endurance uses constant mass. Fuel missions integrate burn in steps so
 * induced drag falls as weight falls (a discrete Breguet). Climb spends energy
 * before cruise; descent uses a reduced power setting and no gravity credit.
 *
 * One-way range on a heading is ground speed times remaining cruise time, after
 * the climb segment. The out-and-back radius uses the harmonic combination of
 * outbound and return ground speeds.
 */

import { G0, batteryTempFactor, sampleAtmosphere } from "./atmosphere.ts";
import {
  bestLd,
  evaluateCruise,
  shaftPowerAvailableW,
  aspectRatio,
} from "./aero.ts";
import { bearingDeg, destinationPoint, haversineM } from "./geo.ts";
import { trackGroundSpeed } from "./wind.ts";
import type {
  CruisePoint,
  EnvelopeResult,
  EnvelopeSample,
  FlightConfig,
  LatLon,
  LimitFactor,
  PerformanceSnapshot,
  PointToPointResult,
  WarningItem,
} from "./types.ts";

const FUEL_STEPS = 48;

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

function cruiseAtmosphere(config: FlightConfig) {
  return sampleAtmosphere(
    config.cruiseAltM,
    config.temperatureC,
    config.pressureHpa,
  );
}

function usableBudget(config: FlightConfig, temperatureC: number) {
  const p = config.profile;
  const tempFactor =
    p.propulsion === "electric"
      ? batteryTempFactor(temperatureC, config.tempDerate)
      : 1;
  if (p.propulsion === "electric") {
    const usableWh = p.batteryWh * p.usableFraction * tempFactor;
    const reservedEnergyWh = usableWh * config.reserveFraction;
    return {
      tempFactor,
      usableEnergyWh: usableWh,
      reservedEnergyWh,
      availableWh: usableWh - reservedEnergyWh,
      availableFuelKg: 0,
    };
  }
  const usableFuel = p.fuelMassKg * p.usableFraction;
  const reservedFuel = usableFuel * config.reserveFraction;
  return {
    tempFactor,
    usableEnergyWh: 0,
    reservedEnergyWh: 0,
    availableWh: 0,
    availableFuelKg: usableFuel - reservedFuel,
    reservedFuelKg: reservedFuel,
  };
}

interface IntegratedEndurance {
  enduranceS: number;
  stillAirDistanceM: number;
  fuelUsedKg: number;
  energyUsedWh: number;
}

function integrateCruise(
  config: FlightConfig,
  speedMps: number,
  startMassKg: number,
  availableWh: number,
  availableFuelKg: number,
): IntegratedEndurance {
  const atm = cruiseAtmosphere(config);
  const powerAvail = shaftPowerAvailableW(config.profile, atm.densityRatio);

  if (config.profile.propulsion === "electric") {
    const cruise = evaluateCruise(
      config.profile,
      startMassKg,
      atm.densityKgM3,
      speedMps,
      powerAvail,
    );
    const enduranceS =
      cruise.electricPowerW > 1 ? (availableWh * 3600) / cruise.electricPowerW : 0;
    return {
      enduranceS,
      stillAirDistanceM: speedMps * enduranceS,
      fuelUsedKg: 0,
      energyUsedWh: availableWh,
    };
  }

  let mass = startMassKg;
  let fuelLeft = availableFuelKg;
  let time = 0;
  let distance = 0;
  const stepFuel = availableFuelKg / FUEL_STEPS;
  for (let i = 0; i < FUEL_STEPS && fuelLeft > 1e-6; i += 1) {
    const burn = Math.min(stepFuel, fuelLeft);
    const cruise = evaluateCruise(
      config.profile,
      mass,
      atm.densityKgM3,
      speedMps,
      powerAvail,
    );
    if (cruise.fuelFlowKgS <= 1e-9 || cruise.powerMarginW < 0) break;
    const dt = burn / cruise.fuelFlowKgS;
    time += dt;
    distance += speedMps * dt;
    fuelLeft -= burn;
    mass -= burn;
  }
  return {
    enduranceS: time,
    stillAirDistanceM: distance,
    fuelUsedKg: availableFuelKg - fuelLeft,
    energyUsedWh: 0,
  };
}

function climbCost(
  config: FlightConfig,
  massKg: number,
  speedMps: number,
): { timeS: number; energyWh: number; fuelKg: number; distanceAirM: number } {
  const dh = config.cruiseAltM - config.launchAltM;
  if (dh <= 1) {
    return { timeS: 0, energyWh: 0, fuelKg: 0, distanceAirM: 0 };
  }
  const atm = sampleAtmosphere(
    (config.launchAltM + config.cruiseAltM) / 2,
    config.temperatureC,
    config.pressureHpa,
  );
  const powerAvail = shaftPowerAvailableW(config.profile, atm.densityRatio);
  const cruise = evaluateCruise(
    config.profile,
    massKg,
    atm.densityKgM3,
    speedMps,
    powerAvail,
  );
  const timeS = dh / Math.max(config.profile.climbRateMps, 0.4);
  const climbShaft =
    cruise.shaftPowerW + (massKg * G0 * config.profile.climbRateMps) / config.profile.propEfficiency;
  if (config.profile.propulsion === "electric") {
    const electric =
      climbShaft / config.profile.motorEscEfficiency + config.profile.hotelPowerW;
    return {
      timeS,
      energyWh: (electric * timeS) / 3600,
      fuelKg: 0,
      distanceAirM: speedMps * timeS,
    };
  }
  const fuelKg = cruise.fuelFlowKgS * (climbShaft / Math.max(cruise.shaftPowerW, 1)) * timeS;
  return { timeS, energyWh: 0, fuelKg, distanceAirM: speedMps * timeS };
}

export function selectSpeed(config: FlightConfig): number {
  if (!config.autoSpeed) return config.cruiseSpeedMps;
  const mass = grossMassKg(config);
  const atm = cruiseAtmosphere(config);
  const powerAvail = shaftPowerAvailableW(config.profile, atm.densityRatio);
  const stall = evaluateCruise(
    config.profile,
    mass,
    atm.densityKgM3,
    config.profile.cruiseSpeedMps,
    powerAvail,
  ).stallSpeedMps;
  const vMin = Math.max(stall * 1.2, 8);
  const vMax = config.profile.maxSpeedMps;
  let bestV = config.cruiseSpeedMps;
  let bestRange = -1;
  for (let v = vMin; v <= vMax + 1e-6; v += 0.25) {
    const budget = usableBudget(config, atm.temperatureK - 273.15);
    const integrated = integrateCruise(
      config,
      v,
      mass,
      budget.availableWh,
      budget.availableFuelKg,
    );
    if (integrated.stillAirDistanceM > bestRange) {
      bestRange = integrated.stillAirDistanceM;
      bestV = v;
    }
  }
  return bestV;
}

export function evaluatePerformance(config: FlightConfig): PerformanceSnapshot {
  const warnings: WarningItem[] = [];
  const atm = cruiseAtmosphere(config);
  const massKg = grossMassKg(config);
  const energyKg = energyMassKg(config);
  const speed = selectSpeed(config);
  const powerAvail = shaftPowerAvailableW(config.profile, atm.densityRatio);
  const cruise = evaluateCruise(
    config.profile,
    massKg,
    atm.densityKgM3,
    speed,
    powerAvail,
  );
  const budget = usableBudget(config, atm.temperatureK - 273.15);
  const climb = climbCost(config, massKg, speed);

  let blocked = false;
  let blockReason: string | null = null;

  if (massKg > config.profile.recommendedMassKg) {
    warnings.push({
      code: "mass",
      message: `Gross mass ${massKg.toFixed(2)} kg is above the ${config.profile.recommendedMassKg.toFixed(1)} kg advisory. Foam wings are often flown heavier; stall speed and power both rise.`,
    });
  }
  if (speed < cruise.stallSpeedMps * 1.15) {
    warnings.push({
      code: "stall",
      message: `Cruise ${speed.toFixed(1)} m/s is close to the ${cruise.stallSpeedMps.toFixed(1)} m/s stall speed at this weight and density.`,
    });
  }
  if (cruise.powerMarginW < 0) {
    blocked = true;
    blockReason = `Shaft power required ${cruise.shaftPowerW.toFixed(0)} W exceeds ${powerAvail.toFixed(0)} W available at this density altitude.`;
    warnings.push({ code: "power", message: blockReason });
  }
  if (config.wind.speedMps >= speed) {
    warnings.push({
      code: "wind",
      message: `Wind ${config.wind.speedMps.toFixed(1)} m/s is at or above cruise airspeed. Upwind progress is impossible.`,
    });
  }
  if (config.profile.propulsion === "electric" && budget.availableWh <= 1) {
    blocked = true;
    blockReason = "No usable battery energy remains after reserve and derating.";
    warnings.push({ code: "energy", message: blockReason });
  }
  if (config.profile.propulsion === "fuel" && budget.availableFuelKg <= 0.005) {
    blocked = true;
    blockReason = "No usable fuel remains after the reserve.";
    warnings.push({ code: "energy", message: blockReason });
  }
  if (climb.energyWh > budget.availableWh && config.profile.propulsion === "electric") {
    blocked = true;
    blockReason = "Climb to cruise altitude uses the entire usable energy budget.";
    warnings.push({ code: "energy", message: blockReason });
  }

  const remainWh = Math.max(0, budget.availableWh - climb.energyWh);
  const remainFuel = Math.max(0, budget.availableFuelKg - climb.fuelKg);
  const integrated = blocked
    ? { enduranceS: 0, stillAirDistanceM: 0, fuelUsedKg: 0, energyUsedWh: 0 }
    : integrateCruise(config, speed, massKg, remainWh, remainFuel);

  const ar = aspectRatio(config.profile.wingspanM, config.profile.wingAreaM2);

  return {
    atmosphere: atm,
    massKg,
    energyMassKg: energyKg,
    usableEnergyWh: budget.usableEnergyWh,
    reservedEnergyWh: budget.reservedEnergyWh,
    tempFactor: budget.tempFactor,
    cruise,
    enduranceS: integrated.enduranceS,
    stillAirRangeM: integrated.stillAirDistanceM,
    bestLd: bestLd(config.profile.cd0, config.profile.oswald, ar),
    warnings,
    blocked,
    blockReason,
  };
}

function headingRange(
  config: FlightConfig,
  snapshot: PerformanceSnapshot,
  headingDeg: number,
  enduranceS: number,
): EnvelopeSample {
  const speed = snapshot.cruise.speedMps;
  const track = trackGroundSpeed(speed, config.wind, headingDeg);
  const vg = track.groundSpeedMps;
  if (vg === null || vg <= 0.15 || enduranceS <= 0) {
    return {
      headingDeg,
      groundSpeedMps: vg,
      oneWayRangeM: 0,
      returnRangeM: 0,
      reachable: false,
    };
  }
  const oneWayRangeM = vg * enduranceS;
  const back = trackGroundSpeed(speed, config.wind, (headingDeg + 180) % 360);
  const vgBack = back.groundSpeedMps;
  let returnRangeM = 0;
  if (vgBack !== null && vgBack > 0.15) {
    returnRangeM = enduranceS / (1 / vg + 1 / vgBack);
  }
  return {
    headingDeg,
    groundSpeedMps: vg,
    oneWayRangeM,
    returnRangeM,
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
    const heading = (i * 360) / headings;
    samples.push(headingRange(config, snapshot, heading, snapshot.enduranceS));
  }
  const ranges = samples.map((sample) => sample.oneWayRangeM);
  const returns = samples.map((sample) => sample.returnRangeM);
  const windFrom = config.wind.fromDeg;
  const head = headingRange(config, snapshot, windFrom, snapshot.enduranceS);
  const tail = headingRange(
    config,
    snapshot,
    (windFrom + 180) % 360,
    snapshot.enduranceS,
  );
  const cross = headingRange(
    config,
    snapshot,
    (windFrom + 90) % 360,
    snapshot.enduranceS,
  );

  return {
    samples,
    stillAirRangeM: snapshot.stillAirRangeM,
    maxOneWayM: Math.max(...ranges, 0),
    minOneWayM: Math.min(...ranges),
    maxReturnM: Math.max(...returns, 0),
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

function descentCost(
  config: FlightConfig,
  snapshot: PerformanceSnapshot,
): { timeS: number; energyWh: number; fuelKg: number } {
  const dh = config.cruiseAltM - config.destAltM;
  if (dh <= 1) return { timeS: 0, energyWh: 0, fuelKg: 0 };
  const timeS = dh / Math.max(config.profile.climbRateMps, 0.4);
  if (config.profile.propulsion === "electric") {
    const power = snapshot.cruise.electricPowerW * 0.55;
    return { timeS, energyWh: (power * timeS) / 3600, fuelKg: 0 };
  }
  return {
    timeS,
    energyWh: 0,
    fuelKg: snapshot.cruise.fuelFlowKgS * 0.55 * timeS,
  };
}

function fail(
  partial: Omit<PointToPointResult, "feasible" | "limitingFactor" | "limitingDetail"> & {
    limitingFactor: LimitFactor;
    limitingDetail: string;
  },
): PointToPointResult {
  return { ...partial, feasible: false };
}

export function evaluatePointToPoint(
  config: FlightConfig,
  launch: LatLon,
  dest: LatLon,
  snapshot: PerformanceSnapshot,
): PointToPointResult {
  const distanceM = haversineM(launch, dest);
  const bearing = bearingDeg(launch, dest);
  const speed = snapshot.cruise.speedMps;
  const track = trackGroundSpeed(speed, config.wind, bearing);
  const climb = climbCost(config, snapshot.massKg, speed);
  const descent = descentCost(config, snapshot);
  const budget = usableBudget(config, snapshot.atmosphere.temperatureK - 273.15);

  const base = {
    distanceM,
    bearingDeg: bearing,
    flightTimeS: 0,
    groundSpeedMps: track.groundSpeedMps,
    airspeedMps: speed,
    energyUsedWh: 0,
    energyRemainingWh: budget.availableWh,
    fuelUsedKg: 0,
    fuelRemainingKg: config.profile.fuelMassKg,
    arrivalReserveHeld: true,
    shortfallM: distanceM,
    achievableM: 0,
    headwindMps: track.components.headwindMps,
    crosswindMps: track.components.crosswindMps,
    climbTimeS: climb.timeS,
    cruiseTimeS: 0,
  };

  if (snapshot.blocked) {
    const factor: LimitFactor = snapshot.cruise.powerMarginW < 0 ? "power" : "energy";
    return fail({
      ...base,
      limitingFactor: factor,
      limitingDetail: snapshot.blockReason ?? "The aircraft cannot sustain cruise.",
    });
  }

  if (track.groundSpeedMps === null) {
    return fail({
      ...base,
      limitingFactor: "wind",
      limitingDetail: `Crosswind ${Math.abs(track.components.crosswindMps).toFixed(1)} m/s exceeds cruise airspeed, so this track cannot be held.`,
    });
  }
  if (track.groundSpeedMps <= 0.15) {
    return fail({
      ...base,
      limitingFactor: "wind",
      limitingDetail: `Headwind ${track.components.headwindMps.toFixed(1)} m/s leaves no useful ground speed on this track.`,
    });
  }

  const vg = track.groundSpeedMps;
  const climbGround = Math.max(
    0,
    trackGroundSpeed(speed, config.wind, bearing).groundSpeedMps ?? 0,
  ) * climb.timeS;
  const descentGround = vg * descent.timeS;
  const cruiseDistance = Math.max(0, distanceM - climbGround - descentGround);
  const cruiseTimeS = cruiseDistance / vg;
  const flightTimeS = climb.timeS + cruiseTimeS + descent.timeS;

  let energyUsedWh = 0;
  let fuelUsedKg = 0;
  if (config.profile.propulsion === "electric") {
    energyUsedWh =
      climb.energyWh +
      (snapshot.cruise.electricPowerW * cruiseTimeS) / 3600 +
      descent.energyWh;
  } else {
    fuelUsedKg =
      climb.fuelKg + snapshot.cruise.fuelFlowKgS * cruiseTimeS + descent.fuelKg;
  }

  const availableWh = budget.availableWh;
  const availableFuel = budget.availableFuelKg;
  const energyShort =
    config.profile.propulsion === "electric"
      ? energyUsedWh > availableWh + 1e-6
      : fuelUsedKg > availableFuel + 1e-6;

  const cruiseBudgetS = snapshot.enduranceS;
  const achievableM = Math.max(0, climbGround + vg * cruiseBudgetS);
  const shortfallM = Math.max(0, distanceM - achievableM);

  if (energyShort) {
    const massNote =
      snapshot.massKg > config.profile.recommendedMassKg
        ? " Extra mass raised power required."
        : "";
    return fail({
      ...base,
      flightTimeS,
      energyUsedWh,
      fuelUsedKg,
      energyRemainingWh: availableWh - energyUsedWh,
      fuelRemainingKg: Math.max(0, availableFuel - fuelUsedKg),
      shortfallM: Math.max(shortfallM, 0),
      achievableM,
      cruiseTimeS,
      limitingFactor: snapshot.massKg > config.profile.recommendedMassKg ? "mass" : "energy",
      limitingDetail:
        config.profile.propulsion === "electric"
          ? `Needs ${energyUsedWh.toFixed(0)} Wh after climb and descent, but only ${availableWh.toFixed(0)} Wh is available once the reserve is held.${massNote}`
          : `Needs ${fuelUsedKg.toFixed(2)} kg of fuel, but only ${availableFuel.toFixed(2)} kg is available once the reserve is held.${massNote}`,
    });
  }

  return {
    ...base,
    feasible: true,
    flightTimeS,
    energyUsedWh,
    fuelUsedKg,
    energyRemainingWh:
      config.profile.propulsion === "electric"
        ? availableWh - energyUsedWh + budget.reservedEnergyWh
        : 0,
    fuelRemainingKg:
      config.profile.propulsion === "fuel"
        ? config.profile.fuelMassKg - fuelUsedKg
        : 0,
    shortfallM: 0,
    achievableM: distanceM,
    cruiseTimeS,
    limitingFactor: "none",
    limitingDetail: "Arrival keeps the selected reserve.",
  };
}

export function stillAirCircle(launch: LatLon, rangeM: number, n = 90): LatLon[] {
  const points: LatLon[] = [];
  for (let i = 0; i < n; i += 1) {
    points.push(destinationPoint(launch, (i * 360) / n, rangeM));
  }
  return points;
}

export type { CruisePoint };
