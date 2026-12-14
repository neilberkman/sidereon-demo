import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  elementSetSources,
  parseRefreshManifest,
  summarizeFreshness,
  summarizeTleGroup,
  tleEpochFromLine1,
} from "../src/tle-freshness.js";

const NOW = Date.parse("2026-12-13T20:30:00Z");

// A two-line record with the given epoch field (YYDDD.DDDDDDDD); the other
// columns are copied from a real BeiDou set and do not affect the epoch.
function record(name: string, epochField: string): string {
  return [
    name,
    `1 43539U 18057A   ${epochField}  .00000002  00000+0  00000+0 0  9992`,
    "2 43539  55.2202 161.5622 0108322 235.4461 139.6843  1.00251574 30862",
  ].join("\n");
}

test("TLE epoch field reads as UTC with the day fraction", () => {
  const epoch = tleEpochFromLine1(`1 43539U 18057A   26340.50000000  .00000002  00000+0  00000+0 0  9992`);
  assert.equal(epoch?.toISOString(), "2026-12-06T12:00:00.000Z");
});

test("an epoch day past the end of its year is unreadable", () => {
  const epoch = (field: string) => tleEpochFromLine1(`1 43539U 18057A   ${field}  .00000002  00000+0  00000+0 0  9992`);
  assert.equal(epoch("26999.00000000"), null);
  assert.equal(epoch("26366.50000000"), null); // 2026 has 365 days
  assert.equal(epoch("24367.00000001"), null);
  assert.equal(epoch("26000.50000000"), null);
  assert.equal(epoch("26365.50000000")?.toISOString(), "2026-12-31T12:00:00.000Z");
  assert.equal(epoch("24366.50000000")?.toISOString(), "2024-12-31T12:00:00.000Z");
  assert.equal(epoch("26366.00000000")?.toISOString(), "2027-01-01T00:00:00.000Z");
});

test("a record dated past its year's end stays out of the epoch span and counts as skipped", () => {
  const group = summarizeTleGroup(
    "beidou",
    "BeiDou",
    [record("BEIDOU-3 M1 (C19)", "26347.00000000"), record("BEIDOU-3 M2 (C20)", "26999.00000000")].join("\n"),
    1,
    NOW,
  );
  assert.equal(group.records, 2);
  assert.equal(group.skipped, 1);
  assert.equal(group.newest?.toISOString(), "2026-12-13T00:00:00.000Z");
  assert.match(summarizeFreshness(parseRefreshManifest({}), [group]).age, /EPOCHS 2026-12-13 00:00 UTC → 2026-12-13 00:00 UTC/);
});

test("a fresh manifest with one old BeiDou record is flagged as stale", () => {
  const manifest = parseRefreshManifest({
    refreshedAt: "2026-12-13T20:01:02Z",
    sources: { "gps-ops": "celestrak", beidou: "celestrak" },
    fetched: { "gps-ops": "2026-12-13T19:59:36Z", beidou: "2026-12-13T20:00:47Z" },
  });
  const gps = summarizeTleGroup(
    "gps-ops",
    "GPS",
    [record("GPS BIIF-1 (PRN 25)", "26347.25000000"), record("GPS BIIF-2 (PRN 01)", "26347.50000000")].join("\n"),
    2,
    NOW,
  );
  const beidou = summarizeTleGroup(
    "beidou",
    "BeiDou",
    [record("BEIDOU-3 M1 (C19)", "26347.00000000"), record("BEIDOU-2 IGSO-7 (C10)", "26340.97583929")].join("\n"),
    2,
    NOW,
  );
  assert.equal(gps.staleCount, 0);
  assert.equal(beidou.staleCount, 1);
  assert.equal(beidou.oldest?.toISOString().slice(0, 10), "2026-12-06");

  const summary = summarizeFreshness(manifest, [gps, beidou]);
  assert.equal(summary.stale, true);
  assert.equal(summary.retrieval, "TLE · SOURCE CELESTRAK · REFRESHED 2026-12-13 20:01 UTC");
  assert.match(summary.age, /4 RECORDS/);
  assert.match(summary.age, /EPOCHS 2026-12-06 23:25 UTC → 2026-12-13 12:00 UTC/);
  assert.match(summary.age, /1 AT LEAST 3 DAYS OLD \(BEIDOU 1\)/);
  assert.match(summary.detail, /BeiDou: 2 records.*retrieved 2026-12-13 20:00 UTC/);
});

test("a missing manifest leaves source and refresh time unknown", () => {
  const manifest = parseRefreshManifest(null);
  assert.equal(manifest.source, "unknown");
  const summary = summarizeFreshness(manifest, [
    summarizeTleGroup("gps-ops", "GPS", record("GPS", "26347.50000000"), 1, NOW),
  ]);
  assert.equal(summary.retrieval, "TLE · SOURCE UNKNOWN · REFRESHED unknown");
  assert.equal(summary.stale, false);
});

test("a Space-Track fallback is credited with its own source and retrieval time", () => {
  // The last run in which every group was current took all four from
  // CelesTrak; this run CelesTrak refused Galileo and the fallback supplied it.
  const manifest = parseRefreshManifest({
    refreshedAt: "2026-12-13T08:01:02Z",
    sources: { "gps-ops": "celestrak", galileo: "celestrak" },
    fetched: { "gps-ops": "2026-12-13T19:59:36Z", galileo: "2026-12-13T07:59:10Z" },
    files: {
      "gps-ops": { source: "celestrak", retrieved: "2026-12-13T19:59:36Z" },
      galileo: { source: "space-track", retrieved: "2026-12-13T20:00:41Z" },
    },
  });
  const groups = [
    summarizeTleGroup("gps-ops", "GPS", record("GPS BIIF-1 (PRN 25)", "26347.25000000"), 1, NOW),
    summarizeTleGroup("galileo", "Galileo", record("GSAT0101", "26347.50000000"), 1, NOW),
  ];
  const summary = summarizeFreshness(manifest, groups);
  assert.equal(summary.retrieval, "TLE · SOURCE CELESTRAK + SPACE-TRACK.ORG (18 SDS) · REFRESHED 2026-12-13 08:01 UTC");
  assert.match(summary.detail, /^GPS: .*; retrieved 2026-12-13 19:59 UTC from CelesTrak$/m);
  assert.match(summary.detail, /^Galileo: .*; retrieved 2026-12-13 20:00 UTC from space-track\.org \(18 SDS\)$/m);
  assert.equal(elementSetSources(manifest, groups), "CelesTrak for GPS, and space-track.org (18 SDS) for Galileo");
});

test("a manifest without per-file records uses the CelesTrak fetch time only for CelesTrak groups", () => {
  const manifest = parseRefreshManifest({
    refreshedAt: "2026-12-13T20:01:02Z",
    sources: { "gps-ops": "celestrak", galileo: "space-track" },
    fetched: { "gps-ops": "2026-12-13T19:59:36Z", galileo: "2026-12-12T07:59:10Z" },
  });
  const groups = [
    summarizeTleGroup("gps-ops", "GPS", record("GPS BIIF-1 (PRN 25)", "26347.25000000"), 1, NOW),
    summarizeTleGroup("galileo", "Galileo", record("GSAT0101", "26347.50000000"), 1, NOW),
  ];
  const summary = summarizeFreshness(manifest, groups);
  assert.match(summary.detail, /^GPS: .*; retrieved 2026-12-13 19:59 UTC from CelesTrak$/m);
  assert.match(summary.detail, /^Galileo: .*; retrieved unknown \(space-track\.org \(18 SDS\)\)$/m);
});

test("the committed refresh manifest names a source and a retrieval time for every group", () => {
  const manifest = parseRefreshManifest(
    JSON.parse(readFileSync(join(process.cwd(), "public/data/tle-refresh.json"), "utf8")),
  );
  for (const group of ["gps-ops", "galileo", "glo-ops", "beidou"]) {
    const file = manifest.files[group];
    assert.ok(file && file.source !== "unknown", `${group} source`);
    assert.ok(file.retrieved, `${group} retrieval time`);
  }
});

test("record ages are summarized while the refresh manifest is still loading", () => {
  const groups = [summarizeTleGroup("gps-ops", "GPS", record("GPS BIIF-1 (PRN 25)", "26347.50000000"), 1, NOW)];
  const pending = summarizeFreshness(null, groups);
  assert.equal(pending.retrieval, "TLE · SOURCE AND REFRESH TIME LOADING");
  assert.equal(pending.age, "1 RECORDS · EPOCHS 2026-12-13 12:00 UTC → 2026-12-13 12:00 UTC · NONE 3+ DAYS OLD");
  assert.match(pending.detail, /^GPS: 1 records, .*; retrieved loading$/);
  assert.equal(pending.stale, false);
});

test("records the engine rejected count as skipped", () => {
  const group = summarizeTleGroup(
    "galileo",
    "Galileo",
    [record("GSAT0101", "26347.50000000"), record("GSAT0102", "26347.50000000")].join("\n"),
    1,
    NOW,
  );
  assert.equal(group.records, 2);
  assert.equal(group.skipped, 1);
  assert.match(summarizeFreshness(parseRefreshManifest({}), [group]).age, /1 SKIPPED/);
});
