/**
 * Level-flight aerodynamics from the parabolic drag polar.
 *
 *   AR  = b² / S
 *   CL  = 2 W / (ρ V² S)
 *   CD  = CD0 + CL² / (π e AR)
 *   D   = ½ ρ V² S CD
 *   P   = D V
 *
 * Maximum L/D occurs at CL = sqrt(CD0 π e AR), where induced drag equals parasite drag.
 * Minimum power occurs at a lower speed, CL = sqrt(3 CD0 π e AR).
 */

import { G0 } from "./atmosphere.ts";
import type { CruisePoint, DroneProfile } from "./types.ts";

/** Alternator and rectifier losses when a piston engine also feeds the avionics. */
export const GENERATOR_EFFICIENCY = 0.6;

export function aspectRatio(wingspanM: number, wingAreaM2: number): number {
  return (wingspanM * wingspanM) / wingAreaM2;
}

export function dragCoefficient(
  cl: number,
  cd0: number,
  oswald: number,
  ar: number,
): number {
  return cd0 + (cl * cl) / (Math.PI * oswald * ar);
}

export function stallSpeedMps(
  massKg: number,
  density: number,
  wingAreaM2: number,
  clMax: number,
): number {
  const weight = massKg * G0;
  return Math.sqrt((2 * weight) / (density * wingAreaM2 * clMax));
}

export function speedForCl(
  massKg: number,
  density: number,
  wingAreaM2: number,
  cl: number,
): number {
  const weight = massKg * G0;
  return Math.sqrt((2 * weight) / (density * wingAreaM2 * cl));
}

export function bestLdCl(cd0: number, oswald: number, ar: number): number {
  return Math.sqrt(cd0 * Math.PI * oswald * ar);
}

export function bestLd(
  cd0: number,
  oswald: number,
  ar: number,
): number {
  const cl = bestLdCl(cd0, oswald, ar);
  const cd = dragCoefficient(cl, cd0, oswald, ar);
  return cl / cd;
}

export function evaluateCruise(
  profile: DroneProfile,
  massKg: number,
  density: number,
  speedMps: number,
  powerAvailableW: number,
): CruisePoint {
  const ar = aspectRatio(profile.wingspanM, profile.wingAreaM2);
  const weightN = massKg * G0;
  const v = Math.max(speedMps, 1);
  const q = 0.5 * density * v * v;
  const cl = weightN / (q * profile.wingAreaM2);
  const cd = dragCoefficient(cl, profile.cd0, profile.oswald, ar);
  const dragN = q * profile.wingAreaM2 * cd;
  const aeroPowerW = dragN * v;
  const generatorW =
    profile.propulsion === "fuel" ? profile.hotelPowerW / GENERATOR_EFFICIENCY : 0;
  const shaftPowerW = aeroPowerW / profile.propEfficiency + generatorW;
  const electricPowerW =
    shaftPowerW / profile.motorEscEfficiency + profile.hotelPowerW;
  const fuelFlowKgS =
    ((profile.bsfcGPerKwh / 1000) * (shaftPowerW / 1000)) / 3600;
  const clBest = bestLdCl(profile.cd0, profile.oswald, ar);

  return {
    speedMps: v,
    massKg,
    weightN,
    cl,
    cd,
    liftToDrag: cl / cd,
    dragN,
    aeroPowerW,
    shaftPowerW,
    electricPowerW,
    fuelFlowKgS,
    stallSpeedMps: stallSpeedMps(
      massKg,
      density,
      profile.wingAreaM2,
      profile.clMax,
    ),
    bestLdSpeedMps: speedForCl(massKg, density, profile.wingAreaM2, clBest),
    powerAvailableW,
    powerMarginW: powerAvailableW - shaftPowerW,
  };
}

/**
 * Normally aspirated piston power lapse.
 * Gagg–Ferrar: P/P0 = (σ − 0.117) / 0.883.
 * Electric available power is treated as density-independent at these altitudes;
 * the propeller still sees the local density through the aero power required.
 */
export function shaftPowerAvailableW(
  profile: DroneProfile,
  densityRatio: number,
): number {
  if (profile.propulsion === "electric") {
    return profile.maxElectricPowerW * profile.motorEscEfficiency;
  }
  const factor = Math.max(0, (densityRatio - 0.117) / 0.883);
  return profile.enginePowerW * factor;
}
