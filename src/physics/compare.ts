/**
 * Range under different weights and conditions.
 *
 * Every number comes from the same solver as the map. Only the inputs change.
 */

import { bearingDeg } from "./geo.ts";
import { buildEnvelope, evaluatePerformance, headingRange } from "./mission.ts";
import { grossMassKg, maxFlightTimeS } from "./plan.ts";
import type { FlightConfig, LatLon } from "./types.ts";

export interface SetupRange {
  /** Furthest it can go and still come home. */
  homeM: number;
  oneWayM: number;
  timeS: number;
  massKg: number;
  /** Why it cannot fly, or null when it can. */
  reason: string | null;
}

/**
 * Range of one setup. Without a route it is the worst direction, so it holds
 * whichever way the aircraft goes. With a route it is the range along it.
 */
export function rangeOf(config: FlightConfig, route: { from: LatLon; to: LatLon } | null): SetupRange {
  const snapshot = evaluatePerformance(config);
  const base = { timeS: snapshot.enduranceS, massKg: grossMassKg(config) };
  if (snapshot.blocked) return { ...base, homeM: 0, oneWayM: 0, reason: snapshot.blockReason };
  if (!route) {
    const { minReturnM, minOneWayM } = buildEnvelope(config, snapshot, 72);
    return { ...base, homeM: minReturnM, oneWayM: minOneWayM, reason: null };
  }
  const { groundSpeedMps, returnRangeM, reachable } = headingRange(config, snapshot, bearingDeg(route.from, route.to));
  const { launchAltM: launchM, cruiseAltM: cruiseM } = config;
  // This is energy and wind only. A finish above cruise height is the route check's
  // business, so here the aircraft lands at the highest place it could.
  const landM = Math.min(config.destAltM, cruiseM);
  const oneWayM = reachable
    ? (groundSpeedMps ?? 0) * maxFlightTimeS(snapshot.plan, { launchM, cruiseM, landM })
    : 0;
  return { ...base, homeM: returnRangeM, oneWayM, reason: null };
}

export type FactorId = "payload" | "wind" | "height" | "temperature" | "speed" | "energy" | "reserve";

export interface Factor {
  id: FactorId;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  value: number;
  apply: (value: number) => FlightConfig;
}

/** The things that can be varied for this aircraft, with where each one stands now. */
export function factorsFor(config: FlightConfig): Factor[] {
  const { profile } = config;
  const now = evaluatePerformance(config);
  const fuel = profile.propulsion === "fuel";
  const withProfile = (change: Partial<typeof profile>) => ({ ...config, profile: { ...profile, ...change } });
  const factors: Factor[] = [
    { id: "payload", label: "Payload", unit: "kg", min: 0, max: 2.5, step: 0.05, value: profile.payloadKg,
      apply: (payloadKg) => withProfile({ payloadKg }) },
    { id: "wind", label: "Wind", unit: "m/s", min: 0, max: 20, step: 0.5, value: config.wind.speedMps,
      apply: (speedMps) => ({ ...config, wind: { ...config.wind, speedMps } }) },
    { id: "height", label: "Cruise height", unit: "m", min: 20, max: 3000, step: 10,
      value: config.cruiseAltM - config.launchAltM,
      apply: (aboveM) => ({ ...config, cruiseAltM: config.launchAltM + aboveM }) },
    { id: "temperature", label: "Temperature", unit: "°C", min: -30, max: 45, step: 1,
      value: now.atmosphere.temperatureK - 273.15,
      apply: (temperatureC) => ({ ...config, temperatureC }) },
    { id: "speed", label: "Airspeed", unit: "m/s", min: 8, max: profile.maxSpeedMps, step: 0.25,
      value: now.cruise.speedMps,
      apply: (cruiseSpeedMps) => ({ ...config, autoSpeed: false, cruiseSpeedMps }) },
    fuel
      ? { id: "energy", label: "Fuel", unit: "kg", min: 0.05, max: 2, step: 0.05, value: profile.fuelMassKg,
          apply: (fuelMassKg) => withProfile({ fuelMassKg }) }
      : { id: "energy", label: "Battery", unit: "Wh", min: 20, max: 1200, step: 10, value: profile.batteryWh,
          apply: (batteryWh) => withProfile({ batteryWh }) },
    { id: "reserve", label: "Reserve", unit: "%", min: 0, max: 50, step: 1, value: config.reserveFraction * 100,
      apply: (percent) => ({ ...config, reserveFraction: percent / 100 }) },
  ];
  // A value typed in settings can be outside the usual span, and still has to be on the chart.
  return factors.map((factor) => ({
    ...factor,
    min: Math.min(factor.min, factor.value),
    max: Math.max(factor.max, factor.value),
  }));
}

export function sweep(
  factor: Factor,
  route: { from: LatLon; to: LatLon } | null,
  points = 61,
): Array<SetupRange & { value: number }> {
  return Array.from({ length: points }, (_, i) => {
    const value = factor.min + ((factor.max - factor.min) * i) / (points - 1);
    return { value, ...rangeOf(factor.apply(value), route) };
  });
}
