/** A text box that takes a place name or coordinates and offers what it finds. */

import type { LatLon } from "./physics/index.ts";
import { formatCoordinates, parseCoordinates, searchPlaces } from "./places.ts";

interface Option {
  text: string;
  run: () => void;
}

export interface PlaceField {
  /** Show where the point is now, unless the user is typing. */
  show: (label: string) => void;
}

export function createPlaceField(
  input: HTMLInputElement,
  list: HTMLUListElement,
  options: {
    actions: Option[];
    onPlace: (point: LatLon, name: string | null) => void;
  },
): PlaceField {
  let label = "";
  let shown: Option[] = [];
  let active = -1;
  let timer = 0;
  let request = new AbortController();

  function open(items: Option[], note = ""): void {
    shown = items;
    active = -1;
    list.replaceChildren(
      ...items.map((item, i) => {
        const row = document.createElement("li");
        row.id = `${list.id}-${i}`;
        row.role = "option";
        row.textContent = item.text;
        // Keep the box focused until the choice is made.
        row.addEventListener("pointerdown", (event) => event.preventDefault());
        row.addEventListener("click", () => choose(item));
        return row;
      }),
    );
    if (note) {
      const row = document.createElement("li");
      row.className = "note";
      row.role = "presentation";
      row.textContent = note;
      list.append(row);
    }
    list.hidden = list.childElementCount === 0;
    input.setAttribute("aria-expanded", String(!list.hidden));
    highlight();
  }

  function highlight(): void {
    [...list.children].forEach((row, i) => row.setAttribute("aria-selected", String(i === active)));
    if (active >= 0) input.setAttribute("aria-activedescendant", `${list.id}-${active}`);
    else input.removeAttribute("aria-activedescendant");
  }

  function close(): void {
    clearTimeout(timer);
    request.abort();
    open([]);
    input.value = label;
  }

  function choose(item: Option): void {
    close();
    input.blur();
    item.run();
  }

  function look(): void {
    clearTimeout(timer);
    request.abort();
    const text = input.value.trim();
    if (text === "" || text === label) return open(options.actions);
    const point = parseCoordinates(text);
    if (point) {
      return open([{ text: `Go to ${formatCoordinates(point)}`, run: () => options.onPlace(point, null) }]);
    }
    if (text.length < 2) return open(options.actions);
    open([], "Searching…");
    timer = window.setTimeout(async () => {
      request = new AbortController();
      const { signal } = request;
      try {
        const places = await searchPlaces(text, signal);
        if (signal.aborted) return;
        open(
          places.map((place) => ({ text: place.name, run: () => options.onPlace(place, place.name) })),
          places.length === 0 ? "Nothing found. Try a town or airport, or coordinates." : "",
        );
      } catch {
        if (!signal.aborted) open(options.actions, "Place search is not available. Coordinates still work.");
      }
    }, 300);
  }

  input.addEventListener("focus", () => {
    input.select();
    open(options.actions);
  });
  input.addEventListener("input", look);
  input.addEventListener("blur", close);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
      input.blur();
    } else if (event.key === "Enter") {
      event.preventDefault();
      // Enter on an untouched box should not start an action by surprise.
      const item = shown[active] ?? (input.value.trim() === label || shown === options.actions ? null : shown[0]);
      if (item) choose(item);
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && shown.length > 0) {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      active = (active + step + shown.length + (active < 0 && step < 0 ? 1 : 0)) % shown.length;
      highlight();
    }
  });

  return {
    show: (next) => {
      label = next;
      if (document.activeElement !== input) input.value = next;
    },
  };
}
