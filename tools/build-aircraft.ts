/**
 * Builds the aircraft models in public/models from their real dimensions.
 * Run with `npm run models` after changing a shape.
 *
 * Axes follow glTF: Y up, Z forward, metres. Shapes are lofts: a list of cross
 * sections joined into a skin. The propeller is its own node so it can spin.
 */

import { mkdirSync, writeFileSync } from "node:fs";

type Vec = [number, number, number];
interface Mesh {
  positions: number[];
  normals: number[];
  indices: number[];
}
type MaterialName = "foam" | "accent" | "carbon" | "glass" | "metal" | "blur";
interface Part {
  mesh: Mesh;
  material: MaterialName;
}

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** Join equal-length rings of points into a skin and cap both ends. */
function loft(rings: Vec[][]): Mesh {
  const size = rings[0].length;
  const points = rings.flat();
  const indices: number[] = [];
  for (let r = 0; r + 1 < rings.length; r += 1) {
    for (let i = 0; i + 1 < size; i += 1) {
      const a = r * size + i;
      const b = a + size;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  for (const [ring, flip] of [
    [rings[0], false],
    [rings[rings.length - 1], true],
  ] as const) {
    const base = points.length;
    points.push(...ring);
    for (let i = 1; i + 1 < size; i += 1) {
      indices.push(base, base + (flip ? i + 1 : i), base + (flip ? i : i + 1));
    }
  }
  return finish(points, indices);
}

/** Orient the skin outwards and give it smooth normals. */
function finish(points: Vec[], indices: number[]): Mesh {
  let volume = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [points[indices[i]], points[indices[i + 1]], points[indices[i + 2]]];
    const n = cross(b, c);
    volume += a[0] * n[0] + a[1] * n[1] + a[2] * n[2];
  }
  if (volume < 0) {
    for (let i = 0; i < indices.length; i += 3) {
      [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
    }
  }
  const normals = points.map((): Vec => [0, 0, 0]);
  for (let i = 0; i < indices.length; i += 3) {
    const tri = [indices[i], indices[i + 1], indices[i + 2]];
    const n = cross(sub(points[tri[1]], points[tri[0]]), sub(points[tri[2]], points[tri[0]]));
    for (const v of tri) for (let k = 0; k < 3; k += 1) normals[v][k] += n[k];
  }
  return {
    positions: points.flat(),
    normals: normals.flatMap((n) => {
      const length = Math.hypot(...n) || 1;
      return n.map((value) => value / length);
    }),
    indices,
  };
}

interface Station {
  /** Distance out from the centre line (or up, for a fin). */
  out: number;
  /** Leading edge position along the aircraft, forward positive. */
  nose: number;
  chord: number;
  rise?: number;
  thickness?: number;
}

/** Upper and lower surface of a lightly cambered section, trailing edge first and last. */
function section(thickness: number, camber = 0.02, steps = 14): Array<[number, number]> {
  const half = (x: number) =>
    5 * thickness * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x ** 2 + 0.2843 * x ** 3 - 0.1036 * x ** 4);
  const line = (x: number) => camber * 4 * x * (1 - x);
  const xs = Array.from({ length: steps + 1 }, (_, i) => (1 + Math.cos((Math.PI * i) / steps)) / 2);
  return [
    ...xs.map((x): [number, number] => [x, line(x) + half(x)]),
    ...xs.slice(0, -1).reverse().map((x): [number, number] => [x, line(x) - half(x)]),
  ];
}

function wing(stations: Station[], place: (out: number, up: number, along: number) => Vec, camber = 0.02): Mesh {
  return loft(
    stations.map(({ out, nose, chord, rise = 0, thickness = 0.12 }) =>
      section(thickness, camber).map(([x, y]) => place(out, rise + y * chord, nose - x * chord)),
    ),
  );
}

function bothSides(stations: Station[]): Mesh[] {
  return [1, -1].map((side) => wing(stations, (out, up, along) => [side * out, up, along]));
}

/** Rounded body from oval sections: [position along, half width, half height, centre height]. */
function body(stations: Array<[number, number, number, number]>, corner = 2.4): Mesh {
  const steps = 28;
  return loft(
    stations.map(([along, w, h, y]) =>
      Array.from({ length: steps + 1 }, (_, i): Vec => {
        const angle = (2 * Math.PI * i) / steps;
        const round = (value: number) => Math.sign(value) * Math.abs(value) ** (2 / corner);
        return [w * round(Math.cos(angle)), y + h * round(Math.sin(angle)), along];
      }),
    ),
  );
}

/** Two blades and a faint disc, spinning about the forward axis. */
function propeller(radius: number): Part[] {
  const blade = (side: number) =>
    loft(
      [0.06, 0.3, 0.65, 1].map((share) => {
        const width = radius * (share < 0.1 ? 0.07 : share === 1 ? 0.06 : 0.13);
        const twist = 0.75 - share * 0.5;
        return [
          [-1, 0],
          [0, 0.12],
          [1, 0],
          [0, -0.12],
          [-1, 0],
        ].map(([a, b]): Vec => {
          const x = a * width * Math.cos(twist) - b * width * Math.sin(twist);
          const z = a * width * Math.sin(twist) + b * width * Math.cos(twist);
          return [side * x, side * share * radius, z];
        });
      }),
    );
  return [
    { mesh: blade(1), material: "carbon" },
    { mesh: blade(-1), material: "carbon" },
    { mesh: body([[-0.004, radius, radius, 0], [0.004, radius, radius, 0]], 2), material: "blur" },
    { mesh: body([[-0.05, 0.004, 0.004, 0], [-0.02, 0.022, 0.022, 0], [0.02, 0.026, 0.026, 0]], 2), material: "metal" },
  ];
}

/** Skywalker X8: 2.12 m blended flying wing with upturned tips and a pusher propeller. */
function x8(): Part[] {
  const main: Station[] = [
    { out: 0, nose: 0.36, chord: 0.74, thickness: 0.15 },
    { out: 0.1, nose: 0.33, chord: 0.7, thickness: 0.145 },
    { out: 0.2, nose: 0.22, chord: 0.52, thickness: 0.12, rise: 0.004 },
    { out: 0.34, nose: 0.13, chord: 0.41, thickness: 0.11, rise: 0.012 },
    { out: 0.8, nose: -0.09, chord: 0.29, thickness: 0.1, rise: 0.035 },
  ];
  const tip: Station[] = [
    { out: 0.8, nose: -0.09, chord: 0.29, thickness: 0.1, rise: 0.035 },
    { out: 1.03, nose: -0.2, chord: 0.225, thickness: 0.09, rise: 0.046 },
    { out: 1.06, nose: -0.225, chord: 0.2, thickness: 0.05, rise: 0.05 },
  ];
  const fin: Station[] = [
    { out: 0, nose: -0.21, chord: 0.215, thickness: 0.07 },
    { out: 0.13, nose: -0.28, chord: 0.165, thickness: 0.06 },
    { out: 0.2, nose: -0.345, chord: 0.1, thickness: 0.05 },
  ];
  return [
    ...bothSides(main).map((mesh): Part => ({ mesh, material: "foam" })),
    ...bothSides(tip).map((mesh): Part => ({ mesh, material: "accent" })),
    ...[1, -1].map((side): Part => ({
      mesh: wing(fin, (up, across, along) => [side * (1.05 + up * 0.12) + across, 0.04 + up, along], 0),
      material: "accent",
    })),
    {
      mesh: body([
        [0.43, 0.012, 0.01, 0.0],
        [0.41, 0.05, 0.036, 0.002],
        [0.34, 0.082, 0.062, 0.008],
        [0.18, 0.1, 0.08, 0.014],
        [-0.05, 0.096, 0.076, 0.016],
        [-0.25, 0.07, 0.055, 0.02],
        [-0.38, 0.034, 0.034, 0.028],
      ]),
      material: "foam",
    },
    {
      mesh: body([
        [0.3, 0.03, 0.004, 0.071],
        [0.25, 0.052, 0.014, 0.076],
        [0.08, 0.058, 0.016, 0.084],
        [-0.02, 0.03, 0.005, 0.088],
      ]),
      material: "carbon",
    },
    { mesh: body([[0.36, 0.024, 0.024, -0.05], [0.32, 0.034, 0.034, -0.052], [0.27, 0.03, 0.026, -0.05]], 2), material: "glass" },
  ];
}

const X8_MOTOR: Part = {
  mesh: body([[-0.35, 0.03, 0.03, 0.028], [-0.43, 0.03, 0.03, 0.028]], 2),
  material: "metal",
};

/** Single-cylinder engine, cooling fins and exhaust in place of the electric motor. */
function pistonEngine(): Part[] {
  const fins = Array.from({ length: 5 }, (_, i): Part => {
    const y = 0.085 + i * 0.013;
    return {
      mesh: loft([y, y + 0.006].map((up) =>
        Array.from({ length: 25 }, (_, k): Vec => {
          const angle = (2 * Math.PI * k) / 24;
          return [0.034 * Math.cos(angle), up, -0.375 + 0.034 * Math.sin(angle)];
        }),
      )),
      material: "metal",
    };
  });
  const exhaust = body([[-0.24, 0.016, 0.016, 0], [-0.26, 0.022, 0.022, 0], [-0.4, 0.022, 0.022, 0], [-0.46, 0.008, 0.008, 0]], 2);
  for (let i = 0; i < exhaust.positions.length; i += 3) {
    exhaust.positions[i] += 0.085;
    exhaust.positions[i + 1] += 0.075;
  }
  return [
    { mesh: body([[-0.3, 0.042, 0.045, 0.04], [-0.43, 0.036, 0.036, 0.03]], 3), material: "metal" },
    { mesh: loft([0.05, 0.155].map((up) =>
      Array.from({ length: 25 }, (_, k): Vec => {
        const angle = (2 * Math.PI * k) / 24;
        return [0.024 * Math.cos(angle), up, -0.375 + 0.024 * Math.sin(angle)];
      }),
    )), material: "carbon" },
    ...fins,
    { mesh: exhaust, material: "metal" },
  ];
}

/** Compact 1.6 m: blunt payload pod, straight wing, twin booms and an inverted V tail. */
function compact(): Part[] {
  const main: Station[] = [
    { out: 0, nose: 0.1, chord: 0.25, rise: 0.07, thickness: 0.13 },
    { out: 0.36, nose: 0.1, chord: 0.245, rise: 0.072, thickness: 0.12 },
    { out: 0.64, nose: 0.085, chord: 0.205, rise: 0.09, thickness: 0.11 },
  ];
  const tip: Station[] = [
    { out: 0.64, nose: 0.085, chord: 0.205, rise: 0.09, thickness: 0.11 },
    { out: 0.77, nose: 0.065, chord: 0.16, rise: 0.105, thickness: 0.1 },
    { out: 0.8, nose: 0.04, chord: 0.11, rise: 0.112, thickness: 0.06 },
  ];
  const boom = (side: number): Mesh => {
    const mesh = body([[0.07, 0.006, 0.006, 0.058], [0.04, 0.012, 0.012, 0.058], [-0.66, 0.009, 0.009, 0.062]], 2);
    for (let i = 0; i < mesh.positions.length; i += 3) mesh.positions[i] += side * 0.24;
    return mesh;
  };
  return [
    ...bothSides(main).map((mesh): Part => ({ mesh, material: "foam" })),
    ...bothSides(tip).map((mesh): Part => ({ mesh, material: "accent" })),
    { mesh: boom(1), material: "carbon" },
    { mesh: boom(-1), material: "carbon" },
    ...[1, -1].map((side): Part => ({
      mesh: wing(
        [
          { out: 0, nose: -0.52, chord: 0.16, thickness: 0.08 },
          { out: 1, nose: -0.55, chord: 0.12, thickness: 0.08 },
        ],
        (out, across, along) => [side * (0.245 * (1 - out)) + across * 0.6 * side, 0.06 + out * 0.2 + across * 0.8, along],
        0,
      ),
      material: "accent",
    })),
    {
      mesh: body([
        [0.38, 0.02, 0.018, 0.0],
        [0.365, 0.055, 0.05, 0.0],
        [0.3, 0.075, 0.07, 0.004],
        [0.1, 0.08, 0.078, 0.01],
        [-0.08, 0.066, 0.066, 0.02],
        [-0.17, 0.034, 0.034, 0.032],
      ], 2.8),
      material: "foam",
    },
    { mesh: body([[0.345, 0.03, 0.03, -0.045], [0.31, 0.042, 0.042, -0.05], [0.26, 0.034, 0.03, -0.05]], 2), material: "glass" },
    { mesh: body([[-0.15, 0.026, 0.026, 0.034], [-0.21, 0.026, 0.026, 0.034]], 2), material: "metal" },
  ];
}

const MATERIALS: Record<MaterialName, object> = {
  foam: { color: [0.93, 0.94, 0.95, 1], metal: 0, rough: 0.65 },
  accent: { color: [0.5, 0.012, 0.13, 1], metal: 0, rough: 0.5 },
  carbon: { color: [0.02, 0.025, 0.035, 1], metal: 0.1, rough: 0.45 },
  glass: { color: [0.01, 0.015, 0.03, 1], metal: 0.4, rough: 0.12 },
  metal: { color: [0.36, 0.38, 0.41, 1], metal: 0.8, rough: 0.4 },
  blur: { color: [0.05, 0.06, 0.09, 0.16], metal: 0, rough: 1 },
};
const MATERIAL_NAMES = Object.keys(MATERIALS) as MaterialName[];

function writeGlb(name: string, airframe: Part[], prop: Part[], hub: Vec): void {
  const chunks: Buffer[] = [];
  let offset = 0;
  const bufferViews: object[] = [];
  const accessors: object[] = [];
  function add(data: Float32Array | Uint16Array, type: string, target?: number, bounds = false): number {
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const padded = Buffer.concat([bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)]);
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, ...(target ? { target } : {}) });
    chunks.push(padded);
    offset += padded.length;
    const width = { SCALAR: 1, VEC3: 3, VEC4: 4 }[type] ?? 1;
    const column = (k: number) => Array.from(data).filter((_, i) => i % width === k);
    const extreme = (pick: (...values: number[]) => number) =>
      Array.from({ length: width }, (_, k) => column(k).reduce((a, b) => pick(a, b)));
    accessors.push({
      bufferView: bufferViews.length - 1,
      componentType: data instanceof Float32Array ? 5126 : 5123,
      count: data.length / width,
      type,
      ...(bounds ? { min: extreme(Math.min), max: extreme(Math.max) } : {}),
    });
    return accessors.length - 1;
  }
  const toMesh = (parts: Part[]) => ({
    primitives: MATERIAL_NAMES.flatMap((material) => {
      const chosen = parts.filter((part) => part.material === material);
      if (chosen.length === 0) return [];
      const positions: number[] = [];
      const normals: number[] = [];
      const indices: number[] = [];
      for (const { mesh } of chosen) {
        const base = positions.length / 3;
        positions.push(...mesh.positions);
        normals.push(...mesh.normals);
        indices.push(...mesh.indices.map((i) => i + base));
      }
      return [{
        attributes: {
          POSITION: add(new Float32Array(positions), "VEC3", 34962, true),
          NORMAL: add(new Float32Array(normals), "VEC3", 34962),
        },
        indices: add(new Uint16Array(indices), "SCALAR", 34963),
        material: MATERIAL_NAMES.indexOf(material),
      }];
    }),
  });
  const meshes = [toMesh(airframe), toMesh(prop)];
  const turns = [0, 1, 2, 3, 4];
  const input = add(new Float32Array(turns.map((i) => i * 0.045)), "SCALAR", undefined, true);
  const output = add(
    new Float32Array(turns.flatMap((i) => [0, 0, Math.sin((i * Math.PI) / 4), Math.cos((i * Math.PI) / 4)])),
    "VEC4",
  );
  const gltf = {
    asset: { version: "2.0", generator: "wing-range tools/build-aircraft.ts" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: "airframe", mesh: 0, children: [1] },
      { name: "propeller", mesh: 1, translation: hub },
    ],
    meshes,
    materials: MATERIAL_NAMES.map((material) => {
      const { color, metal, rough } = MATERIALS[material] as { color: number[]; metal: number; rough: number };
      return {
        name: material,
        pbrMetallicRoughness: { baseColorFactor: color, metallicFactor: metal, roughnessFactor: rough },
        ...(color[3] < 1 ? { alphaMode: "BLEND", doubleSided: true } : {}),
      };
    }),
    animations: [{
      name: "spin",
      channels: [{ sampler: 0, target: { node: 1, path: "rotation" } }],
      samplers: [{ input, output, interpolation: "LINEAR" }],
    }],
    accessors,
    bufferViews,
    buffers: [{ byteLength: offset }],
  };
  const json = Buffer.from(JSON.stringify(gltf));
  const jsonPadded = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const bin = Buffer.concat(chunks);
  const head = (...values: number[]) => {
    const buffer = Buffer.alloc(values.length * 4);
    values.forEach((value, i) => buffer.writeUInt32LE(value, i * 4));
    return buffer;
  };
  const glb = Buffer.concat([
    head(0x46546c67, 2, 12 + 8 + jsonPadded.length + 8 + bin.length),
    head(jsonPadded.length, 0x4e4f534a),
    jsonPadded,
    head(bin.length, 0x004e4942),
    bin,
  ]);
  writeFileSync(new URL(`../public/models/${name}.glb`, import.meta.url), glb);
  console.log(`${name}.glb ${(glb.length / 1024).toFixed(0)} KB`);
}

mkdirSync(new URL("../public/models/", import.meta.url), { recursive: true });
writeGlb("x8-electric", [...x8(), X8_MOTOR], propeller(0.18), [0, 0.028, -0.45]);
writeGlb("x8-fuel", [...x8(), ...pistonEngine()], propeller(0.2), [0, 0.03, -0.46]);
writeGlb("compact-electric", compact(), propeller(0.13), [0, 0.034, -0.23]);
