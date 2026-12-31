import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildEnvelope,
  cloneProfile,
  destinationPoint,
  evaluatePerformance,
  evaluatePointToPoint,
  factorsFor,
  profileById,
  rangeOf,
  sweep,
  type FactorId,
  type FlightConfig,
} from "./index.ts";

const FROM = { lat: 32.7157, lon: -117.1912 };

function setup(id = "x8-electric"): FlightConfig {
  const profile = cloneProfile(profileById(id));
  return {
    profile, launchAltM: 5, cruiseAltM: 125, destAltM: 60, temperatureC: null, pressureHpa: null,
    wind: { speedMps: 4, fromDeg: 280 }, reserveFraction: 0.2, tempDerate: true, autoSpeed: false,
    cruiseSpeedMps: profile.cruiseSpeedMps,
  };
}
const factor = (config: FlightConfig, id: FactorId) => factorsFor(config).find((item) => item.id === id)!;

describe("comparing setups", () => {
  for (const id of ["x8-electric", "x8-fuel", "compact-electric"]) {
    it(`agrees with the map when nothing is changed (${id})`, () => {
      const config = setup(id);
      const { minReturnM, minOneWayM } = buildEnvelope(config, evaluatePerformance(config), 72);
      for (const item of factorsFor(config)) {
        const same = rangeOf(item.apply(item.value), null);
        assert.ok(Math.abs(same.homeM - minReturnM) < 1, item.id);
        assert.ok(Math.abs(same.oneWayM - minOneWayM) < 1, item.id);
      }
    });

    it(`agrees with the route check at the edge of its range (${id})`, () => {
      const config = setup(id);
      for (const headingDeg of [0, 100, 280]) {
        const near = { from: FROM, to: destinationPoint(FROM, headingDeg, 1000) };
        const { oneWayM } = rangeOf(config, near);
        const can = (metres: number) =>
          evaluatePointToPoint(config, FROM, destinationPoint(FROM, headingDeg, metres), evaluatePerformance(config)).feasible;
        assert.equal(can(oneWayM - 30), true);
        assert.equal(can(oneWayM + 30), false);
      }
    });
  }

  it("still gives the energy range when the finish is above cruise height", () => {
    const config = setup();
    const route = { from: FROM, to: destinationPoint(FROM, 40, 20000) };
    const low = rangeOf(config, route);
    config.destAltM = 400;
    const high = rangeOf(config, route);
    assert.ok(high.oneWayM > high.homeM);
    assert.ok(Math.abs(high.oneWayM / low.oneWayM - 1) < 0.02);
  });

  it("shortens range with payload, wind and reserve, and lengthens it with battery", () => {
    const config = setup();
    const ends = (id: FactorId) => {
      const flying = sweep(factor(config, id), null).filter((point) => !point.reason);
      return [flying[0].homeM, flying[flying.length - 1].homeM];
    };
    for (const id of ["payload", "wind", "reserve"] as const) {
      const [low, high] = ends(id);
      assert.ok(high < low, id);
    }
    const [small, large] = ends("energy");
    assert.ok(large > small);
  });

  it("says why a setup cannot fly instead of giving it a range", () => {
    const slow = sweep(factor(setup(), "speed"), null)[0];
    assert.match(slow.reason ?? "", /stall/);
    assert.equal(slow.homeM, 0);
  });

  it("leaves the setup it started from alone", () => {
    const config = setup();
    const before = JSON.stringify(config);
    for (const item of factorsFor(config)) sweep(item, null, 5);
    assert.equal(JSON.stringify(config), before);
  });
});
