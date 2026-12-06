// The CI dependency audit (scripts/dependency-audit.mjs, Security Baseline B32). The script is the same file as
// acropora-os's (its full suite: apps/api/src/common/dependency-audit.spec.ts there); this covers what this repo's
// gate relies on. WHAT TURNS THIS RED: strict mode passing a high finding, or failing one below the level; an
// unreadable audit read as clean instead of exit 2; an accepted exception failing strict mode, or one for another
// version or advisory letting a finding pass; a stale exception not named; an unusable exceptions file read as
// "no exceptions"; this repo's exceptions file not loading.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { loadExceptions } from "./dependency-audit.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "dependency-audit-"));
let n = 0;
const file = (content) => {
  const p = join(dir, `f${n++}.json`);
  writeFileSync(p, typeof content === "string" ? content : JSON.stringify(content));
  return p;
};
const run = (args) => {
  try {
    const out = execFileSync(process.execPath, [join(here, "dependency-audit.mjs"), ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GITHUB_STEP_SUMMARY: "" },
    });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status ?? -1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
};

// the pnpm shape, trimmed from acropora-commerce's real audit of 2026-12-06; the script reads npm and pnpm alike
const audit = (severity, extra = {}) => ({
  advisories: {
    1: {
      module_name: "dompurify",
      severity,
      title: "DOMPurify SAFE_FOR_TEMPLATES bypass",
      patched_versions: ">=3.5.0",
      github_advisory_id: "GHSA-hrxw-jjj6-2g2j",
      findings: [{ version: "3.4.17", paths: ["apps__backend>@medusajs/medusa>@medusajs/cloud>dompurify"] }],
    },
    ...extra,
  },
  metadata: {
    vulnerabilities: {
      info: 0,
      low: 0,
      moderate: severity === "moderate" ? 1 : 0,
      high: severity === "high" ? 1 : 0,
      critical: 0,
    },
  },
});
const HIGH = file(audit("high"));
const MODERATE = file(audit("moderate"));
const exception = (over = {}) => ({
  id: "B32-T1",
  advisory: "GHSA-hrxw-jjj6-2g2j",
  package: "dompurify",
  versions: ["3.4.17"],
  reason: "test",
  remeasure: "test",
  ...over,
});

describe("dependency-audit (B32, caparium)", () => {
  it("strict mode fails on a high finding and passes below the level", () => {
    assert.equal(run(["--tool", "pnpm", "--strict", "--input", HIGH]).code, 1);
    assert.equal(run(["--tool", "pnpm", "--strict", "--input", MODERATE]).code, 0);
  });

  it("an unreadable audit is exit 2, never clean", () => {
    for (const bad of ["not json", { error: { code: "ENOTFOUND" } }, { advisories: {} }]) {
      const r = run(["--tool", "pnpm", "--strict", "--input", file(bad)]);
      assert.equal(r.code, 2);
      assert.match(r.out, /NEM MÉRHETŐ/);
    }
  });

  it("an accepted exception passes strict mode; another version or advisory does not", () => {
    const ok = run(["--tool", "pnpm", "--strict", "--input", HIGH, "--exceptions", file([exception()])]);
    assert.equal(ok.code, 0);
    assert.match(ok.out, /Elfogadott kivétel \(nem buktat\): 1/);
    for (const over of [{ versions: ["3.4.16"] }, { advisory: "GHSA-6jpm-p5cq-9q44" }, { package: "terser" }])
      assert.equal(run(["--tool", "pnpm", "--strict", "--input", HIGH, "--exceptions", file([exception(over)])]).code, 1);
  });

  it("every version of the finding must be named, and a versionless finding never matches a versioned exception", () => {
    // barracuda, acropora-os #3245: one advisory lists every affected version
    const two = file({
      advisories: {
        1: {
          module_name: "dompurify",
          severity: "high",
          title: "DOMPurify SAFE_FOR_TEMPLATES bypass",
          patched_versions: ">=3.5.0",
          github_advisory_id: "GHSA-hrxw-jjj6-2g2j",
          findings: [
            { version: "3.4.17", paths: ["apps__backend>dompurify"] },
            { version: "3.4.10", paths: ["apps__storefront>dompurify"] },
          ],
        },
      },
      metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0 } },
    });
    assert.equal(run(["--tool", "pnpm", "--strict", "--input", two, "--exceptions", file([exception()])]).code, 1);
    assert.equal(
      run(["--tool", "pnpm", "--strict", "--input", two, "--exceptions", file([exception({ versions: ["3.4.17", "3.4.10"] })])]).code,
      0,
    );
    const versionless = file({
      advisories: { 1: { ...JSON.parse(readFileSync(HIGH, "utf8")).advisories[1], findings: [] } },
      metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0 } },
    });
    assert.equal(run(["--tool", "pnpm", "--strict", "--input", versionless, "--exceptions", file([exception()])]).code, 1);
  });

  it("a stale exception is named and does not fail", () => {
    const r = run([
      "--tool",
      "pnpm",
      "--strict",
      "--input",
      MODERATE,
      "--exceptions",
      file([exception({ advisory: "GHSA-6jpm-p5cq-9q44", package: "terser", versions: ["5.51.2"] })]),
    ]);
    assert.equal(r.code, 0);
    assert.match(r.out, /Elavult kivétel .*B32-T1 terser GHSA-6jpm-p5cq-9q44/);
  });

  it("an unusable exceptions file is exit 2", () => {
    for (const bad of ["{", { id: "x" }, [exception({ reason: "" })], [exception({ advisory: "CVE-2026-1" })]])
      assert.equal(run(["--tool", "pnpm", "--strict", "--input", HIGH, "--exceptions", file(bad)]).code, 2);
  });

  it("this repo's exceptions file loads (every entry complete)", () => {
    const list = loadExceptions(readFileSync(join(here, "dependency-audit-exceptions.json"), "utf8"));
    assert.ok(list.length > 0);
  });
});
