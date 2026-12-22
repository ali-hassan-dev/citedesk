// Fails if a dependency's licence breaks the rule in CLAUDE.md.
//
// Usage:
//   node scripts/check-licences.mjs javascript
//     reads `pnpm licenses list --json --recursive` for the whole workspace
//   node scripts/check-licences.mjs python <pip-licenses.json>
//     reads the JSON that `pip-licenses --format=json` wrote for the ingest
//     service's environment (runtime and dev packages)
//
// The rule, as in CLAUDE.md:
//   Allowed: MIT, BSD, Apache 2.0, ISC, 0BSD, PSF, CC0 and CC-BY-4.0 (data only).
//   Allowed for unmodified dependencies only: MPL-2.0.
//   Never allowed: GPL, LGPL, AGPL, SSPL, BUSL or non-commercial licences.
// Anything else fails too, until it is reviewed and added here.

import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Licences any dependency may use, as SPDX ids. */
export const ALLOWED = new Set([
  "MIT",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "BSD", // Python packages that only say "BSD License"
  "Apache-2.0",
  "ISC",
  "0BSD",
  "PSF-2.0",
  "Python-2.0",
  "CC0-1.0",
]);

/**
 * CC-BY-4.0 is allowed for data only, so only for the packages named here.
 * Each one is a data set, not code.
 */
export const DATA_ONLY = { licence: "CC-BY-4.0", packages: new Set(["caniuse-lite"]) };

/**
 * MPL-2.0 is allowed for unmodified dependencies only. We never patch a
 * dependency: `unmodified()` fails if pnpm patches appear, and the ingest
 * service vendors no Python code.
 */
export const UNMODIFIED_ONLY = new Set(["MPL-2.0"]);

/** Licences that are never allowed, whatever the package. */
export const NEVER = /(^|[^A-Z])(A?GPL|LGPL|SSPL|BUSL|BSL-1\.1)|-NC(-|$)|Commons-Clause|non-?commercial/i;

/**
 * Packages whose metadata has no usable licence, checked by hand. The licence
 * here is the one in the project's own LICENSE file.
 */
export const NO_METADATA = {
  tokenizers: "Apache-2.0", // github.com/huggingface/tokenizers: LICENSE is Apache 2.0; the wheel leaves it out
};

/**
 * Licences the rule doesn't name, accepted for one package each after a
 * review. All three are permissive: no copyleft and no limits on use. A new
 * package with one of them still fails until someone reviews it and adds it.
 *   MIT-0: MIT without the duty to keep the notice (as 0BSD is to BSD).
 *   Zlib: permissive, like MIT. numpy bundles a small zlib-licensed part.
 *   BlueOak-1.0.0: permissive, like MIT, with an explicit patent grant.
 */
export const REVIEWED = {
  nodemailer: "MIT-0",
  cffi: "MIT-0", // needed by cryptography, which pypdf uses for encrypted PDFs
  scramp: "MIT-0", // needed by pg8000, which only the eval uses
  numpy: "Zlib",
  "graceful-fs": "BlueOak-1.0.0", // build tools only (Tailwind, ESLint)
  minimatch: "BlueOak-1.0.0",
  "@isaacs/nonrecursive-glob-match": "BlueOak-1.0.0",
};

/** Plain-text licence names (Python classifiers, old metadata) mapped to SPDX ids. */
const NAMES = new Map(
  [
    ["MIT License", "MIT"],
    ["MIT", "MIT"],
    ["BSD License", "BSD"],
    ["BSD", "BSD"],
    ["BSD 3-Clause License", "BSD-3-Clause"],
    ["BSD 2-Clause License", "BSD-2-Clause"],
    ["Apache 2.0", "Apache-2.0"],
    ["Apache License 2.0", "Apache-2.0"],
    ["Apache License, Version 2.0", "Apache-2.0"],
    ["Apache Software License", "Apache-2.0"],
    ["ISC License (ISCL)", "ISC"],
    ["Python Software Foundation License", "PSF-2.0"],
    ["Mozilla Public License 2.0 (MPL 2.0)", "MPL-2.0"],
    ["CC0 1.0 Universal (CC0 1.0) Public Domain Dedication", "CC0-1.0"],
  ].map(([name, id]) => [name.toLowerCase(), id]),
);

/**
 * Checks one licence expression for one package. Returns null when it is
 * allowed, or the reason it isn't.
 */
export function problemWith(name, expression) {
  const text = (expression ?? "").trim();
  if (!text || /^unknown$/i.test(text)) {
    if (NO_METADATA[name]) return problemWith(name, NO_METADATA[name]);
    return "no licence in its metadata; check it by hand and add it to NO_METADATA";
  }
  // pip-licenses joins the licence it found in each place with "; ". They
  // describe the same licence, so every part must pass.
  const parts = text.split(/\s*;\s*/).filter(Boolean);
  for (const part of parts) {
    const verdict = evaluate(name, part);
    if (verdict !== true) return verdict;
  }
  return null;
}

/** true when allowed, otherwise the reason. */
function evaluate(name, text) {
  const known = NAMES.get(text.toLowerCase());
  if (known) return single(name, known);
  let tokens;
  try {
    tokens = tokenize(text);
  } catch {
    return `can't read the licence "${text}"`;
  }
  let position = 0;
  const peek = () => tokens[position];
  const next = () => tokens[position++];

  // expression := term (OR term)*    term := factor (AND factor)*
  // factor := "(" expression ")" | id (WITH id)?
  function expression() {
    const results = [term()];
    while (peek() === "OR") {
      next();
      results.push(term());
    }
    // A dual licence lets us choose, so one allowed choice is enough.
    return results.find((r) => r === true) ?? results[0];
  }
  function term() {
    const results = [factor()];
    while (peek() === "AND") {
      next();
      results.push(factor());
    }
    return results.find((r) => r !== true) ?? true;
  }
  function factor() {
    const token = next();
    if (token === "(") {
      const result = expression();
      if (next() !== ")") throw new Error("missing )");
      return result;
    }
    if (!token || ["AND", "OR", "WITH", ")"].includes(token)) throw new Error("unexpected token");
    // An exception (for example LLVM-exception) only adds permissions.
    if (peek() === "WITH") {
      next();
      next();
    }
    return single(name, NAMES.get(token.toLowerCase()) ?? token);
  }

  try {
    const result = expression();
    if (position !== tokens.length) return `can't read the licence "${text}"`;
    return result;
  } catch {
    return `can't read the licence "${text}"`;
  }
}

function tokenize(text) {
  const tokens = text.match(/\(|\)|[^\s()]+/g) ?? [];
  return tokens.map((token) => (/^(and|or|with)$/i.test(token) ? token.toUpperCase() : token));
}

function single(name, id) {
  if (NEVER.test(id)) return `never allowed: ${id}`;
  if (ALLOWED.has(id)) return true;
  if (REVIEWED[name] === id) return true;
  if (UNMODIFIED_ONLY.has(id)) return true;
  if (id === DATA_ONLY.licence) {
    return DATA_ONLY.packages.has(name) ? true : `${id} is allowed for data packages only`;
  }
  return `not on the allowed list: ${id}; review it and add it to REVIEWED if it is permissive`;
}

/** Fails if any dependency is patched, since MPL-2.0 is allowed unmodified only. */
export function unmodified(root) {
  const problems = [];
  for (const file of ["package.json", "pnpm-workspace.yaml", "apps/web/package.json"]) {
    const path = `${root}/${file}`;
    if (existsSync(path) && /patchedDependencies/.test(readFileSync(path, "utf8"))) {
      problems.push(`${file} patches a dependency. Check that no MPL-2.0 package is modified, then update this script.`);
    }
  }
  return problems;
}

/** [{ name, version, licence }] from `pnpm licenses list --json --recursive`. */
export function fromPnpm(json) {
  return Object.entries(json).flatMap(([licence, packages]) =>
    packages.map((p) => ({ name: p.name, version: (p.versions ?? [p.version]).join(", "), licence })),
  );
}

/** [{ name, version, licence }] from `pip-licenses --format=json`. */
export function fromPipLicenses(json) {
  return json.map((p) => ({ name: p.Name, version: p.Version, licence: p.License }));
}

export function check(packages) {
  return packages
    .map((p) => ({ ...p, problem: problemWith(p.name, p.licence) }))
    .filter((p) => p.problem !== null);
}

function main([ecosystem, file]) {
  const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
  let packages;
  if (ecosystem === "javascript") {
    // A fixed command with no outside input, run through the shell so
    // Windows finds pnpm.cmd.
    const output = execSync("pnpm licenses list --json --recursive", {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    packages = fromPnpm(JSON.parse(output));
  } else if (ecosystem === "python" && file) {
    packages = fromPipLicenses(JSON.parse(readFileSync(file, "utf8")));
  } else {
    console.error("Usage: node scripts/check-licences.mjs javascript | python <pip-licenses.json>");
    process.exit(2);
  }

  const problems = [...unmodified(root)];
  for (const p of check(packages)) problems.push(`${p.name} ${p.version}: ${p.problem}`);
  if (problems.length) {
    console.error(`Licences that break the rule in CLAUDE.md (${ecosystem}):`);
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  console.log(`All ${packages.length} ${ecosystem} packages have allowed licences.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2));
}
