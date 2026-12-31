/** Shared by the explanation pages: formulas, formatting, the aircraft picker and the plan. */

import "./docs.css";
import { PROFILES, cloneProfile, profileById, type DroneProfile, type FlightConfig } from "../physics/index.ts";

document.documentElement.dataset.theme = localStorage.getItem("wing-range-theme") === "dark" ? "dark" : "light";

export const need = <T extends Element = HTMLElement>(selector: string) => {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Missing ${selector}`);
  return node;
};

export const NAMES: Record<string, string> = {
  "x8-electric": "X8 electric",
  "x8-fuel": "X8 piston",
  "compact-electric": "Compact 1.6 m",
};

export const n = (value: number, digits = 1) =>
  value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const km = (metres: number) => `${n(metres / 1000)} km`;
export const time = (seconds: number) => {
  const total = Math.round(seconds / 60);
  return total >= 60 ? `${Math.floor(total / 60)} h ${total % 60} min` : `${total} min`;
};

/** A standard aircraft on a plain day: still air, 120 m up, a fifth held back. */
export function plainDay(id: string, change: Partial<DroneProfile> = {}): FlightConfig {
  const profile = { ...cloneProfile(profileById(id)), ...change };
  return {
    profile, launchAltM: 0, cruiseAltM: 120, destAltM: 0, temperatureC: null, pressureHpa: null,
    wind: { speedMps: 0, fromDeg: 270 }, reserveFraction: 0.2, tempDerate: true, autoSpeed: false,
    cruiseSpeedMps: profile.cruiseSpeedMps,
  };
}

/** The plan the reader came from, saved by the planner when its link is followed. */
export function planFromApp(): { profileId: string; config: FlightConfig } | null {
  try {
    const plan = JSON.parse(sessionStorage.getItem("wing-range-plan") ?? "null");
    if (!plan || !PROFILES.some(({ id }) => id === plan.profileId)) return null;
    const standard = plainDay(plan.profileId);
    return {
      profileId: plan.profileId,
      config: { ...standard, ...plan.config, profile: { ...standard.profile, ...plan.config.profile } },
    };
  } catch {
    return null;
  }
}

export function aircraftPicker(chosen: string, onPick: (id: string) => void): void {
  const box = need("#aircraft");
  box.innerHTML = PROFILES.map(
    ({ id }) =>
      `<button type="button" data-id="${id}" aria-pressed="${id === chosen}"><img src="${import.meta.env.BASE_URL}models/${id}.webp" alt="" />${NAMES[id]}</button>`,
  ).join("");
  box.querySelectorAll("button").forEach((button) =>
    button.addEventListener("click", () => {
      box.querySelectorAll("button").forEach((other) => other.setAttribute("aria-pressed", String(other === button)));
      onPick(button.dataset.id as string);
    }),
  );
}

// ---- Formulas, as MathML so browsers and screen readers understand them --------------

const token = (text: string) =>
  text.startsWith("<")
    ? text
    : /^[\d.]+$/.test(text)
      ? `<mn>${text}</mn>`
      : /^[=+−×·()]$/.test(text)
        ? `<mo>${text}</mo>`
        : `<mi${text.length > 1 ? ' mathvariant="normal"' : ""}>${text}</mi>`;
const row = (parts: string[]) => `<mrow>${parts.map(token).join("")}</mrow>`;
export const sub = (base: string, below: string) => `<msub>${token(base)}<mtext>${below}</mtext></msub>`;
export const sup = (base: string, above: string) => `<msup>${token(base)}${token(above)}</msup>`;
export const frac = (top: string[], bottom: string[]) => `<mfrac>${row(top)}${row(bottom)}</mfrac>`;
export const root = (...parts: string[]) => `<msqrt>${row(parts)}</msqrt>`;
export const eq = (...parts: string[]) => `<math displaystyle="true">${row(parts)}</math>`;

/** Points of a line for an SVG path. */
export const linePath = (points: Array<[number, number]>) =>
  points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");
