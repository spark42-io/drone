import "./style.css";
import { createGlobe, type GlobeScene } from "./scene.ts";
import {
  PROFILES,
  buildEnvelope,
  buildPointPath,
  buildRangePath,
  cloneProfile,
  evaluatePerformance,
  evaluatePointToPoint,
  profileById,
  sampleAlong,
  type FlightConfig,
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
  launchAltM: 30,
  cruiseAltM: 120,
  destAltM: 40,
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
    cruiseAltM: state.cruiseAltM,
    destAltM: state.destAltM,
    temperatureC: state.useIsa ? null : state.temperatureC,
    pressureHpa: state.useIsa ? null : state.pressureHpa,
    wind: { speedMps: state.windSpeed, fromDeg: state.windFrom },
    reserveFraction: state.reservePct / 100,
    tempDerate: state.tempDerate,
    autoSpeed: state.autoSpeed,
    cruiseSpeedMps: state.cruiseSpeedMps,
  };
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

function currentPath(airspeed: number, returnRangeM: number): PathSample[] {
  const config = configFromState();
  if (state.mode === "point" && state.dest) {
    return buildPointPath(config, state.launch, state.dest, airspeed);
  }
  return buildRangePath(config, state.launch, airspeed, Math.max(returnRangeM, 4000));
}

let globe: GlobeScene | null = null;
let flyTimer = 0;

function draw(): void {
  const config = configFromState();
  const snapshot = evaluatePerformance(config);
  const envelope = buildEnvelope(config, snapshot, 72);
  const point =
    state.mode === "point" && state.dest
      ? evaluatePointToPoint(config, state.launch, state.dest, snapshot)
      : null;
  const path = currentPath(snapshot.cruise.speedMps, envelope.maxReturnM);
  const pathLength = path[path.length - 1]?.distanceM ?? 0;
  if (state.flyDistanceM > pathLength) state.flyDistanceM = 0;
  const drone = state.flying ? sampleAlong(path, state.flyDistanceM) : path[0] ?? null;

  globe?.setModel({
    mode: state.mode,
    launch: state.launch,
    dest: state.mode === "point" ? state.dest : null,
    envelope: envelope.samples,
    stillAirRangeM: envelope.stillAirRangeM,
    path,
    pathOk: point ? point.feasible : !snapshot.blocked,
    windFromDeg: state.windFrom,
    windSpeedMps: state.windSpeed,
    satellite: state.satellite,
    drone,
  });

  renderAnswer(snapshot, envelope, point);
  renderChart(path);
  renderLegend();
  paintWarnings(snapshot, point);
  hintEl.textContent =
    state.mode === "range"
      ? "Click the globe to move the launch. The raised ring is cruise height."
      : "Click the globe to place the destination. The line climbs, cruises, then sinks.";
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
      [point.feasible ? "Yes, it can get there" : "No, it cannot get there", point.feasible ? fmtTime(point.flightTimeS) : fmtKm(point.shortfallM), point.feasible ? "flight time" : "short"],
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

function renderChart(path: PathSample[]): void {
  if (path.length < 2) {
    chartEl.innerHTML = "";
    return;
  }
  const maxD = Math.max(path[path.length - 1].distanceM, 1);
  const maxA = Math.max(...path.map((sample) => sample.altM), 1);
  const points = path
    .map((sample) => {
      const x = 8 + (sample.distanceM / maxD) * 304;
      const y = 78 - (sample.altM / maxA) * 62;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const drone = state.flying ? sampleAlong(path, state.flyDistanceM) : null;
  const marker = drone
    ? `<circle cx="${(8 + (drone.distanceM / maxD) * 304).toFixed(1)}" cy="${(78 - (drone.altM / maxA) * 62).toFixed(1)}" r="4" fill="#f0b429" />`
    : "";
  chartEl.innerHTML = `
    <polyline points="${points}" fill="none" stroke="#3ec6b0" stroke-width="2.5" />
    ${marker}
    <text x="8" y="90" fill="currentColor" font-size="10">${path[0].altM.toFixed(0)} m</text>
    <text x="250" y="90" fill="currentColor" font-size="10">${path[path.length - 1].altM.toFixed(0)} m</text>
    <text x="8" y="12" fill="currentColor" font-size="10">${maxA.toFixed(0)} m cruise</text>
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
         <div><i class="swatch" style="background:#7dce82"></i>Sample climb and return</div>`;
}

function paintWarnings(
  snapshot: ReturnType<typeof evaluatePerformance>,
  point: ReturnType<typeof evaluatePointToPoint> | null,
): void {
  const lines = snapshot.warnings.map((warning) => `<p class="warn">${warning.message}</p>`);
  if (snapshot.blocked && snapshot.blockReason) lines.push(`<p class="warn">${snapshot.blockReason}</p>`);
  if (point && !point.feasible) lines.push(`<p class="warn">${point.limitingDetail}</p>`);
  warningsEl.innerHTML = lines.join("");
}

function field(id: string, label: string, unit: string, value: number, min: number, max: number, step: number): string {
  return `<label class="field"><span>${label}<em>${unit}</em></span><span class="pair"><input type="range" data-sync="${id}" min="${min}" max="${max}" step="${step}" value="${value}" /><input id="${id}" type="number" min="${min}" max="${max}" step="${step}" value="${value}" /></span></label>`;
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

function renderAdvanced(): void {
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
    <label class="check"><input id="auto-speed" type="checkbox" ${state.autoSpeed ? "checked" : ""}/> Pick the speed that flies farthest</label>
    ${field("reserve", "Keep in reserve", "%", state.reservePct, 0, 50, 1)}
    ${field("cruise-alt", "Cruise height", "m", state.cruiseAltM, 20, 4000, 10)}
  `;
  required("#weather-fields").innerHTML = `
    ${field("wind", "Wind speed", "m/s", state.windSpeed, 0, 22, 0.1)}
    ${field("launch-alt", "Launch height", "m", state.launchAltM, 0, 3500, 10)}
    ${field("dest-alt", "Destination height", "m", state.destAltM, 0, 3500, 10)}
    <label class="check"><input id="isa" type="checkbox" ${state.useIsa ? "checked" : ""}/> Use standard air</label>
    ${field("temp", "Temperature", "°C", state.temperatureC ?? 15, -20, 45, 0.5)}
    ${field("pressure", "Pressure", "hPa", state.pressureHpa ?? 1013, 700, 1050, 1)}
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
  if (id === "launch-alt") state.launchAltM = value;
  if (id === "cruise-alt") state.cruiseAltM = value;
  if (id === "dest-alt") state.destAltM = value;
  if (id === "temp") {
    state.temperatureC = value;
    state.useIsa = false;
  }
  if (id === "pressure") {
    state.pressureHpa = value;
    state.useIsa = false;
  }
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
    state.useIsa = (event.target as HTMLInputElement).checked;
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
    const envelope = buildEnvelope(configFromState(), snapshot, 24);
    const path = currentPath(snapshot.cruise.speedMps, envelope.maxReturnM);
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
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${state.launch.lat}&longitude=${state.launch.lon}&current=wind_speed_10m,wind_direction_10m&wind_speed_unit=ms`;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error("Weather lookup failed.");
    const data = (await response.json()) as { current?: { wind_speed_10m?: number; wind_direction_10m?: number } };
    if (data.current?.wind_speed_10m === undefined || data.current.wind_direction_10m === undefined) {
      throw new Error("Weather lookup failed.");
    }
    state.windSpeed = data.current.wind_speed_10m;
    state.windFrom = data.current.wind_direction_10m;
    syncSimpleInputs();
    renderSimple();
    draw();
    status.textContent = `Now using ${state.windSpeed.toFixed(1)} m/s from the ${windName(state.windFrom)}.`;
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
  if (state.mode === "range") state.launch = point;
  else state.dest = point;
  draw();
});

syncSimpleInputs();
renderSimple();
renderAdvanced();
draw();
globe.flyToLaunch(state.launch, 110000);

