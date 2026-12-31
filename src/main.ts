import L from "leaflet";
import "./style.css";
import {
  PROFILES,
  buildEnvelope,
  cloneProfile,
  destinationPoint,
  envelopePolygon,
  evaluatePerformance,
  evaluatePointToPoint,
  profileById,
  stillAirCircle,
  type FlightConfig,
  type LatLon,
} from "./physics/index.ts";

type Mode = "range" | "point";
type PlaceTarget = "launch" | "dest";

const launch0: LatLon = { lat: 32.7157, lon: -117.1912 };
const dest0: LatLon = { lat: 32.88, lon: -116.92 };

const state = {
  mode: "range" as Mode,
  place: "launch" as PlaceTarget,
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
};

const mapNode = document.querySelector<HTMLDivElement>("#map");
const controlsNode = document.querySelector<HTMLElement>("#controls");
const metricsNode = document.querySelector<HTMLElement>("#metrics");
const legendNode = document.querySelector<HTMLElement>("#legend");
const hintNode = document.querySelector<HTMLElement>("#map-hint");
if (!mapNode || !controlsNode || !metricsNode || !legendNode || !hintNode) {
  throw new Error("Wing Range layout is missing a required element.");
}
const mapEl = mapNode;
const controlsEl = controlsNode;
const metricsEl = metricsNode;
const legendEl = legendNode;
const hintEl = hintNode;

const map = L.map(mapEl, { zoomControl: true, attributionControl: true }).setView(
  [launch0.lat, launch0.lon],
  9,
);

const street = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 18,
  attribution: "&copy; OpenStreetMap",
});
const satellite = L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
  {
    maxZoom: 18,
    attribution: "Tiles &copy; Esri",
  },
);
street.addTo(map);

const overlay = L.layerGroup().addTo(map);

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

function pinIcon(kind: "launch" | "dest"): L.DivIcon {
  return L.divIcon({
    className: "",
    html: `<div class="${kind}-pin"></div>`,
    iconSize: [16, 16],
    iconAnchor: [8, 8],
  });
}

function rangeColor(rangeM: number, minM: number, maxM: number): string {
  const span = Math.max(maxM - minM, 1);
  const t = Math.min(1, Math.max(0, (rangeM - minM) / span));
  const r = Math.round(240 - t * 170);
  const g = Math.round(120 + t * 70);
  const b = Math.round(70 + t * 90);
  return `rgb(${r} ${g} ${b})`;
}

function draw(): void {
  const config = configFromState();
  const snapshot = evaluatePerformance(config);
  const envelope = buildEnvelope(config, snapshot, 96);
  overlay.clearLayers();

  L.marker([state.launch.lat, state.launch.lon], {
    icon: pinIcon("launch"),
    draggable: true,
    title: "Launch",
  })
    .on("dragend", (event) => {
      const marker = event.target as L.Marker;
      const ll = marker.getLatLng();
      state.launch = { lat: ll.lat, lon: ll.lng };
      render();
    })
    .addTo(overlay);

  if (state.mode === "range") {
    const still = stillAirCircle(state.launch, envelope.stillAirRangeM);
    L.polygon(
      still.map((p) => [p.lat, p.lon] as L.LatLngExpression),
      {
        color: "#d7e2e6",
        weight: 1.5,
        dashArray: "4 5",
        fill: false,
        interactive: false,
      },
    ).addTo(overlay);

    for (let i = 0; i < envelope.samples.length; i += 1) {
      const a = envelope.samples[i];
      const b = envelope.samples[(i + 1) % envelope.samples.length];
      const pa = destinationPoint(state.launch, a.headingDeg, a.oneWayRangeM);
      const pb = destinationPoint(state.launch, b.headingDeg, b.oneWayRangeM);
      L.polygon(
        [
          [state.launch.lat, state.launch.lon],
          [pa.lat, pa.lon],
          [pb.lat, pb.lon],
        ],
        {
          stroke: false,
          fillColor: rangeColor(a.oneWayRangeM, envelope.minOneWayM, envelope.maxOneWayM),
          fillOpacity: 0.38,
          interactive: false,
        },
      ).addTo(overlay);
    }

    const rim = envelopePolygon(state.launch, envelope.samples, "oneWayRangeM");
    L.polygon(
      rim.map((p) => [p.lat, p.lon] as L.LatLngExpression),
      { color: "#3ec6b0", weight: 2, fill: false, interactive: false },
    ).addTo(overlay);

    const ret = envelopePolygon(state.launch, envelope.samples, "returnRangeM");
    L.polygon(
      ret.map((p) => [p.lat, p.lon] as L.LatLngExpression),
      {
        color: "#f0b429",
        weight: 2,
        dashArray: "6 5",
        fill: false,
        interactive: false,
      },
    ).addTo(overlay);
  }

  if (state.dest) {
    L.marker([state.dest.lat, state.dest.lon], {
      icon: pinIcon("dest"),
      draggable: true,
      title: "Destination",
    })
      .on("dragend", (event) => {
        const marker = event.target as L.Marker;
        const ll = marker.getLatLng();
        state.dest = { lat: ll.lat, lon: ll.lng };
        render();
      })
      .addTo(overlay);
  }

  let point = null as ReturnType<typeof evaluatePointToPoint> | null;
  if (state.mode === "point" && state.dest) {
    point = evaluatePointToPoint(config, state.launch, state.dest, snapshot);
    L.polyline(
      [
        [state.launch.lat, state.launch.lon],
        [state.dest.lat, state.dest.lon],
      ],
      {
        color: point.feasible ? "#7dce82" : "#ef6b5a",
        weight: 3,
      },
    ).addTo(overlay);
  }

  if (state.windSpeed > 0.2) {
    const tip = destinationPoint(
      state.launch,
      (state.windFrom + 180) % 360,
      2500 + state.windSpeed * 400,
    );
    L.polyline(
      [
        [state.launch.lat, state.launch.lon],
        [tip.lat, tip.lon],
      ],
      { color: "#8ec8ff", weight: 3 },
    ).addTo(overlay);
  }

  renderMetrics(snapshot, envelope, point);
  renderLegend();
  hintEl.textContent =
    state.mode === "range"
      ? "Click the map to move the launch point. The fill is one-way range; the dashed ring is out-and-back."
      : state.place === "launch"
        ? "Click the map to place the launch point."
        : "Click the map to place the destination.";
}

function renderMetrics(
  snapshot: ReturnType<typeof evaluatePerformance>,
  envelope: ReturnType<typeof buildEnvelope>,
  point: ReturnType<typeof evaluatePointToPoint> | null,
): void {
  const electric = state.profile.propulsion === "electric";
  const remaining = electric
    ? `${Math.max(0, snapshot.usableEnergyWh - snapshot.reservedEnergyWh).toFixed(0)} Wh`
    : `${(state.profile.fuelMassKg * state.profile.usableFraction * (1 - state.reservePct / 100)).toFixed(2)} kg`;

  const cards: Array<[string, string, string]> = [
    ["Still-air range", fmtKm(snapshot.stillAirRangeM), "one way, reserve held"],
    ["Headwind", fmtKm(envelope.headwindRangeM), `${state.windFrom.toFixed(0)}° track`],
    ["Tailwind", fmtKm(envelope.tailwindRangeM), "downwind one way"],
    ["Crosswind", fmtKm(envelope.crosswindRangeM), "abeam the wind"],
    ["Endurance", fmtTime(snapshot.enduranceS), `${snapshot.cruise.speedMps.toFixed(1)} m/s cruise`],
    [
      electric ? "Energy available" : "Fuel available",
      remaining,
      `reserve ${state.reservePct.toFixed(0)}%`,
    ],
  ];

  if (state.mode === "point" && point) {
    cards[0] = [
      point.feasible ? "Reachable" : "Unreachable",
      point.feasible ? fmtTime(point.flightTimeS) : fmtKm(point.shortfallM),
      point.feasible ? "estimated flight time" : "shortfall",
    ];
    cards[1] = ["Track", `${point.bearingDeg.toFixed(0)}°`, fmtKm(point.distanceM)];
    const windNote =
      point.headwindMps >= 0
        ? `headwind ${point.headwindMps.toFixed(1)} m/s`
        : `tailwind ${Math.abs(point.headwindMps).toFixed(1)} m/s`;
    cards[2] = [
      "Ground speed",
      point.groundSpeedMps === null ? "—" : `${point.groundSpeedMps.toFixed(1)} m/s`,
      windNote,
    ];
    cards[3] = [
      "Airspeed",
      `${point.airspeedMps.toFixed(1)} m/s`,
      state.autoSpeed ? "optimized" : "manual",
    ];
    cards[4] = electric
      ? [
          "Energy on arrival",
          `${point.energyRemainingWh.toFixed(0)} Wh`,
          point.feasible ? "includes reserve" : point.limitingFactor,
        ]
      : [
          "Fuel on arrival",
          `${point.fuelRemainingKg.toFixed(2)} kg`,
          point.feasible ? "includes reserve" : point.limitingFactor,
        ];
    cards[5] = [
      "Limit",
      point.feasible ? "None" : point.limitingFactor,
      point.limitingDetail,
    ];
  }

  metricsEl.innerHTML = cards
    .map(
      ([label, value, note]) =>
        `<article class="metric"><span>${label}</span><strong>${value}</strong><em>${note}</em></article>`,
    )
    .join("");
}

function renderLegend(): void {
  if (state.mode === "point") {
    legendEl.innerHTML = `
      <div><i class="swatch" style="background:#7dce82"></i>Reachable path</div>
      <div><i class="swatch" style="background:#ef6b5a"></i>Unreachable path</div>
      <div><i class="swatch" style="background:#8ec8ff"></i>Wind toward</div>
      <div>The line is the great-circle track from launch to destination.</div>
    `;
    return;
  }
  legendEl.innerHTML = `
    <div><i class="swatch" style="background:#3ec6b0"></i>One-way envelope</div>
    <div><i class="swatch" style="background:#f0b429"></i>Out-and-back radius</div>
    <div><i class="swatch" style="background:#d7e2e6"></i>Still-air circle</div>
    <div><i class="swatch" style="background:#8ec8ff"></i>Wind toward</div>
    <div>Fill runs from shorter range (amber) to longer range (teal).</div>
  `;
}

function field(
  id: string,
  label: string,
  unit: string,
  value: number,
  min: number,
  max: number,
  step: number,
): string {
  return `<label class="field"><span>${label}<em>${unit}</em></span><span class="pair"><input type="range" data-sync="${id}" min="${min}" max="${max}" step="${step}" value="${value}" /><input id="${id}" type="number" min="${min}" max="${max}" step="${step}" value="${value}" /></span></label>`;
}

function renderControls(): void {
  const p = state.profile;
  const electric = p.propulsion === "electric";
  controlsEl.innerHTML = `
    <h2>Aircraft</h2>
    <label class="field"><span>Profile</span>
      <select id="profile">${PROFILES.map((profile) => `<option value="${profile.id}" ${profile.id === state.profileId ? "selected" : ""}>${profile.name}</option>`).join("")}</select>
    </label>
    <p class="note">${p.summary}</p>
    ${field("empty", "Empty mass", "kg", p.emptyMassKg, 0.4, 12, 0.05)}
    ${field("payload", "Payload", "kg", p.payloadKg, 0, 4, 0.05)}
    ${
      electric
        ? field("battery", "Battery energy", "Wh", p.batteryWh, 20, 1200, 5)
        : field("fuel", "Fuel mass", "kg", p.fuelMassKg, 0.05, 3, 0.01)
    }
    ${field("speed", "Cruise airspeed", "m/s", state.cruiseSpeedMps, 8, p.maxSpeedMps, 0.1)}
    <label class="check"><input id="auto-speed" type="checkbox" ${state.autoSpeed ? "checked" : ""}/> Optimize airspeed for still-air range</label>
    ${field("reserve", "Reserve", "%", state.reservePct, 0, 50, 1)}
    <h2>Aerodynamics</h2>
    ${field("cd0", "CD0", "", p.cd0, 0.012, 0.08, 0.001)}
    ${field("oswald", "Oswald e", "", p.oswald, 0.45, 0.95, 0.01)}
    ${field("span", "Wingspan", "m", p.wingspanM, 0.8, 4, 0.01)}
    ${field("area", "Wing area", "m²", p.wingAreaM2, 0.15, 1.6, 0.01)}
    ${
      electric
        ? `<label class="check"><input id="derate" type="checkbox" ${state.tempDerate ? "checked" : ""}/> Cold-temperature battery derate</label>`
        : `${field("bsfc", "BSFC", "g/kWh", p.bsfcGPerKwh, 300, 900, 5)}${field("epower", "Engine power", "W", p.enginePowerW, 150, 2500, 10)}`
    }
    <h2>Weather and altitude</h2>
    ${field("wind", "Wind speed", "m/s", state.windSpeed, 0, 22, 0.1)}
    ${field("wind-from", "Wind from", "°", state.windFrom, 0, 359, 1)}
    <div class="row-actions">
      <button type="button" class="chip" data-wind="0,270">Calm</button>
      <button type="button" class="chip" data-wind="6,270">6 m/s west</button>
      <button type="button" class="chip" data-wind="10,320">10 m/s NW</button>
      <button type="button" class="chip" id="live-wind">Current wind</button>
    </div>
    <p class="note" id="wind-status">Wind is a steady vector. Current wind uses Open-Meteo at the launch point when the network is available.</p>
    ${field("launch-alt", "Launch altitude", "m", state.launchAltM, 0, 3500, 10)}
    ${field("cruise-alt", "Cruise altitude", "m", state.cruiseAltM, 0, 4000, 10)}
    ${field("dest-alt", "Destination altitude", "m", state.destAltM, 0, 3500, 10)}
    <label class="check"><input id="isa" type="checkbox" ${state.useIsa ? "checked" : ""}/> Standard atmosphere</label>
    ${field("temp", "Temperature", "°C", state.temperatureC ?? 15, -20, 45, 0.5)}
    ${field("pressure", "Pressure", "hPa", state.pressureHpa ?? 1013, 700, 1050, 1)}
    <h2>Placement</h2>
    <div class="row-actions">
      <button type="button" class="chip ${state.place === "launch" ? "active" : ""}" data-place="launch">Place launch</button>
      <button type="button" class="chip ${state.place === "dest" ? "active" : ""}" data-place="dest">Place destination</button>
    </div>
    <p class="note">Launch ${state.launch.lat.toFixed(4)}, ${state.launch.lon.toFixed(4)}${state.dest ? ` · destination ${state.dest.lat.toFixed(4)}, ${state.dest.lon.toFixed(4)}` : ""}</p>
    <div id="warnings"></div>
    <h2>Profile notes</h2>
    <ul class="sources">${p.sources.map((source) => `<li>${source}</li>`).join("")}</ul>
  `;
  bindControls();
  paintWarnings();
}

function paintWarnings(): void {
  const box = document.querySelector("#warnings");
  if (!box) return;
  const snapshot = evaluatePerformance(configFromState());
  const point =
    state.mode === "point" && state.dest
      ? evaluatePointToPoint(configFromState(), state.launch, state.dest, snapshot)
      : null;
  const lines = snapshot.warnings.map((warning) => `<p class="warn">${warning.message}</p>`);
  lines.unshift(
    `<p class="note">Density altitude ${(snapshot.atmosphere.densityAltitudeM).toFixed(0)} m · ρ ${snapshot.atmosphere.densityKgM3.toFixed(3)} kg/m³ · L/D ${snapshot.cruise.liftToDrag.toFixed(1)} · (L/D)max ${snapshot.bestLd.toFixed(1)} · mass ${snapshot.massKg.toFixed(2)} kg · ground speed still air ${snapshot.cruise.speedMps.toFixed(1)} m/s</p>`,
  );
  if (point && !point.feasible) {
    lines.push(`<p class="warn">${point.limitingDetail}</p>`);
  } else if (point?.feasible) {
    lines.push(`<p class="note status-ok">Destination is inside the reserve-limited reach. ${point.limitingDetail}</p>`);
  }
  box.innerHTML = lines.join("");
}

function readNumber(id: string, fallback: number): number {
  const input = document.querySelector<HTMLInputElement>(`#${id}`);
  const value = input ? Number(input.value) : fallback;
  return Number.isFinite(value) ? value : fallback;
}

function applyField(id: string, value: number): void {
  const profile = state.profile;
  switch (id) {
    case "empty":
      profile.emptyMassKg = value;
      break;
    case "payload":
      profile.payloadKg = value;
      break;
    case "battery":
      profile.batteryWh = value;
      break;
    case "fuel":
      profile.fuelMassKg = value;
      break;
    case "speed":
      state.cruiseSpeedMps = value;
      profile.cruiseSpeedMps = value;
      break;
    case "reserve":
      state.reservePct = value;
      break;
    case "cd0":
      profile.cd0 = value;
      break;
    case "oswald":
      profile.oswald = value;
      break;
    case "span":
      profile.wingspanM = value;
      break;
    case "area":
      profile.wingAreaM2 = value;
      break;
    case "bsfc":
      profile.bsfcGPerKwh = value;
      break;
    case "epower":
      profile.enginePowerW = value;
      break;
    case "wind":
      state.windSpeed = value;
      break;
    case "wind-from":
      state.windFrom = value;
      break;
    case "launch-alt":
      state.launchAltM = value;
      break;
    case "cruise-alt":
      state.cruiseAltM = value;
      break;
    case "dest-alt":
      state.destAltM = value;
      break;
    case "temp":
      state.temperatureC = value;
      state.useIsa = false;
      break;
    case "pressure":
      state.pressureHpa = value;
      state.useIsa = false;
      break;
    default:
      break;
  }
}

function bindControls(): void {
  controlsEl.querySelectorAll<HTMLInputElement>("input[data-sync]").forEach((slider) => {
    slider.addEventListener("input", () => {
      const id = slider.dataset.sync;
      if (!id) return;
      const number = document.querySelector<HTMLInputElement>(`#${id}`);
      if (number) number.value = slider.value;
      applyField(id, Number(slider.value));
      draw();
      paintWarnings();
    });
  });

  controlsEl.querySelectorAll<HTMLInputElement>("input[type=number]").forEach((input) => {
    const commit = () => {
      applyField(input.id, readNumber(input.id, Number(input.value)));
      const slider = controlsEl.querySelector<HTMLInputElement>(`input[data-sync="${input.id}"]`);
      if (slider) slider.value = input.value;
      draw();
      paintWarnings();
    };
    input.addEventListener("input", commit);
    input.addEventListener("change", () => {
      commit();
      if (input.id === "temp" || input.id === "pressure") {
        const isa = document.querySelector<HTMLInputElement>("#isa");
        if (isa) isa.checked = false;
      }
    });
  });

  document.querySelector("#profile")?.addEventListener("change", (event) => {
    const id = (event.target as HTMLSelectElement).value;
    state.profileId = id;
    state.profile = cloneProfile(profileById(id));
    state.cruiseSpeedMps = state.profile.cruiseSpeedMps;
    renderControls();
    draw();
  });

  document.querySelector("#auto-speed")?.addEventListener("change", (event) => {
    state.autoSpeed = (event.target as HTMLInputElement).checked;
    draw();
    paintWarnings();
  });
  document.querySelector("#derate")?.addEventListener("change", (event) => {
    state.tempDerate = (event.target as HTMLInputElement).checked;
    draw();
    paintWarnings();
  });
  document.querySelector("#isa")?.addEventListener("change", (event) => {
    state.useIsa = (event.target as HTMLInputElement).checked;
    draw();
    paintWarnings();
  });

  controlsEl.querySelectorAll<HTMLButtonElement>("[data-wind]").forEach((button) => {
    button.addEventListener("click", () => {
      const [speed, from] = (button.dataset.wind ?? "0,0").split(",").map(Number);
      state.windSpeed = speed;
      state.windFrom = from;
      renderControls();
      draw();
    });
  });

  controlsEl.querySelectorAll<HTMLButtonElement>("[data-place]").forEach((button) => {
    button.addEventListener("click", () => {
      state.place = button.dataset.place === "dest" ? "dest" : "launch";
      if (state.place === "dest") state.mode = "point";
      syncModeButtons();
      renderControls();
      draw();
    });
  });

  document.querySelector("#live-wind")?.addEventListener("click", () => {
    void loadLiveWind();
  });
}

async function loadLiveWind(): Promise<void> {
  const status = document.querySelector("#wind-status");
  if (status) status.textContent = "Fetching current wind…";
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${state.launch.lat}&longitude=${state.launch.lon}&current=wind_speed_10m,wind_direction_10m,temperature_2m,surface_pressure&wind_speed_unit=ms`;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Weather request failed (${response.status})`);
    const data = (await response.json()) as {
      current?: {
        wind_speed_10m?: number;
        wind_direction_10m?: number;
        temperature_2m?: number;
        surface_pressure?: number;
      };
    };
    const current = data.current;
    if (!current || current.wind_speed_10m === undefined || current.wind_direction_10m === undefined) {
      throw new Error("Weather response did not include wind.");
    }
    state.windSpeed = current.wind_speed_10m;
    state.windFrom = current.wind_direction_10m;
    if (current.temperature_2m !== undefined) state.temperatureC = current.temperature_2m;
    if (current.surface_pressure !== undefined) state.pressureHpa = current.surface_pressure;
    renderControls();
    draw();
    const again = document.querySelector("#wind-status");
    if (again) {
      again.textContent = `Open-Meteo 10 m wind ${state.windSpeed.toFixed(1)} m/s from ${state.windFrom.toFixed(0)}°. Temperature and pressure were filled but standard atmosphere stays on until you turn it off.`;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Weather lookup failed.";
    if (status) status.textContent = `${message} Preset and manual wind still work.`;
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

function render(): void {
  renderControls();
  draw();
}

map.on("click", (event: L.LeafletMouseEvent) => {
  const point = { lat: event.latlng.lat, lon: event.latlng.lng };
  if (state.mode === "range" || state.place === "launch") state.launch = point;
  else state.dest = point;
  render();
});

document.querySelector("#mode-range")?.addEventListener("click", () => {
  state.mode = "range";
  state.place = "launch";
  syncModeButtons();
  render();
});
document.querySelector("#mode-point")?.addEventListener("click", () => {
  state.mode = "point";
  state.place = "dest";
  if (!state.dest) state.dest = { ...dest0 };
  syncModeButtons();
  render();
});

document.querySelector("#basemap-toggle")?.addEventListener("click", (event) => {
  state.satellite = !state.satellite;
  if (state.satellite) {
    map.removeLayer(street);
    satellite.addTo(map);
  } else {
    map.removeLayer(satellite);
    street.addTo(map);
  }
  (event.currentTarget as HTMLButtonElement).textContent = state.satellite ? "Street" : "Satellite";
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

const about = document.querySelector<HTMLDialogElement>("#about-dialog");
document.querySelector("#about-toggle")?.addEventListener("click", () => about?.showModal());

window.addEventListener("resize", () => map.invalidateSize());

render();
setTimeout(() => map.invalidateSize(), 50);

