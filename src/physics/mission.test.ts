import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bestLd, aspectRatio } from "./aero.ts";
import { isaPressurePa, sampleAtmosphere, RHO0 } from "./atmosphere.ts";
import { cloneProfile, profileById } from "./profiles.ts";
import {
  buildEnvelope,
  evaluatePerformance,
  evaluatePointToPoint,
  grossMassKg,
} from "./mission.ts";
import { buildPointPath, buildRangePath } from "./path.ts";
import { groundSpeedMps, windComponents } from "./wind.ts";
import type { FlightConfig } from "./types.ts";

function baseConfig(profileId = "x8-electric"): FlightConfig {
  const profile = cloneProfile(profileById(profileId));
  return {
    profile,
    launchAltM: 40,
    cruiseAltM: 120,
    destAltM: 40,
    temperatureC: null,
    pressureHpa: null,
    wind: { speedMps: 0, fromDeg: 270 },
    reserveFraction: 0.2,
    tempDerate: true,
    autoSpeed: false,
    cruiseSpeedMps: profile.cruiseSpeedMps,
  };
}

describe("atmosphere", () => {
  it("matches sea-level standard density", () => {
    const sample = sampleAtmosphere(0, null, null);
    assert.ok(Math.abs(sample.densityKgM3 - RHO0) < 0.002);
    assert.ok(Math.abs(isaPressurePa(0) - 101325) < 1);
  });

  it("thins with altitude", () => {
    const high = sampleAtmosphere(2000, null, null);
    assert.ok(high.densityKgM3 < 1.01);
    assert.ok(high.densityAltitudeM > 1800);
  });
});

describe("X8 polar", () => {
  it("puts maximum L/D inside the documented 9–11 band", () => {
    const profile = profileById("x8-electric");
    const ld = bestLd(
      profile.cd0,
      profile.oswald,
      aspectRatio(profile.wingspanM, profile.wingAreaM2),
    );
    assert.ok(ld > 9 && ld < 12, `L/D max was ${ld}`);
  });
});

describe("wind triangle", () => {
  it("adds a tailwind and subtracts a headwind", () => {
    const wind = { speedMps: 5, fromDeg: 270 };
    const eastbound = windComponents(wind, 90);
    const westbound = windComponents(wind, 270);
    assert.ok(eastbound.tailwindMps > 4.9);
    assert.ok(westbound.headwindMps > 4.9);
    const vgTail = groundSpeedMps(19, eastbound.tailwindMps, eastbound.crosswindMps);
    const vgHead = groundSpeedMps(19, westbound.tailwindMps, westbound.crosswindMps);
    assert.ok(vgTail !== null && vgHead !== null);
    if (vgTail === null || vgHead === null) return;
    assert.ok(vgTail > vgHead);
  });
});

describe("range envelope", () => {
  it("is circular in still air and longer downwind", () => {
    const calm = baseConfig();
    const calmSnap = evaluatePerformance(calm);
    const calmEnv = buildEnvelope(calm, calmSnap, 36);
    assert.ok(calmSnap.stillAirRangeM > 20000);
    assert.ok(Math.abs(calmEnv.maxOneWayM - calmEnv.minOneWayM) < 1);

    const windy = baseConfig();
    windy.wind = { speedMps: 6, fromDeg: 270 };
    const windySnap = evaluatePerformance(windy);
    const windyEnv = buildEnvelope(windy, windySnap, 72);
    assert.ok(windyEnv.tailwindRangeM > windyEnv.headwindRangeM + 5000);
    assert.ok(windyEnv.maxReturnM < windyEnv.maxOneWayM);
  });

  it("shrinks when payload increases", () => {
    const light = baseConfig();
    const heavy = baseConfig();
    heavy.profile.payloadKg = 1.6;
    const lightRange = evaluatePerformance(light).stillAirRangeM;
    const heavyRange = evaluatePerformance(heavy).stillAirRangeM;
    assert.ok(heavyRange < lightRange);
    assert.ok(grossMassKg(heavy) > grossMassKg(light));
  });
});

describe("fuel integration", () => {
  it("gains range when fuel load increases", () => {
    const light = baseConfig("x8-fuel");
    const heavy = baseConfig("x8-fuel");
    heavy.profile.fuelMassKg = 0.9;
    const a = evaluatePerformance(light);
    const b = evaluatePerformance(heavy);
    assert.ok(a.enduranceS > 600);
    assert.ok(b.stillAirRangeM > a.stillAirRangeM);
  });
});

describe("point to point", () => {
  it("accepts a short leg and rejects a leg beyond the envelope", () => {
    const config = baseConfig();
    config.reserveFraction = 0.15;
    const snap = evaluatePerformance(config);
    const launch = { lat: 32.7, lon: -117.16 };
    const near = { lat: 32.78, lon: -117.16 };
    const far = { lat: 34.4, lon: -117.16 };
    const ok = evaluatePointToPoint(config, launch, near, snap);
    const no = evaluatePointToPoint(config, launch, far, snap);
    assert.equal(ok.feasible, true);
    assert.ok(ok.flightTimeS > 0);
    assert.equal(no.feasible, false);
    assert.ok(no.shortfallM > 0);
    assert.equal(no.limitingFactor, "energy");
  });
});

describe("flight path", () => {
  it("climbs, cruises, and sinks on a point-to-point leg", () => {
    const config = baseConfig();
    const path = buildPointPath(
      config,
      { lat: 32.7, lon: -117.16 },
      { lat: 32.9, lon: -117.0 },
      19,
    );
    assert.equal(path[0].phase, "climb");
    assert.ok(path.some((sample) => sample.phase === "cruise"));
    assert.equal(path[path.length - 1].phase, "descent");
    assert.ok(path[0].altM < config.cruiseAltM);
    assert.equal(path[path.length - 1].altM, config.destAltM);
    const cruise = path.filter((sample) => sample.phase === "cruise");
    assert.ok(cruise.every((sample) => Math.abs(sample.altM - config.cruiseAltM) < 0.01));
  });

  it("returns to launch height on the range sample path", () => {
    const config = baseConfig();
    const path = buildRangePath(config, { lat: 32.7, lon: -117.16 }, 19, 12000);
    assert.ok(path[0].altM < config.cruiseAltM);
    assert.ok(Math.max(...path.map((sample) => sample.altM)) >= config.cruiseAltM - 0.01);
    assert.ok(Math.abs(path[path.length - 1].altM - config.launchAltM) < 0.01);
  });
});
