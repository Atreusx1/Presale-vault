// scripts/report.js
//
// Runs the test suite and writes reports/test-report.md
// Usage: npx hardhat run scripts/report.js
//
// The script calls `npx hardhat test` as a subprocess, captures output,
// then parses it into a structured markdown report.

import { execSync } from "child_process";
import { writeFileSync, mkdirSync } from "fs";
import { join } from "path";

const REPORTS_DIR = join(process.cwd(), "reports");
mkdirSync(REPORTS_DIR, { recursive: true });

const now = new Date();
const timestamp =
  now.toISOString().replace(/T/, " ").replace(/\..+/, "") + " UTC";

console.log("running test suite...\n");

let rawOutput = "";
let exitCode = 0;

try {
  rawOutput = execSync("npx hardhat test", {
    encoding: "utf8",
    cwd: process.cwd(),
  });
} catch (e) {
  rawOutput = e.stdout || e.message;
  exitCode = e.status ?? 1;
}

// ── parse results ────────────────────────────────────────────────────────────
const passMatches = rawOutput.match(/(\d+) passing/);
const failMatches = rawOutput.match(/(\d+) failing/);
const gasMatch = rawOutput.match(/buyTokens gas:\s*(\d+)/);

const passing = passMatches ? parseInt(passMatches[1]) : 0;
const failing = failMatches ? parseInt(failMatches[1]) : 0;
const total = passing + failing;
const coverage = total > 0 ? ((passing / total) * 100).toFixed(1) : "0.0";
const gasUsed = gasMatch ? parseInt(gasMatch[1]) : null;
const allPass = failing === 0 && passing > 0;

// ── extract per-test results ──────────────────────────────────────────────────
const lines = rawOutput.split("\n");
const results = [];
let currentSuite = "";

for (const line of lines) {
  const suiteMatch = line.match(/^\s{2}(\w.+)$/);
  const passMatch = line.match(/^\s{4,}✔\s+(.+?)(?:\s+\((\d+)ms\))?$/);
  const failMatch = line.match(/^\s{4,}(\d+)\)\s+(.+)$/);

  if (suiteMatch && !passMatch && !failMatch) {
    currentSuite = suiteMatch[1].trim();
  }
  if (passMatch) {
    results.push({
      suite: currentSuite,
      name: passMatch[1].trim(),
      pass: true,
      ms: passMatch[2] || null,
    });
  }
  if (failMatch) {
    results.push({
      suite: currentSuite,
      name: failMatch[2].trim(),
      pass: false,
    });
  }
}

// ── extract failure details ───────────────────────────────────────────────────
const failures = [];
const failSection = rawOutput.match(/\d+ failing[\s\S]+$/);
if (failSection) {
  const failLines = failSection[0].split("\n");
  let current = null;
  for (const l of failLines) {
    const numMatch = l.match(/^\s+(\d+)\)\s+(.+)$/);
    const errMatch = l.match(
      /^\s+(Error|AssertionError|ReferenceError):\s*(.+)$/,
    );
    if (numMatch) {
      current = { num: numMatch[1], name: numMatch[2].trim(), error: "" };
      failures.push(current);
    }
    if (errMatch && current) {
      current.error = errMatch[0].trim();
    }
  }
}

// ── group results by suite ────────────────────────────────────────────────────
const suites = {};
for (const r of results) {
  if (!suites[r.suite]) suites[r.suite] = [];
  suites[r.suite].push(r);
}

// ── build markdown ────────────────────────────────────────────────────────────
const badge = allPass ? "✅ PASSED" : "❌ FAILED";
const gasBadge =
  gasUsed !== null
    ? gasUsed < 150_000
      ? `✅ ${gasUsed.toLocaleString()} (< 150,000 target)`
      : `❌ ${gasUsed.toLocaleString()} (exceeds 150,000 target)`
    : "N/A";

let md = `# PresaleVault — Test Report

**Generated:** ${timestamp}
**Status:** ${badge}

---

## Summary

| Metric | Value |
|--------|-------|
| Total tests | ${total} |
| Passing | ${passing} |
| Failing | ${failing} |
| Pass rate | ${coverage}% |
| \`buyTokens\` gas | ${gasBadge} |

---

## Results by Suite

`;

for (const [suite, tests] of Object.entries(suites)) {
  const suitePass = tests.filter((t) => t.pass).length;
  const suiteFail = tests.filter((t) => !t.pass).length;
  const suiteIcon = suiteFail === 0 ? "✅" : "❌";
  md += `### ${suiteIcon} ${suite} (${suitePass}/${tests.length})\n\n`;
  md += `| # | Test | Result | Time |\n|---|------|--------|------|\n`;
  tests.forEach((t, i) => {
    const icon = t.pass ? "✔" : "✗";
    const ms = t.ms ? `${t.ms}ms` : "—";
    md += `| ${i + 1} | ${t.name} | ${icon} | ${ms} |\n`;
  });
  md += "\n";
}

if (failures.length > 0) {
  md += `---\n\n## Failure Details\n\n`;
  for (const f of failures) {
    md += `### ${f.num}. ${f.name}\n\`\`\`\n${
      f.error || "see raw output"
    }\n\`\`\`\n\n`;
  }
}

md += `---\n\n## Acceptance Criteria\n\n`;
md += `| Criterion | Target | Actual | Status |\n|-----------|--------|--------|--------|\n`;
md += `| Pass rate | ≥ 95% | ${coverage}% | ${
  parseFloat(coverage) >= 95 ? "✅" : "❌"
} |\n`;
md += `| All tests | ${total} | ${passing}/${total} | ${
  allPass ? "✅" : "❌"
} |\n`;
md += `| buyTokens gas | < 150,000 | ${
  gasUsed !== null ? gasUsed.toLocaleString() : "N/A"
} | ${gasUsed !== null && gasUsed < 150_000 ? "✅" : "❌"} |\n`;

md += `\n---\n\n## Raw Output\n\n\`\`\`\n${rawOutput.slice(0, 4000)}${
  rawOutput.length > 4000 ? "\n...(truncated)" : ""
}\n\`\`\`\n`;

const reportPath = join(REPORTS_DIR, "test-report.md");
writeFileSync(reportPath, md);

console.log(`\n${"─".repeat(50)}`);
console.log(`tests:   ${passing}/${total} passing`);
console.log(`gas:     ${gasUsed !== null ? gasUsed.toLocaleString() : "N/A"}`);
console.log(`report:  reports/test-report.md`);
console.log(`status:  ${allPass ? "ALL PASS ✓" : `${failing} FAILING ✗`}`);
console.log("─".repeat(50));

process.exit(exitCode);
