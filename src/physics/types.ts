/** Shared types for the fixed-wing performance model. SI units throughout. */

export type PropulsionKind = "electric" | "fuel";

export interface LatLon {
  lat: number;
  lon: number;
}

export interface Wind {
  /** Meteorological wind speed, m/s. */
  speedMps: number;
  /** Direction the wind is coming FROM, degrees clockwise from true north. */
  fromDeg: number;
}

export interface AtmosphereSample {
  altitudeM: number;
  temperatureK: number;
  pressurePa: number;
  densityKgM3: number;
  densityRatio: number;
  densityAltitudeM: number;
  speedOfSoundMps: number;
}

export interface DroneProfile {
  id: string;
  name: string;
  summary: string;
  sources: string[];
  wingspanM: number;
  wingAreaM2: number;
  cd0: number;
  oswald: number;
  clMax: number;
  /** Airframe, motor or engine, servos, and avionics. Excludes payload and stored energy. */
  emptyMassKg: number;
  payloadKg: number;
  /** Soft advisory. Operators often fly foam wings above the catalog figure. */
  recommendedMassKg: number;
  propulsion: PropulsionKind;
  batteryWh: number;
  /** Pack-level specific energy used only to estimate battery mass. */
  batteryWhPerKg: number;
  usableFraction: number;
  motorEscEfficiency: number;
  propEfficiency: number;
  hotelPowerW: number;
  maxElectricPowerW: number;
  fuelMassKg: number;
  bsfcGPerKwh: number;
  /** Continuous shaft power at sea-level standard density. */
  enginePowerW: number;
  cruiseSpeedMps: number;
  maxSpeedMps: number;
  climbRateMps: number;
}

export interface FlightConfig {
  profile: DroneProfile;
  launchAltM: number;
  cruiseAltM: number;
  destAltM: number;
  /** Null uses the ISA temperature at cruise altitude. */
  temperatureC: number | null;
  /** Null uses the ISA pressure at cruise altitude. */
  pressureHpa: number | null;
  wind: Wind;
  /** Fraction of usable energy held back and not counted as available. 0–0.6. */
  reserveFraction: number;
  tempDerate: boolean;
  autoSpeed: boolean;
  cruiseSpeedMps: number;
}

export interface CruisePoint {
  speedMps: number;
  massKg: number;
  weightN: number;
  cl: number;
  cd: number;
  liftToDrag: number;
  dragN: number;
  aeroPowerW: number;
  shaftPowerW: number;
  electricPowerW: number;
  fuelFlowKgS: number;
  stallSpeedMps: number;
  bestLdSpeedMps: number;
  powerAvailableW: number;
  powerMarginW: number;
}

export interface WarningItem {
  code: string;
  message: string;
}

export interface PerformanceSnapshot {
  atmosphere: AtmosphereSample;
  massKg: number;
  energyMassKg: number;
  usableEnergyWh: number;
  reservedEnergyWh: number;
  tempFactor: number;
  cruise: CruisePoint;
  enduranceS: number;
  stillAirRangeM: number;
  bestLd: number;
  warnings: WarningItem[];
  blocked: boolean;
  blockReason: string | null;
}

export interface EnvelopeSample {
  headingDeg: number;
  groundSpeedMps: number | null;
  oneWayRangeM: number;
  returnRangeM: number;
  reachable: boolean;
}

export interface EnvelopeResult {
  samples: EnvelopeSample[];
  stillAirRangeM: number;
  maxOneWayM: number;
  minOneWayM: number;
  maxReturnM: number;
  headwindRangeM: number;
  tailwindRangeM: number;
  crosswindRangeM: number;
  enduranceS: number;
  windLimited: boolean;
}

export type LimitFactor =
  | "none"
  | "energy"
  | "wind"
  | "power"
  | "stall"
  | "mass"
  | "speed";

export interface PointToPointResult {
  distanceM: number;
  bearingDeg: number;
  feasible: boolean;
  flightTimeS: number;
  groundSpeedMps: number | null;
  airspeedMps: number;
  energyUsedWh: number;
  energyRemainingWh: number;
  fuelUsedKg: number;
  fuelRemainingKg: number;
  arrivalReserveHeld: boolean;
  shortfallM: number;
  achievableM: number;
  limitingFactor: LimitFactor;
  limitingDetail: string;
  headwindMps: number;
  crosswindMps: number;
  climbTimeS: number;
  cruiseTimeS: number;
}
