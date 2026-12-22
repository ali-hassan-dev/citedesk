// Tests for check-uv-version.mjs. Run with: node --test scripts/*.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

import { imageVersion, problems, setupUvSteps } from "./check-uv-version.mjs";

const DOCKERFILE = "# uv\nFROM ghcr.io/astral-sh/uv:0.14.0@sha256:abc AS uv\nFROM python:3.14-slim AS build\n";

const step = (version) => `      - uses: astral-sh/setup-uv@abc123 # v10
        with:
          python-version: "3.14"
${version ? `          version: ${version}\n` : ""}          enable-cache: true

      - uses: other/action@abc
        with:
          version: "9.9.9"
`;

test("the version comes from the image tag", () => {
  assert.equal(imageVersion(DOCKERFILE), "0.14.0");
  assert.equal(imageVersion("FROM ghcr.io/astral-sh/uv:latest AS uv\n"), null);
  assert.equal(imageVersion("FROM python:3.14-slim\n"), null);
});

test("only the setup-uv step's own version counts", () => {
  assert.deepEqual(setupUvSteps(step('"0.14.0"')), [{ line: 1, version: "0.14.0" }]);
  // Not python-version, and not the next step's version.
  assert.deepEqual(setupUvSteps(step(null)), [{ line: 1, version: null }]);
});

test("a step that starts with its name, and Windows line endings, are read too", () => {
  const named = "      - name: Install uv\n        uses: astral-sh/setup-uv@abc\n        with:\n          version: 0.14.0 # pinned\n";
  assert.deepEqual(setupUvSteps(named), [{ line: 2, version: "0.14.0" }]);
  assert.deepEqual(setupUvSteps(named.replaceAll("\n", "\r\n")), [{ line: 2, version: "0.14.0" }]);
});

test("the same version everywhere passes", () => {
  assert.deepEqual(problems(DOCKERFILE, { "ci.yml": step('"0.14.0"') + step("0.14.0") }), []);
});

test("a different or missing version fails and names the line", () => {
  const found = problems(DOCKERFILE, { "ci.yml": step('"0.13.15"'), "other.yml": step(null) });
  assert.equal(found.length, 2);
  assert.match(found[0], /^ci\.yml:1: uses uv 0\.13\.15, but .*Dockerfile uses 0\.14\.0$/);
  assert.match(found[1], /^other\.yml:1: sets no uv version/);
});

test("finding nothing to compare fails instead of passing quietly", () => {
  assert.match(problems("FROM python:3.14\n", { "ci.yml": step("0.14.0") })[0], /no "FROM/);
  assert.match(problems(DOCKERFILE, { "ci.yml": "jobs: {}\n" })[0], /no setup-uv step/);
});
