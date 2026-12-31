import { windAtHeight, type LatLon, type WindLevel } from "./physics/index.ts";

const LEVELS_M = [10, 80, 120, 180];

/** Forecast wind for this hour at a height above ground, from Open-Meteo. */
export async function loadWind(at: LatLon, heightM: number) {
  const fields = LEVELS_M.flatMap((m) => [`wind_speed_${m}m`, `wind_direction_${m}m`]);
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${at.lat.toFixed(4)}&longitude=${at.lon.toFixed(4)}&hourly=${fields.join(",")}&wind_speed_unit=ms&forecast_days=1&timezone=GMT`;
  const response = await fetch(url);
  if (!response.ok) throw new Error("Weather lookup failed.");
  const data = (await response.json()) as { hourly?: Record<string, unknown[]> };
  return windAtHeight(readLevels(data.hourly ?? {}, Date.now()), heightM);
}

export function readLevels(hourly: Record<string, unknown[]>, nowMs: number): WindLevel[] {
  const times = (hourly.time ?? []).map((time) => Date.parse(`${String(time)}Z`));
  let hour = 0;
  times.forEach((time, i) => {
    if (Math.abs(time - nowMs) < Math.abs(times[hour] - nowMs)) hour = i;
  });
  const levels: WindLevel[] = [];
  for (const heightM of LEVELS_M) {
    const speedMps = hourly[`wind_speed_${heightM}m`]?.[hour];
    const fromDeg = hourly[`wind_direction_${heightM}m`]?.[hour];
    // Some regions have no forecast above 10 m, and those levels come back null.
    if (typeof speedMps === "number" && typeof fromDeg === "number") {
      levels.push({ heightM, speedMps, fromDeg });
    }
  }
  if (levels.length === 0) throw new Error("No wind forecast here.");
  return levels;
}
