import {
  G0,
  GENERATOR_EFFICIENCY,
  dragCoefficient,
  aspectRatio,
  evaluateCruise,
  evaluatePerformance,
  profileById,
  cloneProfile,
  rangeOf,
  trackGroundSpeed,
  usableBudget,
  type FlightConfig,
} from "../physics/index.ts";
import { aircraftPicker, eq, frac, km, linePath, n, need, plainDay, planFromApp, root, sub, sup, time } from "./common.ts";

const fromApp = planFromApp();
let config: FlightConfig = fromApp?.config ?? { ...plainDay("x8-electric"), wind: { speedMps: 4, fromDeg: 270 } };
let profileId = fromApp?.profileId ?? "x8-electric";
// The page explains one chosen speed, so automatic speed is resolved to the value it picked.
if (config.autoSpeed) {
  config = { ...config, cruiseSpeedMps: evaluatePerformance(config).cruise.speedMps, autoSpeed: false };
}
need("#origin").textContent = fromApp
  ? "These started as the numbers from your plan. Changes here do not change it."
  : "These are the standard aircraft in a light wind. Open this page from the planner to see your own plan worked through.";

interface Line {
  formula: string;
  numbers: string;
}
interface Step {
  title: string;
  words: string[];
  lines: Line[];
  figure?: string;
  aside?: string;
}

const SLIDERS = [
  { label: "Payload", unit: "kg", min: 0, max: 2.5, step: 0.05, digits: 2,
    get: () => config.profile.payloadKg,
    set: (payloadKg: number) => (config = { ...config, profile: { ...config.profile, payloadKg } }) },
  { label: "Airspeed", unit: "m/s", min: 8, max: 28, step: 0.5, digits: 1,
    get: () => config.cruiseSpeedMps,
    set: (cruiseSpeedMps: number) => (config = { ...config, cruiseSpeedMps }) },
  { label: "Wind", unit: "m/s", min: 0, max: 20, step: 0.5, digits: 1,
    get: () => config.wind.speedMps,
    set: (speedMps: number) => (config = { ...config, wind: { ...config.wind, speedMps } }) },
  { label: "Cruise height", unit: "m", min: 20, max: 3000, step: 10, digits: 0,
    get: () => config.cruiseAltM - config.launchAltM,
    set: (up: number) => (config = { ...config, cruiseAltM: config.launchAltM + up }) },
];

function steps(): Step[] {
  const { profile: p } = config;
  const s = evaluatePerformance(config);
  const { cruise: c, plan, atmosphere: air } = s;
  const electric = p.propulsion === "electric";
  const v = c.speedMps;
  const weightN = s.massKg * G0;
  const ar = aspectRatio(p.wingspanM, p.wingAreaM2);
  const budget = usableBudget(config, air.temperatureK - 273.15);
  const amount = (value: number) => (electric ? `${n(value, 0)} Wh` : `${n(value * 1000, 0)} g`);
  const store = electric ? p.batteryWh : p.fuelMassKg;
  const climbM = config.cruiseAltM - config.launchAltM;
  const climbS = plan.climbRateMps > 0 ? climbM / plan.climbRateMps : 0;
  const descentS = climbM / plan.sinkRateMps;
  const climbUse = plan.climbPerS * climbS;
  const descentUse = plan.descentPerS * descentS;
  const cruiseBudget = Math.max(0, plan.available - climbUse - descentUse);
  const cruiseS = plan.cruiseTimeS(cruiseBudget);
  const into = trackGroundSpeed(v, config.wind, config.wind.fromDeg).groundSpeedMps ?? 0;
  const withIt = trackGroundSpeed(v, config.wind, (config.wind.fromDeg + 180) % 360).groundSpeedMps ?? 0;
  const across = trackGroundSpeed(v, config.wind, (config.wind.fromDeg + 90) % 360).groundSpeedMps;
  const range = rangeOf(config, null);
  const stop = s.blocked ? `<b>Cannot fly.</b> ${s.blockReason}` : "";
  const W = sub("m", "total") + "<mi>g</mi>";

  return [
    {
      title: "Add up the weight",
      words: [
        electric
          ? "Everything on board counts. The battery's weight follows from its energy, so a bigger battery adds range and weight together."
          : "Everything on board counts, including full fuel. The aircraft gets lighter as the fuel burns.",
      ],
      lines: [
        ...(electric
          ? [{ formula: eq(sub("m", "battery"), "=", frac([sub("E", "battery")], [sub("e", "pack")])),
               numbers: `${n(p.batteryWh, 0)} Wh ÷ ${n(p.batteryWhPerKg, 0)} Wh per kg = <b>${n(s.energyMassKg, 2)} kg</b>` }]
          : []),
        { formula: eq(sub("m", "total"), "=", sub("m", "empty"), "+", sub("m", "payload"), "+", sub("m", electric ? "battery" : "fuel")),
          numbers: `${n(p.emptyMassKg, 2)} + ${n(p.payloadKg, 2)} + ${n(s.energyMassKg, 2)} = <b>${n(s.massKg, 2)} kg</b>` },
      ],
    },
    {
      title: "Find how thick the air is",
      words: [
        "Air gets thinner with height and with heat. Thin air holds a wing up less, so the aircraft must fly faster or work the wing harder. Unless you type your own weather, the numbers come from the standard atmosphere.",
      ],
      lines: [
        { formula: eq("T", "=", "288.15", "−", "0.0065", "·", "h"),
          numbers: config.temperatureC === null
            ? `At ${n(config.cruiseAltM, 0)} m above sea level: <b>${n(air.temperatureK - 273.15)} °C</b>`
            : `Set by you: <b>${n(air.temperatureK - 273.15)} °C</b>` },
        { formula: eq("p", "=", "101325", "·", sup(`<mrow><mo>(</mo>${frac(["T"], ["288.15"])}<mo>)</mo></mrow>`, "5.256")),
          numbers: `${config.pressureHpa === null ? "Pressure" : "Pressure, set by you"}: <b>${n(air.pressurePa / 100, 0)} hPa</b>` },
        { formula: eq("ρ", "=", frac(["p"], ["R", "T"])),
          numbers: `Density: <b>${n(air.densityKgM3, 3)} kg per m³</b>, ${n(air.densityRatio * 100, 0)}% of standard sea-level air` },
      ],
      aside: `Temperatures in the equations are in kelvin, which is Celsius plus 273.15.`,
    },
    {
      title: "Hold the weight up",
      words: [
        "In level flight the wing's lift equals the weight. The lift coefficient says how hard each square metre of wing is working. Flying slowly makes it work harder.",
        "Every wing has a limit. Below the stall speed it cannot hold the weight, and the planner refuses to fly.",
      ],
      lines: [
        { formula: eq(sub("C", "L"), "=", frac(["2", W], ["ρ", sup("V", "2"), "S"])),
          numbers: `2 × ${n(weightN)} N ÷ (${n(air.densityKgM3, 3)} × ${n(v)}² × ${n(p.wingAreaM2, 2)}) = <b>${n(c.cl, 2)}</b>` },
        { formula: eq(sub("V", "stall"), "=", root(frac(["2", W], ["ρ", "S", sub("C", "L,max")]))),
          numbers: `With a limit of ${n(p.clMax, 2)}: <b>${n(c.stallSpeedMps)} m/s</b>. You are flying at ${n(v)} m/s` },
      ],
    },
    {
      title: "Work out the drag",
      words: [
        "Drag has two parts. Shape drag comes from pushing the body through the air and grows quickly with speed. Lift drag is the price of holding the weight up, and it is worst at low speed. A long, narrow wing pays less of it.",
        "Added together they make a valley. Near the bottom, flying takes the least power.",
      ],
      lines: [
        { formula: eq(sub("C", "D"), "=", sub("C", "D0"), "+", frac([sup(sub("C", "L"), "2")], ["π", "e", "AR"])),
          numbers: `${n(p.cd0, 3)} + ${n(c.cl, 2)}² ÷ (π × ${n(p.oswald, 2)} × ${n(ar)}) = <b>${n(dragCoefficient(c.cl, p.cd0, p.oswald, ar), 4)}</b>` },
        { formula: eq("D", "=", frac(["1"], ["2"]), "ρ", sup("V", "2"), "S", sub("C", "D")),
          numbers: `<b>${n(c.dragN, 2)} N</b>. The aircraft gets ${n(c.liftToDrag)} N of lift for each newton of drag` },
      ],
      figure: powerFigure(s.massKg, air.densityKgM3, c.stallSpeedMps),
    },
    {
      title: electric ? "Turn drag into battery power" : "Turn drag into fuel burn",
      words: [
        electric
          ? "Power is drag times speed. The propeller, motor and speed controller each waste some, so the battery has to supply more. The autopilot, radio and camera take a steady amount on top."
          : "Power is drag times speed. The propeller wastes some, and the engine also drives a generator for the electronics. Fuel burn follows from the shaft power.",
      ],
      lines: [
        { formula: eq(sub("P", "air"), "=", "D", "V"), numbers: `${n(c.dragN, 2)} N × ${n(v)} m/s = <b>${n(c.aeroPowerW, 0)} W</b>` },
        electric
          ? { formula: eq(sub("P", "battery"), "=", frac([sub("P", "air")], [sub("η", "prop"), sub("η", "motor")]), "+", sub("P", "electronics")),
              numbers: `${n(c.aeroPowerW, 0)} ÷ (${n(p.propEfficiency, 2)} × ${n(p.motorEscEfficiency, 2)}) + ${n(p.hotelPowerW, 0)} = <b>${n(c.electricPowerW, 0)} W</b>` }
          : { formula: eq(sub("P", "shaft"), "=", frac([sub("P", "air")], [sub("η", "prop")]), "+", frac([sub("P", "electronics")], [sub("η", "generator")])),
              numbers: `${n(c.aeroPowerW, 0)} ÷ ${n(p.propEfficiency, 2)} + ${n(p.hotelPowerW, 0)} ÷ ${n(GENERATOR_EFFICIENCY, 1)} = <b>${n(c.shaftPowerW, 0)} W</b>` },
        ...(electric
          ? []
          : [{ formula: eq("fuel burn", "=", "BSFC", "×", sub("P", "shaft")),
               numbers: `${n(p.bsfcGPerKwh, 0)} g per kWh × ${n(c.shaftPowerW / 1000, 3)} kW = <b>${n(c.fuelFlowKgS * 3_600_000, 0)} g per hour</b> at take-off weight` }]),
      ],
      aside: electric
        ? `The motor can deliver ${n(c.powerAvailableW, 0)} W at the shaft. If cruise needs more than that, the planner refuses.`
        : `An engine breathes less in thin air. At this height it can give ${n(c.powerAvailableW, 0)} W of its ${n(p.enginePowerW, 0)} W, from the Gagg–Ferrar rule: (density ratio − 0.117) ÷ 0.883.`,
    },
    {
      title: "See how much energy may be used",
      words: [
        `Not all of the ${electric ? "battery" : "tank"} is usable. ${electric ? "Draining a battery flat damages it, and cold makes it weaker: 1.2% less for each degree below 15 °C, down to 55% at worst. " : "Some fuel always stays in the tank and lines. "}Your reserve is then set aside and never counted as range.`,
      ],
      lines: [
        { formula: eq(sub("E", "available"), "=", "E", "×", "usable", ...(electric ? ["×", "cold"] : []), "×", "(", "1", "−", "reserve", ")"),
          numbers: `${amount(store)} × ${n(p.usableFraction, 2)}${electric ? ` × ${n(budget.tempFactor, 2)}` : ""} × ${n(1 - config.reserveFraction, 2)} = <b>${amount(budget.available)}</b>` },
      ],
      figure: s.blocked
        ? undefined
        : energyFigure(
            [
              ["climb", "Climb", climbUse],
              ["cruise", "Cruise", cruiseBudget],
              ["descent", "Descent", descentUse],
              ["reserve", "Reserve", budget.reserved],
              ["unused", electric ? "Left in the battery or lost to cold" : "Left in the tank", store - budget.usable],
            ],
            amount,
          ),
    },
    {
      title: "Pay for the climb and descent",
      words: [
        "Climbing costs level-flight power plus the power to lift the weight. The climb slows down if the motor or engine has too little to spare.",
        "Coming down is charged at 55% of cruise power. That is an assumption, not a measurement.",
      ],
      lines: [
        { formula: eq(sub("P", "climb"), "=", sub("P", "level"), "+", frac([W, sub("V", "up")], [sub("η", "prop")])),
          numbers: `Lifting ${n(weightN)} N at ${n(plan.climbRateMps)} m/s adds <b>${n((weightN * plan.climbRateMps) / p.propEfficiency, 0)} W</b> at the shaft` },
        { formula: eq(sub("E", "climb"), "+", sub("E", "descent")),
          numbers: `${amount(climbUse)} over ${n(climbS / 60)} min, then ${amount(descentUse)} over ${n(descentS / 60)} min` },
      ],
    },
    {
      title: "Work out the flight time",
      words: [
        electric
          ? "What is left after the climb and descent goes to cruising. Divide it by the cruise power."
          : "What is left after the climb and descent goes to cruising. Burn falls as the aircraft gets lighter, so this uses the exact solution for a falling weight instead of one average.",
      ],
      lines: [
        electric
          ? { formula: eq("t", "=", sub("t", "climb"), "+", frac([sub("E", "cruise")], [sub("P", "battery")]), "+", sub("t", "descent")),
              numbers: stop || `${n(climbS / 60, 0)} + ${n(cruiseS / 60, 0)} + ${n(descentS / 60, 0)} min = <b>${time(s.enduranceS)}</b>` }
          : { formula: eq(sub("t", "cruise"), "=", frac(["arctan", "(", "k", sub("m", "start"), ")", "−", "arctan", "(", "k", sub("m", "end"), ")"], ["BSFC", root("A", "B")])),
              numbers: stop || `${n(climbS / 60, 0)} + ${n(cruiseS / 60, 0)} + ${n(descentS / 60, 0)} min = <b>${time(s.enduranceS)}</b>` },
      ],
      aside: electric
        ? undefined
        : "At a fixed speed, shaft power is A + B m². A is everything that does not depend on weight, B is the lift drag, and k is the square root of B ÷ A.",
    },
    {
      title: "Let the wind move it",
      words: [
        "The aircraft flies at its airspeed through air that is itself moving. The part of the wind along the route adds to ground speed or takes from it. The part across the route has to be cancelled by pointing the nose into the wind.",
      ],
      lines: [
        { formula: eq(sub("V", "ground"), "=", sub("V", "tail"), "+", root(sup("V", "2"), "−", sup(sub("V", "cross"), "2"))),
          numbers: `Into the wind <b>${n(into)} m/s</b>, across it <b>${across === null ? "not possible" : `${n(across)} m/s`}</b>, with it <b>${n(withIt)} m/s</b>` },
      ],
      figure: windFigure(v, config.wind.speedMps),
      aside: "If the wind is as fast as the aircraft, it can no longer come home against it.",
    },
    {
      title: "Turn time into range",
      words: [
        "One way, range is ground speed times flight time. There and back, the same time is shared between the two directions.",
        "Wind never cancels out on a round trip. The aircraft spends longer in the slow direction than it gains in the fast one, so any wind shortens the trip.",
      ],
      lines: [
        { formula: eq(sub("R", "one way"), "=", sub("V", "ground"), "·", "t"),
          numbers: stop || `Into the wind: ${n(into)} m/s × ${n(s.enduranceS, 0)} s = <b>${km(range.oneWayM)}</b>` },
        { formula: eq(sub("R", "there and back"), "=", frac(["t"], [frac(["1"], [sub("V", "out")]), "+", frac(["1"], [sub("V", "back")])])),
          numbers: stop || `Along the wind, its worst line: <b>${km(range.homeM)}</b> out, and home again` },
      ],
      aside: `In still air this plan would reach ${km(rangeOf({ ...config, wind: { ...config.wind, speedMps: 0 } }, null).homeM)} and back. "Pick the best speed for this wind" repeats steps 3 to 10 for every airspeed, 0.25 m/s apart, and keeps the one that goes furthest.`,
    },
  ];
}

/** Shape drag, lift drag and their total as power, across airspeed. */
function powerFigure(massKg: number, density: number, stallMps: number): string {
  const { profile } = config;
  const [w, h, left, right, top, bottom] = [780, 300, 44, 118, 26, 44];
  const low = Math.max(6, stallMps * 0.8);
  const high = Math.max(profile.maxSpeedMps, config.cruiseSpeedMps) + 1;
  const at = (v: number) => {
    const point = evaluateCruise(profile, massKg, density, v, 0);
    const shape = 0.5 * density * v ** 3 * profile.wingAreaM2 * profile.cd0;
    return { total: point.aeroPowerW, shape, lift: point.aeroPowerW - shape };
  };
  const speeds = Array.from({ length: 70 }, (_, i) => low + ((high - low) * i) / 69);
  const most = at(high).total;
  const x = (v: number) => left + ((v - low) / (high - low)) * (w - left - right);
  const y = (watts: number) => h - bottom - (Math.min(watts, most * 1.05) / (most * 1.05)) * (h - top - bottom);
  const line = (key: "total" | "shape" | "lift") => linePath(speeds.map((v) => [x(v), y(at(v)[key])]));
  const now = at(config.cruiseSpeedMps);
  const grid = most > 400 ? 200 : most > 200 ? 100 : 50;
  const rows = Array.from({ length: Math.floor((most * 1.05) / grid) + 1 }, (_, i) => i * grid);
  const marks = Array.from({ length: 40 }, (_, i) => i * 5).filter((v) => v >= low && v <= high);
  const end = at(high);
  return `<figure><svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Power against airspeed. At ${n(config.cruiseSpeedMps)} metres per second it takes ${n(now.total, 0)} watts, ${n(now.shape, 0)} for shape drag and ${n(now.lift, 0)} for lift drag.">
    ${rows.map((r) => `<line class="grid" x1="${left}" x2="${w - right}" y1="${y(r)}" y2="${y(r)}"/><text x="${left - 8}" y="${y(r) + 4}" text-anchor="end">${r}</text>`).join("")}
    <text x="0" y="12">Watts to move the air</text>
    ${stallMps > low ? `<rect class="band" x="${left}" y="${top}" width="${x(stallMps) - left}" height="${h - top - bottom}"/>` : ""}
    ${marks.map((v) => `<text x="${x(v)}" y="${h - bottom + 18}" text-anchor="middle">${v}</text>`).join("")}
    <text x="${(left + w - right) / 2}" y="${h - 4}" text-anchor="middle">Airspeed, m/s</text>
    <path class="lift" d="${line("lift")}"/><path class="shape" d="${line("shape")}"/><path class="total" d="${line("total")}"/>
    <text class="strong" x="${w - right + 8}" y="${y(end.total) + 2}">Total</text>
    <text x="${w - right + 8}" y="${Math.max(y(end.shape) + 4, y(end.total) + 19)}">Shape drag</text>
    <text x="${w - right + 8}" y="${y(end.lift) + 4}">Lift drag</text>
    <line class="mark" x1="${x(config.cruiseSpeedMps)}" x2="${x(config.cruiseSpeedMps)}" y1="${top}" y2="${h - bottom}"/>
    <circle cx="${x(config.cruiseSpeedMps)}" cy="${y(now.total)}" r="6"/>
    <text class="strong" x="${x(config.cruiseSpeedMps)}" y="${top - 8}" text-anchor="middle">You, ${n(now.total, 0)} W</text>
  </svg><figcaption>Power needed at each airspeed. In the shaded part the wing has stalled.</figcaption></figure>`;
}

function energyFigure(parts: Array<[string, string, number]>, amount: (value: number) => string): string {
  const shown = parts.filter(([, , value]) => value > 0);
  return `<figure><div class="bar" aria-hidden="true">${shown.map(([key, , value]) => `<i class="c-${key}" style="flex:${value}"></i>`).join("")}</div>
    <ul class="keys">${shown.map(([key, label, value]) => `<li><i class="c-${key}"></i>${label} <b>${amount(value)}</b></li>`).join("")}</ul></figure>`;
}

/** Airspeed, wind and the ground speed they add up to, into the wind and with it. */
function windFigure(v: number, wind: number): string {
  const [w, label] = [780, 150];
  const scale = (w - label - 80) / Math.max(v + wind, 1);
  const from = label;
  const arrow = (kind: string, x1: number, x2: number, y: number) => {
    const way = x2 >= x1 ? 1 : -1;
    return Math.abs(x2 - x1) < 2
      ? ""
      : `<path class="arrow ${kind}" d="M${x1} ${y}H${x2}m${-9 * way} -6l${9 * way} 6l${-9 * way} 6"/>`;
  };
  const block = (title: string, y: number, sign: number) => `
    <text class="strong" x="0" y="${y + 14}">${title}</text>
    ${arrow("air", from, from + v * scale, y)}<text x="${from + v * scale + 8}" y="${y + 4}">${sign > 0 ? "" : "airspeed"}</text>
    ${arrow("wind", from + v * scale, from + (v + sign * wind) * scale, y + (sign > 0 ? 0 : 14))}
    ${arrow("ground", from, from + (v + sign * wind) * scale, y + 30)}
    <text x="${Math.max(from, from + (v + sign * wind) * scale) + 8}" y="${y + 34}">${n(v + sign * wind)} m/s</text>`;
  return `<figure><svg viewBox="0 0 ${w} 132" role="img" aria-label="Into the wind the ground speed is ${n(v - wind)} metres per second, with it ${n(v + wind)}.">
    ${block("Into the wind", 16, -1)}${block("With the wind", 82, 1)}</svg>
    <figcaption>Blue is airspeed, magenta is wind, and dark is the ground speed left over.</figcaption></figure>`;
}

const SYMBOLS: Array<[string, string]> = [
  [eq("ρ"), "Air density, kg per m³"],
  [eq("V"), "Airspeed, m/s"],
  [eq("S"), "Wing area, m²"],
  [eq("AR"), "Aspect ratio: wingspan squared ÷ wing area. Long, narrow wings score high"],
  [eq(sub("C", "L")), "Lift coefficient, how hard the wing is working"],
  [eq(sub("C", "D")), "Drag coefficient, how much it resists"],
  [eq(sub("C", "D0")), "The part of drag that comes from shape alone"],
  [eq("e"), "Oswald efficiency, how close the wing is to ideal, up to 1"],
  [eq("η"), "Efficiency, the share of power that gets through"],
  [eq("g"), `Gravity, ${G0} m/s²`],
  [eq("R"), "Gas constant for air, 287.05 J per kg per kelvin"],
  [eq("BSFC"), "Fuel an engine burns for each kilowatt-hour at the shaft"],
];

function draw(): void {
  const range = rangeOf(config, null);
  need("#result").innerHTML = range.reason
    ? `<div class="no">${range.reason}</div>`
    : `<div><span>There and back</span><b>${km(range.homeM)}</b></div><div><span>One way, into the wind</span><b>${km(range.oneWayM)}</b></div><div><span>In the air</span><b>${time(range.timeS)}</b></div>`;
  need("#steps").innerHTML = steps()
    .map(
      (step, i) => `<section class="step" id="step-${i + 1}"><h2><i>${i + 1}</i>${step.title}</h2>
        ${step.words.map((text) => `<p>${text}</p>`).join("")}
        <div class="sum">${step.lines.map(({ formula, numbers }) => `<div>${formula}<p>${numbers}</p></div>`).join("")}</div>
        ${step.figure ?? ""}${step.aside ? `<p class="aside">${step.aside}</p>` : ""}</section>`,
    )
    .join("");
  SLIDERS.forEach((slider, i) => {
    need<HTMLInputElement>(`#slider-${i}`).value = String(slider.get());
    need(`#slider-${i}-value`).textContent = `${n(slider.get(), slider.digits)} ${slider.unit}`;
  });
}

aircraftPicker(profileId, (id) => {
  profileId = id;
  const { payloadKg } = config.profile;
  const profile = { ...cloneProfile(profileById(id)), payloadKg };
  config = { ...config, profile, cruiseSpeedMps: profile.cruiseSpeedMps };
  draw();
});
need("#sliders").innerHTML = SLIDERS.map(
  (slider, i) =>
    `<label><span>${slider.label}<b id="slider-${i}-value"></b></span><input id="slider-${i}" type="range" min="${slider.min}" max="${slider.max}" step="${slider.step}" /></label>`,
).join("");
SLIDERS.forEach((slider, i) =>
  need<HTMLInputElement>(`#slider-${i}`).addEventListener("input", (event) => {
    slider.set(Number((event.target as HTMLInputElement).value));
    draw();
  }),
);
need("#symbols-list").innerHTML = SYMBOLS.map(([symbol, meaning]) => `<div><dt>${symbol}</dt><dd>${meaning}</dd></div>`).join("");
draw();
