import assert from "node:assert/strict";
import test from "node:test";
import {
  SolveCache,
  compareSolves,
  computeCell,
  computeLabel,
  corrFor,
  shiftNote,
  type SolveSummary,
} from "../src/solve-compare.js";

function fix(
  key: "none" | "iono" | "both",
  positionM: [number, number, number],
  usedSats: string[],
  maskDeg = 10,
): SolveSummary {
  return {
    positionM,
    geodetic: { heightM: positionM[2] },
    usedSats,
    distanceFromHeaderM: Math.hypot(...positionM),
    corrections: corrFor(key),
    elevationMaskDeg: maskDeg,
  };
}

test("with NONE selected the comparison delta is zero", () => {
  const raw = fix("none", [3, 4, 12], ["G05", "E11"]);
  const cmp = compareSolves(raw, raw);
  assert.equal(cmp.deltaM, 0);
  assert.equal(cmp.deltaHeightM, 0);
  assert.deepEqual(cmp.satellitesAdded, []);
  assert.deepEqual(cmp.satellitesDropped, []);
  assert.match(shiftNote(cmp), /mask 10°/);
});

test("RAW and corrected solves at different masks are refused", () => {
  assert.throws(
    () => compareSolves(fix("none", [0, 0, 27], ["G05"], 0), fix("both", [0, 0, 2], ["G05"], 10)),
    /not comparable/,
  );
});

test("the note reports the shift and a change in satellites without naming a cause", () => {
  const raw = fix("none", [0, 0, 27], ["E11", "G05", "R04"]);
  const both = fix("both", [0, 0, 2], ["E11", "G05", "C19"]);
  const cmp = compareSolves(raw, both);
  assert.equal(cmp.deltaM, 25);
  assert.deepEqual(cmp.satellitesDropped, ["R04"]);
  assert.deepEqual(cmp.satellitesAdded, ["C19"]);
  const note = shiftNote(cmp);
  assert.match(note, /25\.00 m/);
  assert.match(note, /without R04; with C19/);
  assert.doesNotMatch(note, /dominant|= modeled/);

  const same = shiftNote(compareSolves(raw, fix("iono", [0, 0, 5], raw.usedSats)));
  assert.match(same, /same 3 satellites/);
});

test("the cache solves each mask once per input and reuses it for every correction set", () => {
  const cache = new SolveCache<object, string>();
  const input = {};
  let solves = 0;
  const solve = (mask: number) => () => {
    solves++;
    return `results at ${mask}`;
  };
  assert.equal(cache.get(input, 10, solve(10)), "results at 10");
  assert.equal(cache.get(input, 10, solve(10)), "results at 10");
  assert.equal(solves, 1);
  cache.get(input, 15, solve(15));
  cache.get(input, 10, solve(10));
  assert.equal(solves, 2);
  cache.get({}, 10, solve(10));
  assert.equal(solves, 3);
});

test("each compute time is named by the stages it covers", () => {
  // RAW is the coarse stage alone; its time must not be called both stages.
  const raw = { computeMs: 0.42, coarseMs: 0.42, correctedMs: 0, corrections: corrFor("none") };
  const both = { computeMs: 1.1, coarseMs: 0.42, correctedMs: 0.68, corrections: corrFor("both") };
  assert.equal(computeCell(raw, 2), "0.42 ms · coarse only");
  assert.equal(computeCell(both, 2), "1.10 ms · coarse + corrected");
  assert.equal(computeLabel(raw), "0.4 ms (coarse only)");
  assert.equal(computeLabel(both), "1.1 ms (coarse 0.4 + corrected 0.7)");
  // A corrected stage that reads 0 ms on a coarse clock still ran.
  const fast = { computeMs: 0.4, coarseMs: 0.4, correctedMs: 0, corrections: corrFor("iono") };
  assert.equal(computeCell(fast, 1), "0.4 ms · coarse + corrected");
});
