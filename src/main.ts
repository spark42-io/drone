import "./style.css";
import type { Theme } from "./relief.ts";
import { createScene, type CameraMode, type FlightScene, type Layer } from "./scene.ts";
import { createTerrain, zoomForSpan } from "./terrain.ts";
import { loadWind } from "./weather.ts";
import {
  PROFILES,
  bearingDeg,
  buildEnvelope,
  buildPointPath,
  buildRangePath,
  checkTerrain,
  cloneProfile,
  crabHeadingDeg,
  evaluatePerformance,
  evaluatePointToPoint,
  firstGroundAbove,
  haversineM,
  isaPressurePa,
  isaTemperatureK,
  profileById,
  sampleAlong,
  sampleAtTime,
  usedByTime,
  type EnvelopeResult,
  type FlightConfig,
  type LatLon,
  type PathSample,
  type PerformanceSnapshot,
  type PointToPointResult,
  type TerrainCheck,
} from "./physics/index.ts";

type Mode = "range" | "point";

const launch0: LatLon = { lat: 32.7157, lon: -117.1912 };
const dest0: LatLon = { lat: 32.88, lon: -116.92 };
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

const state = {
  mode: "range" as Mode,
  launch: { ...launch0 },
  dest: { ...dest0 },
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
};

const view = {
  layer: "relief" as Layer,
  theme: (localStorage.getItem("wing-range-theme") === "dark" ? "dark" : "light") as Theme,
  camera: "overview" as CameraMode,
  playing: !calm,
  timeS: 0,
  rate: 30,
};

/** The plan on screen, worked out once per change and read by every frame. */
interface Current {
  config: FlightConfig;
  snapshot: PerformanceSnapshot;
  path: PathSample[];
  check: TerrainCheck;
  /** How far along the path the aircraft gets, and when. */
  flyableM: number;
  endS: number;
}
let current: Current | null = null;
let globe: FlightScene | null = null;

const answerEl = required("#answer");
const chartEl = required<SVGSVGElement>("#profile-chart");
const profileEl = required("#profile");
const warningsEl = required("#warnings");
const dialEl = required("#wind-dial");
const settingsEl = required("#settings");
const playEl = required<HTMLButtonElement>("#play");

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
      state.mode === "point"
        ? { kind: "track", trackDeg: bearingDeg(state.launch, state.dest) }
        : { kind: "return" },
    cruiseSpeedMps: state.cruiseSpeedMps,
  };
}

/** Cruise height above sea level. The user sets it above the launch point. */
function cruiseAltM(): number {
  return state.launchAltM + state.cruiseAboveLaunchM;
}

const terrain = createTerrain(() => schedule());

function useGroundHeights(): void {
  const probe = terrain.probe(12);
  const launchM = probe(state.launch);
  if (state.launchAltAuto && launchM !== null) state.launchAltM = Math.round(launchM);
  if (state.mode !== "point") return;
  const destM = probe(state.dest);
  if (state.destAltAuto && destM !== null) state.destAltM = Math.round(destM);
}

function fmtKm(metres: number): string {
  return metres < 1000 ? `${metres.toFixed(0)} m` : `${(metres / 1000).toFixed(1)} km`;
}

/** A distance with its unit set smaller, for the headline. */
function bigKm(metres: number): string {
  const [value, unit] = fmtKm(metres).split(" ");
  return `${value} <small>${unit}</small>`;
}

function fmtTime(seconds: number): string {
  const total = Math.round(Math.max(0, seconds) / 60);
  const h = Math.floor(total / 60);
  return h > 0 ? `${h} h ${total % 60} min` : `${total} min`;
}

function fmtClock(seconds: number): string {
  const whole = Math.round(Math.max(0, seconds));
  const h = Math.floor(whole / 3600);
  const tail = `${String(Math.floor(whole / 60) % 60).padStart(h ? 2 : 1, "0")}:${String(whole % 60).padStart(2, "0")}`;
  return h > 0 ? `${h}:${tail}` : tail;
}

function windName(deg: number): string {
  const names = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
  return names[Math.round(deg / 45) % 8];
}

const written = new WeakMap<Element, string>();
/** Replace contents only when they differ, so a button is never swapped out mid-click. */
function setHtml(element: Element, html: string): void {
  if (written.get(element) === html) return;
  written.set(element, html);
  element.innerHTML = html;
}

let scheduled = false;
/** Redraw once on the next frame, however many inputs changed. */
function schedule(): void {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    draw();
  });
}

function draw(): void {
  useGroundHeights();
  const config = configFromState();
  const snapshot = evaluatePerformance(config);
  const envelope = buildEnvelope(config, snapshot, 72);
  const point =
    state.mode === "point"
      ? evaluatePointToPoint(
          config,
          state.launch,
          state.dest,
          snapshot,
          terrain.probe(zoomForSpan(haversineM(state.launch, state.dest), state.launch.lat, 8)),
        )
      : null;
  const path = point
    ? buildPointPath(config, state.launch, state.dest, snapshot)
    : buildRangePath(config, state.launch, snapshot);
  // One coarse set of tiles covers the whole range shape.
  const wideProbe = terrain.probe(zoomForSpan(envelope.maxOneWayM * 2, state.launch.lat, 3));
  const check = point?.terrain ?? checkTerrain(path, wideProbe);
  const highGround = envelope.samples.map((sample) =>
    state.mode === "range" && sample.reachable
      ? firstGroundAbove(state.launch, sample.headingDeg, sample.oneWayRangeM, config.cruiseAltM, wideProbe)
      : null,
  );

  const lengthM = path[path.length - 1]?.distanceM ?? 0;
  const flyableM = snapshot.blocked
    ? 0
    : Math.min(
        check.hitAtM ?? lengthM,
        point && !point.feasible && point.limitingFactor !== "terrain" ? point.achievableM : lengthM,
      );
  const endS = sampleAlong(path, flyableM).timeS;
  const share = current && current.endS > 0 ? view.timeS / current.endS : 0;
  view.timeS = share * endS;
  current = { config, snapshot, path, check, flyableM, endS };

  const windy = state.windSpeed > 0.2;
  globe?.setPlan({
    mode: state.mode,
    launch: state.launch,
    dest: state.mode === "point" ? state.dest : null,
    envelope: envelope.samples,
    stillAirRangeM: envelope.stillAirRangeM,
    path,
    flyableM,
    stopLabel:
      flyableM >= lengthM - 1 || flyableM <= 0
        ? ""
        : check.hitAtM !== null && check.hitAtM <= flyableM
          ? `Ground in the way, ${fmtKm(flyableM)} out`
          : `Reserve reached, ${fmtKm(flyableM)} out`,
    cruiseAltM: config.cruiseAltM,
    windFromDeg: state.windFrom,
    windSpeedMps: state.windSpeed,
    labels: windy
      ? { into: `${fmtKm(envelope.headwindRangeM)} into the wind`, with: `${fmtKm(envelope.maxOneWayM)} with the wind` }
      : { into: `${fmtKm(envelope.stillAirRangeM)} in still air`, with: "" },
  });

  renderAnswer(snapshot, envelope, point);
  renderWarnings(snapshot, point, terrainNote(check, highGround, path.length > 0));
  syncPanel();
  renderChart();
  showFlight();
}

function terrainNote(
  check: TerrainCheck,
  highGround: Array<number | null | undefined>,
  hasPath: boolean,
): string {
  if (state.mode === "range") {
    const hits = highGround.filter((hit) => typeof hit === "number");
    if (hits.length > 0) {
      return `Hills rise above this height in ${Math.round((hits.length / highGround.length) * 100)}% of directions, the nearest ${fmtKm(Math.min(...hits))} out. The blue line shows battery or fuel reach only.`;
    }
  }
  const missing = (hasPath && !check.complete) || highGround.includes(undefined);
  if (!missing) return "";
  return terrain.failing()
    ? "Ground heights could not be loaded, so this answer does not check for hills."
    : "Loading ground heights…";
}

function facts(items: Array<[string, string]>): string {
  return `<dl>${items.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join("")}</dl>`;
}

function renderAnswer(snapshot: PerformanceSnapshot, envelope: EnvelopeResult, point: PointToPointResult | null): void {
  if (!point) {
    const html = snapshot.blocked
      ? `<strong class="no">Cannot fly</strong><p>${snapshot.blockReason ?? ""}</p>`
      : `<strong>${bigKm(snapshot.stillAirRangeM)}</strong><p>one way in still air, with ${state.reservePct}% kept in reserve</p>` +
        facts([
          ["Into the wind", fmtKm(envelope.headwindRangeM)],
          ["Out and back", envelope.minReturnM > 0 ? `${fmtKm(envelope.minReturnM)} out` : "Not possible"],
          ["In the air", fmtTime(snapshot.enduranceS)],
        ]);
    setHtml(answerEl, html);
    return;
  }
  const left =
    state.profile.propulsion === "electric"
      ? `${Math.max(0, point.energyRemainingWh).toFixed(0)} Wh`
      : `${Math.max(0, point.fuelRemainingKg).toFixed(2)} kg`;
  const distance: [string, string] = ["Distance", fmtKm(point.distanceM)];
  if (point.feasible) {
    setHtml(
      answerEl,
      `<strong>Yes</strong><p>It arrives with its reserve intact.</p>` +
        facts([distance, ["Flight time", fmtTime(point.flightTimeS)], ["Left on arrival", left]]),
    );
    return;
  }
  const reason = point.limitingDetail.split(" Cruising ")[0].split(" Check the local")[0];
  const fix = point.clearingHeightM;
  const html =
    `<strong class="no">No</strong><p>${reason}</p>` +
    facts([
      distance,
      point.limitingFactor === "terrain" && point.terrain?.hitAtM
        ? ["Blocked at", fmtKm(point.terrain.hitAtM)]
        : ["Falls short by", fmtKm(point.shortfallM)],
    ]) +
    (fix === null
      ? point.limitingFactor === "terrain" && point.terrain?.complete
        ? `<p>Cruising higher does not solve it on this route.</p>`
        : ""
      : `<p><button type="button" class="wide fix" id="fix" data-height="${fix}">Cruise at ${fix.toFixed(0)} m instead</button></p>
         <p class="note">That is 30 m above the highest ground on the way. The climb and descent can pass closer. Check the local height limit.</p>`);
  setHtml(answerEl, html);
}

function renderWarnings(snapshot: PerformanceSnapshot, point: PointToPointResult | null, note: string): void {
  const said = snapshot.blocked || (point && !point.feasible) ? answerEl.textContent ?? "" : "";
  const lines = [...new Set(snapshot.warnings.map((warning) => warning.message))].filter(
    (line) => !said.includes(line),
  );
  setHtml(
    warningsEl,
    lines.map((line) => `<p class="warn">${line}</p>`).join("") + (note ? `<p class="warn info">${note}</p>` : ""),
  );
}

// ---- Flight strip: the height profile is also the timeline ---------------------

const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z" /></svg>';
const PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>';
const PAD = { left: 4, right: 4, top: 18, bottom: 16 };
let strip = { width: 0, height: 0, lengthM: 1, baseM: 0, topM: 1 };

const stripX = (distanceM: number) =>
  PAD.left + (distanceM / strip.lengthM) * (strip.width - PAD.left - PAD.right);
const stripY = (altM: number) =>
  strip.height - PAD.bottom - ((altM - strip.baseM) / (strip.topM - strip.baseM)) * (strip.height - PAD.top - PAD.bottom);

function renderChart(): void {
  const { width, height } = profileEl.getBoundingClientRect();
  if (!current || current.path.length < 2 || width === 0) {
    chartEl.innerHTML = "";
    return;
  }
  const { path, check, config } = current;
  const heights = [...path.map((sample) => sample.altM), ...check.ground.map((item) => item.groundM)];
  const baseM = Math.min(...heights);
  strip = {
    width,
    height,
    lengthM: Math.max(path[path.length - 1].distanceM, 1),
    baseM,
    topM: Math.max(...heights, baseM + 50),
  };
  chartEl.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const at = (distanceM: number, altM: number) => `${stripX(distanceM).toFixed(1)},${stripY(altM).toFixed(1)}`;
  const land = check.ground.map((item) => at(item.distanceM, item.groundM));
  const floor = height - PAD.bottom;
  const end = path[path.length - 1];
  const homeward = state.mode === "range";
  chartEl.innerHTML = `
    ${land.length > 1 ? `<polygon class="land" points="${PAD.left},${floor + 2} ${land.join(" ")} ${stripX(check.ground[check.ground.length - 1].distanceM)},${floor + 2}" />` : ""}
    <polyline class="route ahead" points="${line(0, current.flyableM)}" />
    ${current.flyableM < strip.lengthM - 1 ? `<polyline class="route lost" points="${line(current.flyableM, strip.lengthM)}" />` : ""}
    <polyline class="route" id="flown" />
    <line class="cursor" id="cursor" y1="${PAD.top - 6}" y2="${floor}" />
    <circle class="dot" id="dot" r="6" />
    <text x="${PAD.left}" y="11">Cruise ${config.cruiseAltM.toFixed(0)} m above sea level</text>
    <text x="${PAD.left}" y="${height - 2}">Launch</text>
    ${homeward ? `<text x="${width / 2}" y="${height - 2}" text-anchor="middle">Turn for home, ${fmtKm(end.distanceM / 2)}</text>` : ""}
    <text x="${width - PAD.right}" y="${height - 2}" text-anchor="end">${homeward ? "Back at launch" : `Destination, ${fmtKm(end.distanceM)}`}</text>`;
}

function line(fromM: number, toM: number): string {
  if (!current) return "";
  const { path } = current;
  return [
    sampleAlong(path, fromM),
    ...path.filter((sample) => sample.distanceM > fromM && sample.distanceM < toM),
    sampleAlong(path, toM),
  ]
    .map((sample) => `${stripX(sample.distanceM).toFixed(1)},${stripY(sample.altM).toFixed(1)}`)
    .join(" ");
}

const readings = [
  ["Above ground", "ground"],
  ["Ground speed", "speed"],
  ["Left to reserve", "left"],
  ["Flown", "flown"],
  ["Time", "time"],
  ["Phase", "phase"],
] as const;
required("#readings").innerHTML = readings
  .map(([label, key]) => `<div><dt>${label}</dt><dd id="read-${key}">–</dd></div>`)
  .join("");

/** Put the aircraft, the strip marker and the readings at the current moment. */
function showFlight(): void {
  const flight = current;
  const ready = flight !== null && flight.path.length > 1 && flight.endS > 0;
  playEl.disabled = !ready;
  chartEl.classList.toggle("grounded", !ready);
  if (!flight || !ready) {
    globe?.setPose(null);
    for (const [, key] of readings) required(`#read-${key}`).textContent = "–";
    return;
  }
  const { path, config, snapshot, check } = flight;
  const now = sampleAtTime(path, view.timeS);
  const a = sampleAtTime(path, Math.max(0, now.timeS - 0.5));
  const b = sampleAtTime(path, Math.min(path[path.length - 1].timeS, now.timeS + 0.5));
  // Measured over one second, except in the instant of the turn for home.
  const seconds = Math.max(b.timeS - a.timeS, 1e-6);
  const turnM = path[path.length - 1].distanceM / 2;
  const track =
    state.mode === "point"
      ? bearingDeg(state.launch, state.dest)
      : (config.wind.speedMps > 0.2 ? config.wind.fromDeg : 90) + (now.distanceM >= turnM ? 180 : 0);
  const speed = (b.distanceM - a.distanceM) / seconds;
  globe?.setPose({
    lat: now.lat,
    lon: now.lon,
    altM: now.altM,
    headingDeg: crabHeadingDeg(snapshot.plan.speedMps, config.wind, track % 360) ?? track % 360,
    climbDeg: (Math.atan2(b.altM - a.altM, Math.max(b.distanceM - a.distanceM, 1)) * 180) / Math.PI,
    distanceM: now.distanceM,
  });

  const x = stripX(now.distanceM).toFixed(1);
  const set = (id: string, name: string, value: string) => document.getElementById(id)?.setAttribute(name, value);
  set("flown", "points", line(0, now.distanceM));
  set("cursor", "x1", x);
  set("cursor", "x2", x);
  set("dot", "cx", x);
  set("dot", "cy", stripY(now.altM).toFixed(1));
  profileEl.setAttribute("aria-valuenow", String(Math.round((now.timeS / flight.endS) * 100)));
  profileEl.setAttribute("aria-valuetext", `${fmtKm(now.distanceM)} flown, ${now.altM.toFixed(0)} m above sea level`);

  const left = snapshot.plan.available - usedByTime(path, snapshot.plan, now.timeS);
  const groundM = nearestGround(check, now.distanceM);
  const values: Record<(typeof readings)[number][1], string> = {
    phase: now.phase[0].toUpperCase() + now.phase.slice(1),
    ground: groundM === null ? "–" : `${Math.max(0, now.altM - groundM).toFixed(0)} m`,
    speed: `${speed.toFixed(1)} m/s`,
    flown: fmtKm(now.distanceM),
    time: fmtClock(now.timeS),
    left: `${Math.max(0, (left / snapshot.plan.available) * 100).toFixed(0)}%`,
  };
  for (const [, key] of readings) required(`#read-${key}`).textContent = values[key];
}

function nearestGround(check: TerrainCheck, distanceM: number): number | null {
  const { ground } = check;
  if (ground.length < 2) return null;
  const step = ground[ground.length - 1].distanceM / (ground.length - 1);
  return ground[Math.min(ground.length - 1, Math.round(distanceM / step))].groundM;
}

function setPlaying(playing: boolean): void {
  view.playing = playing;
  playEl.innerHTML = playing ? PAUSE : PLAY;
  playEl.setAttribute("aria-label", playing ? "Pause the flight" : "Fly the path");
}

let lastTick = performance.now();
let restS = 0;
function tick(now: number): void {
  const seconds = Math.min(0.1, (now - lastTick) / 1000);
  lastTick = now;
  if (view.playing && current && current.endS > 0) {
    if (view.timeS >= current.endS) {
      // Rest a moment at the end, then fly it again.
      restS += seconds;
      if (restS > 2.5) {
        restS = 0;
        view.timeS = 0;
      }
    } else {
      view.timeS = Math.min(current.endS, view.timeS + seconds * view.rate);
    }
    showFlight();
  }
  requestAnimationFrame(tick);
}

function scrubTo(clientX: number): void {
  if (!current) return;
  const share = (clientX - profileEl.getBoundingClientRect().left - PAD.left) / (strip.width - PAD.left - PAD.right);
  const distanceM = Math.min(current.flyableM, Math.max(0, share) * strip.lengthM);
  view.timeS = sampleAlong(current.path, distanceM).timeS;
  restS = 0;
  showFlight();
}

function onDragAlong(element: HTMLElement, move: (event: PointerEvent) => void): void {
  element.addEventListener("pointerdown", (event) => {
    element.setPointerCapture(event.pointerId);
    move(event);
  });
  element.addEventListener("pointermove", (event) => {
    if (element.hasPointerCapture(event.pointerId)) move(event);
  });
}

// ---- Panel ------------------------------------------------------------------

function field(id: string, label: string, unit: string, value: number, min: number, max: number, step: number): string {
  return `<label class="field"><span>${label}<span class="unit">${unit}</span></span><span class="pair"><input type="range" data-sync="${id}" aria-label="${label}" min="${min}" max="${max}" step="${step}" value="${value}" /><input id="${id}" type="number" min="${min}" max="${max}" step="any" value="${value}" /></span></label>`;
}

const SHORT_NAMES: Record<string, string> = {
  "x8-electric": "X8 electric",
  "x8-fuel": "X8 piston",
  "compact-electric": "Compact 1.6 m",
};

function renderChoices(): void {
  const choices = required("#drone-choices");
  choices.innerHTML = PROFILES.map(
    (profile) =>
      `<button type="button" data-profile="${profile.id}" title="${profile.name}"><img src="/models/${profile.id}.webp" alt="" />${SHORT_NAMES[profile.id] ?? profile.name}</button>`,
  ).join("");
  choices.querySelectorAll<HTMLButtonElement>("[data-profile]").forEach((button) => {
    button.addEventListener("click", () => {
      const id = button.dataset.profile ?? state.profileId;
      state.profileId = id;
      state.profile = cloneProfile(profileById(id));
      state.cruiseSpeedMps = state.profile.cruiseSpeedMps;
      globe?.setAircraft(`/models/${id}.glb`);
      renderSettings();
      schedule();
    });
  });
}

const press = (selector: string, on: (button: HTMLButtonElement) => boolean) =>
  document
    .querySelectorAll<HTMLButtonElement>(selector)
    .forEach((button) => button.setAttribute("aria-pressed", String(on(button))));

/** Make every control on the panel show the current state. */
function syncPanel(): void {
  press("[data-profile]", (button) => button.dataset.profile === state.profileId);
  press("[data-wind-speed]", (button) => Number(button.dataset.windSpeed) === state.windSpeed);
  press("[data-layer]", (button) => button.dataset.layer === view.layer);
  press("[data-camera]", (button) => button.dataset.camera === view.camera);
  press("#mode-range", () => state.mode === "range");
  press("#mode-point", () => state.mode === "point");
  const { payloadKg } = state.profile;
  required<HTMLInputElement>("#payload").value = String(payloadKg);
  required("#payload-readout").textContent = `${payloadKg.toFixed(2)} kg`;
  required<HTMLInputElement>("#cruise-main").value = String(state.cruiseAboveLaunchM);
  required("#cruise-readout").textContent = `${state.cruiseAboveLaunchM.toFixed(0)} m`;
  const calmAir = state.windSpeed < 0.2;
  const speed = Number.isInteger(state.windSpeed) ? state.windSpeed.toFixed(0) : state.windSpeed.toFixed(1);
  required("#wind-readout").textContent = calmAir ? "calm" : `${speed} m/s from ${windName(state.windFrom)}`;
  dialEl.setAttribute("aria-valuenow", String(state.windFrom));
  dialEl.setAttribute("aria-valuetext", windName(state.windFrom));
  const arrow = required<SVGGElement>("#dial-arrow");
  arrow.setAttribute("transform", `rotate(${state.windFrom} 50 50)`);
  arrow.setAttribute("opacity", calmAir ? "0.25" : "1");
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

/** Rebuild the settings fields, which differ between electric and fuel aircraft. */
function renderSettings(): void {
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
  bindSettings();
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

function bindSettings(): void {
  document.querySelectorAll<HTMLInputElement>("#settings input[data-sync]").forEach((slider) => {
    slider.addEventListener("input", () => {
      const id = slider.dataset.sync;
      if (!id) return;
      const number = document.querySelector<HTMLInputElement>(`#${id}`);
      if (number) number.value = slider.value;
      applyField(id, Number(slider.value));
      schedule();
    });
  });
  document.querySelectorAll<HTMLInputElement>("#settings input[type=number]").forEach((input) => {
    input.addEventListener("input", () => {
      // Half-typed and out-of-range numbers wait until they make sense.
      if (input.value === "" || !input.checkValidity()) return;
      applyField(input.id, Number(input.value));
      const slider = document.querySelector<HTMLInputElement>(`input[data-sync="${input.id}"]`);
      if (slider) slider.value = input.value;
      schedule();
    });
  });
  document.querySelector("#auto-speed")?.addEventListener("change", (event) => {
    state.autoSpeed = (event.target as HTMLInputElement).checked;
    schedule();
  });
  document.querySelector("#derate")?.addEventListener("change", (event) => {
    state.tempDerate = (event.target as HTMLInputElement).checked;
    schedule();
  });
  document.querySelector("#isa")?.addEventListener("change", (event) => {
    if ((event.target as HTMLInputElement).checked) state.useIsa = true;
    else setCustomAir({});
    renderSettings();
    schedule();
  });
}

async function useLiveWind(): Promise<void> {
  const status = required("#wind-status");
  status.textContent = "Looking up the wind…";
  try {
    const wind = await loadWind(state.launch, state.cruiseAboveLaunchM);
    state.windSpeed = Math.round(wind.speedMps * 10) / 10;
    state.windFrom = Math.round(wind.fromDeg) % 360;
    renderSettings();
    schedule();
    status.textContent =
      wind.basis === "levels"
        ? "Forecast for this hour at cruise height."
        : "Estimated from this hour's wind near the ground.";
  } catch (error) {
    status.textContent = error instanceof Error ? `${error.message} You can still set it by hand.` : "Weather lookup failed.";
  }
}

function setMode(mode: Mode): void {
  if (state.mode === mode) return;
  state.mode = mode;
  view.timeS = 0;
  draw();
  if (view.camera === "overview") globe?.frame();
}

function movePin(name: "launch" | "dest", point: LatLon): void {
  if (name === "launch") {
    state.launch = point;
    state.launchAltAuto = true;
  } else {
    state.dest = point;
    state.destAltAuto = true;
  }
  view.timeS = 0;
  schedule();
}

function applyTheme(): void {
  document.documentElement.dataset.theme = view.theme;
  localStorage.setItem("wing-range-theme", view.theme);
  required("#theme-toggle").setAttribute(
    "aria-label",
    view.theme === "dark" ? "Switch to day colours" : "Switch to night colours",
  );
  globe?.setLayer(view.layer, view.theme);
}

function showSettings(open: boolean): void {
  if (open) renderSettings();
  settingsEl.hidden = !open;
  required("#settings-toggle").setAttribute("aria-expanded", String(open));
  if (open && settingsEl.offsetParent && innerWidth <= 860) settingsEl.scrollIntoView({ behavior: calm ? "auto" : "smooth" });
}

const onClick = (selector: string, run: (button: HTMLButtonElement) => void) =>
  document
    .querySelectorAll<HTMLButtonElement>(selector)
    .forEach((button) => button.addEventListener("click", () => run(button)));

onClick("#mode-range", () => setMode("range"));
onClick("#mode-point", () => setMode("point"));
onClick("#theme-toggle", () => {
  view.theme = view.theme === "dark" ? "light" : "dark";
  applyTheme();
});
onClick("#about-toggle", () => required<HTMLDialogElement>("#about-dialog").showModal());
onClick("#settings-toggle", () => showSettings(settingsEl.hidden !== false));
onClick("#settings-close", () => showSettings(false));
onClick("#live-wind", () => void useLiveWind());
onClick("#play", () => setPlaying(!view.playing));
onClick("[data-wind-speed]", (button) => {
  state.windSpeed = Number(button.dataset.windSpeed);
  required("#wind-status").textContent = "";
  renderSettings();
  schedule();
});
onClick("[data-layer]", (button) => {
  view.layer = button.dataset.layer as Layer;
  applyTheme();
  syncPanel();
});
onClick("[data-camera]", (button) => {
  view.camera = button.dataset.camera as CameraMode;
  globe?.setCamera(view.camera);
  if (view.camera === "follow" && !view.playing && !calm) setPlaying(true);
  syncPanel();
});
answerEl.addEventListener("click", (event) => {
  const height = (event.target as HTMLElement).closest<HTMLElement>("#fix")?.dataset.height;
  if (!height) return;
  state.cruiseAboveLaunchM = Number(height);
  view.timeS = 0;
  renderSettings();
  schedule();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") showSettings(false);
});

required<HTMLInputElement>("#payload").addEventListener("input", (event) => {
  state.profile.payloadKg = Number((event.target as HTMLInputElement).value);
  schedule();
});
required<HTMLInputElement>("#cruise-main").addEventListener("input", (event) => {
  state.cruiseAboveLaunchM = Number((event.target as HTMLInputElement).value);
  if (!settingsEl.hidden) renderSettings();
  schedule();
});
required<HTMLSelectElement>("#playback").addEventListener("change", (event) => {
  view.rate = Number((event.target as HTMLSelectElement).value);
});

required("#dial-ticks").innerHTML = Array.from(
  { length: 24 },
  (_, i) => `<line x1="50" y1="4" x2="50" y2="${i % 6 ? 7 : 10}" transform="rotate(${i * 15} 50 50)" />`,
).join("");
onDragAlong(dialEl, (event) => {
  const box = dialEl.getBoundingClientRect();
  const x = event.clientX - box.left - box.width / 2;
  const y = event.clientY - box.top - box.height / 2;
  if (Math.hypot(x, y) < 6) return;
  state.windFrom = (Math.round((Math.atan2(x, -y) * 180) / Math.PI) + 360) % 360;
  required("#wind-status").textContent = "";
  schedule();
});
dialEl.addEventListener("keydown", (event) => {
  const step = { ArrowRight: 5, ArrowUp: 5, ArrowLeft: -5, ArrowDown: -5 }[event.key];
  if (!step) return;
  event.preventDefault();
  state.windFrom = (state.windFrom + step + 360) % 360;
  schedule();
});

onDragAlong(profileEl, (event) => scrubTo(event.clientX));
profileEl.addEventListener("keydown", (event) => {
  const step = { ArrowRight: 0.02, ArrowUp: 0.02, ArrowLeft: -0.02, ArrowDown: -0.02 }[event.key];
  if (!step || !current) return;
  event.preventDefault();
  view.timeS = Math.min(current.endS, Math.max(0, view.timeS + step * current.endS));
  showFlight();
});
new ResizeObserver(() => {
  renderChart();
  showFlight();
}).observe(profileEl);

// ---- Start --------------------------------------------------------------------

globe = createScene(required("#map"), terrain, {
  calm,
  onPick: (point) => movePin(state.mode === "range" ? "launch" : "dest", point),
  onDrag: movePin,
  insets: () => {
    if (innerWidth <= 860) return { left: 0, bottom: 0 };
    const map = required("#map").getBoundingClientRect();
    return {
      left: required(".panel").getBoundingClientRect().right,
      bottom: map.bottom - required(".flight").getBoundingClientRect().top,
    };
  },
});
globe.setAircraft(`/models/${state.profileId}.glb`);
applyTheme();
renderChoices();
renderSettings();
setPlaying(view.playing);
// Pin labels are drawn to a canvas, which needs the typeface first.
void document.fonts.load("700 13px B612").finally(() => {
  draw();
  globe?.frame(true);
  requestAnimationFrame(tick);
});
