import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { defineConfig, type ResolvedConfig } from "vite";
import cesium from "vite-plugin-cesium";

/** The explanation pages have no map, so they should not download the globe. */
const mapOnlyOnPlanner = {
  name: "map-only-on-planner",
  transformIndexHtml: {
    order: "post" as const,
    handler: (html: string, { path }: { path: string }) =>
      /how-it-works|aircraft/.test(path)
        ? html.replace(/\s*<link[^>]*Widgets\/widgets\.css[^>]*>|\s*<script[^>]*cesium\/Cesium\.js[^>]*><\/script>/g, "")
        : html,
  },
};

/**
 * Cesium bundles a library that finds the window by evaluating a string, which strict sites block.
 * The plain form does the same, so the app runs without the site having to allow "unsafe-eval".
 */
let outDir = "";
const noEvalInCesium = {
  name: "no-eval-in-cesium",
  apply: "build" as const,
  configResolved(config: ResolvedConfig) {
    outDir = resolve(config.root, config.build.outDir);
  },
  closeBundle: {
    order: "post" as const,
    sequential: true,
    async handler() {
      const file = resolve(outDir, "cesium/Cesium.js");
      const code = await readFile(file, "utf8");
      const indirect = 'this||(0,eval)("this")';
      if (code.split(indirect).length !== 2) throw new Error("Cesium changed: check how it finds the window.");
      await writeFile(file, code.replace(indirect, "this||window"));
    },
  },
};

export default defineConfig(({ command }) => ({
  // Relative addresses, so the built app works from any folder of a website.
  base: command === "build" ? "./" : "/",
  plugins: [cesium(), mapOnlyOnPlanner, noEvalInCesium],
  build: {
    rollupOptions: { input: ["index.html", "how-it-works.html", "aircraft.html"] },
  },
  server: {
    host: "127.0.0.1",
    port: 43187,
    strictPort: true,
  },
  preview: {
    host: "127.0.0.1",
    port: 43187,
    strictPort: true,
  },
}));
