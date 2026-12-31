import "./style.css";
import type { Theme } from "./relief.ts";
import { createScene, type CameraMode, type FlightScene, type Layer, type PinName } from "./scene.ts";
import { createCompare, type Row } from "./compare.ts";
import { createPlaceField } from "./placefield.ts";
import { formatCoordinates } from "./places.ts";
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
  evaluateReach,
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
  type GroundProbe,
  type LatLon,
  type PathSample,
  type PerformanceSnapshot,
  type PointToPointResult,
  type ReachResult,
  type TerrainCheck,
} from "./physics/index.ts";

type Mode = "range" | "point";

const launch0: LatLon = { lat: 32.7157, lon: -117.1912 };
const dest0: LatLon = { lat: 32.88, lon: -116.92 };
/** A finish further than this from a new start belongs to some other plan. */
const UNRELATED_M = 500_000;
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

const state = {
  mode: "range" as Mode,
  launch: { ...launch0 },
  /** Null until a finish is chosen for a start somewhere new. */
  dest: { ...dest0 } as LatLon | null,
  launchName: "San Diego" as string | null,
  destName: null as string | null,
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
  /** Times real speed, or "fit" to show any flight in ten seconds. */
  rate: 30 as number | "fit",
};

/** The part of the plan that can be saved and compared. Where it flies is not in it. */
type Setup = Pick<typeof state, (typeof SETUP_KEYS)[number]>;
const SETUP_KEYS = [
  "profileId", "profile", "cruiseAboveLaunchM", "temperatureC", "pressureHpa", "useIsa",
  "windSpeed", "windFrom", "reservePct", "tempDerate", "autoSpeed", "cruiseSpeedMps",
] as const;

/** The plan on screen, worked out once per change and read by every frame. */
interface Current {
  config: FlightConfig;
  snapshot: PerformanceSnapshot;
  path: PathSample[];
  check: TerrainCheck;
  /** How far along the path the aircraft gets, and when. */
  flyableM: number;
  endS: number;
  /** The finish being checked, or null when the range shapes are shown. */
  dest: LatLon | null;
  wideProbe: GroundProbe;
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

function configFor(setup: Setup): FlightConfig {
  return {
    profile: setup.profile,
    launchAltM: state.launchAltM,
    cruiseAltM: state.launchAltM + setup.cruiseAboveLaunchM,
    destAltM: state.destAltM,
    temperatureC: setup.useIsa ? null : setup.temperatureC,
    pressureHpa: setup.useIsa ? null : setup.pressureHpa,
    wind: { speedMps: setup.windSpeed, fromDeg: setup.windFrom },
    reserveFraction: setup.reservePct / 100,
    tempDerate: setup.tempDerate,
    autoSpeed: setup.autoSpeed,
    speedGoal:
      state.mode === "point" && state.dest
        ? { kind: "track", trackDeg: bearingDeg(state.launch, state.dest) }
        : { kind: "return" },
    cruiseSpeedMps: setup.cruiseSpeedMps,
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
  if (state.mode !== "point" || !state.dest) return;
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
  const config = configFor(state);
  const snapshot = evaluatePerformance(config);
  const envelope = buildEnvelope(config, snapshot, 72);
  const dest = state.mode === "point" ? state.dest : null;
  const point =
    dest
      ? evaluatePointToPoint(
          config,
          state.launch,
          dest,
          snapshot,
          terrain.probe(zoomForSpan(haversineM(state.launch, dest), state.launch.lat, 8)),
        )
      : null;
  const path = dest
    ? buildPointPath(config, state.launch, dest, snapshot)
    : buildRangePath(config, state.launch, snapshot);
  // One coarse set of tiles covers the whole range shape.
  const wideProbe = terrain.probe(zoomForSpan(envelope.maxOneWayM * 2, state.launch.lat, 3));
  const check = point?.terrain ?? checkTerrain(path, wideProbe);
  const highGround = envelope.samples.map((sample) =>
    !dest && sample.reachable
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
  current = { config, snapshot, path, check, flyableM, endS, dest, wideProbe };

  const windy = state.windSpeed > 0.2;
  globe?.setPlan({
    mode: dest ? "point" : "range",
    launch: state.launch,
    dest,
    envelope: envelope.samples,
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
    labels: rimLabels(envelope, windy),
  });

  renderAnswer(snapshot, envelope, point);
  renderWarnings(snapshot, point, terrainNote(check, highGround, path.length > 0));
  syncPanel();
  renderChart();
  showFlight();
  renderSpot();
  renderCompare();
}

function rimLabels(envelope: EnvelopeResult, windy: boolean) {
  const at = (headingDeg: number, key: "oneWayRangeM" | "returnRangeM", text: string) => {
    const gap = (deg: number) => Math.abs(((deg - headingDeg + 540) % 360) - 180);
    const near = envelope.samples.reduce((best, sample) =>
      gap(sample.headingDeg) < gap(best.headingDeg) ? sample : best,
    );
    return { headingDeg: near.headingDeg, rangeM: near[key], text: `${text} ${fmtKm(near[key])}` };
  };
  // Side on to the wind, so it stays clear of the flight drawn along it.
  const labels = [at(state.windFrom + 90, "returnRangeM", "There and back"), at(state.windFrom, "oneWayRangeM", "One way")];
  if (windy) labels.push(at(state.windFrom + 180, "oneWayRangeM", "One way"));
  return labels;
}

function terrainNote(
  check: TerrainCheck,
  highGround: Array<number | null | undefined>,
  hasPath: boolean,
): string {
  if (!current?.dest) {
    const hits = highGround.filter((hit) => typeof hit === "number");
    if (hits.length > 0) {
      return `Hills rise above this height in ${Math.round((hits.length / highGround.length) * 100)}% of directions, the nearest ${fmtKm(Math.min(...hits))} out. The blue shapes show battery or fuel reach only. Point at the map, or tap it, to check a spot.`;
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
    const { minReturnM, maxReturnM, minOneWayM, maxOneWayM } = envelope;
    const spread = (low: number, high: number) =>
      high - low < 1000 ? "in any direction" : `any direction, ${fmtKm(high)} at best`;
    const html = snapshot.blocked
      ? `<strong class="no">Cannot fly</strong><p>${snapshot.blockReason ?? ""}</p>`
      : (state.mode === "point" ? `<p>Choose a finish: search, pick it on the map, or point at a spot to check it first.</p>` : "") +
        `<div class="zones">
          <div class="home"><h2>There and back</h2>${
            minReturnM > 0
              ? `<strong>${bigKm(minReturnM)}</strong><p>${spread(minReturnM, maxReturnM)}</p>`
              : `<strong class="no">None</strong><p>it could not come home</p>`
          }</div>
          <div><h2>One way</h2>${
            minOneWayM > 0
              ? `<strong>${bigKm(minOneWayM)}</strong><p>${spread(minOneWayM, maxOneWayM)}</p>`
              : `<strong>${bigKm(maxOneWayM)}</strong><p>with the wind only</p>`
          }</div>
        </div>` +
        facts([
          ["In the air", fmtTime(snapshot.enduranceS)],
          ["In still air", fmtKm(snapshot.stillAirRangeM)],
          ["Kept back", `${state.reservePct}%`],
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
  const homeward = !current.dest;
  chartEl.innerHTML = `
    ${land.length > 1 ? `<polygon class="land" points="${PAD.left},${floor + 2} ${land.join(" ")} ${stripX(check.ground[check.ground.length - 1].distanceM)},${floor + 2}" />` : ""}
    <polyline class="route ahead" points="${line(0, current.flyableM)}" />
    ${current.flyableM < strip.lengthM - 1 ? `<polyline class="route lost" points="${line(current.flyableM, strip.lengthM)}" />` : ""}
    <polyline class="route" id="flown" />
    <line class="cursor" id="cursor" y1="${PAD.top - 6}" y2="${floor}" />
    <circle class="dot" id="dot" r="6" />
    <text x="${PAD.left}" y="11">Cruise ${config.cruiseAltM.toFixed(0)} m above sea level</text>
    <text x="${PAD.left}" y="${height - 2}">Start</text>
    ${homeward ? `<text x="${width / 2}" y="${height - 2}" text-anchor="middle">Turn for home, ${fmtKm(end.distanceM / 2)}</text>` : ""}
    <text x="${width - PAD.right}" y="${height - 2}" text-anchor="end">${homeward ? "Back at start" : `Finish, ${fmtKm(end.distanceM)}`}</text>`;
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
    flight.dest
      ? bearingDeg(state.launch, flight.dest)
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
      view.timeS = Math.min(current.endS, view.timeS + seconds * (view.rate === "fit" ? current.endS / 10 : view.rate));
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
      `<button type="button" data-profile="${profile.id}" title="${profile.name}"><img src="${import.meta.env.BASE_URL}models/${profile.id}.webp" alt="" />${SHORT_NAMES[profile.id] ?? profile.name}</button>`,
  ).join("");
  choices.querySelectorAll<HTMLButtonElement>("[data-profile]").forEach((button) => {
    button.addEventListener("click", () => {
      const id = button.dataset.profile ?? state.profileId;
      const { payloadKg } = state.profile;
      state.profileId = id;
      // The payload is the user's, so it moves to the next aircraft with them.
      state.profile = { ...cloneProfile(profileById(id)), payloadKg };
      state.cruiseSpeedMps = state.profile.cruiseSpeedMps;
      globe?.setAircraft(`${import.meta.env.BASE_URL}models/${id}.glb`);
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
  press("[data-pick]", (button) => button.dataset.pick === picking);
  required("#finish-stop").hidden = state.mode !== "point";
  startField.show(state.launchName ?? formatCoordinates(state.launch));
  finishField.show(state.dest ? state.destName ?? formatCoordinates(state.dest) : "");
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
    ${field("cruise-alt", "Cruise height above start", "m", state.cruiseAboveLaunchM, 20, 4000, 10)}
  `;
  required("#weather-fields").innerHTML = `
    ${field("wind", "Wind speed at cruise height", "m/s", state.windSpeed, 0, 22, 0.1)}
    ${field("launch-alt", "Start height above sea level", "m", state.launchAltM, 0, 6000, 1)}
    ${field("dest-alt", "Finish height above sea level", "m", state.destAltM, 0, 6000, 1)}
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
  stopPicking();
  closeSpot();
  const lost = dropUnrelatedFinish();
  draw();
  if (view.camera === "overview") globe?.frame();
  if (lost) startPicking("dest");
}

// ---- Start and finish ------------------------------------------------------------

/** Forget a finish left behind on another part of the world. True if one is now needed. */
function dropUnrelatedFinish(): boolean {
  if (state.dest && haversineM(state.launch, state.dest) > UNRELATED_M) {
    state.dest = null;
    state.destName = null;
  }
  return state.mode === "point" && !state.dest;
}

function movePin(name: PinName, point: LatLon, label: string | null = null): void {
  if (name === "launch") {
    state.launch = { lat: point.lat, lon: point.lon };
    state.launchName = label;
    state.launchAltAuto = true;
  } else {
    state.dest = { lat: point.lat, lon: point.lon };
    state.destName = label;
    state.destAltAuto = true;
  }
  required("#route-status").textContent = "";
  view.timeS = 0;
  schedule();
}

/** Place a pin from a search or the device's location, and go and look at it. */
function placeAndLook(name: PinName, point: LatLon, label: string | null): void {
  stopPicking();
  closeSpot();
  movePin(name, point, label);
  const needed = name === "launch" && dropUnrelatedFinish();
  draw();
  if (view.camera === "overview") globe?.frame();
  if (needed) startPicking("dest");
}

let picking: PinName | null = null;

function startPicking(name: PinName): void {
  closeSpot();
  picking = name;
  setCamera("overview");
  globe?.setPicking(name);
  required("#picker-text").textContent = `Click the map to set the ${name === "launch" ? "start" : "finish"}`;
  required("#picker").hidden = false;
  if (!settingsEl.hidden) showSettings(false);
  if (innerWidth <= 1180) showCompare(false);
  syncPanel();
}

function stopPicking(): void {
  if (!picking) return;
  picking = null;
  globe?.setPicking(null);
  required("#picker").hidden = true;
  closeSpot();
  syncPanel();
}

function useMyLocation(): void {
  const status = required("#route-status");
  if (!navigator.geolocation) {
    status.textContent = "This browser cannot share a location.";
    return;
  }
  status.textContent = "Finding your location…";
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => placeAndLook("launch", { lat: coords.latitude, lon: coords.longitude }, "My location"),
    () => {
      status.textContent = "Your location is not available. Search or pick on the map instead.";
    },
    { timeout: 15_000 },
  );
}

const startField = createPlaceField(required("#start-input"), required("#start-list"), {
  actions: [
    { text: "Use my location", run: useMyLocation },
    { text: "Pick on the map", run: () => startPicking("launch") },
  ],
  onPlace: (point, label) => placeAndLook("launch", point, label),
});
const finishField = createPlaceField(required("#finish-input"), required("#finish-list"), {
  actions: [{ text: "Pick on the map", run: () => startPicking("dest") }],
  onPlace: (point, label) => placeAndLook("dest", point, label),
});

// ---- Checking one spot -------------------------------------------------------------

const spotEl = required("#spot");
/** The spot being checked. Clicking holds it open with buttons; pointing does not. */
let spot: { point: LatLon; x: number; y: number; held: boolean } | null = null;

function closeSpot(): void {
  if (!spot) return;
  spot = null;
  spotEl.hidden = true;
  globe?.setSpot(null, true);
}

function hoverSpot(point: LatLon | null, at: { x: number; y: number }): void {
  if (spot?.held) return;
  // With a finish chosen the route is the answer, so pointing stays quiet.
  if (!point || (current?.dest && picking !== "dest") || picking === "launch") {
    closeSpot();
    return;
  }
  spot = { point, x: at.x, y: at.y, held: false };
  scheduleSpot();
}

let spotQueued = false;
function scheduleSpot(): void {
  if (spotQueued) return;
  spotQueued = true;
  requestAnimationFrame(() => {
    spotQueued = false;
    renderSpot();
  });
}

function describeSpot(reach: ReachResult): { verdict: string; detail: string; good: boolean } {
  const away = `${fmtKm(reach.distanceM)} from start`;
  const unchecked = reach.complete ? "" : terrain.failing() ? "\nHills not checked" : "\nChecking for hills…";
  switch (reach.verdict) {
    case "return":
      return { verdict: "There and back", detail: `${away}, ${fmtTime(reach.timeS)} each way in this wind${unchecked}`, good: true };
    case "one-way":
      return { verdict: "One way only", detail: `${away}, ${fmtTime(reach.timeS)}${unchecked}`, good: true };
    case "hill":
      return {
        verdict: "Hills in the way",
        detail: reach.hitAtM ? `${away}, blocked ${fmtKm(reach.hitAtM)} out` : `${away}, higher than cruise height`,
        good: false,
      };
    case "too-far":
      return { verdict: "Out of reach", detail: `${away}, ${fmtKm(reach.shortfallM)} too far`, good: false };
    case "grounded":
      return { verdict: "Cannot fly", detail: "See the plan for the reason", good: false };
  }
}

function renderSpot(): void {
  if (!spot || !current) return;
  const { point, held } = spot;
  const { config, snapshot, wideProbe } = current;
  // Pointing uses the heights already loaded. A held spot is worth finer ones.
  const probe = held ? terrain.probe(zoomForSpan(haversineM(state.launch, point), state.launch.lat, 8)) : wideProbe;
  const { verdict, detail, good } = describeSpot(evaluateReach(config, state.launch, point, snapshot, probe));
  required("#spot-verdict").textContent = verdict;
  required("#spot-detail").textContent = detail;
  spotEl.classList.toggle("no", !good);
  spotEl.classList.toggle("open", held);
  spotEl.hidden = false;
  const map = required("#map").getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = spotEl;
  const left = spot.x + 18 + width > map.width - 8 ? spot.x - width - 18 : spot.x + 18;
  spotEl.style.left = `${Math.max(8, left)}px`;
  spotEl.style.top = `${Math.min(map.height - height - 8, Math.max(8, spot.y - height / 2))}px`;
  globe?.setSpot(point, good);
}

/** One click places a pin when one is being picked. Otherwise it asks what to do there. */
function clickMap(point: LatLon, at: { x: number; y: number }): void {
  if (picking) {
    const name = picking;
    stopPicking();
    movePin(name, point);
    if (name === "launch" && dropUnrelatedFinish()) startPicking("dest");
    return;
  }
  if (spot?.held) {
    closeSpot();
    return;
  }
  spot = { point, x: at.x, y: at.y, held: true };
  renderSpot();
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
  if (open) showCompare(false);
  settingsEl.hidden = !open;
  required("#settings-toggle").setAttribute("aria-expanded", String(open));
  if (open && settingsEl.offsetParent && innerWidth <= 860) settingsEl.scrollIntoView({ behavior: calm ? "auto" : "smooth" });
}

// ---- Comparing setups ----------------------------------------------------------------

const compareEl = required("#compare");
const SAVED_KEY = "wing-range-setups";
const MOST_SETUPS = 12;

function readSaved(): Array<{ id: string; setup: Setup }> {
  try {
    const list = JSON.parse(localStorage.getItem(SAVED_KEY) ?? "[]") as Array<{ id: string; setup: Setup }>;
    // Fill anything an older save is missing from today's defaults.
    return list.map(({ id, setup }) => ({
      id,
      setup: { ...takeSetup(state), ...setup, profile: { ...cloneProfile(profileById(setup.profileId)), ...setup.profile } },
    }));
  } catch {
    return [];
  }
}

function takeSetup(from: Setup): Setup {
  const copy = Object.fromEntries(SETUP_KEYS.map((key) => [key, from[key]]));
  return structuredClone(copy) as Setup;
}

const saved = readSaved();
let savedCount = saved.length;

function keepSaved(status: string): void {
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify(saved));
  } catch {
    status = "This browser will forget these setups when the page closes.";
  }
  required("#save-status").textContent = status;
  schedule();
}

function describeSetup(setup: Setup): string {
  const { profile } = setup;
  const standard = profileById(setup.profileId);
  const parts = [
    `${profile.payloadKg.toFixed(2)} kg payload`,
    setup.windSpeed < 0.2 ? "calm" : `${Number(setup.windSpeed.toFixed(1))} m/s from ${windName(setup.windFrom)}`,
    `${setup.cruiseAboveLaunchM.toFixed(0)} m up`,
  ];
  // Only what has been changed from the standard aircraft, so the line stays short.
  if (setup.autoSpeed) parts.push("best speed");
  else if (setup.cruiseSpeedMps !== standard.cruiseSpeedMps) parts.push(`${setup.cruiseSpeedMps.toFixed(1)} m/s airspeed`);
  if (profile.batteryWh !== standard.batteryWh) parts.push(`${profile.batteryWh.toFixed(0)} Wh`);
  if (profile.fuelMassKg !== standard.fuelMassKg) parts.push(`${profile.fuelMassKg.toFixed(2)} kg fuel`);
  if (!setup.useIsa && setup.temperatureC !== null) parts.push(`${setup.temperatureC.toFixed(0)} °C`);
  if (setup.reservePct !== 20) parts.push(`${setup.reservePct.toFixed(0)}% reserve`);
  const shape = ["emptyMassKg", "cd0", "oswald", "wingspanM", "wingAreaM2", "bsfcGPerKwh", "enginePowerW"] as const;
  if (shape.some((key) => profile[key] !== standard[key])) parts.push("edited airframe");
  return parts.join(", ");
}

const sameSetup = (a: Setup, b: Setup) => JSON.stringify(takeSetup(a)) === JSON.stringify(takeSetup(b));

function renderCompare(): void {
  if (compareEl.hidden || !current) return;
  const { dest } = current;
  const probe = dest ? terrain.probe(zoomForSpan(haversineM(state.launch, dest), state.launch.lat, 8)) : null;
  const row = (id: string, name: string, setup: Setup): Row => {
    const config = configFor(setup);
    const check = dest && probe ? evaluatePointToPoint(config, state.launch, dest, evaluatePerformance(config), probe) : null;
    return {
      id,
      name,
      detail: describeSetup(setup),
      config,
      arrives: check && (!check.feasible || check.terrain?.complete || terrain.failing()) ? check.feasible : null,
      onMap: id === "now" || sameSetup(setup, state),
    };
  };
  const nameOf = (setup: Setup) => SHORT_NAMES[setup.profileId] ?? setup.profile.name;
  compare.update(
    current.config,
    dest ? { from: state.launch, to: dest, distanceM: haversineM(state.launch, dest) } : null,
    [row("now", `Now: ${nameOf(state)}`, state), ...saved.map(({ id, setup }) => row(id, nameOf(setup), setup))],
  );
  required<HTMLButtonElement>("#save-setup").disabled = saved.some(({ setup }) => sameSetup(setup, state));
}

function addSetup(setup: Setup): boolean {
  if (saved.length >= MOST_SETUPS || saved.some((item) => sameSetup(item.setup, setup))) return false;
  savedCount += 1;
  saved.push({ id: `${Date.now()}-${savedCount}`, setup });
  return true;
}

const compare = createCompare({
  onSet: (id, value) => {
    if (id === "payload") applyField("payload", value);
    if (id === "wind") applyField("wind", value);
    if (id === "height") applyField("cruise-alt", value);
    if (id === "temperature") applyField("temp", value);
    if (id === "reserve") applyField("reserve", value);
    if (id === "energy") applyField(state.profile.propulsion === "electric" ? "battery" : "fuel", value);
    if (id === "speed") {
      state.autoSpeed = false;
      applyField("speed", value);
    }
    schedule();
  },
  onFly: (id) => {
    const found = saved.find((item) => item.id === id);
    if (!found) return;
    const changed = found.setup.profileId !== state.profileId;
    Object.assign(state, takeSetup(found.setup));
    if (changed) globe?.setAircraft(`${import.meta.env.BASE_URL}models/${state.profileId}.glb`);
    view.timeS = 0;
    restS = 0;
    setPlaying(true);
    draw();
    if (view.camera === "overview") globe?.frame();
  },
  onRemove: (id) => {
    const at = saved.findIndex((item) => item.id === id);
    if (at < 0) return;
    saved.splice(at, 1);
    keepSaved("Setup removed.");
  },
});

function showCompare(open: boolean): void {
  if (compareEl.hidden === !open) return;
  if (open) showSettings(false);
  compareEl.hidden = !open;
  required("#app").classList.toggle("comparing", open);
  required("#compare-toggle").setAttribute("aria-expanded", String(open));
  closeSpot();
  if (open) renderCompare();
  if (view.camera === "overview") globe?.frame();
  if (open && innerWidth <= 860) compareEl.scrollIntoView({ behavior: calm ? "auto" : "smooth" });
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
// The explanation page works through the plan on screen.
document.querySelectorAll<HTMLAnchorElement>(".learn a").forEach((link) =>
  link.addEventListener("click", () => {
    if (!current) return;
    sessionStorage.setItem("wing-range-plan", JSON.stringify({ profileId: state.profileId, config: current.config }));
  }),
);
onClick("#settings-toggle", () => showSettings(settingsEl.hidden !== false));
onClick("#settings-close", () => showSettings(false));
onClick("#compare-toggle", () => showCompare(compareEl.hidden !== false));
onClick("#compare-close", () => showCompare(false));
onClick("#save-setup", () => {
  if (addSetup(takeSetup(state))) keepSaved("Saved. Change something and save again to compare.");
  else if (saved.length >= MOST_SETUPS) keepSaved(`The list holds ${MOST_SETUPS} setups. Remove one first.`);
});
onClick("#add-aircraft", () => {
  let added = 0;
  if (addSetup(takeSetup(state))) added += 1;
  for (const { id } of PROFILES) {
    if (id === state.profileId) continue;
    const profile = { ...cloneProfile(profileById(id)), payloadKg: state.profile.payloadKg };
    // Same load and weather, each aircraft at its own normal cruise speed.
    if (addSetup({ ...takeSetup(state), profileId: id, profile, cruiseSpeedMps: profile.cruiseSpeedMps })) added += 1;
  }
  keepSaved(
    added > 0
      ? "Added, with the same payload and weather."
      : saved.length >= MOST_SETUPS
        ? `The list holds ${MOST_SETUPS} setups. Remove one first.`
        : "All three aircraft are already listed.",
  );
});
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
function setCamera(camera: CameraMode): void {
  if (view.camera === camera) return;
  view.camera = camera;
  if (camera === "follow") {
    stopPicking();
    closeSpot();
    if (!view.playing && !calm) setPlaying(true);
  }
  globe?.setCamera(camera);
  syncPanel();
}

onClick("[data-camera]", (button) => {
  if (button.dataset.camera === view.camera && view.camera === "overview") globe?.frame();
  setCamera(button.dataset.camera as CameraMode);
});
onClick("#zoom-in", () => globe?.zoomBy(1 / 1.8));
onClick("#zoom-out", () => globe?.zoomBy(1.8));
onClick("#flat", () => globe?.toggleFlat());
onClick("#north", () => globe?.faceNorth());
onClick("#fit", () => {
  if (view.camera === "overview") globe?.frame();
  else setCamera("overview");
});
const flatButton = required("#flat");
const compass = required("#north svg");
let shownFlat: boolean | null = null;
/** Keep the compass and the 2D/3D button in step with the map. */
function showView(headingDeg: number, flat: boolean): void {
  compass.style.transform = `rotate(${(-headingDeg).toFixed(1)}deg)`;
  if (flat === shownFlat) return;
  shownFlat = flat;
  flatButton.textContent = flat ? "3D" : "2D";
  flatButton.title = flat ? "Tilt the map to see the hills" : "Look straight down, north up";
  flatButton.setAttribute("aria-label", flatButton.title);
}
onClick("[data-pick]", (button) => {
  const name = button.dataset.pick as PinName;
  if (picking === name) stopPicking();
  else startPicking(name);
});
onClick("#picker-cancel", () => stopPicking());
onClick("#swap", () => {
  if (!state.dest) return;
  [state.launch, state.dest] = [state.dest, state.launch];
  [state.launchName, state.destName] = [state.destName, state.launchName];
  state.launchAltAuto = true;
  state.destAltAuto = true;
  view.timeS = 0;
  schedule();
});
onClick("#spot-start", () => {
  const point = spot?.point;
  closeSpot();
  if (!point) return;
  movePin("launch", point);
  if (dropUnrelatedFinish()) startPicking("dest");
});
onClick("#spot-finish", () => {
  const point = spot?.point;
  closeSpot();
  if (!point) return;
  movePin("dest", point);
  if (state.mode === "range") setMode("point");
});
// A held spot belongs to one place on screen, so moving the view lets it go.
for (const kind of ["pointerdown", "wheel"]) {
  required("#map").addEventListener(
    kind,
    () => {
      if (kind === "wheel" || !spot?.held) closeSpot();
    },
    { passive: true },
  );
}

answerEl.addEventListener("click", (event) => {
  const height = (event.target as HTMLElement).closest<HTMLElement>("#fix")?.dataset.height;
  if (!height) return;
  state.cruiseAboveLaunchM = Number(height);
  view.timeS = 0;
  renderSettings();
  schedule();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (spot?.held) closeSpot();
  else if (picking) stopPicking();
  else if (!settingsEl.hidden) showSettings(false);
  else showCompare(false);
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
  const { value } = event.target as HTMLSelectElement;
  view.rate = value === "fit" ? "fit" : Number(value);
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
  onPick: clickMap,
  onHover: hoverSpot,
  onMove: closeSpot,
  onView: showView,
  onDrag: (name, point) => {
    closeSpot();
    movePin(name, point);
  },
  insets: () => {
    const map = required("#map").getBoundingClientRect();
    const right = map.right - required(".steer").getBoundingClientRect().left;
    if (innerWidth <= 860) return { left: 0, right, bottom: 0 };
    return {
      right,
      left: (compareEl.hidden ? required(".panel") : compareEl).getBoundingClientRect().right,
      bottom: map.bottom - required(".flight").getBoundingClientRect().top,
    };
  },
});
globe.setAircraft(`${import.meta.env.BASE_URL}models/${state.profileId}.glb`);
applyTheme();
if (innerWidth > 1280) showCompare(true);
renderChoices();
renderSettings();
setPlaying(view.playing);
// Pin labels are drawn to a canvas, which needs the typeface first.
void document.fonts.load("700 13px B612").finally(() => {
  draw();
  globe?.frame(true);
  requestAnimationFrame(tick);
});
