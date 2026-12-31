import { defineConfig } from "vite";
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

export default defineConfig({
  plugins: [cesium(), mapOnlyOnPlanner],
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
});
