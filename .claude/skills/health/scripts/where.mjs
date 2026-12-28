// Turns a place from the health check, such as index-Ab12Cd.js:1:2345, into a line of the source.
// Run it from the root of the repository, on the version of the code that was live at the time.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { SourceMap } from "node:module";

const [, file, line, column] = /^([\w-]+\.js):(\d+):(\d+)$/.exec(process.argv[2] ?? "") ?? [];
if (!file) throw new Error("Give a place such as index-Ab12Cd.js:1:2345");
execFileSync("npx", ["vite", "build", "--sourcemap", "hidden"], { stdio: "ignore" });
const path = `dist/assets/${file}.map`;
if (!existsSync(path)) {
  console.log(`This version of the code doesn't build ${file}. Check out the one that was live then.`);
} else {
  const map = new SourceMap(JSON.parse(readFileSync(path, "utf8")));
  // Counts from 0, unlike the places that browsers report.
  const { originalSource, originalLine } = map.findEntry(Number(line) - 1, Number(column) - 1);
  console.log(`${originalSource}:${originalLine + 1}`);
}
