/**
 * Moving around the map.
 *
 * The camera always looks at one spot, held in the middle of the part of the map
 * that no panel covers. Drag moves the ground with the pointer, the wheel or a
 * pinch zooms on what is under it, and a drag with Shift or the right button
 * turns and leans the view around the middle.
 */

import {
  Cartesian2,
  Cartesian3,
  Cartographic,
  Ellipsoid,
  Math as CesiumMath,
  Matrix4,
  Transforms,
  type Scene,
} from "cesium";
import { MAX_TILT, tiltAfterZoom } from "./tilt.ts";

/** Where the camera looks, from how far, facing which way, and how much it leans. Degrees and metres. */
export interface MapView {
  lat: number;
  lon: number;
  heightM: number;
  rangeM: number;
  headingDeg: number;
  tiltDeg: number;
}

/** Something the camera travels with. Its heading turns the view too. */
export type Followed = Pick<MapView, "lat" | "lon" | "heightM" | "headingDeg">;

export interface Navigation {
  update: (seconds: number, followed: Followed | null) => void;
  /** Go and look at something. With `followed`, the heading is relative to it. `closeM` shows it whole. */
  goTo: (view: Omit<MapView, "heightM">, closeM: number, instant: boolean, followed?: Followed | null) => void;
  zoomBy: (factor: number) => void;
  /** Look straight down with north up, or lean again. */
  toggleFlat: () => void;
  faceNorth: () => void;
  /** The user asked for the view from above. */
  isFlat: () => boolean;
}

const MIN_RANGE_M = 250;
const MAX_RANGE_M = 5_000_000;
const DEFAULT_TILT = 48;

const wrap = (deg: number): number => ((((deg + 180) % 360) + 360) % 360) - 180;
const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

interface Grip {
  lat: number;
  lon: number;
  heightM: number;
}

export function createNavigation(
  scene: Scene,
  options: {
    calm: boolean;
    insets: () => { left: number; right: number; bottom: number };
    /** True while a pin is being dragged, which leaves the map still. */
    busy: () => boolean;
    onMove: () => void;
    onView: (headingDeg: number, flat: boolean) => void;
  },
): Navigation {
  const { camera, canvas, globe } = scene;
  scene.screenSpaceCameraController.enableInputs = false;
  scene.screenSpaceCameraController.enableCollisionDetection = false;

  const view: MapView = { lat: 0, lon: 0, heightM: 0, rangeM: 1e6, headingDeg: 0, tiltDeg: 0 };
  const goal = { rangeM: 1e6, headingDeg: 0, tiltDeg: 0 };
  /** The lean to come back to after zooming out and in again. */
  let chosenTilt = DEFAULT_TILT;
  let closeM = 1e6;
  let flat = false;
  let followed: Followed | null = null;
  let journey: { from: MapView; to: Omit<MapView, "heightM">; seconds: number; hop: number } | null = null;
  let hold: { grip: Grip; at: Cartesian2 } | null = null;
  /** Pixels covered on the left beyond those on the right, and at the bottom. */
  const covered = { left: 0, bottom: 0, known: false };

  // ---- Placing the camera ---------------------------------------------------------

  function metresPerPixel(rangeM: number): number {
    const fovy = (camera.frustum as { fovy?: number }).fovy ?? 1;
    return (2 * rangeM * Math.tan(fovy / 2)) / Math.max(canvas.clientHeight, 1);
  }

  function place(): void {
    const target = Cartesian3.fromDegrees(view.lon, view.lat, view.heightM);
    const local = Transforms.eastNorthUpToFixedFrame(target);
    const heading = CesiumMath.toRadians(view.headingDeg + (followed?.headingDeg ?? 0));
    const world = (x: number, y: number, z: number) =>
      Matrix4.multiplyByPointAsVector(local, new Cartesian3(x, y, z), new Cartesian3());
    const right = world(Math.cos(heading), -Math.sin(heading), 0);
    const mpp = metresPerPixel(view.rangeM);
    // Close to hills a leaning camera could end up inside one, so lean less there.
    for (let tiltDeg = view.tiltDeg; ; tiltDeg -= 1) {
      const tilt = CesiumMath.toRadians(Math.max(tiltDeg, 0));
      const direction = world(Math.sin(heading) * Math.sin(tilt), Math.cos(heading) * Math.sin(tilt), -Math.cos(tilt));
      const up = world(Math.sin(heading) * Math.cos(tilt), Math.cos(heading) * Math.cos(tilt), Math.sin(tilt));
      const eye = Cartesian3.clone(target);
      const add = (axis: Cartesian3, metres: number) =>
        Cartesian3.add(eye, Cartesian3.multiplyByScalar(axis, metres, new Cartesian3()), eye);
      add(direction, -view.rangeM);
      add(right, (-covered.left / 2) * mpp);
      add(up, (-covered.bottom / 2) * mpp);
      const spot = Cartographic.fromCartesian(eye);
      const groundM = globe.getHeight(spot) ?? 0;
      if (tiltDeg > 0 && spot.height < groundM + 40 + view.rangeM * 0.03) continue;
      Matrix4.clone(Matrix4.IDENTITY, camera.transform);
      Cartesian3.clone(eye, camera.position);
      Cartesian3.clone(direction, camera.direction);
      Cartesian3.clone(up, camera.up);
      Cartesian3.clone(right, camera.right);
      return;
    }
  }

  /** The point at this height under a pixel, on a smooth earth. */
  function levelUnder(at: Cartesian2, heightM: number): Grip | null {
    const { x, y, z } = Ellipsoid.WGS84.radii;
    const hit = camera.pickEllipsoid(at, new Ellipsoid(x + heightM, y + heightM, z + heightM));
    if (!hit) return null;
    const spot = Cartographic.fromCartesian(hit);
    return { lat: CesiumMath.toDegrees(spot.latitude), lon: CesiumMath.toDegrees(spot.longitude), heightM };
  }

  /** The ground under a pixel, unless it is so far off towards the horizon that it makes a poor grip. */
  function gripUnder(at: Cartesian2): Grip | null {
    const ray = camera.getPickRay(at);
    const hit = ray && (globe.pick(ray, scene) ?? camera.pickEllipsoid(at));
    if (!hit || Cartesian3.distance(hit, camera.positionWC) > view.rangeM * 3) return null;
    return levelUnder(at, Cartographic.fromCartesian(hit).height);
  }

  /** Slide the map so that a point on the ground sits under a pixel. */
  function keepUnder(grip: Grip, at: Cartesian2): void {
    for (let i = 0; i < 3; i += 1) {
      const now = levelUnder(at, grip.heightM);
      if (!now) return;
      view.lat = clamp(view.lat + grip.lat - now.lat, -85, 85);
      view.lon = wrap(view.lon + wrap(grip.lon - now.lon));
      place();
    }
  }

  function slide(dx: number, dy: number): void {
    const mpp = metresPerPixel(view.rangeM);
    const right = -dx * mpp;
    const ahead = (dy * mpp) / Math.max(Math.cos(CesiumMath.toRadians(view.tiltDeg)), 0.35);
    const heading = CesiumMath.toRadians(view.headingDeg);
    const north = ahead * Math.cos(heading) - right * Math.sin(heading);
    const east = ahead * Math.sin(heading) + right * Math.cos(heading);
    view.lat = clamp(view.lat + north / 111_320, -85, 85);
    view.lon = wrap(view.lon + east / (111_320 * Math.cos(CesiumMath.toRadians(view.lat))));
    place();
  }

  // ---- Every frame -----------------------------------------------------------------

  function travel(seconds: number): void {
    if (!journey) return;
    const { from, to, hop } = journey;
    journey.seconds += seconds;
    const s = clamp(journey.seconds / 1.3, 0, 1);
    const t = s * s * (3 - 2 * s);
    const end = followed ?? to;
    view.lat = mix(from.lat, end.lat, t);
    view.lon = wrap(from.lon + wrap(end.lon - from.lon) * t);
    if (followed) view.heightM = mix(from.heightM, followed.heightM, t);
    view.rangeM = Math.exp(mix(Math.log(from.rangeM), Math.log(to.rangeM), t)) * (1 + hop * Math.sin(Math.PI * t));
    view.headingDeg = from.headingDeg + wrap(to.headingDeg - from.headingDeg) * t;
    view.tiltDeg = mix(from.tiltDeg, to.tiltDeg, t);
    if (s === 1) journey = null;
  }

  /** Keep facing the same way when the heading starts or stops being relative. */
  function attach(next: Followed | null): void {
    if (Boolean(next) !== Boolean(followed)) {
      const turned = (followed?.headingDeg ?? 0) - (next?.headingDeg ?? 0);
      view.headingDeg += turned;
      goal.headingDeg += turned;
      if (journey) journey.from.headingDeg += turned;
    }
    followed = next;
  }

  function update(seconds: number, next: Followed | null): void {
    attach(next);

    const { left, right, bottom } = options.insets();
    const settle = covered.known && !options.calm ? 1 - Math.exp(-seconds * 9) : 1;
    covered.left = mix(covered.left, left - right, settle);
    covered.bottom = mix(covered.bottom, bottom, settle);
    covered.known = true;

    if (journey) {
      travel(seconds);
      place();
    } else {
      const ease = options.calm ? 1 : 1 - Math.exp(-seconds * 11);
      view.rangeM = Math.exp(mix(Math.log(view.rangeM), Math.log(goal.rangeM), ease));
      view.headingDeg += wrap(goal.headingDeg - view.headingDeg) * ease;
      view.tiltDeg = mix(view.tiltDeg, goal.tiltDeg, ease);
      if (followed) {
        view.lat = followed.lat;
        view.lon = followed.lon;
        view.heightM = followed.heightM;
      }
      place();
      if (hold && !followed) {
        keepUnder(hold.grip, hold.at);
        if (Math.abs(Math.log(view.rangeM / goal.rangeM)) < 0.002) hold = null;
      }
      glide(seconds);
    }
    if (!followed && touching.size === 0) {
      const groundM = globe.getHeight(Cartographic.fromDegrees(view.lon, view.lat));
      if (groundM !== undefined) view.heightM = mix(view.heightM, Math.max(groundM, 0), 1 - Math.exp(-seconds * 3));
    }
    options.onView(wrap(view.headingDeg + (followed?.headingDeg ?? 0)), (journey?.to.tiltDeg ?? goal.tiltDeg) < 5);
  }

  // ---- Requests --------------------------------------------------------------------

  /** The user takes over: stop any movement under way. */
  function takeOver(): void {
    if (journey) {
      journey = null;
      goal.rangeM = view.rangeM;
      goal.headingDeg = view.headingDeg;
      goal.tiltDeg = view.tiltDeg;
    }
    drift = { x: 0, y: 0 };
    hold = null;
  }

  function setRange(rangeM: number): void {
    const next = clamp(rangeM, MIN_RANGE_M, MAX_RANGE_M);
    goal.tiltDeg = tiltAfterZoom(goal.tiltDeg, chosenTilt, goal.rangeM, next, closeM);
    goal.rangeM = next;
  }

  function turn(dx: number, dy: number): void {
    goal.headingDeg += dx * 0.35;
    goal.tiltDeg = clamp(goal.tiltDeg - dy * 0.3, 0, followed ? 82 : MAX_TILT);
    chosenTilt = goal.tiltDeg;
    flat = goal.tiltDeg < 1;
  }

  function zoomBy(factor: number, at: Cartesian2 | null = null): void {
    takeOver();
    options.onMove();
    if (at && !followed) {
      const grip = gripUnder(at);
      if (grip) hold = { grip, at };
    }
    setRange(goal.rangeM * factor);
  }

  function goTo(to: Omit<MapView, "heightM">, close: number, instant: boolean, next: Followed | null = null): void {
    attach(next);
    closeM = close;
    chosenTilt = to.tiltDeg;
    hold = null;
    drift = { x: 0, y: 0 };
    Object.assign(goal, { rangeM: to.rangeM, headingDeg: to.headingDeg, tiltDeg: to.tiltDeg });
    if (instant || options.calm) {
      journey = null;
      Object.assign(view, to);
      place();
      return;
    }
    // Rise on the way to somewhere far off, rather than skimming the ground.
    const metres = Math.hypot(to.lat - view.lat, wrap(to.lon - view.lon) * Math.cos(CesiumMath.toRadians(to.lat))) * 111_320;
    const hop = clamp((metres * 0.7) / Math.max(to.rangeM, view.rangeM) - 1, 0, MAX_RANGE_M / Math.max(to.rangeM, view.rangeM));
    journey = { from: { ...view }, to, seconds: 0, hop };
  }

  function toggleFlat(): void {
    takeOver();
    options.onMove();
    if (goal.tiltDeg >= 5) {
      flat = true;
      chosenTilt = 0;
      goal.tiltDeg = 0;
      goal.headingDeg = 0;
    } else {
      flat = false;
      chosenTilt = DEFAULT_TILT;
      goal.tiltDeg = DEFAULT_TILT;
    }
  }

  // ---- Mouse, trackpad and touch ------------------------------------------------------

  const touching = new Map<number, Cartesian2>();
  let drag: { kind: "slide" | "turn"; last: Cartesian2; grip: Grip | null; atMs: number; moving: boolean } | null = null;
  let pinch: { middle: Cartesian2; apart: number; angle: number; rangeM: number; headingDeg: number; twist: number; grip: Grip | null } | null = null;
  let drift = { x: 0, y: 0 };

  function glide(seconds: number): void {
    if (drag || (!drift.x && !drift.y)) return;
    slide(drift.x * seconds, drift.y * seconds);
    const keep = Math.exp(-seconds * 6);
    drift = { x: drift.x * keep, y: drift.y * keep };
    if (Math.hypot(drift.x, drift.y) < 12) drift = { x: 0, y: 0 };
  }

  const spotOf = (event: MouseEvent): Cartesian2 => {
    const box = canvas.getBoundingClientRect();
    return new Cartesian2(event.clientX - box.left, event.clientY - box.top);
  };

  function beginPinch(): void {
    const [a, b] = [...touching.values()];
    const middle = new Cartesian2((a.x + b.x) / 2, (a.y + b.y) / 2);
    pinch = {
      middle,
      apart: Math.max(Cartesian2.distance(a, b), 10),
      angle: CesiumMath.toDegrees(Math.atan2(b.y - a.y, b.x - a.x)),
      rangeM: view.rangeM,
      headingDeg: view.headingDeg,
      twist: 0,
      grip: gripUnder(middle),
    };
  }

  function movePinch(): void {
    if (!pinch) return;
    const [a, b] = [...touching.values()];
    const middle = new Cartesian2((a.x + b.x) / 2, (a.y + b.y) / 2);
    setRange((pinch.rangeM * pinch.apart) / Math.max(Cartesian2.distance(a, b), 10));
    const twist = wrap(CesiumMath.toDegrees(Math.atan2(b.y - a.y, b.x - a.x)) - pinch.angle);
    // A pinch is never quite straight, so only a clear twist turns the map.
    if (pinch.twist === 0 && Math.abs(twist) > 12) pinch.twist = Math.sign(twist) * 12;
    if (pinch.twist !== 0) goal.headingDeg = pinch.headingDeg - (twist - pinch.twist);
    view.rangeM = goal.rangeM;
    view.headingDeg = goal.headingDeg;
    view.tiltDeg = goal.tiltDeg;
    place();
    if (followed) return;
    if (pinch.grip) keepUnder(pinch.grip, middle);
    else slide(middle.x - pinch.middle.x, middle.y - pinch.middle.y);
    pinch.middle = middle;
  }

  function beginDrag(at: Cartesian2, turning: boolean): void {
    const kind = turning || followed ? "turn" : "slide";
    drag = { kind, last: at, grip: kind === "slide" ? gripUnder(at) : null, atMs: performance.now(), moving: false };
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (options.busy() || (event.pointerType === "mouse" && touching.size > 0)) return;
    const at = spotOf(event);
    takeOver();
    touching.set(event.pointerId, at);
    canvas.setPointerCapture(event.pointerId);
    if (touching.size === 2) {
      drag = null;
      options.onMove();
      beginPinch();
    } else if (touching.size === 1) {
      beginDrag(at, event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey);
    }
  });

  canvas.addEventListener("pointermove", (event) => {
    if (!touching.has(event.pointerId)) return;
    const at = spotOf(event);
    touching.set(event.pointerId, at);
    if (pinch && touching.size === 2) return movePinch();
    if (!drag) return;
    const dx = at.x - drag.last.x;
    const dy = at.y - drag.last.y;
    // A click is rarely perfectly still, so ignore the first few pixels.
    if (!drag.moving && Math.hypot(dx, dy) < 5) return;
    if (!drag.moving) options.onMove();
    drag.moving = true;
    if (drag.kind === "turn") {
      turn(dx, dy);
    } else {
      if (drag.grip) keepUnder(drag.grip, at);
      else slide(dx, dy);
      const now = performance.now();
      const seconds = Math.max((now - drag.atMs) / 1000, 0.004);
      const blend = Math.min(1, seconds * 18);
      drift = { x: mix(drift.x, dx / seconds, blend), y: mix(drift.y, dy / seconds, blend) };
      drag.atMs = now;
    }
    drag.last = at;
  });

  const release = (event: PointerEvent): void => {
    if (!touching.delete(event.pointerId)) return;
    const rested = !drag || performance.now() - drag.atMs > 80;
    if (options.calm || rested || drag?.kind !== "slide") drift = { x: 0, y: 0 };
    drag = null;
    pinch = null;
    if (touching.size === 1) beginDrag([...touching.values()][0], false);
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("contextmenu", (event) => event.preventDefault());

  canvas.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      const lines = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? 400 : 1;
      // Browsers report a trackpad pinch as a wheel turn with Ctrl held, in much smaller steps.
      const step = clamp(event.deltaY * lines * (event.ctrlKey ? 0.01 : 0.0022), -0.45, 0.45);
      zoomBy(Math.exp(step), spotOf(event));
    },
    { passive: false },
  );

  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", "Map. Arrow keys move it, plus and minus zoom, Shift with the arrow keys turns and tilts it.");
  canvas.addEventListener("keydown", (event) => {
    const arrow = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key];
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (arrow) {
      takeOver();
      options.onMove();
      if (event.shiftKey || followed) turn(arrow[0] * -30, arrow[1] * -20);
      else if (options.calm) slide(arrow[0] * 80, arrow[1] * 80);
      else drift = { x: arrow[0] * 520, y: arrow[1] * 520 };
    } else if (event.key === "+" || event.key === "=") zoomBy(1 / 1.5);
    else if (event.key === "-" || event.key === "_") zoomBy(1.5);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });

  return {
    update,
    goTo,
    zoomBy: (factor) => zoomBy(factor),
    toggleFlat,
    faceNorth: () => {
      takeOver();
      options.onMove();
      goal.headingDeg = 0;
    },
    isFlat: () => flat,
  };
}
