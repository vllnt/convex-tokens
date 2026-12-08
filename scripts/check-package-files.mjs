import { execFileSync } from "node:child_process";
import console from "node:console";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import process from "node:process";

// The npm tarball must ship the version-matched docs coding agents read from
// node_modules, and their links must resolve there. Which paths may ship is
// guarded by scripts/check-package-contents.sh. Run from the package root.
const REQUIRED = new Set([
  "README.md",
  "LICENSE",
  "CHANGELOG.md",
  "llms.txt",
  "docs/API.md",
]);
const LINKED_DOCS = ["llms.txt", "README.md", "docs/API.md"];
const REPO_URL =
  /^https:\/\/github\.com\/vllnt\/convex-tokens\/(?:blob|tree)\/[^/]+\/(.+)$/i;

/** @type {[{ files: { path: string }[] }]} */
const [pack] = JSON.parse(
  execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    encoding: "utf8",
  }),
);
const packed = new Set(pack.files.map((file) => file.path));

/**
 * @param {string} document
 * @returns {string[]}
 */
function linkErrors(document) {
  const text = readFileSync(document, "utf8");
  return Array.from(text.matchAll(/\]\(([^)\s]+)[^)]*\)/g), ([, link]) =>
    String(link),
  ).flatMap((link) => {
    const target = link.split(/[#?]/)[0] ?? "";
    const shipped = REPO_URL.exec(target)?.[1];
    const errors = [];
    // Shipped docs use relative links so they match the installed version.
    if (
      document === "llms.txt" &&
      shipped !== undefined &&
      REQUIRED.has(shipped)
    )
      errors.push(`${document} links ${shipped} by URL; use ./${shipped}`);
    if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) return errors;
    const path = posix.normalize(posix.join(posix.dirname(document), target));
    if (!packed.has(path))
      errors.push(`${document} link not in tarball: ${link}`);
    return errors;
  });
}

const errors = [
  ...[...REQUIRED]
    .filter((path) => !packed.has(path))
    .map((path) => `missing from tarball: ${path}`),
  ...LINKED_DOCS.flatMap((document) => linkErrors(document)),
];

if (errors.length > 0) {
  console.error(errors.map((error) => `FAIL ${error}`).join("\n"));
  process.exitCode = 1;
} else {
  console.info(
    `OK    package files: ${String(packed.size)} packed, required docs present`,
  );
}
