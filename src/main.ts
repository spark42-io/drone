import "./style.css";
import { createGlobe, type GlobeScene } from "./scene.ts";
import { createTerrain, zoomForSpan } from "./terrain.ts";
import { loadWind } from "./weather.ts";
import {
  PROFILES,
  buildEnvelope,
  buildPointPath,
  buildRangePath,
  cloneProfile,
  evaluatePerformance,
  bearingDeg,
  checkTerrain,
  evaluatePointToPoint,
  firstGroundAbove,
  haversineM,
  isaPressurePa,
  isaTemperatureK,
  profileById,
  sampleAlong,
  type FlightConfig,
  type TerrainCheck,
  type LatLon,
  type PathSample,
} from "./physics/index.ts";

type Mode = "range" | "point";

const launch0: LatLon = { lat: 32.7157, lon: -117.1912 };
const dest0: LatLon = { lat: 32.88, lon: -116.92 };

const state = {
  mode: "range" as Mode,
  satellite: false,
  launch: { ...launch0 },
  dest: { ...dest0 } as LatLon | null,
  profileId: "x8-electric",
  profile: cloneProfile(profileById("x8-electric")),
  launchAltM: 5,
  destAltM: 130,
  /** Ground height fills these in until the user types a value. */
  launchAltAuto: true,
  destAltAuto: true,
  cruiseAboveLaunchM: 120,
  temperatureC: null as number | null,
  pressureHpa: null as number | null,
  useIsa: true,
  windSpeed: 4,
  windFrom: 280,
  reservePct: 20,
  tempDerate: true,
  autoSpeed: false,
  cruiseSpeedMps: 19,
  flying: false,
  flyDistanceM: 0,
};

const mapEl = required("#map");
const answerEl = required("#answer");
const legendEl = required("#legend");
const hintEl = required("#map-hint");
const chartEl = required<SVGSVGElement>("#profile-chart");
const warningsEl = required("#warnings");

function required<T extends Element = HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Missing ${selector}`);
  return node;
}

function configFromState(): FlightConfig {
  return {
    profile: state.profile,
    launchAltM: state.launchAltM,
    cruiseAltM: cruiseAltM(),
    destAltM: state.destAltM,
    temperatureC: state.useIsa ? null : state.temperatureC,
    pressureHpa: state.useIsa ? null : state.pressureHpa,
    wind: { speedMps: state.windSpeed, fromDeg: state.windFrom },
    reserveFraction: state.reservePct / 100,
    tempDerate: state.tempDerate,
    autoSpeed: state.autoSpeed,
    speedGoal:
      state.mode === "point" && state.dest
        ? { kind: "track", trackDeg: bearingDeg(state.launch, state.dest) }
        : { kind: "return" },
    cruiseSpeedMps: state.cruiseSpeedMps,
  };
}

/** Cruise height above sea level. The user sets it above the launch point. */
function cruiseAltM(): number {
  return state.launchAltM + state.cruiseAboveLaunchM;
}

const terrain = createTerrain(() => draw());

function useGroundHeights(): void {
  const probe = terrain.probe(12);
  const launchM = probe(state.launch);
  if (state.launchAltAuto && launchM !== null) state.launchAltM = Math.round(launchM);
  if (state.mode !== "point" || !state.dest) return;
  const destM = probe(state.dest);
  if (state.destAltAuto && destM !== null) state.destAltM = Math.round(destM);
}

function fmtKm(metres: number): string {
  if (!Number.isFinite(metres)) return "—";
  if (metres < 1000) return `${metres.toFixed(0)} m`;
  return `${(metres / 1000).toFixed(1)} km`;
}

function fmtTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0 min";
  const total = Math.round(seconds / 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}

function windName(deg: number): string {
  const names = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
  return names[Math.round(deg / 45) % 8];
}

function currentPath(snapshot: ReturnType<typeof evaluatePerformance>): PathSample[] {
  const config = configFromState();
  if (state.mode === "point" && state.dest) {
    return buildPointPath(config, state.launch, state.dest, snapshot);
  }
  return buildRangePath(config, state.launch, snapshot);
}

let globe: GlobeScene | null = null;
let flyTimer = 0;

function draw(): void {
  useGroundHeights();
  const config = configFromState();
  const snapshot = evaluatePerformance(config);
  const envelope = buildEnvelope(config, snapshot, 72);
  const legM = state.dest ? haversineM(state.launch, state.dest) : 0;
  const point =
    state.mode === "point" && state.dest
      ? evaluatePointToPoint(
          config,
          state.launch,
          state.dest,
          snapshot,
          terrain.probe(zoomForSpan(legM, state.launch.lat, 8)),
        )
      : null;
  const path = currentPath(snapshot);
  // One coarse set of tiles covers the whole range shape.
  const wideProbe = terrain.probe(zoomForSpan(envelope.maxOneWayM * 2, state.launch.lat, 3));
  const check = point?.terrain ?? checkTerrain(path, wideProbe);
  const highGround = envelope.samples.map((sample) =>
    state.mode === "range" && sample.reachable
      ? firstGroundAbove(state.launch, sample.headingDeg, sample.oneWayRangeM, config.cruiseAltM, wideProbe)
      : null,
  );
  const pathLength = path[path.length - 1]?.distanceM ?? 0;
  if (state.flyDistanceM > pathLength) state.flyDistanceM = 0;
  const drone = path.length === 0 ? null : state.flying ? sampleAlong(path, state.flyDistanceM) : path[0];

  globe?.setModel({
    mode: state.mode,
    launch: state.launch,
    dest: state.mode === "point" ? state.dest : null,
    envelope: envelope.samples,
    stillAirRangeM: envelope.stillAirRangeM,
    path,
    pathOk: point ? point.feasible : !snapshot.blocked && check.hitAtM === null,
    launchAltM: state.launchAltM,
    cruiseAboveLaunchM: state.cruiseAboveLaunchM,
    windFromDeg: state.windFrom,
    windSpeedMps: state.windSpeed,
    satellite: state.satellite,
    drone,
  });

  renderAnswer(snapshot, envelope, point);
  renderChart(path, check.ground);
  renderLegend();
  paintWarnings(snapshot, point, [terrainNote(check, highGround, path.length > 0)]);
  hintEl.textContent =
    state.mode === "range"
      ? "Click the globe to move the launch. The raised ring is cruise height."
      : "Click the globe to place the destination. The line climbs, cruises, then sinks.";
}

function terrainNote(
  check: TerrainCheck,
  highGround: Array<number | null | undefined>,
  hasPath: boolean,
): string {
  if (state.mode === "range") {
    const hits = highGround.filter((hit) => typeof hit === "number");
    if (hits.length > 0) {
      return `The ground is higher than cruise height in ${Math.round((hits.length / highGround.length) * 100)}% of directions, the nearest ${fmtKm(Math.min(...hits))} out. The range shape shows energy only.`;
    }
  }
  const missing = (hasPath && !check.complete) || highGround.includes(undefined);
  if (!missing) return "";
  return terrain.failing()
    ? "Ground heights could not be loaded, so this answer does not check for hills."
    : "Loading ground heights…";
}

function renderAnswer(
  snapshot: ReturnType<typeof evaluatePerformance>,
  envelope: ReturnType<typeof buildEnvelope>,
  point: ReturnType<typeof evaluatePointToPoint> | null,
): void {
  const electric = state.profile.propulsion === "electric";
  if (state.mode === "point" && point) {
    const left = electric
      ? `${Math.max(0, point.energyRemainingWh).toFixed(0)} Wh left`
      : `${Math.max(0, point.fuelRemainingKg).toFixed(2)} kg left`;
    answerEl.innerHTML = cards([
      point.feasible
        ? ["Yes, it can get there", fmtTime(point.flightTimeS), "flight time"]
        : point.terrain?.hitAtM && point.limitingFactor === "terrain"
          ? ["No, there is ground in the way", fmtKm(point.terrain.hitAtM), "from launch"]
          : ["No, it cannot get there", fmtKm(point.shortfallM), "short"],
      ["Distance", fmtKm(point.distanceM), `${point.bearingDeg.toFixed(0)}° track`],
      ["On arrival", point.feasible ? left : "Reserve not kept", point.feasible ? "including the reserve still held" : point.limitingFactor],
    ]);
    return;
  }
  answerEl.innerHTML = cards([
    ["It can fly about", fmtKm(snapshot.stillAirRangeM), "one way in still air, reserve held"],
      ["Into the wind", fmtKm(envelope.headwindRangeM), state.windSpeed < 0.2 ? "still air" : `wind from the ${windName(state.windFrom)}`],
    ["Time in the air", fmtTime(snapshot.enduranceS), `${snapshot.cruise.speedMps.toFixed(0)} m/s cruise`],
  ]);
}

function cards(items: Array<[string, string, string]>): string {
  return items
    .map(([label, value, note]) => `<article class="metric"><span>${label}</span><strong>${value}</strong><em>${note}</em></article>`)
    .join("");
}

function renderChart(path: PathSample[], ground: TerrainCheck["ground"]): void {
  if (path.length < 2) {
    chartEl.innerHTML = "";
    return;
  }
  const maxD = Math.max(path[path.length - 1].distanceM, 1);
  const heights = [...path.map((sample) => sample.altM), ...ground.map((item) => item.groundM)];
  const top = Math.max(...heights, 1);
  const base = Math.min(...heights);
  const at = (distanceM: number, altM: number) =>
    `${(8 + (distanceM / maxD) * 304).toFixed(1)},${(78 - ((altM - base) / Math.max(top - base, 1)) * 58).toFixed(1)}`;
  const points = path.map((sample) => at(sample.distanceM, sample.altM)).join(" ");
  const land = ground.map((item) => at(item.distanceM, item.groundM)).join(" ");
  const drone = state.flying ? sampleAlong(path, state.flyDistanceM) : null;
  const [cx, cy] = drone ? at(drone.distanceM, drone.altM).split(",") : [];
  chartEl.innerHTML = `
    ${ground.length > 1 ? `<polygon points="${at(ground[0].distanceM, base)} ${land} ${at(ground[ground.length - 1].distanceM, base)}" fill="#6f8a63" />` : ""}
    <polyline points="${points}" fill="none" stroke="#3ec6b0" stroke-width="2.5" />
    ${drone ? `<circle cx="${cx}" cy="${cy}" r="4" fill="#f0b429" />` : ""}
    <text x="8" y="90" fill="currentColor" font-size="10">${path[0].altM.toFixed(0)} m</text>
    <text x="312" y="90" text-anchor="end" fill="currentColor" font-size="10">${path[path.length - 1].altM.toFixed(0)} m</text>
    <text x="8" y="12" fill="currentColor" font-size="10">Cruise ${cruiseAltM().toFixed(0)} m above sea level</text>
  `;
}

function renderLegend(): void {
  legendEl.innerHTML =
    state.mode === "point"
      ? `<div><i class="swatch" style="background:#7dce82"></i>Path, if it can arrive</div>
         <div><i class="swatch" style="background:#ef6b5a"></i>Path, if it falls short</div>
         <div><i class="swatch" style="background:#8ec8ff"></i>Wind direction</div>`
      : `<div><i class="swatch" style="background:#3ec6b0"></i>One-way reach</div>
         <div><i class="swatch" style="background:#d7e2e6"></i>Still-air circle</div>
         <div><i class="swatch" style="background:#7dce82"></i>Out-and-back flight</div>
         <div><i class="swatch" style="background:#ef6b5a"></i>Out-and-back, ground in the way</div>`;
}

function paintWarnings(
  snapshot: ReturnType<typeof evaluatePerformance>,
  point: ReturnType<typeof evaluatePointToPoint> | null,
  notes: string[],
): void {
  const lines = [
    ...snapshot.warnings.map((warning) => warning.message),
    ...(point && !point.feasible ? [point.limitingDetail] : []),
    ...notes,
  ].filter(Boolean);
  warningsEl.innerHTML = [...new Set(lines)].map((line) => `<p class="warn">${line}</p>`).join("");
}

function field(id: string, label: string, unit: string, value: number, min: number, max: number, step: number): string {
  return `<label class="field"><span>${label}<em>${unit}</em></span><span class="pair"><input type="range" data-sync="${id}" min="${min}" max="${max}" step="${step}" value="${value}" /><input id="${id}" type="number" min="${min}" max="${max}" step="any" value="${value}" /></span></label>`;
}

function renderSimple(): void {
  const choices = required("#drone-choices");
  choices.innerHTML = PROFILES.map((profile) => {
    const blurb = profile.propulsion === "fuel" ? "Same wing, gasoline engine" : profile.id === "x8-electric" ? "Long-range foam wing" : "Smaller, shorter range";
    return `<button type="button" class="choice ${profile.id === state.profileId ? "active" : ""}" data-profile="${profile.id}"><strong>${profile.name}</strong><span>${blurb}</span></button>`;
  }).join("");
  choices.querySelectorAll<HTMLButtonElement>("[data-profile]").forEach((button) => {
    button.addEventListener("click", () => {
      const id = button.dataset.profile;
      if (!id) return;
      state.profileId = id;
      state.profile = cloneProfile(profileById(id));
      state.cruiseSpeedMps = state.profile.cruiseSpeedMps;
      syncSimpleInputs();
      renderSimple();
      renderAdvanced();
      draw();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-wind-speed]").forEach((button) => {
    button.classList.toggle("active", Number(button.dataset.windSpeed) === state.windSpeed);
  });
}

function syncSimpleInputs(): void {
  const payload = required<HTMLInputElement>("#payload");
  payload.value = String(state.profile.payloadKg);
  required("#payload-readout").textContent = `${state.profile.payloadKg.toFixed(2)} kg`;
  required<HTMLInputElement>("#wind-from").value = String(state.windFrom);
  required("#wind-from-readout").textContent = windName(state.windFrom);
}

/** Air at cruise height: the standard values unless the user has set their own. */
function cruiseAir(): { temperatureC: number; pressureHpa: number } {
  if (!state.useIsa && state.temperatureC !== null && state.pressureHpa !== null) {
    return { temperatureC: state.temperatureC, pressureHpa: state.pressureHpa };
  }
  return {
    temperatureC: Number((isaTemperatureK(cruiseAltM()) - 273.15).toFixed(1)),
    pressureHpa: Math.round(isaPressurePa(cruiseAltM()) / 100),
  };
}

function setCustomAir(change: Partial<ReturnType<typeof cruiseAir>>): void {
  Object.assign(state, cruiseAir(), change, { useIsa: false });
  const box = document.querySelector<HTMLInputElement>("#isa");
  if (box) box.checked = false;
}

function renderAdvanced(): void {
  const air = cruiseAir();
  const p = state.profile;
  const electric = p.propulsion === "electric";
  required("#aircraft-fields").innerHTML = `
    <p class="note">${p.summary}</p>
    ${field("empty", "Empty weight", "kg", p.emptyMassKg, 0.4, 12, 0.05)}
    ${electric ? field("battery", "Battery", "Wh", p.batteryWh, 20, 1200, 5) : field("fuel", "Fuel", "kg", p.fuelMassKg, 0.05, 3, 0.01)}
    ${field("cd0", "Drag CD0", "", p.cd0, 0.012, 0.08, 0.001)}
    ${field("oswald", "Oswald efficiency", "", p.oswald, 0.45, 0.95, 0.01)}
    ${field("span", "Wingspan", "m", p.wingspanM, 0.8, 4, 0.01)}
    ${field("area", "Wing area", "m²", p.wingAreaM2, 0.15, 1.6, 0.01)}
    ${electric ? `<label class="check"><input id="derate" type="checkbox" ${state.tempDerate ? "checked" : ""}/> Reduce battery energy in the cold</label>` : `${field("bsfc", "Fuel burn", "g/kWh", p.bsfcGPerKwh, 300, 900, 5)}${field("epower", "Engine power", "W", p.enginePowerW, 150, 2500, 10)}`}
    <ul class="sources">${p.sources.map((source) => `<li>${source}</li>`).join("")}</ul>
  `;
  required("#flight-fields").innerHTML = `
    ${field("speed", "Cruise speed", "m/s", state.cruiseSpeedMps, 8, p.maxSpeedMps, 0.1)}
    <label class="check"><input id="auto-speed" type="checkbox" ${state.autoSpeed ? "checked" : ""}/> Pick the best speed for this wind</label>
    ${field("reserve", "Keep in reserve", "%", state.reservePct, 0, 50, 1)}
    ${field("cruise-alt", "Cruise height above launch", "m", state.cruiseAboveLaunchM, 20, 4000, 10)}
  `;
  required("#weather-fields").innerHTML = `
    ${field("wind", "Wind speed at cruise height", "m/s", state.windSpeed, 0, 22, 0.1)}
    ${field("launch-alt", "Launch height above sea level", "m", state.launchAltM, 0, 6000, 1)}
    ${field("dest-alt", "Destination height above sea level", "m", state.destAltM, 0, 6000, 1)}
    <label class="check"><input id="isa" type="checkbox" ${state.useIsa ? "checked" : ""}/> Use standard air</label>
    ${field("temp", "Temperature at cruise height", "°C", air.temperatureC, -50, 45, 0.1)}
    ${field("pressure", "Pressure at cruise height", "hPa", air.pressureHpa, 300, 1050, 1)}
  `;
  bindAdvanced();
}

function applyField(id: string, value: number): void {
  const profile = state.profile;
  if (id === "empty") profile.emptyMassKg = value;
  if (id === "payload") profile.payloadKg = value;
  if (id === "battery") profile.batteryWh = value;
  if (id === "fuel") profile.fuelMassKg = value;
  if (id === "speed") {
    state.cruiseSpeedMps = value;
    profile.cruiseSpeedMps = value;
  }
  if (id === "reserve") state.reservePct = value;
  if (id === "cd0") profile.cd0 = value;
  if (id === "oswald") profile.oswald = value;
  if (id === "span") profile.wingspanM = value;
  if (id === "area") profile.wingAreaM2 = value;
  if (id === "bsfc") profile.bsfcGPerKwh = value;
  if (id === "epower") profile.enginePowerW = value;
  if (id === "wind") state.windSpeed = value;
  if (id === "wind-from") state.windFrom = value;
  if (id === "launch-alt") {
    state.launchAltM = value;
    state.launchAltAuto = false;
  }
  if (id === "cruise-alt") state.cruiseAboveLaunchM = value;
  if (id === "dest-alt") {
    state.destAltM = value;
    state.destAltAuto = false;
  }
  if (id === "temp") setCustomAir({ temperatureC: value });
  if (id === "pressure") setCustomAir({ pressureHpa: value });
}

function bindAdvanced(): void {
  document.querySelectorAll<HTMLInputElement>("dialog input[data-sync]").forEach((slider) => {
    slider.addEventListener("input", () => {
      const id = slider.dataset.sync;
      if (!id) return;
      const number = document.querySelector<HTMLInputElement>(`#${id}`);
      if (number) number.value = slider.value;
      applyField(id, Number(slider.value));
      syncSimpleInputs();
      draw();
    });
  });
  document.querySelectorAll<HTMLInputElement>("dialog input[type=number]").forEach((input) => {
    input.addEventListener("input", () => {
      // Half-typed and out-of-range numbers wait until they make sense.
      if (input.value === "" || !input.checkValidity()) return;
      applyField(input.id, Number(input.value));
      const slider = document.querySelector<HTMLInputElement>(`input[data-sync="${input.id}"]`);
      if (slider) slider.value = input.value;
      syncSimpleInputs();
      draw();
    });
  });
  document.querySelector("#auto-speed")?.addEventListener("change", (event) => {
    state.autoSpeed = (event.target as HTMLInputElement).checked;
    draw();
  });
  document.querySelector("#derate")?.addEventListener("change", (event) => {
    state.tempDerate = (event.target as HTMLInputElement).checked;
    draw();
  });
  document.querySelector("#isa")?.addEventListener("change", (event) => {
    if ((event.target as HTMLInputElement).checked) state.useIsa = true;
    else setCustomAir({});
    renderAdvanced();
    draw();
  });
}

function startFlight(): void {
  state.flying = !state.flying;
  const button = document.querySelector("#fly-toggle");
  if (button) button.textContent = state.flying ? "Stop flight" : "Fly the path";
  if (!state.flying) {
    window.clearInterval(flyTimer);
    draw();
    return;
  }
  state.flyDistanceM = 0;
  window.clearInterval(flyTimer);
  flyTimer = window.setInterval(() => {
    const snapshot = evaluatePerformance(configFromState());
    const path = currentPath(snapshot);
    const length = path[path.length - 1]?.distanceM ?? 0;
    state.flyDistanceM += Math.max(length / 80, 80);
    if (state.flyDistanceM >= length) state.flyDistanceM = 0;
    draw();
  }, 120);
}

required<HTMLInputElement>("#payload").addEventListener("input", (event) => {
  const value = Number((event.target as HTMLInputElement).value);
  state.profile.payloadKg = value;
  required("#payload-readout").textContent = `${value.toFixed(2)} kg`;
  draw();
});

required<HTMLInputElement>("#wind-from").addEventListener("input", (event) => {
  state.windFrom = Number((event.target as HTMLInputElement).value);
  required("#wind-from-readout").textContent = windName(state.windFrom);
  draw();
});

document.querySelectorAll<HTMLButtonElement>("[data-wind-speed]").forEach((button) => {
  button.addEventListener("click", () => {
    state.windSpeed = Number(button.dataset.windSpeed);
    renderSimple();
    renderAdvanced();
    draw();
  });
});

document.querySelectorAll<HTMLButtonElement>("[data-open]").forEach((button) => {
  button.addEventListener("click", () => {
    const id = button.dataset.open;
    if (!id) return;
    renderAdvanced();
    document.querySelector<HTMLDialogElement>(`#${id}`)?.showModal();
  });
});

document.querySelector("#live-wind")?.addEventListener("click", () => {
  void loadLiveWind();
});

async function loadLiveWind(): Promise<void> {
  const status = required("#wind-status");
  status.textContent = "Looking up the current wind…";
  try {
    const wind = await loadWind(state.launch, state.cruiseAboveLaunchM);
    state.windSpeed = Math.round(wind.speedMps * 10) / 10;
    state.windFrom = Math.round(wind.fromDeg) % 360;
    syncSimpleInputs();
    renderSimple();
    draw();
    const basis = wind.basis === "levels" ? "" : " Estimated from the wind near the ground.";
    status.textContent = `Now using ${state.windSpeed.toFixed(1)} m/s from the ${windName(state.windFrom)} at cruise height.${basis}`;
  } catch (error) {
    status.textContent = error instanceof Error ? `${error.message} The buttons still work.` : "Weather lookup failed.";
  }
}

function syncModeButtons(): void {
  const rangeBtn = document.querySelector("#mode-range");
  const pointBtn = document.querySelector("#mode-point");
  rangeBtn?.classList.toggle("active", state.mode === "range");
  pointBtn?.classList.toggle("active", state.mode === "point");
  rangeBtn?.setAttribute("aria-selected", String(state.mode === "range"));
  pointBtn?.setAttribute("aria-selected", String(state.mode === "point"));
}

document.querySelector("#mode-range")?.addEventListener("click", () => {
  state.mode = "range";
  syncModeButtons();
  draw();
});
document.querySelector("#mode-point")?.addEventListener("click", () => {
  state.mode = "point";
  if (!state.dest) state.dest = { ...dest0 };
  syncModeButtons();
  draw();
  const mid = state.dest
    ? { lat: (state.launch.lat + state.dest.lat) / 2, lon: (state.launch.lon + state.dest.lon) / 2 }
    : state.launch;
  globe?.flyToLaunch(mid, 28000);
});

document.querySelector("#fly-toggle")?.addEventListener("click", () => startFlight());

document.querySelector("#basemap-toggle")?.addEventListener("click", (event) => {
  state.satellite = !state.satellite;
  (event.currentTarget as HTMLButtonElement).textContent = state.satellite ? "Street" : "Satellite";
  draw();
});

const themeButton = document.querySelector("#theme-toggle");
function applyTheme(theme: "dark" | "light"): void {
  document.documentElement.dataset.theme = theme;
  if (themeButton) themeButton.textContent = theme === "dark" ? "Light" : "Dark";
  localStorage.setItem("wing-range-theme", theme);
}
applyTheme(localStorage.getItem("wing-range-theme") === "light" ? "light" : "dark");
themeButton?.addEventListener("click", () => {
  applyTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");
});

document.querySelector("#about-toggle")?.addEventListener("click", () => {
  document.querySelector<HTMLDialogElement>("#about-dialog")?.showModal();
});

globe = createGlobe(mapEl, (point) => {
  if (state.mode === "range") {
    state.launch = point;
    state.launchAltAuto = true;
  } else {
    state.dest = point;
    state.destAltAuto = true;
  }
  draw();
});

syncSimpleInputs();
renderSimple();
renderAdvanced();
draw();
globe.flyToLaunch(state.launch, 110000);

