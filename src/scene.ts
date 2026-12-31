/**
 * Cesium globe for the range envelope and the climb / cruise / descent path.
 *
 * Real cruise heights are only a hundred metres or so, which is invisible on a
 * regional view. Drawn heights are multiplied by HEIGHT_EXAGGERATION. The
 * altitude chart beside the globe still shows the real metres.
 */

import {
  Cartesian2,
  Cartesian3,
  Color,
  EllipsoidTerrainProvider,
  HeadingPitchRange,
  HeightReference,
  ImageryLayer,
  Math as CesiumMath,
  Matrix4,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  UrlTemplateImageryProvider,
  Viewer,
} from "cesium";
import "cesium/Build/Cesium/Widgets/widgets.css";
import type { EnvelopeSample, LatLon, PathSample } from "./physics/index.ts";
import { destinationPoint } from "./physics/index.ts";

export const HEIGHT_EXAGGERATION = 28;

export interface SceneModel {
  mode: "range" | "point";
  launch: LatLon;
  dest: LatLon | null;
  envelope: EnvelopeSample[];
  stillAirRangeM: number;
  path: PathSample[];
  launchAltM: number;
  cruiseAboveLaunchM: number;
  pathOk: boolean;
  windFromDeg: number;
  windSpeedMps: number;
  satellite: boolean;
  drone: PathSample | null;
}

export interface GlobeScene {
  setModel: (model: SceneModel) => void;
  flyToLaunch: (launch: LatLon, spanM: number) => void;
  destroy: () => void;
}

/** The globe is drawn flat, so heights are measured from the launch point. */
function drawnHeight(aboveLaunchM: number): number {
  return Math.max(aboveLaunchM, 0) * HEIGHT_EXAGGERATION;
}

function colorForRange(rangeM: number, minM: number, maxM: number): Color {
  const span = Math.max(maxM - minM, 1);
  const t = Math.min(1, Math.max(0, (rangeM - minM) / span));
  return Color.fromBytes(Math.round(240 - t * 170), Math.round(120 + t * 70), Math.round(70 + t * 90), 110);
}

export function createGlobe(
  container: HTMLElement,
  onPick: (point: LatLon) => void,
): GlobeScene {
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
    terrainProvider: new EllipsoidTerrainProvider(),
    baseLayer: false,
  });
  viewer.scene.globe.depthTestAgainstTerrain = false;

  const street = new UrlTemplateImageryProvider({
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    credit: "© OpenStreetMap",
  });
  const satellite = new UrlTemplateImageryProvider({
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    credit: "Esri",
  });
  let imagery: ImageryLayer = viewer.imageryLayers.addImageryProvider(street);
  let satelliteOn = false;

  const handler = new ScreenSpaceEventHandler(viewer.scene.canvas);
  handler.setInputAction((movement: { position: Cartesian2 }) => {
    const cartesian = viewer.camera.pickEllipsoid(movement.position, viewer.scene.globe.ellipsoid);
    if (!cartesian) return;
    const carto = viewer.scene.globe.ellipsoid.cartesianToCartographic(cartesian);
    onPick({
      lat: CesiumMath.toDegrees(carto.latitude),
      lon: CesiumMath.toDegrees(carto.longitude),
    });
  }, ScreenSpaceEventType.LEFT_CLICK);

  function clearDynamic(): void {
    viewer.entities.removeAll();
  }

  function setModel(model: SceneModel): void {
    if (model.satellite !== satelliteOn) {
      viewer.imageryLayers.remove(imagery, false);
      imagery = viewer.imageryLayers.addImageryProvider(model.satellite ? satellite : street);
      satelliteOn = model.satellite;
    }
    clearDynamic();

    viewer.entities.add({
      position: Cartesian3.fromDegrees(model.launch.lon, model.launch.lat, drawnHeight(8)),
      point: {
        pixelSize: 14,
        color: Color.fromCssColorString("#3ec6b0"),
        outlineColor: Color.WHITE,
        outlineWidth: 2,
        heightReference: HeightReference.NONE,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
      label: {
        text: "Launch",
        font: "14px Barlow, sans-serif",
        fillColor: Color.WHITE,
        pixelOffset: new Cartesian2(0, -18),
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });

    if (model.dest) {
      viewer.entities.add({
        position: Cartesian3.fromDegrees(model.dest.lon, model.dest.lat, drawnHeight(8)),
        point: {
          pixelSize: 14,
          color: Color.fromCssColorString("#f0b429"),
          outlineColor: Color.WHITE,
          outlineWidth: 2,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: {
          text: "Destination",
          font: "14px Barlow, sans-serif",
          fillColor: Color.WHITE,
          pixelOffset: new Cartesian2(0, -18),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
    }

    if (model.mode === "range" && model.envelope.length > 2) {
      const ranges = model.envelope.map((sample) => sample.oneWayRangeM);
      const minM = Math.min(...ranges);
      const maxM = Math.max(...ranges);
      for (let i = 0; i < model.envelope.length; i += 1) {
        const a = model.envelope[i];
        const b = model.envelope[(i + 1) % model.envelope.length];
        const pa = destinationPoint(model.launch, a.headingDeg, a.oneWayRangeM);
        const pb = destinationPoint(model.launch, b.headingDeg, b.oneWayRangeM);
        viewer.entities.add({
          polygon: {
            hierarchy: Cartesian3.fromDegreesArray([
              model.launch.lon,
              model.launch.lat,
              pa.lon,
              pa.lat,
              pb.lon,
              pb.lat,
            ]),
            material: colorForRange(a.oneWayRangeM, minM, maxM),
            height: 40,
          },
        });
      }

      const rim = model.envelope.map((sample) =>
        destinationPoint(model.launch, sample.headingDeg, sample.oneWayRangeM),
      );
      const rimClosed = [...rim, rim[0]];
      viewer.entities.add({
        polyline: {
          positions: rimClosed.map((point) =>
            Cartesian3.fromDegrees(point.lon, point.lat, drawnHeight(model.cruiseAboveLaunchM)),
          ),
          width: 3,
          material: Color.fromCssColorString("#3ec6b0"),
        },
      });

      const still: number[] = [];
      for (let i = 0; i <= 72; i += 1) {
        const point = destinationPoint(model.launch, (i * 360) / 72, model.stillAirRangeM);
        still.push(point.lon, point.lat);
      }
      viewer.entities.add({
        polyline: {
          positions: Cartesian3.fromDegreesArray(still),
          width: 2,
          material: Color.fromCssColorString("#d7e2e6"),
          clampToGround: true,
        },
      });
    }

    if (model.path.length > 1) {
      const positions = model.path.map((sample) =>
        Cartesian3.fromDegrees(sample.lon, sample.lat, drawnHeight(sample.altM - model.launchAltM)),
      );
      const pathColor = Color.fromCssColorString(model.pathOk ? "#7dce82" : "#ef6b5a");
      viewer.entities.add({
        wall: {
          positions,
          minimumHeights: model.path.map(() => 0),
          maximumHeights: model.path.map((sample) => drawnHeight(sample.altM - model.launchAltM)),
          material: pathColor.withAlpha(0.62),
        },
      });
      viewer.entities.add({
        polyline: {
          positions,
          width: 6,
          material: pathColor,
        },
      });
      // Drop lines at climb top and descent start make the height change readable.
      for (const sample of [model.path[0], model.path[model.path.length - 1]]) {
        viewer.entities.add({
          polyline: {
            positions: [
              Cartesian3.fromDegrees(sample.lon, sample.lat, 0),
              Cartesian3.fromDegrees(sample.lon, sample.lat, drawnHeight(sample.altM - model.launchAltM)),
            ],
            width: 1.5,
            material: Color.fromCssColorString("#f0b429"),
          },
        });
      }
    }

    if (model.windSpeedMps > 0.2) {
      const tip = destinationPoint(
        model.launch,
        (model.windFromDeg + 180) % 360,
        2500 + model.windSpeedMps * 400,
      );
      viewer.entities.add({
        polyline: {
          positions: [
            Cartesian3.fromDegrees(model.launch.lon, model.launch.lat, drawnHeight(20)),
            Cartesian3.fromDegrees(tip.lon, tip.lat, drawnHeight(20)),
          ],
          width: 3,
          material: Color.fromCssColorString("#8ec8ff"),
        },
      });
    }

    if (model.drone) {
      viewer.entities.add({
        position: Cartesian3.fromDegrees(
          model.drone.lon,
          model.drone.lat,
          drawnHeight(model.drone.altM - model.launchAltM),
        ),
        point: {
          pixelSize: 16,
          color: Color.fromCssColorString("#ffffff"),
          outlineColor: Color.fromCssColorString("#0c1216"),
          outlineWidth: 2,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: {
          text: `${model.drone.phase} · ${model.drone.altM.toFixed(0)} m`,
          font: "13px Barlow, sans-serif",
          fillColor: Color.WHITE,
          pixelOffset: new Cartesian2(0, -20),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
    }
  }

  function flyToLaunch(launch: LatLon, spanM: number): void {
    const range = Math.min(Math.max(spanM * 2.6, 16000), 420000);
    const target = Cartesian3.fromDegrees(launch.lon, launch.lat, drawnHeight(60));
    viewer.camera.lookAt(
      target,
      new HeadingPitchRange(CesiumMath.toRadians(25), CesiumMath.toRadians(-24), range),
    );
    viewer.camera.lookAtTransform(Matrix4.IDENTITY);
  }

  return {
    setModel,
    flyToLaunch,
    destroy: () => {
      handler.destroy();
      viewer.destroy();
    },
  };
}

