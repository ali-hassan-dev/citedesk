// Fails unless CI uses the same uv version as the ingest service's image, so
// CI tests with the uv that builds the image, and a new uv release can't
// change CI without a pull request.
//
// Usage: node scripts/check-uv-version.mjs
//
// Dependabot bumps the image in services/ingest/Dockerfile but not the
// version in the workflows. When it does, update the workflows in the same
// pull request: this check prints the lines to change.

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DOCKERFILE = "services/ingest/Dockerfile";
const WORKFLOWS = ".github/workflows";

/** The uv version of the image the Dockerfile copies uv from, or null. */
export function imageVersion(dockerfile) {
  return dockerfile.match(/^FROM ghcr\.io\/astral-sh\/uv:(\d+\.\d+\.\d+)(?=[@\s])/m)?.[1] ?? null;
}

/** Every setup-uv step in a workflow: [{ line, version }]. version is null when it isn't set. */
export function setupUvSteps(workflow) {
  const lines = workflow.split(/\r?\n/);
  const indent = (text) => text.search(/\S/);
  const steps = [];
  lines.forEach((text, index) => {
    if (!/^\s*(- )?uses:\s*["']?astral-sh\/setup-uv@/.test(text)) return;
    // The step starts at its "- " and ends where the next line is indented no
    // deeper than that. `uses` may come after a `name`, so look up first.
    let start = index;
    while (start > 0 && !(/^\s*- /.test(lines[start]) && indent(lines[start]) <= indent(text))) start -= 1;
    let end = start + 1;
    while (end < lines.length && (!lines[end].trim() || indent(lines[end]) > indent(lines[start]))) end += 1;
    const version = lines
      .slice(start, end)
      .map((line) => line.match(/^\s*version:\s*["']?([^"'\s#]+)/)?.[1])
      .find(Boolean);
    steps.push({ line: index + 1, version: version ?? null });
  });
  return steps;
}

/** What is wrong, in words. `workflows` is { path: text }. */
export function problems(dockerfile, workflows) {
  const expected = imageVersion(dockerfile);
  if (!expected) return [`${DOCKERFILE}: no "FROM ghcr.io/astral-sh/uv:<version>" line found`];
  const steps = Object.entries(workflows).flatMap(([path, text]) =>
    setupUvSteps(text).map((step) => ({ path, ...step })),
  );
  if (steps.length === 0) return [`${WORKFLOWS}: no setup-uv step found`];
  return steps
    .filter((step) => step.version !== expected)
    .map(
      ({ path, line, version }) =>
        `${path}:${line}: ${version ? `uses uv ${version}` : "sets no uv version"}, but ${DOCKERFILE} uses ${expected}`,
    );
}

function main() {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const read = (path) => readFileSync(`${root}/${path}`, "utf8");
  const files = readdirSync(`${root}/${WORKFLOWS}`).filter((name) => /\.ya?ml$/.test(name));
  const dockerfile = read(DOCKERFILE);
  const found = problems(dockerfile, Object.fromEntries(files.map((name) => [`${WORKFLOWS}/${name}`, read(`${WORKFLOWS}/${name}`)])));
  if (found.length) {
    console.error("CI and the ingest service's image must use the same uv version:");
    for (const problem of found) console.error(`  ${problem}`);
    process.exit(1);
  }
  console.log(`CI and the ingest service's image both use uv ${imageVersion(dockerfile)}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
