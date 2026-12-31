import {
  PROFILES,
  aspectRatio,
  bestLd,
  evaluatePerformance,
  factorsFor,
  rangeOf,
  sweep,
  type DroneProfile,
  type FlightConfig,
} from "../physics/index.ts";
import { NAMES, aircraftPicker, km, linePath, n, need, plainDay, planFromApp } from "./common.ts";

let id = planFromApp()?.profileId ?? "x8-electric";
const home = (config: FlightConfig) => rangeOf(config, null).homeM;
const isFuel = (p: DroneProfile) => p.propulsion === "fuel";

const CHARACTER: Record<string, string> = {
  "x8-electric":
    "The Skywalker X8 is a flying wing: no tail and no separate body, so almost everything that touches the air also makes lift. That keeps drag low for its size and leaves a large bay for batteries and cameras. The wide wing carries weight at low speed. Without a tail or flaps it cannot lift as hard before it stalls as a more conventional aircraft can.",
  "x8-fuel":
    "This is the same X8 wing with a small piston engine in place of the motor and battery. Fuel holds far more energy per kilogram than a battery, even after the engine wastes most of it, so it flies much further. The price is a heavier airframe, a less efficient propeller setup, more drag from the engine, and power that fades in thin air.",
  "compact-electric":
    "This is a smaller foam aircraft, included for contrast. It stands for a typical 1.6 m design and is not a specific product. It weighs less than half as much as the X8, so it needs less power, but it also carries less than half the energy.",
};

/** Each characteristic: what it means, how to read it, and where the number came from. */
interface Spec {
  name: string;
  means: string;
  value: (p: DroneProfile, config: FlightConfig) => string;
  from: "maker" | "estimate" | "worked" | ((p: DroneProfile) => "maker" | "estimate");
}
const listed = (p: DroneProfile) => (p.id.startsWith("x8") ? "maker" : "estimate") as "maker" | "estimate";
const GROUPS: Array<[string, Spec[]]> = [
  ["Size and shape", [
    { name: "Wingspan", means: "Tip to tip. A longer wing pays less drag for its lift.", value: (p) => `${n(p.wingspanM, 2)} m`, from: listed },
    { name: "Wing area", means: "More area flies slower and carries more, but adds drag at speed.", value: (p) => `${n(p.wingAreaM2, 2)} m²`, from: listed },
    { name: "Aspect ratio", means: "Span squared ÷ area. How long and narrow the wing is.", value: (p) => n(aspectRatio(p.wingspanM, p.wingAreaM2)), from: "worked" },
    { name: "Shape drag, CD0", means: "Resistance from the body, wing skin, camera and gaps.", value: (p) => n(p.cd0, 3), from: "estimate" },
    { name: "Oswald efficiency, e", means: "How close the wing comes to a perfect one, up to 1.", value: (p) => n(p.oswald, 2), from: "estimate" },
    { name: "Highest lift coefficient", means: "How hard the wing can work before it stalls.", value: (p) => n(p.clMax, 2), from: "estimate" },
    { name: "Best lift for each unit of drag", means: "The furthest it could glide for each metre of height.", value: (p) => n(bestLd(p.cd0, p.oswald, aspectRatio(p.wingspanM, p.wingAreaM2))), from: "worked" },
  ]],
  ["Weight", [
    { name: "Empty weight", means: "Airframe, motor or engine, servos and electronics.", value: (p) => `${n(p.emptyMassKg, 2)} kg`, from: "estimate" },
    { name: "Standard payload", means: "Camera or cargo. You set this.", value: (p) => `${n(p.payloadKg, 2)} kg`, from: "estimate" },
    { name: "Battery or fuel weight", means: "The energy it carries, as weight.", value: (_, c) => `${n(evaluatePerformance(c).energyMassKg, 2)} kg`, from: "worked" },
    { name: "Total weight", means: "All of it at take-off.", value: (_, c) => `${n(evaluatePerformance(c).massKg, 2)} kg`, from: "worked" },
    { name: "Weight warning", means: "The planner warns above this, but still flies.", value: (p) => `${n(p.recommendedMassKg)} kg`, from: "estimate" },
  ]],
  ["Energy and power", [
    { name: "Energy on board", means: "Battery capacity or fuel load.", value: (p) => (isFuel(p) ? `${n(p.fuelMassKg, 2)} kg fuel` : `${n(p.batteryWh, 0)} Wh`), from: "estimate" },
    { name: "Usable share", means: "How much of it can be used safely.", value: (p) => `${n(p.usableFraction * 100, 0)}%`, from: "estimate" },
    { name: "Battery energy per kilogram", means: "Decides how heavy the battery is.", value: (p) => (isFuel(p) ? "none" : `${n(p.batteryWhPerKg, 0)} Wh/kg`), from: "estimate" },
    { name: "Propeller efficiency", means: "Share of shaft power that pushes the aircraft.", value: (p) => `${n(p.propEfficiency * 100, 0)}%`, from: "estimate" },
    { name: "Motor and controller efficiency", means: "Share of battery power that reaches the shaft.", value: (p) => (isFuel(p) ? "none" : `${n(p.motorEscEfficiency * 100, 0)}%`), from: "estimate" },
    { name: "Fuel burn, BSFC", means: "Fuel for each kilowatt-hour at the shaft.", value: (p) => (isFuel(p) ? `${n(p.bsfcGPerKwh, 0)} g/kWh` : "none"), from: "estimate" },
    { name: "Most power", means: "Battery power for the motor, or engine shaft power at sea level.", value: (p) => `${n(isFuel(p) ? p.enginePowerW : p.maxElectricPowerW, 0)} W`, from: "estimate" },
    { name: "Electronics", means: "Autopilot, radio and camera, all flight long.", value: (p) => `${n(p.hotelPowerW, 0)} W`, from: "estimate" },
  ]],
  ["In flight", [
    { name: "Normal airspeed", means: "Where the planner starts. The X8 is listed at 18 to 19.4 m/s.", value: (p) => `${n(p.cruiseSpeedMps)} m/s`, from: listed },
    { name: "Stall speed", means: "It cannot fly slower than this at standard weight.", value: (_, c) => `${n(evaluatePerformance(c).cruise.stallSpeedMps)} m/s`, from: "worked" },
    { name: "Fastest airspeed", means: "The highest the planner will use.", value: (p) => `${n(p.maxSpeedMps)} m/s`, from: "estimate" },
    { name: "Climb rate", means: "Height gained each second, if power allows.", value: (p) => `${n(p.climbRateMps)} m/s`, from: "estimate" },
  ]],
];
const TAG = { maker: "Maker", estimate: "Estimate", worked: "Worked out" };

function drawTornado(): void {
  const base = home(plainDay(id));
  const { profile } = plainDay(id);
  const more = (key: keyof DroneProfile) => plainDay(id, { [key]: (profile[key] as number) * 1.1 });
  const airspeed = { ...plainDay(id), cruiseSpeedMps: profile.cruiseSpeedMps * 1.1 };
  const rows: Array<[string, FlightConfig]> = [
    ["Airspeed", airspeed],
    ["Shape drag", more("cd0")],
    ["Wing area", more("wingAreaM2")],
    ["Wingspan", more("wingspanM")],
    ["Propeller efficiency", more("propEfficiency")],
    ["Empty weight", more("emptyMassKg")],
    ["Payload", more("payloadKg")],
    ["Electronics power", more("hotelPowerW")],
    ...((isFuel(profile)
      ? [["Fuel load", more("fuelMassKg")], ["Fuel burn, BSFC", more("bsfcGPerKwh")]]
      : [["Battery size", more("batteryWh")], ["Motor efficiency", more("motorEscEfficiency")]]) as Array<[string, FlightConfig]>),
  ];
  const changes = rows
    .map(([name, config]) => ({ name, change: home(config) / base - 1 }))
    .sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
  const most = Math.abs(changes[0].change);
  need("#matters-intro").textContent =
    `Each bar makes one characteristic of the ${NAMES[id]} 10% larger, leaves the rest alone, and shows what happens to its ${km(base)} there-and-back range. The longest bars are the numbers most worth getting right.`;
  need("#tornado").innerHTML = `<div class="tornado">${changes
    .map(({ name, change }) => {
      const share = (Math.abs(change) / most) * 30;
      const side = change >= 0 ? "more" : "less";
      const text = `${change >= 0 ? "+" : "−"}${n(Math.abs(change) * 100)}%`;
      return `<div><span>${name}</span><p><i class="${side}" style="width:${share}%"></i><b style="${change >= 0 ? "left" : "right"}:calc(${50 + share}% + 7px)">${text}</b></p></div>`;
    })
    .join("")}</div>`;
}

function drawSpeed(): void {
  const config = plainDay(id);
  const factor = factorsFor(config).find((item) => item.id === "speed");
  if (!factor) return;
  const points = sweep(factor, null, 121);
  const flying = points.filter((point) => !point.reason);
  const best = flying.reduce((a, b) => (b.homeM > a.homeM ? b : a));
  const now = rangeOf(config, null);
  const stall = evaluatePerformance(config).cruise.stallSpeedMps;
  need("#speed-intro").textContent =
    `At its normal ${n(config.cruiseSpeedMps)} m/s this aircraft reaches ${km(now.homeM)} and back in still air. At ${n(best.value)} m/s it would reach ${km(best.homeM)}. Slower is not always better: near the stall speed of ${n(stall)} m/s there is no margin for gusts, and any headwind takes a bigger share of a low speed. The planner can pick the best speed for your wind, and it stays at least 20% above the stall.`;

  const [w, h, left, right, top, bottom] = [780, 300, 44, 16, 28, 44];
  const step = best.homeM > 120_000 ? 50 : best.homeM > 50_000 ? 20 : 10;
  const highest = Math.ceil(best.homeM / 1000 / step) * step;
  const x = (v: number) => left + ((v - factor.min) / (factor.max - factor.min)) * (w - left - right);
  const y = (metres: number) => h - bottom - (metres / 1000 / highest) * (h - top - bottom);
  const marks = Array.from({ length: 40 }, (_, i) => i * 5).filter((v) => v >= factor.min && v <= factor.max);
  const svg = need<SVGSVGElement>("#speed-chart");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  svg.setAttribute("aria-label", `Range against airspeed, highest at ${n(best.value)} metres per second.`);
  svg.innerHTML = `
    ${Array.from({ length: highest / step + 1 }, (_, i) => i * step).map((r) => `<line class="grid" x1="${left}" x2="${w - right}" y1="${y(r * 1000)}" y2="${y(r * 1000)}"/><text x="${left - 8}" y="${y(r * 1000) + 4}" text-anchor="end">${r}</text>`).join("")}
    <text x="0" y="12">km</text>
    <rect class="band" x="${left}" y="${top}" width="${x(stall) - left}" height="${h - top - bottom}"/>
    ${marks.map((v) => `<text x="${x(v)}" y="${h - bottom + 18}" text-anchor="middle">${v}</text>`).join("")}
    <text x="${(left + w - right) / 2}" y="${h - 4}" text-anchor="middle">Airspeed, m/s</text>
    <line class="best" x1="${x(best.value)}" x2="${x(best.value)}" y1="${top}" y2="${h - bottom}"/>
    <text x="${x(best.value)}" y="${top - 8}" text-anchor="middle">Furthest, ${n(best.value)} m/s</text>
    <line class="mark" x1="${x(config.cruiseSpeedMps)}" x2="${x(config.cruiseSpeedMps)}" y1="${top}" y2="${h - bottom}"/>
    <text class="strong" x="${x(config.cruiseSpeedMps)}" y="${top - 8}" text-anchor="middle">Normal, ${n(config.cruiseSpeedMps)} m/s</text>
    <path class="shape" d="${linePath(flying.map((point) => [x(point.value), y(point.homeM)]))}"/>
    <circle cx="${x(config.cruiseSpeedMps)}" cy="${y(now.homeM)}" r="6"/>
    <g id="hover" visibility="hidden"><circle r="5"/><text class="strong"></text></g>`;
  svg.onpointermove = (event) => {
    const box = svg.getBoundingClientRect();
    const value = factor.min + ((((event.clientX - box.left) / box.width) * w - left) / (w - left - right)) * (factor.max - factor.min);
    const near = flying.reduce((a, b) => (Math.abs(b.value - value) < Math.abs(a.value - value) ? b : a));
    const mark = need<SVGGElement>("#hover");
    mark.setAttribute("visibility", "visible");
    mark.setAttribute("transform", `translate(${x(near.value)} ${y(near.homeM)})`);
    const text = mark.querySelector("text") as SVGTextElement;
    text.textContent = `${km(near.homeM)} at ${n(near.value)} m/s`;
    text.setAttribute("text-anchor", x(near.value) > w * 0.7 ? "end" : "start");
    text.setAttribute("x", x(near.value) > w * 0.7 ? "-10" : "10");
    text.setAttribute("y", "24");
  };
  svg.onpointerleave = () => need("#hover").setAttribute("visibility", "hidden");
}

function drawWeight(): void {
  const at = (payloadKg: number) => {
    const config = plainDay(id, { payloadKg });
    return { snapshot: evaluatePerformance(config), range: rangeOf(config, null) };
  };
  const light = at(0);
  const heavy = at(2);
  const lost = 1 - heavy.range.homeM / light.range.homeM;
  need("#weight-intro").textContent =
    `Weight only adds to lift drag, and at normal airspeed most of the drag comes from shape. So 2 kg of payload costs this aircraft ${n(lost * 100, 0)}% of its range. The bigger effect is on safety: the stall speed rises from ${n(light.snapshot.cruise.stallSpeedMps)} to ${n(heavy.snapshot.cruise.stallSpeedMps)} m/s, which leaves less room to slow down for extra range.`;
  need("#weight-rows").innerHTML = [0, 0.5, 1, 1.5, 2, 2.5]
    .map((payloadKg) => {
      const { snapshot, range } = at(payloadKg);
      const watts = isFuel(plainDay(id).profile) ? snapshot.cruise.shaftPowerW : snapshot.cruise.electricPowerW;
      return `<tr><th>${n(payloadKg)} kg</th><td>${n(snapshot.massKg, 2)} kg</td><td>${n(snapshot.cruise.stallSpeedMps)} m/s</td><td>${n(watts, 0)} W</td><td><b>${range.reason ? "Cannot fly" : km(range.homeM)}</b></td></tr>`;
    })
    .join("");
}

function drawSpecs(): void {
  const mark = (p: DroneProfile) => (p.id === id ? ' class="on"' : "");
  need("#spec-head").innerHTML = `<tr><th></th>${PROFILES.map((p) => `<th${mark(p)}>${NAMES[p.id]}</th>`).join("")}<th>Where it comes from</th></tr>`;
  need("#spec-rows").innerHTML = GROUPS.map(
    ([group, specs]) =>
      `<tr class="group"><th colspan="5">${group}</th></tr>` +
      specs
        .map(({ name, means, value, from }) => {
          const kinds = typeof from === "function" ? [...new Set(PROFILES.map(from))] : [from];
          const tags = kinds
            .map((kind) => `<b class="tag ${kind}">${TAG[kind]}</b>${kinds.length > 1 ? (kind === "maker" ? " X8" : " compact") : ""}`)
            .join("<br>");
          return `<tr><th><b>${name}</b><span>${means}</span></th>${PROFILES.map((p) => `<td${mark(p)}>${value(p, plainDay(p.id))}</td>`).join("")}<td>${tags}</td></tr>`;
        })
        .join(""),
  ).join("");
}

function drawTrust(): void {
  const { profile } = plainDay(id);
  const cases: Array<[number, string]> = id.startsWith("x8")
    ? [
        [0.02, "A clean airframe, as in a wind tunnel"],
        [profile.cd0, "What the planner uses"],
        [0.058, "The high figure noted from X8 flight tests"],
      ]
    : [
        [profile.cd0 * 0.75, "A quarter cleaner"],
        [profile.cd0, "What the planner uses"],
        [profile.cd0 * 1.5, "Half as much again, with a bulky camera"],
      ];
  const reach = cases.map(([cd0]) => home(plainDay(id, { cd0 })));
  need("#trust-intro").textContent =
    `Shape drag is the least certain number here, and it changes range a lot. For the ${NAMES[id]} the plausible values below run from ${km(Math.min(...reach))} to ${km(Math.max(...reach))} there and back.${
      id.startsWith("x8")
        ? " The low and high figures were noted from published X8 research when this app was built. We have not been able to confirm those two numbers against the papers."
        : " This is not a real product, so there are no measurements to compare with."
    }`;
  need("#trust-rows").innerHTML = cases
    .map(([cd0, meaning]) => {
      const range = rangeOf(plainDay(id, { cd0 }), null);
      const used = cd0 === profile.cd0;
      return `<tr><th>${n(cd0, 3)}</th><td>${used ? `<b>${meaning}</b>` : meaning}</td><td><b>${km(range.homeM)}</b></td><td>${km(range.oneWayM)}</td></tr>`;
    })
    .join("");
}

function draw(): void {
  const config = plainDay(id);
  const range = rangeOf(config, null);
  const snapshot = evaluatePerformance(config);
  need("#result").innerHTML = `<div><span>There and back, still air</span><b>${km(range.homeM)}</b></div><div><span>One way</span><b>${km(range.oneWayM)}</b></div><div><span>Total weight</span><b>${n(snapshot.massKg)} kg</b></div><div><span>Stall speed</span><b>${n(snapshot.cruise.stallSpeedMps)} m/s</b></div>`;
  const listedLimit = id === "x8-electric"
    ? ` The maker's manual gives a take-off weight of 3.2 kg. This version weighs ${n(snapshot.massKg)} kg because of its large ${n(config.profile.batteryWh, 0)} Wh battery, so it is a heavy long-range build, not the aircraft as sold.`
    : "";
  need("#character").textContent = CHARACTER[id] + listedLimit;
  drawTornado();
  drawSpeed();
  drawWeight();
  drawSpecs();
  drawTrust();
}

aircraftPicker(id, (next) => {
  id = next;
  draw();
});
draw();
