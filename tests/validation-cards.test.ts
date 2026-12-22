import assert from "node:assert/strict";
import test from "node:test";
import { VALID_CARDS, validationCardHtml } from "../src/validation-cards.js";

const card = (title: string) => {
  const found = VALID_CARDS.find((c) => c.title === title);
  assert.ok(found, title);
  return found;
};

test("turn-timing, mean-of-date and positioning figures each name a release, case and metric", () => {
  for (const title of ["GNSS TURN TIMING", "MEAN EQUATOR AND EQUINOX OF DATE", "POSITIONING"]) {
    const evidence = card(title).evidence ?? [];
    assert.ok(evidence.length > 0, title);
    for (const e of evidence) {
      assert.match(e.release, /^\d+\.\d+\.\d+$/, `${title}: ${e.value}`);
      assert.ok(e.value.trim() && e.metric.trim() && e.source.trim(), `${title}: ${e.value}`);
    }
  }
});

test("cards with evidence quote no figure outside it", () => {
  for (const c of VALID_CARDS.filter((x) => x.evidence)) {
    // Release and reference versions, citation years and standards named by
    // year (EME2000, IAU 2006, IERS 2010) are names, not figures.
    const prose = c.text
      .replace(/\b\d+\.\d+\.\d+\b/g, "")
      .replace(/\((19|20)\d\d\)/g, "")
      .replace(/\b[A-Z]{2,} ?(19|20)\d\d\b/g, "");
    assert.doesNotMatch(prose, /\d/, c.title);
  }
});

test("the call-history example names its fixture case and both yaw values", () => {
  const evidence = card("GNSS TURN TIMING").evidence ?? [];
  const values = evidence.map((e) => e.value);
  assert.ok(values.includes("−3.08674 rad") && values.includes("−1.49264 rad"));
  assert.ok(evidence.some((e) => /gnss_attitude_orekit\.json, case gps_beta_p0p3/.test(e.source)));
});

test("the mean-of-date card states the 4.3.0 change and dates its figures to 4.2.0", () => {
  const c = card("MEAN EQUATOR AND EQUINOX OF DATE");
  assert.match(c.text, /Since 4\.3\.0.*split TT/);
  assert.ok((c.evidence ?? []).every((e) => e.release === "4.2.0"));
});

test("the positioning card states the 4.5.0 solve change and dates its figure before it", () => {
  const c = card("POSITIONING");
  assert.match(c.text, /Since 4\.5\.0.*estpos/);
  assert.match(c.text, /eleven-epoch interpolator/);
  const evidence = c.evidence ?? [];
  assert.ok(evidence.some((e) => /µm/.test(e.value) && /reference trace/.test(e.source)));
  for (const e of evidence) {
    const [major, minor] = e.release.split(".").map(Number);
    assert.ok(major < 4 || (major === 4 && minor < 5), `${e.value}: ${e.release}`);
  }
});

test("orbit determination and ECOM2 parameter estimation cards report 0 ULP against Orekit 13.1.10", () => {
  assert.match(card("ORBIT DETERMINATION").text, /Orekit 13\.1\.10.*0 ULP/);
  assert.match(card("ECOM2 PARAMETER ESTIMATION").text, /Orekit 13\.1\.10.*0 ULP/);
});

test("eclipse cards claim 0 ULP only for full sunlight or full shadow", () => {
  assert.match(card("ECOM2").text, /0 ULP in all 63 samples in full sunlight or full shadow/);
  assert.match(card("ECLIPSE AND RADIATION PRESSURE").text, /49 of 144 cases in full sunlight or full shadow match at 0 ULP/);
  assert.match(card("ECLIPSE GEOMETRY").text, /Every fraction stays within \[0, 1\]/);
});

test("card text is escaped into HTML", () => {
  assert.match(validationCardHtml({ title: "FRAMES & TIME", text: "a < b" }), /FRAMES &amp; TIME.*a &lt; b/);
});
