/**
 * Predefined airframes.
 *
 * Skywalker X8 geometry follows the manufacturer sheet (span 2120 mm, area 80 dm²)
 * and the NTNU flight-test mass and 18 m/s cruise used by Gryte, Hann, and
 * Løw-Hansen. The polar is a cruise model, not the full identified stability-frame
 * set: CD0 = 0.028 and e = 0.72 put maximum L/D near 10–11, inside the 9–11 band
 * typical of a camera-equipped foam wing. Clean wind-tunnel CD0 near 0.020 is
 * optimistic once elevons, cooling, and a payload bay are fitted; the 2023–2024
 * flight-test CD0 of 0.058 is a maneuvering identification and is pessimistic for
 * trimmed cruise. Both bounds are noted so the default can be edited.
 */

import type { DroneProfile } from "./types.ts";

export const PROFILES: DroneProfile[] = [
  {
    id: "x8-electric",
    name: "Skywalker X8 · Li-ion",
    summary:
      "2120 mm foam flying wing on a long-range 6S Li-ion pack. Default cruise 19 m/s, inside the published 18–20 m/s band.",
    sources: [
      "Skywalker X-8 technical data: span 2120 mm, wing area 80 dm², quoted cruise 65–70 km/h.",
      "NTNU X8 flight-test airframe: about 2.10 m span, 0.75 m² reference area, 3.36 kg test mass, maneuvers at 18 m/s (Gryte; Løw-Hansen et al.).",
      "Polar defaults CD0 0.028, Oswald 0.72 give (L/D)max ≈ 10.5. Operators commonly fly equipped X8s above a 4–4.5 kg catalog weight.",
      "Battery assumes a Li-ion pack near 220 Wh/kg, higher specific energy than a typical LiPo FPV pack.",
    ],
    wingspanM: 2.12,
    wingAreaM2: 0.8,
    cd0: 0.028,
    oswald: 0.72,
    clMax: 1.15,
    emptyMassKg: 2.35,
    payloadKg: 0.35,
    recommendedMassKg: 4.8,
    propulsion: "electric",
    batteryWh: 400,
    batteryWhPerKg: 220,
    usableFraction: 0.9,
    motorEscEfficiency: 0.82,
    propEfficiency: 0.72,
    hotelPowerW: 9,
    maxElectricPowerW: 900,
    fuelMassKg: 0,
    bsfcGPerKwh: 0,
    enginePowerW: 0,
    cruiseSpeedMps: 19,
    maxSpeedMps: 28,
    climbRateMps: 2.4,
  },
  {
    id: "x8-fuel",
    name: "Skywalker X8 · piston",
    summary:
      "Same X8 wing with a small piston engine. Fuel burn uses BSFC and a stepwise weight integration; shaft power lapses with density altitude.",
    sources: [
      "Airframe geometry shared with the electric X8 profile.",
      "BSFC 620 g/kWh is a conservative cruise figure for a small UAV piston engine, worse than automotive gasoline engines.",
      "Continuous shaft power 750 W at sea-level density, derated with the Gagg–Ferrar relation.",
    ],
    wingspanM: 2.12,
    wingAreaM2: 0.8,
    cd0: 0.03,
    oswald: 0.7,
    clMax: 1.12,
    emptyMassKg: 3.15,
    payloadKg: 0.3,
    recommendedMassKg: 5.4,
    propulsion: "fuel",
    batteryWh: 0,
    batteryWhPerKg: 220,
    usableFraction: 0.92,
    motorEscEfficiency: 1,
    propEfficiency: 0.68,
    hotelPowerW: 8,
    maxElectricPowerW: 0,
    fuelMassKg: 0.55,
    bsfcGPerKwh: 620,
    enginePowerW: 750,
    cruiseSpeedMps: 19,
    maxSpeedMps: 27,
    climbRateMps: 2.2,
  },
  {
    id: "compact-electric",
    name: "Compact 1.6 m wing · Li-ion",
    summary:
      "Smaller foam fixed-wing with a modest Li-ion pack. Useful as a contrast case: higher wing loading margin, shorter still-air range.",
    sources: [
      "Representative 1.6 m foam wing, 0.36 m², cruise near 16 m/s. Not a specific commercial type.",
      "CD0 0.036 and Oswald 0.74 give (L/D)max near 10.7 with a blunt payload nose.",
    ],
    wingspanM: 1.6,
    wingAreaM2: 0.36,
    cd0: 0.036,
    oswald: 0.74,
    clMax: 1.2,
    emptyMassKg: 1.15,
    payloadKg: 0.2,
    recommendedMassKg: 2.2,
    propulsion: "electric",
    batteryWh: 160,
    batteryWhPerKg: 210,
    usableFraction: 0.88,
    motorEscEfficiency: 0.8,
    propEfficiency: 0.68,
    hotelPowerW: 6,
    maxElectricPowerW: 450,
    fuelMassKg: 0,
    bsfcGPerKwh: 0,
    enginePowerW: 0,
    cruiseSpeedMps: 16,
    maxSpeedMps: 24,
    climbRateMps: 2.8,
  },
];

export function profileById(id: string): DroneProfile {
  const found = PROFILES.find((profile) => profile.id === id);
  return found ?? PROFILES[0];
}

export function cloneProfile(profile: DroneProfile): DroneProfile {
  return { ...profile, sources: [...profile.sources] };
}
