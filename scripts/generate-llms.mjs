import console from "node:console";
import { existsSync, readFileSync } from "node:fs";

// llms.txt is curated. Check its local links without generating a source bundle.
const index = readFileSync("llms.txt", "utf8");
const missing = Array.from(index.matchAll(/\]\(([^)]+)\)/g), ([, target]) =>
  String(target),
)
  .filter((target) => !/^(?:https?:\/\/|#)/.test(target))
  .map((target) => target.split("#")[0] ?? "")
  .find((path) => !existsSync(path));
if (missing !== undefined) {
  throw new Error(`Missing llms.txt target: ${missing}`);
}
console.info("Validated curated llms.txt");
