// Tests for check-licences.mjs. Run with: node --test scripts/

import assert from "node:assert/strict";
import { test } from "node:test";

import { REVIEWED, check, fromPipLicenses, fromPnpm, problemWith } from "./check-licences.mjs";

test("allowed licences pass, by SPDX id or by their plain names", () => {
  for (const licence of ["MIT", "MIT-0", "Apache-2.0", "BSD-3-Clause", "ISC", "0BSD", "Zlib", "BlueOak-1.0.0", "PSF-2.0", "CC0-1.0"]) {
    assert.equal(problemWith("some-package", licence), null, licence);
  }
  assert.equal(problemWith("pluggy", "MIT; MIT License"), null);
  assert.equal(problemWith("colorama", "BSD License"), null);
  assert.equal(problemWith("flatbuffers", "Apache 2.0"), null);
  assert.equal(problemWith("some-package", "MIT No Attribution License (MIT-0)"), null);
  assert.equal(problemWith("some-package", "zlib/libpng License"), null);
  assert.equal(problemWith("numpy", "BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0"), null);
});

test("MPL-2.0 passes, as we never modify dependencies", () => {
  assert.equal(problemWith("certifi", "MPL-2.0; Mozilla Public License 2.0 (MPL 2.0)"), null);
});

test("CC-BY-4.0 passes for data packages only", () => {
  assert.equal(problemWith("caniuse-lite", "CC-BY-4.0"), null);
  assert.match(problemWith("some-library", "CC-BY-4.0"), /data packages only/);
});

test("copyleft and non-commercial licences never pass", () => {
  for (const licence of ["GPL-3.0-only", "LGPL-3.0-or-later", "AGPL-3.0", "SSPL-1.0", "BUSL-1.1", "CC-BY-NC-4.0"]) {
    assert.match(problemWith("some-package", licence), /^never allowed/, licence);
  }
});

test("expressions: AND needs every part, OR needs one, WITH keeps the licence", () => {
  assert.equal(problemWith("some-package", "BSD-3-Clause AND 0BSD AND MIT AND CC0-1.0"), null);
  assert.match(problemWith("sharp", "Apache-2.0 AND LGPL-3.0-or-later"), /never allowed: LGPL/);
  assert.equal(problemWith("cryptography", "Apache-2.0 OR BSD-3-Clause"), null);
  assert.equal(problemWith("dual", "(MIT OR GPL-2.0-only)"), null);
  assert.equal(problemWith("llvm", "Apache-2.0 WITH LLVM-exception"), null);
});

test("unknown or unlisted licences fail until reviewed", () => {
  assert.match(problemWith("mystery", "UNKNOWN"), /check it by hand/);
  assert.match(problemWith("mystery", ""), /check it by hand/);
  assert.equal(problemWith("tokenizers", "UNKNOWN"), null);
  assert.match(problemWith("odd", "WTFPL"), /not on the allowed list/);
  assert.match(problemWith("odd", "MIT AND ("), /can't read/);
});

test("a reviewed licence passes for its own package only", (t) => {
  REVIEWED["odd-package"] = "Unlicense";
  t.after(() => delete REVIEWED["odd-package"]);
  assert.equal(problemWith("odd-package", "Unlicense"), null);
  assert.match(problemWith("other-package", "Unlicense"), /not on the allowed list/);
});

test("both report formats are read", () => {
  const pnpm = fromPnpm({ MIT: [{ name: "a", versions: ["1.0.0"] }], "GPL-3.0": [{ name: "b", versions: ["2.0.0"] }] });
  assert.deepEqual(
    check(pnpm).map((p) => p.name),
    ["b"],
  );
  const pip = fromPipLicenses([{ Name: "c", Version: "1", License: "MIT License" }]);
  assert.deepEqual(check(pip), []);
});
