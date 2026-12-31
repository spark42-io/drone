/**
 * The 3D view: relief ground, the reach of the aircraft, the solved flight path,
 * and the selected aircraft flying it.
 *
 * Ground, path and aircraft heights are all drawn HEIGHT_SCALE times taller, so
 * a gap that looks clear on screen is clear. The aircraft is drawn far larger
 * than life so it can be seen.
 */

import {
  Cartesian2,
  Cartesian3,
  Cartographic,
  Color,
  CustomDataSource,
  DirectionalLight,
  EllipsoidTerrainProvider,
  HeadingPitchRange,
  HeadingPitchRoll,
  HeightReference,
  ImageryLayer,
  Math as CesiumMath,
  Material,
  Matrix4,
  Model,
  ModelAnimationLoop,
  PolylineCollection,
  PolylineDashMaterialProperty,
  PolylineOutlineMaterialProperty,
  SceneTransforms,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  Transforms,
  UrlTemplateImageryProvider,
  VerticalOrigin,
  Viewer,
  type ImageryProvider,
  type Polyline,
} from "cesium";
import "cesium/Build/Cesium/Widgets/widgets.css";
import type { EnvelopeSample, LatLon, PathSample } from "./physics/index.ts";
import { bearingDeg, destinationPoint, haversineM, sampleAlong } from "./physics/index.ts";
import { heightOverlay, reliefImagery, reliefTerrain, type Theme } from "./relief.ts";
import type { Terrain } from "./terrain.ts";

export const HEIGHT_SCALE = 3;

export type Layer = "relief" | "satellite" | "street";
export type CameraMode = "overview" | "follow";
export type PinName = "launch" | "dest";

export interface PlanModel {
  mode: "range" | "point";
  launch: LatLon;
  dest: LatLon | null;
  envelope: EnvelopeSample[];
  path: PathSample[];
  /** How far along the path the aircraft can really get. */
  flyableM: number;
  /** Why it stops there, shown on the map. Empty when it completes the flight. */
  stopLabel: string;
  cruiseAltM: number;
  windFromDeg: number;
  windSpeedMps: number;
  /** Distances written on the edge of the range shapes. */
  labels: Array<{ headingDeg: number; rangeM: number; text: string }>;
}

export interface AircraftPose {
  lat: number;
  lon: number;
  altM: number;
  headingDeg: number;
  /** Climb angle along the ground track, before heights are scaled. */
  climbDeg: number;
  distanceM: number;
}

export interface FlightScene {
  setPlan: (plan: PlanModel) => void;
  setAircraft: (url: string) => void;
  setPose: (pose: AircraftPose | null) => void;
  setCamera: (mode: CameraMode) => void;
  /** Wait for a click that places this pin, or stop waiting. */
  setPicking: (name: PinName | null) => void;
  /** Draw a line from launch to the spot being checked. */
  setSpot: (spot: LatLon | null, good: boolean) => void;
  setLayer: (layer: Layer, theme: Theme) => void;
  /** Look at the whole plan. Skips the camera move when `instant` is set. */
  frame: (instant?: boolean) => void;
}

const INK = "#12203a";
const ROUTE = Color.fromCssColorString("#b3125f");
const REACH = Color.fromCssColorString("#1b4f9c");
const REACH_NIGHT = Color.fromCssColorString("#7fb2ff");
const ROUTE_NIGHT = Color.fromCssColorString("#ff5fa8");
const STOP = "#c2370f";
const STREAKS = 46;

const drawn = (point: LatLon, altM: number): Cartesian3 =>
  Cartesian3.fromDegrees(point.lon, point.lat, altM * HEIGHT_SCALE);

/** A label on a short stem, drawn once and reused as a map pin. */
function pin(text: string, color: string, stem = 26): HTMLCanvasElement {
  const ratio = 2;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d") as CanvasRenderingContext2D;
  const font = "700 13px B612, Verdana, sans-serif";
  context.font = font;
  const width = Math.ceil(context.measureText(text).width) + 22;
  canvas.width = (width + 4) * ratio;
  canvas.height = (28 + stem + 8) * ratio;
  context.scale(ratio, ratio);
  const middle = (width + 4) / 2;
  context.shadowColor = "rgba(10, 20, 40, 0.35)";
  context.shadowBlur = 4;
  context.fillStyle = color;
  context.beginPath();
  context.roundRect(2, 2, width, 26, 13);
  context.fill();
  context.shadowBlur = 0;
  if (stem > 0) {
    context.fillRect(middle - 1, 27, 2, stem);
    context.beginPath();
    context.arc(middle, 28 + stem, 5, 0, Math.PI * 2);
    context.fill();
    context.strokeStyle = "#fff";
    context.lineWidth = 2;
    context.stroke();
  }
  context.font = font;
  context.fillStyle = "#fff";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(text, middle, 15.5);
  return canvas;
}

export function createScene(
  container: HTMLElement,
  terrain: Terrain,
  options: {
    calm: boolean;
    onPick: (point: LatLon, at: { x: number; y: number }) => void;
    /** The spot under a resting mouse, or null when it leaves or the view moves. */
    onHover: (point: LatLon | null, at: { x: number; y: number }) => void;
    onDrag: (name: PinName, point: LatLon, done: boolean) => void;
    /** Screen space covered by panels, in pixels. */
    insets: () => { left: number; bottom: number };
  },
): FlightScene {
  const viewer = new Viewer(container, {
    animation: false,
    timeline: false,
    baseLayerPicker: false,
    geocoder: false,
    homeButton: false,
    sceneModePicker: false,
    navigationHelpButton: false,
    fullscreenButton: false,
    infoBox: false,
    selectionIndicator: false,
    shouldAnimate: true,
    terrainProvider: new EllipsoidTerrainProvider(),
    baseLayer: false,
    skyBox: false,
    useBrowserRecommendedResolution: false,
  });
  const { scene, camera } = viewer;
  viewer.resolutionScale = Math.min(1, 2 / window.devicePixelRatio);
  viewer.terrainProvider = reliefTerrain(terrain);
  viewer.screenSpaceEventHandler.removeInputAction(ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
  scene.verticalExaggeration = HEIGHT_SCALE;
  scene.globe.depthTestAgainstTerrain = true;
  scene.globe.showGroundAtmosphere = false;
  scene.screenSpaceCameraController.minimumZoomDistance = 250;
  scene.screenSpaceCameraController.maximumZoomDistance = 3_000_000;
  const overlay = heightOverlay(HEIGHT_SCALE);
  scene.globe.material = overlay;

  let plan: PlanModel | null = null;
  let theme: Theme = "light";
  let layer: Layer | null = null;
  let mode: CameraMode = "overview";
  let pose: AircraftPose | null = null;

  // ---- Map layers -------------------------------------------------------

  const esri = (name: string) =>
    new UrlTemplateImageryProvider({
      url: `https://server.arcgisonline.com/ArcGIS/rest/services/${name}/MapServer/tile/{z}/{y}/{x}`,
      credit: "Esri",
      maximumLevel: 17,
    });
  const providers: Record<Layer, () => ImageryProvider> = {
    relief: () => reliefImagery(terrain, theme),
    satellite: () => esri("World_Imagery"),
    street: () =>
      new UrlTemplateImageryProvider({
        url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
        credit: "© OpenStreetMap contributors",
        maximumLevel: 18,
      }),
  };

  function setLayer(nextLayer: Layer, nextTheme: Theme): void {
    if (layer === nextLayer && theme === nextTheme) return;
    layer = nextLayer;
    theme = nextTheme;
    const night = theme === "dark";
    viewer.imageryLayers.removeAll();
    viewer.imageryLayers.add(new ImageryLayer(providers[layer](), {}));
    if (layer === "satellite") {
      viewer.imageryLayers.add(new ImageryLayer(esri("Reference/World_Boundaries_and_Places"), {}));
    }
    scene.globe.baseColor = Color.fromCssColorString(night ? "#0a162c" : "#9ec8e2");
    scene.backgroundColor = Color.fromCssColorString(night ? "#060d1c" : "#dcebf5");
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = !night;
    overlay.uniforms.contourColor = Color.fromCssColorString(night ? "#a9c4e6" : "#5b4a33");
    overlay.uniforms.highColor = Color.fromCssColorString(night ? "#ff7a45" : "#d9481c");
    if (plan) setPlan(plan);
  }

  // ---- The plan: reach, path, pins ---------------------------------------

  const pins = new CustomDataSource("pins");
  void viewer.dataSources.add(pins);
  // Ground shapes take several frames to build. The finished set stays up until
  // its replacement is ready, and changes made meanwhile wait their turn.
  let finished: CustomDataSource | null = null;
  let building: { source: CustomDataSource; frames: number } | null = null;
  let waiting = false;
  let planKey = "";

  function setPlan(next: PlanModel): void {
    const key = JSON.stringify([next, theme, layer]);
    if (key === planKey) return;
    planKey = key;
    plan = next;
    overlay.uniforms.cruiseM = next.cruiseAltM * HEIGHT_SCALE;
    // Lit from high in the local north-west so the aircraft matches the relief.
    const frameHere = Transforms.eastNorthUpToFixedFrame(drawn(next.launch, 0));
    const down = Matrix4.multiplyByPointAsVector(
      frameHere,
      Cartesian3.normalize(new Cartesian3(0.45, -0.45, -0.9), new Cartesian3()),
      new Cartesian3(),
    );
    scene.light = new DirectionalLight({ direction: down, intensity: 2.6 });

    placePins(next);
    if (building) waiting = true;
    else buildShapes(next);
    seedStreaks();
  }

  const isNight = () => theme === "dark" || layer === "satellite";

  /** Swap in shapes that are ready, then start on any change that was waiting. */
  function settleShapes(): void {
    if (!building) return;
    building.frames += 1;
    if (building.frames < 3 || !viewer.dataSourceDisplay.ready) return;
    if (finished) viewer.dataSources.remove(finished, true);
    finished = building.source;
    building = null;
    if (waiting && plan) {
      waiting = false;
      buildShapes(plan);
    }
  }

  function placePins(next: PlanModel): void {
    pins.entities.suspendEvents();
    pins.entities.removeAll();
    if (next.mode === "range") {
      for (const { headingDeg, rangeM, text } of next.labels) {
        if (rangeM > 1) marker(destinationPoint(next.launch, headingDeg, rangeM), text, isNight() ? "#2b62b4" : "#1b4f9c");
      }
    }
    if (next.stopLabel) marker(sampleAlong(next.path, next.flyableM), next.stopLabel, STOP);
    marker(next.launch, "Start", INK, "launch");
    if (next.dest) marker(next.dest, "Finish", "#b3125f", "dest");
    pins.entities.resumeEvents();
  }

  function buildShapes(next: PlanModel): void {
    const night = isNight();
    const reach = night ? REACH_NIGHT : REACH;
    const route = night ? ROUTE_NIGHT : ROUTE;
    const source = new CustomDataSource("shapes");
    const { entities } = source;

    if (next.mode === "range") {
      // The edge of a trip home is the bold one. One way is a lighter line outside it.
      const zones = [
        { key: "oneWayRangeM", fill: 0.06, width: 2 },
        { key: "returnRangeM", fill: 0.16, width: 4.5 },
      ] as const;
      for (const { key, fill, width } of zones) {
        const rim = next.envelope
          .filter((sample) => sample[key] > 1)
          .map((sample) => drawn(destinationPoint(next.launch, sample.headingDeg, sample[key]), 0));
        if (rim.length < 3) continue;
        const outline = [...rim, rim[0]];
        entities.add({ polygon: { hierarchy: outline, material: reach.withAlpha(fill) } });
        entities.add({ polyline: { positions: outline, width, material: reach, clampToGround: true } });
      }
    }

    if (next.path.length > 1) {
      const clear = cut(next.path, 0, next.flyableM);
      const beyond = cut(next.path, next.flyableM, Infinity);
      if (clear.length > 1) {
        const positions = clear.map((sample) => drawn(sample, sample.altM));
        entities.add({
          wall: {
            positions,
            minimumHeights: clear.map(() => 0),
            material: route.withAlpha(0.1),
          },
        });
        entities.add({
          polyline: {
            positions,
            width: 5,
            material: new PolylineOutlineMaterialProperty({
              color: route,
              outlineColor: Color.WHITE.withAlpha(night ? 0.25 : 0.9),
              outlineWidth: 1.5,
            }),
            depthFailMaterial: route.withAlpha(0.45),
          },
        });
      }
      if (beyond.length > 1) {
        entities.add({
          polyline: {
            positions: beyond.map((sample) => drawn(sample, sample.altM)),
            width: 3,
            material: new PolylineDashMaterialProperty({ color: Color.fromCssColorString(STOP) }),
            depthFailMaterial: new PolylineDashMaterialProperty({
              color: Color.fromCssColorString(STOP).withAlpha(0.6),
            }),
          },
        });
      }
    }
    building = { source, frames: 0 };
    void viewer.dataSources.add(source);
  }

  function cut(path: PathSample[], fromM: number, toM: number): PathSample[] {
    const end = path[path.length - 1].distanceM;
    if (fromM >= end) return [];
    const inside = path.filter((sample) => sample.distanceM > fromM && sample.distanceM < toM);
    return [sampleAlong(path, fromM), ...inside, sampleAlong(path, Math.min(toM, end))];
  }

  function marker(at: LatLon, text: string, color: string, name?: PinName): void {
    pins.entities.add({
      id: name,
      position: Cartesian3.fromDegrees(at.lon, at.lat),
      billboard: {
        image: pin(text, color),
        scale: 0.5,
        verticalOrigin: VerticalOrigin.BOTTOM,
        heightReference: HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
  }

  // ---- The aircraft -------------------------------------------------------

  let aircraft: Model | null = null;
  let wanted = "";
  let shownHeading: number | null = null;
  let bank = 0;
  const stalk = scene.primitives.add(new PolylineCollection()) as PolylineCollection;
  const stalkLine: Polyline = stalk.add({
    show: false,
    width: 1.5,
    material: Material.fromType("Color", { color: Color.fromCssColorString(INK).withAlpha(0.55) }),
  });

  function setAircraft(url: string): void {
    if (url === wanted) return;
    wanted = url;
    void Model.fromGltfAsync({ url, minimumPixelSize: 96, scale: 1 }).then((model) => {
      if (url !== wanted) {
        model.destroy();
        return;
      }
      if (aircraft) scene.primitives.remove(aircraft);
      aircraft = scene.primitives.add(model) as Model;
      aircraft.enableVerticalExaggeration = false;
      aircraft.show = pose !== null;
      model.readyEvent.addEventListener(() => {
        model.activeAnimations.addAll({ loop: ModelAnimationLoop.REPEAT });
      });
    });
  }

  function setPose(next: AircraftPose | null): void {
    // A jump along the path, such as scrubbing, should not swing the aircraft round.
    if (!next || !pose || Math.abs(next.distanceM - pose.distanceM) > 5000) shownHeading = null;
    pose = next;
  }

  function placeAircraft(seconds: number): Matrix4 | null {
    if (!pose) {
      if (aircraft) aircraft.show = false;
      stalkLine.show = false;
      return null;
    }
    const turn = shownHeading === null ? 0 : ((pose.headingDeg - shownHeading + 540) % 360) - 180;
    const step = turn * Math.min(1, seconds * 2.2);
    shownHeading = shownHeading === null ? pose.headingDeg : (shownHeading + step + 360) % 360;
    const lean = Math.max(-38, Math.min(38, turn * 0.9));
    bank += (lean - bank) * Math.min(1, seconds * 4);

    const ground = scene.globe.getHeight(Cartographic.fromDegrees(pose.lon, pose.lat)) ?? 0;
    const height = Math.max(pose.altM * HEIGHT_SCALE, ground + 4);
    const position = Cartesian3.fromDegrees(pose.lon, pose.lat, height);
    const climb = CesiumMath.toDegrees(Math.atan(Math.tan(CesiumMath.toRadians(pose.climbDeg)) * HEIGHT_SCALE));
    // The model's nose points along the frame's east axis, a quarter turn from north.
    const hpr = HeadingPitchRoll.fromDegrees(shownHeading - 90, climb, bank);
    if (aircraft) {
      aircraft.show = true;
      aircraft.minimumPixelSize = (mode === "follow" ? 170 : 92) * Math.min(1, container.clientWidth / 900 + 0.25);
      Transforms.headingPitchRollToFixedFrame(position, hpr, undefined, undefined, aircraft.modelMatrix);
    }
    stalkLine.show = height - ground > 20;
    stalkLine.positions = [position, Cartesian3.fromDegrees(pose.lon, pose.lat, ground)];
    return Transforms.headingPitchRollToFixedFrame(position, HeadingPitchRoll.fromDegrees(shownHeading - 90, 0, 0));
  }

  // ---- Wind ----------------------------------------------------------------

  const streaks = scene.primitives.add(new PolylineCollection()) as PolylineCollection;
  const drops: Array<{ line: Polyline; at: LatLon; age: number; life: number }> = [];
  for (let i = 0; i < STREAKS; i += 1) {
    const line = streaks.add({
      width: 3,
      material: new Material({
        fabric: {
          type: "WindStreak",
          uniforms: { color: Color.WHITE, fade: 0 },
          source: `
            czm_material czm_getMaterial(czm_materialInput materialInput) {
              czm_material material = czm_getDefaultMaterial(materialInput);
              material.diffuse = color.rgb;
              float across = 1.0 - abs(materialInput.st.t - 0.5) * 2.0;
              material.alpha = fade * pow(materialInput.st.s, 1.6) * smoothstep(0.0, 0.6, across);
              return material;
            }`,
        },
        translucent: true,
      }),
    });
    drops.push({ line, at: { lat: 0, lon: 0 }, age: 0, life: 1 });
  }

  /** The patch of sky the wind is drawn in: around the aircraft, or the whole plan. */
  function windPatch(): { centre: LatLon; radiusM: number } | null {
    if (!plan) return null;
    if (mode === "follow" && pose) return { centre: pose, radiusM: 2600 };
    return { centre: planCentre(plan).centre, radiusM: planCentre(plan).spanM * 0.8 };
  }

  function seedStreaks(): void {
    const patch = windPatch();
    if (!patch) return;
    for (const drop of drops) {
      drop.life = 3 + Math.random() * 4;
      drop.age = Math.random() * drop.life;
      drop.at = destinationPoint(patch.centre, Math.random() * 360, Math.sqrt(Math.random()) * patch.radiusM);
    }
  }

  function moveStreaks(seconds: number): void {
    const patch = windPatch();
    const speed = plan?.windSpeedMps ?? 0;
    streaks.show = speed > 0.2 && patch !== null;
    if (!streaks.show || !patch || !plan) return;
    const toward = plan.windFromDeg + 180;
    const strength = 0.35 + speed / 12;
    const lengthM = patch.radiusM * 0.075 * strength;
    const color = Color.fromCssColorString(theme === "light" && layer === "relief" ? "#2f6fb5" : "#ffffff");
    for (const drop of drops) {
      drop.age += seconds;
      if (drop.age > drop.life) {
        drop.age = 0;
        drop.at = destinationPoint(patch.centre, Math.random() * 360, Math.sqrt(Math.random()) * patch.radiusM);
      }
      if (seconds > 0) drop.at = destinationPoint(drop.at, toward, lengthM * 0.55 * seconds);
      const head = destinationPoint(drop.at, toward, lengthM);
      drop.line.positions = [drawn(drop.at, plan.cruiseAltM), drawn(head, plan.cruiseAltM)];
      drop.line.material.uniforms.color = color;
      drop.line.material.uniforms.fade = Math.sin((Math.PI * drop.age) / drop.life) * 0.75;
    }
  }

  // ---- Camera ----------------------------------------------------------------

  function planCentre(model: PlanModel): { centre: LatLon; spanM: number } {
    if (model.mode === "point" && model.dest) {
      const path = model.path.length > 1 ? model.path : null;
      const spanM = Math.max(haversineM(model.launch, model.dest), 3000);
      const mid = path
        ? sampleAlong(path, spanM / 2)
        : { lat: (model.launch.lat + model.dest.lat) / 2, lon: (model.launch.lon + model.dest.lon) / 2 };
      return { centre: mid, spanM: spanM * 0.62 };
    }
    return { centre: model.launch, spanM: Math.max(...model.envelope.map((sample) => sample.oneWayRangeM * 0.88), 5000) };
  }

  /** Metres covered by one screen pixel at a distance from the camera. */
  function metresPerPixel(rangeM: number): number {
    const fovy = (camera.frustum as { fovy?: number }).fovy ?? 1;
    return (2 * rangeM * Math.tan(fovy / 2)) / Math.max(container.clientHeight, 1);
  }

  function frame(instant = false): void {
    if (!plan) return;
    camera.lookAtTransform(Matrix4.IDENTITY);
    const { centre, spanM } = planCentre(plan);
    const { left, bottom } = options.insets();
    const freeWidth = Math.max(container.clientWidth - left, 200);
    const freeHeight = Math.max(container.clientHeight - bottom, 160);
    const pitch = plan.mode === "point" ? -30 : -42;
    const wide = (2.35 * spanM) / freeWidth;
    const tall = (2.35 * spanM * Math.sin(CesiumMath.toRadians(-pitch))) / freeHeight;
    const rangeM = (Math.max(wide, tall) / metresPerPixel(1)) * (plan.mode === "point" ? 0.82 : 1.05);
    // Look across a route from the side, so its climb and the hills show.
    const along = plan.path.length > 1 ? plan.path : null;
    const side =
      plan.mode === "point" && plan.dest && along
        ? headingBetween(plan.launch, plan.dest) - 62
        : 20;
    const mpp = metresPerPixel(rangeM);
    const shifted = destinationPoint(
      destinationPoint(centre, side - 90, (left / 2) * mpp),
      side + 180,
      ((bottom / 2) * mpp) / Math.sin(CesiumMath.toRadians(-pitch)),
    );
    const target = Cartesian3.fromDegrees(shifted.lon, shifted.lat, 0);
    const heading = CesiumMath.toRadians(side);
    const pitchRad = CesiumMath.toRadians(pitch);
    const frameAt = Transforms.eastNorthUpToFixedFrame(target);
    const offset = new Cartesian3(
      -Math.sin(heading) * Math.cos(pitchRad) * rangeM,
      -Math.cos(heading) * Math.cos(pitchRad) * rangeM,
      -Math.sin(pitchRad) * rangeM,
    );
    const destination = Matrix4.multiplyByPoint(frameAt, offset, new Cartesian3());
    if (instant || options.calm) {
      camera.lookAt(target, new HeadingPitchRange(heading, pitchRad, rangeM));
      camera.lookAtTransform(Matrix4.IDENTITY);
      return;
    }
    camera.flyTo({
      destination,
      orientation: {
        direction: Cartesian3.normalize(Cartesian3.subtract(target, destination, new Cartesian3()), new Cartesian3()),
        up: Matrix4.multiplyByPointAsVector(
          frameAt,
          new Cartesian3(
            Math.sin(heading) * -Math.sin(pitchRad),
            Math.cos(heading) * -Math.sin(pitchRad),
            Math.cos(pitchRad),
          ),
          new Cartesian3(),
        ),
      },
      duration: 1.4,
    });
  }

  function headingBetween(a: LatLon, b: LatLon): number {
    const dLon = (((b.lon - a.lon + 540) % 360) - 180) * Math.cos(CesiumMath.toRadians((a.lat + b.lat) / 2));
    return CesiumMath.toDegrees(Math.atan2(dLon, b.lat - a.lat));
  }

  let chasing = false;

  function setCamera(next: CameraMode): void {
    if (next === mode) return;
    mode = next;
    chasing = false;
    seedStreaks();
    if (next === "overview") frame();
  }

  /** Keep the camera with the aircraft, but let the user orbit and zoom around it. */
  function chase(frameAt: Matrix4): void {
    let offset: Cartesian3;
    if (chasing) {
      offset = Cartesian3.clone(camera.position);
    } else {
      camera.cancelFlight();
      const behind = new HeadingPitchRange(0, 0, 1500);
      offset = new Cartesian3(-behind.range * 0.86, behind.range * 0.34, behind.range * 0.31);
      chasing = true;
    }
    // Slide the point being watched so the aircraft sits in the uncovered part.
    const { left, bottom } = options.insets();
    const mpp = metresPerPixel(Cartesian3.magnitude(offset));
    const origin = Matrix4.getTranslation(frameAt, new Cartesian3());
    Cartesian3.add(origin, Cartesian3.multiplyByScalar(camera.rightWC, (-left / 2) * mpp, new Cartesian3()), origin);
    Cartesian3.add(origin, Cartesian3.multiplyByScalar(camera.upWC, (-bottom / 2) * mpp, new Cartesian3()), origin);
    camera.lookAtTransform(Matrix4.setTranslation(frameAt, origin, new Matrix4()), offset);
  }

  let last = performance.now();
  scene.preUpdate.addEventListener(() => {
    settleShapes();
    const now = performance.now();
    const seconds = Math.min(0.1, (now - last) / 1000);
    last = now;
    const frameAt = placeAircraft(seconds);
    if (mode === "follow" && frameAt) chase(frameAt);
    moveStreaks(options.calm ? 0 : seconds);
    const eyeM = camera.positionCartographic?.height ?? 1e6;
    overlay.uniforms.contourAlpha = 0.34 * Math.max(0, Math.min(1, (16_000 - eyeM) / 9_000));
  });

  // ---- Pointer: click a spot, drag a pin to move it ------------------------------

  const spotLine: Polyline = stalk.add({
    show: false,
    width: 2.5,
    material: Material.fromType("PolylineDash", { color: REACH, dashLength: 12 }),
  });

  function setSpot(spot: LatLon | null, good: boolean): void {
    spotLine.show = spot !== null && plan !== null;
    if (!spot || !plan) return;
    const from = plan.launch;
    const altM = plan.cruiseAltM;
    const lengthM = haversineM(from, spot);
    const heading = bearingDeg(from, spot);
    spotLine.positions = Array.from({ length: 17 }, (_, i) =>
      drawn(destinationPoint(from, heading, (lengthM * i) / 16), i === 0 || i === 16 ? 0 : altM),
    );
    spotLine.material.uniforms.color = good
      ? isNight() ? REACH_NIGHT : REACH
      : Color.fromCssColorString(STOP);
  }

  let picking: PinName | null = null;
  function setPicking(name: PinName | null): void {
    picking = name;
    scene.canvas.style.cursor = name ? "crosshair" : "";
  }
  scene.canvas.addEventListener("pointerleave", () => options.onHover(null, { x: 0, y: 0 }));

  const handler = new ScreenSpaceEventHandler(scene.canvas);
  let dragging: PinName | null = null;
  let grip = new Cartesian2();
  let pressed = false;
  const held = (position: Cartesian2) => groundUnder(Cartesian2.add(position, grip, new Cartesian2()));

  function groundUnder(position: Cartesian2): LatLon | null {
    const ray = camera.getPickRay(position);
    const hit =
      (ray && scene.globe.pick(ray, scene)) ?? camera.pickEllipsoid(position, scene.globe.ellipsoid);
    if (!hit) return null;
    const carto = Cartographic.fromCartesian(hit);
    return { lat: CesiumMath.toDegrees(carto.latitude), lon: CesiumMath.toDegrees(carto.longitude) };
  }
  function pinUnder(position: Cartesian2): PinName | null {
    const id = (scene.pick(position) as { id?: { id?: string } } | undefined)?.id?.id;
    return id === "launch" || id === "dest" ? id : null;
  }
  handler.setInputAction((event: { position: Cartesian2 }) => {
    dragging = picking ? null : pinUnder(event.position);
    pressed = true;
    options.onHover(null, event.position);
    const at = dragging === "launch" ? plan?.launch : plan?.dest;
    if (!dragging || !at) return;
    scene.screenSpaceCameraController.enableInputs = false;
    // The label is held well above the spot it marks, so keep that gap while dragging.
    const groundM = scene.globe.getHeight(Cartographic.fromDegrees(at.lon, at.lat)) ?? 0;
    const tip = SceneTransforms.worldToWindowCoordinates(scene, Cartesian3.fromDegrees(at.lon, at.lat, groundM));
    grip = tip ? Cartesian2.subtract(tip, event.position, new Cartesian2()) : new Cartesian2();
  }, ScreenSpaceEventType.LEFT_DOWN);
  handler.setInputAction((event: { endPosition: Cartesian2 }) => {
    if (!dragging) {
      if (pressed || !matchMedia("(hover: hover)").matches) return;
      const pinned = picking ? null : pinUnder(event.endPosition);
      scene.canvas.style.cursor = picking ? "crosshair" : pinned ? "grab" : "";
      const spot = pinned || mode === "follow" ? null : groundUnder(event.endPosition);
      options.onHover(spot, event.endPosition);
      return;
    }
    scene.canvas.style.cursor = "grabbing";
    const point = held(event.endPosition);
    if (point) options.onDrag(dragging, point, false);
  }, ScreenSpaceEventType.MOUSE_MOVE);
  handler.setInputAction((event: { position: Cartesian2 }) => {
    pressed = false;
    if (!dragging) return;
    const name = dragging;
    dragging = null;
    scene.screenSpaceCameraController.enableInputs = true;
    const point = held(event.position);
    if (point) options.onDrag(name, point, true);
  }, ScreenSpaceEventType.LEFT_UP);
  handler.setInputAction((event: { position: Cartesian2 }) => {
    if (!picking && (mode === "follow" || pinUnder(event.position))) return;
    const point = groundUnder(event.position);
    if (point) options.onPick(point, event.position);
  }, ScreenSpaceEventType.LEFT_CLICK);

  return { setPlan, setAircraft, setPose, setCamera, setLayer, setPicking, setSpot, frame };
}
