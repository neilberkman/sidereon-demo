import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { GLOSSARY, PLOTS, QUICK_START, TOOLTIP_TERMS } from "../src/guide.js";

const page = readFileSync("index.html", "utf8");
const terms = new Set(GLOSSARY.map((g) => g.term));

test("the glossary defines the acronyms the page leans on", () => {
  for (const term of ["SPP", "RTK", "GNSS", "SP3", "RINEX", "RTCM", "TEC", "IONEX", "NTRIP", "SGP4", "TLE", "IGS", "ECEF", "ENU", "DOP", "WASM"]) {
    assert.ok(terms.has(term), `${term} has no glossary entry`);
  }
  for (const term of TOOLTIP_TERMS) assert.ok(terms.has(term), `tooltip term ${term} has no glossary entry`);
  assert.equal(terms.size, GLOSSARY.length, "a term is defined twice");
  for (const g of GLOSSARY) assert.ok(g.name && g.text.endsWith("."), `${g.term} needs a name and a sentence`);
});

test("every plot's ? button opens an entry, and every entry has a button", () => {
  const buttons = [...page.matchAll(/data-guide="([^"]+)"/g)].map((m) => m[1]).sort();
  const ids = PLOTS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, "a plot entry is defined twice");
  assert.deepEqual(buttons, [...ids].sort());
});

test("each quick-start step goes to a part of the page", () => {
  assert.ok(QUICK_START.length >= 3);
  for (const step of QUICK_START) {
    const id = step.target.replace(/^#/, "");
    assert.match(page, new RegExp(`id="${id}"`), `${step.title}: ${step.target} is not on the page`);
  }
});
