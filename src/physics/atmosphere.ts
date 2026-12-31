/**
 * International Standard Atmosphere with optional temperature and pressure overrides.
 *
 * Troposphere (h ≤ 11 km): T = T0 − L h, p = p0 (T/T0)^(g/(R L)).
 * Lower stratosphere: isothermal at 216.65 K.
 * Density always comes from the ideal-gas law, ρ = p / (R T), so a user override
 * of either temperature or pressure changes density immediately.
 */

import type { AtmosphereSample } from "./types.ts";

export const G0 = 9.80665;
export const R_AIR = 287.05287;
export const T0_K = 288.15;
export const P0_PA = 101325;
export const RHO0 = 1.225;
export const LAPSE_K_PER_M = 0.0065;
export const TROPOPAUSE_M = 11000;
export const T_STRATO_K = 216.65;

export function isaTemperatureK(altitudeM: number): number {
  const h = Math.max(altitudeM, -500);
  if (h <= TROPOPAUSE_M) return T0_K - LAPSE_K_PER_M * h;
  return T_STRATO_K;
}

export function isaPressurePa(altitudeM: number): number {
  const h = Math.max(altitudeM, -500);
  if (h <= TROPOPAUSE_M) {
    const t = isaTemperatureK(h);
    return P0_PA * (t / T0_K) ** (G0 / (R_AIR * LAPSE_K_PER_M));
  }
  const p11 = isaPressurePa(TROPOPAUSE_M);
  return p11 * Math.exp((-G0 * (h - TROPOPAUSE_M)) / (R_AIR * T_STRATO_K));
}

/**
 * ISA density altitude from the local density ratio.
 * Inverts ρ/ρ0 = (1 − L h / T0)^(g/(R L) − 1) in the troposphere.
 */
export function densityAltitudeM(densityKgM3: number): number {
  const sigma = Math.max(densityKgM3 / RHO0, 0.05);
  const exponent = G0 / (R_AIR * LAPSE_K_PER_M) - 1;
  const theta = sigma ** (1 / exponent);
  return (T0_K / LAPSE_K_PER_M) * (1 - theta);
}

export function sampleAtmosphere(
  altitudeM: number,
  temperatureC: number | null,
  pressureHpa: number | null,
): AtmosphereSample {
  const temperatureK =
    temperatureC === null ? isaTemperatureK(altitudeM) : temperatureC + 273.15;
  const pressurePa =
    pressureHpa === null ? isaPressurePa(altitudeM) : pressureHpa * 100;
  const densityKgM3 = pressurePa / (R_AIR * Math.max(temperatureK, 150));
  return {
    altitudeM,
    temperatureK,
    pressurePa,
    densityKgM3,
    densityRatio: densityKgM3 / RHO0,
    densityAltitudeM: densityAltitudeM(densityKgM3),
    speedOfSoundMps: Math.sqrt(1.4 * R_AIR * temperatureK),
  };
}

/** Linear cold-soak derate for Li-ion usable energy. Optional; off above 15 °C. */
export function batteryTempFactor(temperatureC: number, enabled: boolean): number {
  if (!enabled) return 1;
  if (temperatureC >= 15) return 1;
  return Math.max(0.55, 1 - 0.012 * (15 - temperatureC));
}
