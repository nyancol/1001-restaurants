import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const here = path.dirname(fileURLToPath(import.meta.url));

// App version comes from the single repo-root package.json (the same source
// release.yml enforces against v* tags), injected at build time so the web
// bundle always matches the deployed release. Read in Node context here —
// the Docker stage copies package.json before running `npm run build:web`.
const pkg = JSON.parse(readFileSync(path.resolve(here, "..", "package.json"), "utf8")) as {
  version?: string;
};

export default defineConfig({
  root: here,
  plugins: [react(), tailwindcss()],
  // Inject `import.meta.env.VITE_APP_VERSION` (same VITE_* consumption
  // pattern as VITE_MAP_TILE_URL). Runs in dev too, so `npm run dev:web`
  // shows the version. When absent (a build without this injection), the
  // footer falls back to `dev` — never an empty or broken element.
  define: pkg.version
    ? { "import.meta.env.VITE_APP_VERSION": JSON.stringify(pkg.version) }
    : undefined,
  // Dev server only (ignored by `vite build`): proxy API calls to the backend
  // so `npm run dev:web` gets HMR while talking to the real API.
  server: {
    port: 5173,
    // Listen on LAN too (default is localhost-only, unreachable from
    // other machines on the homelab network). allowedHosts permits
    // *.local / Tailscale names in dev (never used for builds).
    host: true,
    // Allow only the homelab/Tailscale hostnames instead of disabling
    // Vite's Host-header validation (DNS-rebinding protection).
    allowedHosts: [".local", ".ts.net"],
    proxy: {
      "/api": {
        target: `http://localhost:${process.env.PORT ?? 3232}`,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "../public",
    emptyOutDir: true,
  },
});
