/** Turning what someone types into a point: coordinates, or a place name. */

import type { LatLon } from "./physics/index.ts";

export interface Place extends LatLon {
  name: string;
}

const PART = /([+-]?\d+(?:\.\d+)?)\s*°?\s*(?:(\d+(?:\.\d+)?)\s*'\s*)?(?:(\d+(?:\.\d+)?)\s*"\s*)?([NSEW])?/gi;

/** Reads "32.7157, -117.1912", "32.7157N 117.1912W" and 32°42'57"N 117°11'28"W. */
export function parseCoordinates(text: string): LatLon | null {
  const clean = text.replace(/[−–]/g, "-").replace(/[′’]/g, "'").replace(/[″”]/g, '"');
  const parts = [...clean.matchAll(PART)];
  if (parts.length !== 2 || /[^\s,;]/.test(clean.replace(PART, ""))) return null;
  const read = parts.map(([, degrees, minutes, seconds, side]) => {
    const size = Math.abs(Number(degrees)) + Number(minutes ?? 0) / 60 + Number(seconds ?? 0) / 3600;
    const letter = side?.toUpperCase() ?? "";
    const negative = degrees.startsWith("-") !== (letter === "S" || letter === "W");
    return { value: negative ? -size : size, letter };
  });
  const swapped = /[EW]/.test(read[0].letter) || /[NS]/.test(read[1].letter);
  const [lat, lon] = swapped ? [read[1], read[0]] : read;
  if (/[EW]/.test(lat.letter) || /[NS]/.test(lon.letter)) return null;
  if (Math.abs(lat.value) > 85 || Math.abs(lon.value) > 180) return null;
  return { lat: lat.value, lon: lon.value };
}

export function formatCoordinates({ lat, lon }: LatLon): string {
  return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
}

/** Places from the search answer. Anything typed after a comma narrows the list. */
export function readPlaces(answer: { results?: Array<Record<string, unknown>> }, text: string): Place[] {
  const hint = text.split(",").slice(1).join(" ").trim().toLowerCase();
  const found = (answer.results ?? []).flatMap((item) => {
    if (typeof item.latitude !== "number" || typeof item.longitude !== "number") return [];
    const parts = [item.name, item.admin1, item.country].filter(
      (part, i, all): part is string => typeof part === "string" && part !== "" && all.indexOf(part) === i,
    );
    return [{ lat: item.latitude, lon: item.longitude, name: parts.join(", ") }];
  });
  const narrowed = hint ? found.filter((place) => place.name.toLowerCase().includes(hint)) : found;
  return (narrowed.length > 0 ? narrowed : found).slice(0, 5);
}

/** Towns, airports and landmarks by name, from the same service as the wind. */
export async function searchPlaces(text: string, signal: AbortSignal): Promise<Place[]> {
  const name = encodeURIComponent(text.split(",")[0].trim());
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${name}&count=20&language=en&format=json`;
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("Place search failed.");
  return readPlaces((await response.json()) as Parameters<typeof readPlaces>[0], text);
}
