import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";

/** Fills the service worker's file list, so the whole app is stored on the device. */
function serviceWorker(): Plugin {
  return {
    name: "service-worker",
    apply: "build",
    closeBundle() {
      const files = readdirSync("dist", { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile() && !["_headers", "sw.js"].includes(f.name))
        .map((f) => `${f.parentPath}/${f.name}`.replaceAll("\\", "/").replace(/^dist/, ""))
        .sort();
      const hash = createHash("sha256");
      for (const file of files) hash.update(file).update(readFileSync(`dist${file}`));
      const paths = files.map((f) => (f === "/index.html" ? "/" : f));
      const source = readFileSync("src/web/sw.js", "utf8")
        .replace("__VERSION__", hash.digest("hex").slice(0, 12))
        .replace("[/* __FILES__ */]", JSON.stringify(paths));
      writeFileSync("dist/sw.js", source);
    },
  };
}

export default defineConfig({
  plugins: [serviceWorker()],
  server: { proxy: { "/api": { target: "http://localhost:8787", ws: true } } },
});
