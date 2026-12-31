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
  /**
   * What automatic speed should stretch. "return" is the distance it can fly out
   * and still come home in the worst direction. "track" is one way on a bearing.
   */
  speedGoal?: { kind: "return" } | { kind: "track"; trackDeg: number };
  cruiseSpeedMps: number;
}

/** Heights above sea level for one flight. */
export interface FlightHeights {
  launchM: number;
  cruiseM: number;
  landM: number;
}

/**
 * How the aircraft spends its budget at one airspeed. Budget is watt-hours for
 * electric aircraft and kilograms for fuel.
 */
export interface FlightPlan {
  speedMps: number;
  climbRateMps: number;
  sinkRateMps: number;
  /** Budget left once the reserve is set aside. */
  available: number;
  climbPerS: number;
  descentPerS: number;
  cruiseTimeS: (budget: number) => number;
  cruiseUse: (timeS: number) => number;
}

export interface LegPlan {
  /** Highest point actually reached. Lower than cruise height on a short hop. */
  peakM: number;
  climbS: number;
  cruiseS: number;
  descentS: number;
  timeS: number;
  used: number;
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
  /** Power at the shaft. On fuel aircraft this includes the generator load. */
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
  plan: FlightPlan;
  /** Take-off to landing back at launch height. */
  enduranceS: number;
  stillAirRangeM: number;
  bestLd: number;
  warnings: WarningItem[];
  blocked: boolean;
  blockFactor: LimitFactor | null;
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
  /** Out-and-back distance in the worst direction, so it holds for all of them. */
  minReturnM: number;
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
  | "terrain";

/** What can be done from launch at one spot on the map. */
export interface ReachResult {
  verdict: "return" | "one-way" | "too-far" | "hill" | "grounded";
  distanceM: number;
  /** Time to fly there and land. */
  timeS: number;
  /** Metres beyond the furthest it could land in that direction. */
  shortfallM: number;
  /** Where the ground gets in the way, when it does. */
  hitAtM: number | null;
  /** False while ground heights on the way are missing. */
  complete: boolean;
}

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
  /** A cruise height above launch that clears the ground and still arrives, when one is needed. */
  clearingHeightM: number | null;
  headwindMps: number;
  crosswindMps: number;
  climbTimeS: number;
  cruiseTimeS: number;
  /** Null when no ground heights were supplied. */
  terrain: TerrainCheck | null;
}

/** Ground height above sea level, or null while it is not known. */
export type GroundProbe = (point: LatLon) => number | null;

export interface TerrainCheck {
  /** False when some ground heights along the way are missing. */
  complete: boolean;
  ground: Array<{ distanceM: number; groundM: number }>;
  maxGroundM: number;
  /** First distance at which the ground is higher than the path, or null. */
  hitAtM: number | null;
  /** Smallest gap between path and ground while cruising, or null if it never cruises. */
  minClearanceM: number | null;
}

export type PathPhase = "climb" | "cruise" | "descent";

export interface PathSample {
  lat: number;
  lon: number;
  /** Height above sea level, metres. */
  altM: number;
  phase: PathPhase;
  distanceM: number;
  /** Seconds since take-off. */
  timeS: number;
}
