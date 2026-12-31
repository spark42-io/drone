/** The comparison panel: range against one factor, and a list of saved setups. */

import {
  factorsFor,
  rangeOf,
  sweep,
  type Factor,
  type FactorId,
  type FlightConfig,
  type LatLon,
  type SetupRange,
} from "./physics/index.ts";

export interface Route {
  from: LatLon;
  to: LatLon;
  distanceM: number;
}

export interface Row {
  id: string;
  name: string;
  detail: string;
  config: FlightConfig;
  /** Whether it arrives, when a finish is set. */
  arrives: boolean | null;
  /** The same as what is on the map now. */
  onMap: boolean;
}

const SVG = "http://www.w3.org/2000/svg";
const PAD = { left: 40, right: 12, top: 22, bottom: 34 };
const HEIGHT = 196;

const need = <T extends Element>(selector: string) => document.querySelector(selector) as T;
const km = (metres: number) => `${(metres / 1000).toFixed(1)} km`;
const minutes = (seconds: number) => {
  const total = Math.round(seconds / 60);
  return total >= 60 ? `${Math.floor(total / 60)} h ${total % 60} min` : `${total} min`;
};

function amount(factor: Factor, value: number): string {
  const digits = factor.step >= 1 ? 0 : factor.step >= 0.25 ? 1 : 2;
  return `${value.toFixed(digits).replace(/^-0$/, "0")}${factor.unit === "%" ? "" : " "}${factor.unit}`;
}

/** Round axis values that cover a span in about `count` steps. */
export function ticks(min: number, max: number, count: number): number[] {
  const rough = (max - min) / count;
  if (!(rough > 0)) return [min];
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= rough) ?? 10 * power;
  const list: number[] = [];
  for (let i = Math.ceil(min / step - 1e-9); i * step <= max + step * 1e-6; i += 1) list.push(i * step);
  return list;
}

function make(name: string, attributes: Record<string, string | number>, text = ""): SVGElement {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  if (text) node.textContent = text;
  return node;
}

export function createCompare(options: {
  onSet: (id: FactorId, value: number) => void;
  onFly: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const chart = need<SVGSVGElement>("#compare-chart");
  const plot = need<HTMLElement>("#compare-plot");
  const tip = need<HTMLElement>("#compare-tip");
  const chips = need<HTMLElement>("#compare-factors");
  const list = need<HTMLTableSectionElement>("#compare-rows");
  let chosen: FactorId = "payload";
  let config: FlightConfig | null = null;
  let route: Route | null = null;
  let factor: Factor | null = null;
  let hoverValue: number | null = null;
  let topM = 1;

  const width = () => plot.clientWidth;
  const x = (value: number) =>
    factor ? PAD.left + ((value - factor.min) / (factor.max - factor.min)) * (width() - PAD.left - PAD.right) : 0;
  const y = (metres: number) => HEIGHT - PAD.bottom - (metres / topM) * (HEIGHT - PAD.top - PAD.bottom);

  function valueAt(clientX: number): number {
    if (!factor) return 0;
    const share = (clientX - plot.getBoundingClientRect().left - PAD.left) / (width() - PAD.left - PAD.right);
    return snap(factor.min + Math.min(1, Math.max(0, share)) * (factor.max - factor.min));
  }
  function snap(value: number): number {
    if (!factor) return value;
    const { min, max, step } = factor;
    return Math.min(max, Math.max(min, Number((Math.round(value / step) * step).toFixed(4))));
  }

  function drawChart(): void {
    if (!config || width() === 0) return;
    const factors = factorsFor(config);
    factor = factors.find((item) => item.id === chosen) ?? factors[0];
    const points = sweep(factor, route);
    const now = rangeOf(config, route);
    const best = Math.max(...points.map((point) => point.oneWayM), now.oneWayM, route?.distanceM ?? 0, 1000);
    const marks = ticks(0, best / 1000, 4);
    if (marks[marks.length - 1] * 1000 < best) marks.push(marks[marks.length - 1] + (marks[1] - marks[0]));
    topM = marks[marks.length - 1] * 1000;

    const parts: SVGElement[] = [];
    for (const mark of marks) {
      parts.push(make("line", { class: "grid", x1: PAD.left, x2: width() - PAD.right, y1: y(mark * 1000), y2: y(mark * 1000) }));
      parts.push(make("text", { x: PAD.left - 7, y: y(mark * 1000) + 4, "text-anchor": "end" }, String(Number(mark.toFixed(2)))));
    }
    parts.push(make("text", { x: 0, y: 11 }, "km"));
    for (const mark of ticks(factor.min, factor.max, 5)) {
      parts.push(make("text", { x: x(mark), y: HEIGHT - PAD.bottom + 16, "text-anchor": "middle" }, String(Number(mark.toFixed(2)))));
    }
    parts.push(
      make("text", { x: (PAD.left + width() - PAD.right) / 2, y: HEIGHT - 3, "text-anchor": "middle" },
        `${factor.label}, ${factor.unit}${factor.id === "height" ? " above start" : ""}`),
    );

    // Where it cannot fly there is no range, so the lines stop and the area says so.
    let start = -1;
    points.forEach((point, i) => {
      if (point.reason && start < 0) start = i;
      const ends = start >= 0 && (!point.reason || i === points.length - 1);
      if (!ends) return;
      const from = x(points[Math.max(0, start - (start > 0 ? 1 : 0))].value);
      const to = x(point.value);
      parts.push(make("rect", { class: "grounded", x: from, y: PAD.top, width: to - from, height: HEIGHT - PAD.top - PAD.bottom }));
      if (to - from > 66) {
        parts.push(make("text", { x: (from + to) / 2, y: HEIGHT / 2, "text-anchor": "middle" }, "Cannot fly"));
      }
      start = -1;
    });
    if (route) {
      const at = y(route.distanceM);
      parts.push(make("line", { class: "target", x1: PAD.left, x2: width() - PAD.right, y1: at, y2: at }));
      parts.push(make("text", { x: width() - PAD.right, y: at - 5, "text-anchor": "end" }, `Finish ${km(route.distanceM)}`));
    }
    for (const [key, name] of [["oneWayM", "one-way"], ["homeM", "home"]] as const) {
      let path = "";
      points.forEach((point, i) => {
        if (point.reason) return;
        path += `${i === 0 || points[i - 1].reason ? "M" : "L"}${x(point.value).toFixed(1)} ${y(point[key]).toFixed(1)}`;
      });
      parts.push(make("path", { class: name, d: path }));
    }
    const at = x(factor.value);
    parts.push(make("line", { class: "now", x1: at, x2: at, y1: PAD.top, y2: HEIGHT - PAD.bottom }));
    const anchor = at > width() - 70 ? "end" : at < PAD.left + 40 ? "start" : "middle";
    parts.push(make("text", { class: "now-label", x: at, y: 12, "text-anchor": anchor }, `Now ${amount(factor, factor.value)}`));
    if (!now.reason) {
      parts.push(make("circle", { class: "one-way", cx: at, cy: y(now.oneWayM), r: 5 }));
      parts.push(make("circle", { class: "home", cx: at, cy: y(now.homeM), r: 5 }));
    }
    parts.push(make("line", { id: "compare-hair", class: "hair", x1: 0, x2: 0, y1: PAD.top, y2: HEIGHT - PAD.bottom, visibility: "hidden" }));
    chart.setAttribute("viewBox", `0 0 ${width()} ${HEIGHT}`);
    chart.replaceChildren(...parts);

    plot.setAttribute("aria-label", `${factor.label}. Range changes with it.`);
    plot.setAttribute("aria-valuemin", String(factor.min));
    plot.setAttribute("aria-valuemax", String(factor.max));
    plot.setAttribute("aria-valuenow", String(Number(factor.value.toFixed(2))));
    plot.setAttribute(
      "aria-valuetext",
      `${amount(factor, factor.value)}: ${now.reason ?? `${km(now.homeM)} there and back, ${km(now.oneWayM)} one way`}`,
    );
    drawNumbers(factor);
    showTip();
  }

  function drawNumbers(item: Factor): void {
    const body = need<HTMLTableSectionElement>("#compare-numbers");
    need("#compare-numbers-factor").textContent = `${item.label}, ${item.unit}`;
    if (!body.closest("details")?.open) return;
    body.replaceChildren(
      ...sweep(item, route, 11).map((point) => {
        const row = document.createElement("tr");
        const cells = point.reason
          ? [amount(item, point.value), "Cannot fly", "", ""]
          : [amount(item, point.value), km(point.homeM), km(point.oneWayM), minutes(point.timeS)];
        row.append(...cells.map((text) => Object.assign(document.createElement("td"), { textContent: text })));
        return row;
      }),
    );
  }

  function showTip(): void {
    const hair = chart.querySelector("#compare-hair");
    tip.hidden = hoverValue === null || !factor;
    hair?.setAttribute("visibility", tip.hidden ? "hidden" : "visible");
    if (hoverValue === null || !factor) return;
    const at = x(hoverValue);
    hair?.setAttribute("x1", String(at));
    hair?.setAttribute("x2", String(at));
    const range = rangeOf(factor.apply(hoverValue), route);
    const line = (name: string, text: string, label: string) => {
      const row = document.createElement("p");
      const key = Object.assign(document.createElement("i"), { className: name });
      row.append(key, Object.assign(document.createElement("strong"), { textContent: text }), ` ${label}`);
      return row;
    };
    const title = Object.assign(document.createElement("p"), { textContent: amount(factor, hoverValue) });
    tip.replaceChildren(
      title,
      ...(range.reason
        ? [Object.assign(document.createElement("p"), { textContent: range.reason })]
        : [line("home", km(range.homeM), "there and back"), line("one-way", km(range.oneWayM), "one way")]),
    );
    const left = at + 14 + tip.offsetWidth > width() ? at - 14 - tip.offsetWidth : at + 14;
    tip.style.left = `${Math.max(0, left)}px`;
  }

  function drawRows(rows: Row[]): void {
    const ranges = rows.map((row): SetupRange => rangeOf(row.config, route));
    const longest = Math.max(...ranges.map((range) => range.oneWayM), 1);
    need("#compare-last").textContent = route ? "Arrives" : "In the air";
    const button = (label: string, name: string, run: () => void) => {
      const node = document.createElement("button");
      node.type = "button";
      node.textContent = label;
      node.setAttribute("aria-label", name);
      node.addEventListener("click", run);
      return node;
    };
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.key : undefined;
    list.replaceChildren(
      ...rows.map((row, i) => {
        const range = ranges[i];
        const node = document.createElement("tr");
        if (row.onMap) node.setAttribute("aria-current", "true");
        const first = document.createElement("th");
        first.scope = "row";
        const name = Object.assign(document.createElement("strong"), { textContent: row.name });
        const detail = Object.assign(document.createElement("span"), { textContent: row.detail });
        const bar = Object.assign(document.createElement("div"), { className: "bar" });
        for (const [kind, metres] of [["one-way", range.oneWayM], ["home", range.homeM]] as const) {
          const fill = Object.assign(document.createElement("i"), { className: kind });
          fill.style.width = `${(metres / longest) * 100}%`;
          bar.append(fill);
        }
        first.append(name, detail, bar);
        const last = route ? (row.arrives === null ? "…" : row.arrives ? "Yes" : "No") : minutes(range.timeS);
        const cells = (range.reason ? ["Cannot fly", "", ""] : [km(range.homeM), km(range.oneWayM), last]).map((text) =>
          Object.assign(document.createElement("td"), { textContent: text }),
        );
        if (range.reason) cells[0].title = range.reason;
        // On a phone the headings are hidden and each number carries its own.
        else ["There and back", "One way", route ? "Arrives" : "In the air"].forEach((label, j) => (cells[j].dataset.label = label));
        const actions = document.createElement("td");
        actions.className = "actions";
        if (row.id !== "now") {
          const fly = button(row.onMap ? "Flying" : "Fly it", `Fly ${row.name}, ${row.detail}`, () => options.onFly(row.id));
          fly.disabled = row.onMap;
          fly.dataset.key = `fly-${row.id}`;
          const remove = button("Remove", `Remove ${row.name}, ${row.detail}`, () => options.onRemove(row.id));
          remove.dataset.key = `remove-${row.id}`;
          actions.append(fly, remove);
        }
        node.append(first, ...cells, actions);
        return node;
      }),
    );
    if (focused) list.querySelector<HTMLElement>(`[data-key="${focused}"]`)?.focus();
  }

  let rowsKey = "";
  function update(nextConfig: FlightConfig, nextRoute: Route | null, rows: Row[]): void {
    config = nextConfig;
    route = nextRoute;
    const factors = factorsFor(config);
    if (chips.dataset.key !== factors.map((item) => item.label).join()) {
      chips.dataset.key = factors.map((item) => item.label).join();
      chips.replaceChildren(
        ...factors.map((item) => {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.textContent = item.label;
          chip.dataset.factor = item.id;
          chip.addEventListener("click", () => {
            chosen = item.id;
            hoverValue = null;
            markChips();
            drawChart();
          });
          return chip;
        }),
      );
      markChips();
    }
    need("#compare-scope").textContent = route
      ? "Range along the line to your finish, with everything else as it is now. Drag on the chart to change the plan."
      : "Range in the worst direction for the wind, with everything else as it is now. Drag on the chart to change the plan.";
    drawChart();
    // Rebuilding the rows would drop a click in progress, so only do it when they change.
    const key = JSON.stringify([rows, route]);
    if (key !== rowsKey) drawRows(rows);
    rowsKey = key;
  }
  function markChips(): void {
    chips.querySelectorAll<HTMLButtonElement>("button").forEach((chip) =>
      chip.setAttribute("aria-pressed", String(chip.dataset.factor === chosen)),
    );
  }

  plot.addEventListener("pointermove", (event) => {
    hoverValue = valueAt(event.clientX);
    if (plot.hasPointerCapture(event.pointerId)) options.onSet(chosen, hoverValue);
    showTip();
  });
  plot.addEventListener("pointerdown", (event) => {
    plot.setPointerCapture(event.pointerId);
    hoverValue = valueAt(event.clientX);
    options.onSet(chosen, hoverValue);
  });
  plot.addEventListener("pointerleave", () => {
    hoverValue = null;
    showTip();
  });
  plot.addEventListener("keydown", (event) => {
    const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
    if (!step || !factor) return;
    event.preventDefault();
    options.onSet(chosen, snap(factor.value + step * Math.max(factor.step, (factor.max - factor.min) / 50)));
  });
  need<HTMLDetailsElement>("#compare-table").addEventListener("toggle", () => factor && drawNumbers(factor));
  new ResizeObserver(drawChart).observe(plot);

  return { update };
}
