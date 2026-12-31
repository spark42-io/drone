import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GENERATOR_EFFICIENCY, bestLd, aspectRatio, evaluateCruise } from "./aero.ts";
import { isaPressurePa, sampleAtmosphere, RHO0 } from "./atmosphere.ts";
import { cloneProfile, profileById } from "./profiles.ts";
import {
  buildEnvelope,
  evaluatePerformance,
  evaluateReach,
  evaluatePointToPoint,
  grossMassKg,
} from "./mission.ts";
import { destinationPoint } from "./geo.ts";
import { buildPointPath, buildRangePath, sampleAlong, usedByTime } from "./path.ts";
import { firstGroundAbove } from "./terrain.ts";
import { crabHeadingDeg, groundSpeedMps, trackGroundSpeed, windAtHeight, windComponents } from "./wind.ts";
import type { FlightConfig, LatLon } from "./types.ts";

const LAUNCH: LatLon = { lat: 32.7157, lon: -117.1912 };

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

describe("nose direction", () => {
  const DEG = Math.PI / 180;
  it("points into the wind, so the aircraft stays on its track", () => {
    for (const trackDeg of [0, 75, 160, 250, 330]) {
      for (const fromDeg of [0, 45, 90, 200, 270, 315]) {
        const wind = { speedMps: 6, fromDeg };
        const nose = crabHeadingDeg(19, wind, trackDeg);
        assert.ok(nose !== null);
        // Air velocity plus wind velocity has to lie along the track, at the ground speed used for range.
        const east = 19 * Math.sin(nose * DEG) - 6 * Math.sin(fromDeg * DEG);
        const north = 19 * Math.cos(nose * DEG) - 6 * Math.cos(fromDeg * DEG);
        const vg = trackGroundSpeed(19, wind, trackDeg).groundSpeedMps ?? 0;
        assert.ok(Math.abs(east - vg * Math.sin(trackDeg * DEG)) < 1e-9, `${trackDeg} from ${fromDeg}`);
        assert.ok(Math.abs(north - vg * Math.cos(trackDeg * DEG)) < 1e-9, `${trackDeg} from ${fromDeg}`);
      }
    }
  });

  it("turns left for wind from the left, and right for wind from the right", () => {
    assert.ok((crabHeadingDeg(19, { speedMps: 6, fromDeg: 270 }, 0) ?? 0) > 300);
    assert.ok((crabHeadingDeg(19, { speedMps: 6, fromDeg: 90 }, 0) ?? 360) < 60);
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
      evaluatePerformance(config),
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
    const path = buildRangePath(config, { lat: 32.7, lon: -117.16 }, evaluatePerformance(config));
    assert.ok(path[0].altM < config.cruiseAltM);
    assert.ok(Math.max(...path.map((sample) => sample.altM)) >= config.cruiseAltM - 0.01);
    assert.ok(Math.abs(path[path.length - 1].altM - config.launchAltM) < 0.01);
  });
});

describe("the two modes agree", () => {
  for (const id of ["x8-electric", "x8-fuel", "compact-electric"]) {
    for (const cruiseAltM of [120, 2000]) {
      it(`puts the edge of the range shape and the furthest yes in the same place (${id}, ${cruiseAltM} m)`, () => {
        const config = baseConfig(id);
        config.cruiseAltM = cruiseAltM;
        config.wind = { speedMps: 5, fromDeg: 280 };
        if (id === "x8-fuel") config.profile.fuelMassKg = 1.5;
        const snap = evaluatePerformance(config);
        for (const sample of buildEnvelope(config, snap, 8).samples) {
          const at = (metres: number) =>
            evaluatePointToPoint(
              config,
              LAUNCH,
              destinationPoint(LAUNCH, sample.headingDeg, metres),
              snap,
            );
          assert.equal(at(sample.oneWayRangeM - 5).feasible, true);
          const past = at(sample.oneWayRangeM + 500);
          assert.equal(past.feasible, false);
          assert.ok(Math.abs(past.shortfallM - 500) < 5, `short by ${past.shortfallM}`);
        }
      });
    }
  }
});

describe("checking one spot", () => {
  for (const id of ["x8-electric", "x8-fuel", "compact-electric"]) {
    it(`changes its answer exactly at the edges of the range shapes (${id})`, () => {
      const config = baseConfig(id);
      config.wind = { speedMps: 6, fromDeg: 280 };
      const snap = evaluatePerformance(config);
      const flat = () => config.launchAltM;
      for (const sample of buildEnvelope(config, snap, 8).samples) {
        const at = (metres: number) =>
          evaluateReach(config, LAUNCH, destinationPoint(LAUNCH, sample.headingDeg, metres), snap, flat).verdict;
        assert.equal(at(sample.returnRangeM - 20), "return");
        assert.equal(at(sample.returnRangeM + 20), "one-way");
        assert.equal(at(sample.oneWayRangeM - 20), "one-way");
        assert.equal(at(sample.oneWayRangeM + 20), "too-far");
      }
    });
  }

  it("says when hills or a grounded aircraft are the problem", () => {
    const config = baseConfig();
    config.launchAltM = 0;
    const spot = destinationPoint(LAUNCH, 90, 30000);
    const ridge = (point: LatLon) => (Math.abs(point.lon - (LAUNCH.lon + 0.192)) < 0.01 ? 440 : 0);
    const reach = evaluateReach(config, LAUNCH, spot, evaluatePerformance(config), ridge);
    assert.equal(reach.verdict, "hill");
    assert.ok(reach.hitAtM && Math.abs(reach.hitAtM - 17000) < 700);
    config.cruiseSpeedMps = 8;
    assert.equal(evaluateReach(config, LAUNCH, spot, evaluatePerformance(config)).verdict, "grounded");
  });
});

describe("fuel burn", () => {
  it("matches a fine step-by-step integration of the falling weight", () => {
    const config = baseConfig("x8-fuel");
    config.profile.fuelMassKg = 1.5;
    const { plan, atmosphere } = evaluatePerformance(config);
    const budget = 0.9;
    const steps = 20000;
    let mass = grossMassKg(config) - plan.climbPerS * ((120 - 40) / plan.climbRateMps);
    let time = 0;
    for (let i = 0; i < steps; i += 1) {
      const point = evaluateCruise(config.profile, mass - budget / steps / 2, atmosphere.densityKgM3, 19, 1e9);
      time += budget / steps / point.fuelFlowKgS;
      mass -= budget / steps;
    }
    assert.ok(Math.abs(plan.cruiseTimeS(budget) / time - 1) < 1e-6);
    assert.ok(Math.abs(plan.cruiseUse(time) - budget) < 1e-6);
  });

  it("charges the engine for the avionics", () => {
    const config = baseConfig("x8-fuel");
    const loaded = evaluatePerformance(config).cruise.shaftPowerW;
    config.profile.hotelPowerW = 0;
    const bare = evaluatePerformance(config).cruise.shaftPowerW;
    assert.ok(Math.abs(loaded - bare - 8 / GENERATOR_EFFICIENCY) < 1e-9);
  });
});

describe("out-and-back path", () => {
  for (const speedMps of [0, 4, 8, 12, 16]) {
    it(`turns round where it can still get home in ${speedMps} m/s wind`, () => {
      const config = baseConfig();
      config.wind = { speedMps, fromDeg: 280 };
      const snap = evaluatePerformance(config);
      const path = buildRangePath(config, LAUNCH, snap);
      const outDeg = speedMps > 0 ? 280 : 90;
      const out = trackGroundSpeed(19, config.wind, outDeg).groundSpeedMps ?? 0;
      const back = trackGroundSpeed(19, config.wind, outDeg + 180).groundSpeedMps ?? 0;
      const radius = path[path.length - 1].distanceM / 2;
      assert.ok(Math.abs(radius / out + radius / back - snap.enduranceS) < 1);
      assert.ok(Math.abs(radius - buildEnvelope(config, snap, 72).minReturnM) < 1);
    });
  }

  it("draws nothing when the wind is faster than the aircraft", () => {
    const config = baseConfig();
    config.wind = { speedMps: 20, fromDeg: 280 };
    const snap = evaluatePerformance(config);
    assert.equal(buildRangePath(config, LAUNCH, snap).length, 0);
    assert.equal(buildEnvelope(config, snap, 72).minReturnM, 0);
  });
});

describe("limits that stop a flight", () => {
  it("refuses to cruise below stall speed", () => {
    const config = baseConfig();
    config.cruiseSpeedMps = 8;
    const snap = evaluatePerformance(config);
    assert.equal(snap.blocked, true);
    assert.equal(snap.blockFactor, "stall");
    assert.equal(snap.stillAirRangeM, 0);
    const near = destinationPoint(LAUNCH, 90, 2000);
    assert.equal(evaluatePointToPoint(config, LAUNCH, near, snap).limitingFactor, "stall");
  });

  it("slows the climb to the spare power, then refuses it", () => {
    const config = baseConfig();
    const usual = evaluatePerformance(config);
    config.profile.maxElectricPowerW = 260;
    const slow = evaluatePerformance(config);
    assert.equal(usual.plan.climbRateMps, config.profile.climbRateMps);
    assert.ok(slow.plan.climbRateMps < usual.plan.climbRateMps);
    assert.ok(slow.warnings.some((warning) => warning.code === "climb"));
    const climbShaftW =
      slow.cruise.shaftPowerW +
      (slow.massKg * 9.80665 * slow.plan.climbRateMps) / config.profile.propEfficiency;
    assert.ok(climbShaftW <= 260 * config.profile.motorEscEfficiency + 1e-6);
    config.profile.maxElectricPowerW = 190;
    assert.equal(evaluatePerformance(config).blockFactor, "power");
  });

  it("refuses a destination above cruise height", () => {
    const config = baseConfig();
    config.destAltM = 900;
    const result = evaluatePointToPoint(
      config,
      LAUNCH,
      destinationPoint(LAUNCH, 60, 30000),
      evaluatePerformance(config),
    );
    assert.equal(result.feasible, false);
    assert.equal(result.limitingFactor, "terrain");
  });
});

describe("automatic speed", () => {
  function outAndHome(config: FlightConfig): number {
    return buildEnvelope(config, evaluatePerformance(config), 4).minReturnM;
  }

  for (const speedMps of [0, 8, 12]) {
    it(`beats every fixed speed for coming home in ${speedMps} m/s wind`, () => {
      const config = baseConfig();
      config.wind = { speedMps, fromDeg: 280 };
      config.autoSpeed = true;
      const auto = outAndHome(config);
      for (let v = 11; v <= 28; v += 1) {
        const fixed = outAndHome({ ...config, autoSpeed: false, cruiseSpeedMps: v });
        assert.ok(auto >= fixed * 0.999, `${v} m/s reaches ${fixed}, automatic ${auto}`);
      }
    });
  }

  it("speeds up into the wind and slows down with it on a known track", () => {
    const config = baseConfig();
    config.wind = { speedMps: 8, fromDeg: 280 };
    config.autoSpeed = true;
    const pick = (trackDeg: number) =>
      evaluatePerformance({ ...config, speedGoal: { kind: "track", trackDeg } }).cruise.speedMps;
    assert.ok(pick(280) > pick(100) + 2);
  });
});

describe("terrain", () => {
  const dest = destinationPoint(LAUNCH, 90, 30000);
  /** A 440 m ridge about 18 km east of launch, otherwise sea level. */
  const ridge = (point: LatLon) => (Math.abs(point.lon - (LAUNCH.lon + 0.192)) < 0.01 ? 440 : 0);
  const config = (() => {
    const value = baseConfig();
    value.launchAltM = 0;
    value.destAltM = 0;
    return value;
  })();
  const snap = evaluatePerformance(config);

  it("stops at a ridge the energy budget alone would accept", () => {
    assert.equal(evaluatePointToPoint(config, LAUNCH, dest, snap).feasible, true);
    const result = evaluatePointToPoint(config, LAUNCH, dest, snap, ridge);
    assert.equal(result.feasible, false);
    assert.equal(result.limitingFactor, "terrain");
    assert.ok(result.terrain?.hitAtM && Math.abs(result.terrain.hitAtM - 17000) < 700);
  });

  it("suggests a cruise height that really clears it", () => {
    const { limitingDetail } = evaluatePointToPoint(config, LAUNCH, dest, snap, ridge);
    const suggested = Number(/Cruising (\d+) m above launch/.exec(limitingDetail)?.[1]);
    assert.equal(suggested, 470);
    assert.equal(evaluatePointToPoint(config, LAUNCH, dest, snap, ridge).clearingHeightM, 470);
    const higher = { ...config, cruiseAltM: suggested };
    const result = evaluatePointToPoint(higher, LAUNCH, dest, evaluatePerformance(higher), ridge);
    assert.equal(result.feasible, true);
    assert.ok((result.terrain?.minClearanceM ?? 0) >= 30);
  });

  it("does not call a route clear while ground heights are missing", () => {
    const result = evaluatePointToPoint(config, LAUNCH, dest, snap, () => null);
    assert.equal(result.terrain?.complete, false);
  });

  it("finds the first high ground on a heading", () => {
    const hit = firstGroundAbove(LAUNCH, 90, 60000, 120, ridge);
    assert.ok(hit && Math.abs(hit - 17000) < 700);
    assert.equal(firstGroundAbove(LAUNCH, 270, 60000, 120, ridge), null);
    assert.equal(firstGroundAbove(LAUNCH, 90, 60000, 120, () => null), undefined);
  });
});

describe("path shape", () => {
  for (const id of ["x8-electric", "x8-fuel"]) {
    it(`spends along the path exactly what the answer says (${id})`, () => {
      const config = baseConfig(id);
      const snap = evaluatePerformance(config);
      const dest = destinationPoint(LAUNCH, 60, 30000);
      const result = evaluatePointToPoint(config, LAUNCH, dest, snap);
      const path = buildPointPath(config, LAUNCH, dest, snap);
      const used = usedByTime(path, snap.plan, path[path.length - 1].timeS);
      assert.ok(Math.abs(used - (result.energyUsedWh || result.fuelUsedKg)) < 1e-6 * used);
      assert.ok(Math.abs(path[path.length - 1].timeS - result.flightTimeS) < 1e-6);
      const home = buildRangePath(config, LAUNCH, snap);
      const all = usedByTime(home, snap.plan, home[home.length - 1].timeS);
      assert.ok(Math.abs(all / snap.plan.available - 1) < 1e-6);
    });
  }

  it("turns down early on a hop too short to reach cruise height", () => {
    const config = baseConfig();
    config.cruiseAltM = 2000;
    const snap = evaluatePerformance(config);
    const dest = destinationPoint(LAUNCH, 90, 10000);
    const result = evaluatePointToPoint(config, LAUNCH, dest, snap);
    assert.ok(Math.abs(result.flightTimeS - 10000 / 19) < 1);
    const top = Math.max(...buildPointPath(config, LAUNCH, dest, snap).map((sample) => sample.altM));
    assert.ok(top < 700 && top > 600, `peaked at ${top}`);
  });

  it("stays put when the path crosses the date line", () => {
    const config = baseConfig();
    const start = { lat: 0, lon: 179.95 };
    const path = buildPointPath(config, start, { lat: 0, lon: -179.95 }, evaluatePerformance(config));
    for (let d = 0; d < path[path.length - 1].distanceM; d += 200) {
      assert.ok(Math.abs(sampleAlong(path, d).lon) > 179.9);
    }
  });
});

describe("wind at height", () => {
  it("scales a 10 m reading up when nothing higher is known", () => {
    const wind = windAtHeight([{ heightM: 10, speedMps: 8, fromDeg: 280 }], 120);
    assert.ok(Math.abs(wind.speedMps - 11.4) < 0.05);
    assert.equal(wind.basis, "power-law");
  });

  it("interpolates between forecast levels, including across north", () => {
    const wind = windAtHeight(
      [
        { heightM: 80, speedMps: 6, fromDeg: 350 },
        { heightM: 120, speedMps: 6, fromDeg: 10 },
      ],
      100,
    );
    assert.ok(wind.fromDeg < 0.01 || wind.fromDeg > 359.99);
    assert.ok(wind.speedMps > 5.8 && wind.speedMps < 6);
    assert.equal(wind.basis, "levels");
  });
});
