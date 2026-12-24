// Validation cards. Each figure is agreement with the named reference
// implementation or data set on the same inputs, which is not by itself accuracy
// against physical truth. Where a card carries `evidence`, every number it
// quotes is listed there with the release that measured it, the case it was
// measured on and what was measured; its prose carries no figures of its own.

export interface Evidence {
  value: string; // the figure, with its unit
  metric: string; // what was measured
  source: string; // fixture, case or span it was measured on
  release: string; // sidereon release that produced it, e.g. "4.3.0"
}

export interface ValidationCard {
  title: string;
  text: string;
  evidence?: Evidence[];
}

export const VALID_CARDS: ValidationCard[] = [
  { title: "SGP4", text: "Propagation matched against the Vallado and CelesTrak verification vectors." },
  { title: "FRAMES & TIME", text: "TEME / GCRS / ITRS transforms checked against Skyfield and the IAU conventions, with EGM96 geoid undulations matched to PROJ." },
  {
    title: "POSITIONING",
    text:
      "Since 4.5.0, single-point solves run RTKLIB’s estpos iteration with broadcast satposs placement, valsol GDOP checking, pre-update DOP, and estvel Doppler velocity; RINEX assembly converts each receive epoch to GPS time and to the ephemeris product’s time scale, and multi-epoch static solves use SciPy 1.18.0’s trust-region reflective iteration with the trust-region step of MINPACK. Precise orbits use RTKLIB’s eleven-epoch interpolator, and its satellite variances weight the solve. These changes can move the reported position. The figure below dates from 0.9.0 and describes that earlier path.",
    evidence: [
      {
        value: "below 1 µm",
        metric: "position agreement",
        source: "reference trace based on IGS precise products",
        release: "0.9.0",
      },
    ],
  },
  { title: "INTEGRITY", text: "ARAIM protection levels checked against the worked examples of the WG-C Reference ADD v3.0 and v3.1. Vertical protection levels and the intermediate quantities match to one unit in the last published digit. The horizontal levels are 14.42 m (v3.0) and 13.41 m (v3.1), where 14.5 m and 13.45 m are published: sidereon solves the integrity equation exactly, while the published search stops within 0.05 m on each axis and returns the upper end." },
  { title: "GNSS DATA QUALITY", text: "Completeness and signal-strength QC cross-checked against an independent extraction oracle on real IGS multi-GNSS stations, MP1/MP2 multipath matched to teqc +qc to sub-micrometer, and RTCM carrier-phase lock-time indicators cross-checked against an RTKLIB convbin decode." },
  { title: "IERS 2010 EARTH ORIENTATION", text: "The tested raw CIRF, TIRF, and ITRF orientations match Orekit 13.1.10 at 0 ULP with Hipparchus 4.0.3. The GPS G03 SP3 comparison against Orekit’s factory frame agrees within 12 µm per position and 30 µm over the arc." },
  { title: "DE440 SUN AND MOON", text: "The tested geocentric Sun and Moon state components from JPL DE440 match Orekit 13.1.10 at 0 ULP with Hipparchus 4.0.3." },
  { title: "ANALYTIC SUN AND MOON", text: "From 1990 to 2050, the analytic GCRS Sun is within 0.0102° and the Moon is within 0.346° and 1087 km of Orekit 13.1.10’s JPL DE440 states." },
  { title: "ECOM2", text: "Against Orekit 13.1.10 and Hipparchus 4.0.3 across 12 orbit and shadow cases, ECOM2 matches at 0 ULP in all 63 samples in full sunlight or full shadow. This covers 189 acceleration components and 2,799 position, velocity, and coefficient partials. In the 46 partial-eclipse samples, lighting ratios agree with Orekit’s formula within 2e-6." },
  { title: "ORBIT DETERMINATION", text: "Against Orekit 13.1.10 and Hipparchus 4.0.3 batch least squares on the 289-position 2020-06-25 GPS G03 arc, default state-only SP3 fits (normalized QR with Dormand–Prince 8(5,3)) match at 0 ULP in initial state, covariance, and RTN RMS, and fits estimating radiation pressure scale, constant RTN accelerations, or nine RTN terms match at 0 ULP in state, parameters, formal standard deviations, covariances, variance factors, and post-fit residuals." },
  { title: "ECOM2 PARAMETER ESTIMATION", text: "Against Orekit 13.1.10 and Hipparchus 4.0.3 batch least squares on the sunlit 2020-06-25 GPS G03 arc, the D0/Y0/B0, D2B1, and D4B1 estimates, formal standard deviations, covariances, variance factors, and post-fit residuals match at 0 ULP." },
  { title: "SPHERICAL-HARMONIC GRAVITY", text: "Against Orekit 13.1.10’s Holmes–Featherstone model on the same ICGEM files, acceleration differences are within 1.0e-15 of the acceleration magnitude through degree 36 and 8.6e-15 at degree 2190. Potentials agree within 1.4e-15 and time-variable coefficients match bit for bit." },
  { title: "EMBEDDED EGM96", text: "Against Orekit 13.1.10’s Holmes–Featherstone model through degree and order 36, the embedded EGM96 agrees within 8.8e-16 of the acceleration magnitude and 5.1e-16 of the potential." },
  { title: "J2 GRAVITY", text: "Orekit 13.1.10’s J2-only perturbation matches at 0 ULP for all 30 acceleration components and 90 position partials across ten GCRF cases." },
  { title: "ANALYTIC PROPAGATION", text: "With Orekit’s terms, Eckstein–Hechler agrees with Orekit 13.1.10 within 2.3 µm in position over seven days. Replaying Orekit’s Brouwer–Lyddane terms agrees within 76 µm over seven days. Against numerical integration of the same zonal field, the radial difference within a day stays within 60 m with Brouwer’s published terms. The difference with Orekit’s terms is 2 to 22 km. Near-circular LEO conversions converge in 4 to 7 iterations." },
  { title: "PREDICTED ORBIT SCORING", text: "On identical states, radial, transverse, and normal differences agree with Orekit 13.1.10’s QSW frame to 6e-16 of the difference. For IGS ultra-rapid predictions scored against final orbits, the comparison agrees within 1.3e-8 m radially and 5.2e-8 m transversely and normally." },
  { title: "ECLIPSE AND RADIATION PRESSURE", text: "Since 4.7.0, partial and annular eclipses use a lens-area formula that avoids the cancellation in Orekit’s. Against Orekit 13.1.10 and Hipparchus 4.0.3, the 49 of 144 cases in full sunlight or full shadow match at 0 ULP in lighting ratio, gradient, radiation pressure acceleration, and its position and coefficient partials. In the 95 partial and annular cases, lighting ratios agree within 2e-6. Where the discs of Earth and Moon overlap, the comparison applies Orekit’s formula to their union." },
  {
    title: "GNSS TURN TIMING",
    text:
      "Since 4.3.0, the default GNSS attitude starts GPS and GLONASS-M noon, midnight and shadow turns at the instant Kouba (2009) and Dilssner et al. (2011) define, solved on the trajectory, so every instant of a turn shares one start. Orekit 13.1.10 re-estimates the start at each requested instant with Kouba’s small-angle approximation, and a reused Orekit provider caches turn spans, so its yaw depends on which instants it was asked for earlier. These figures compare the two implementations; they are not yaw accuracy against a measured attitude.",
    evidence: [
      {
        value: "3.9 s",
        metric: "largest difference between a fresh Orekit turn-start estimate and the geometric start",
        source: "circular GPS and GLONASS-M cases, Sun moving at its mean rate",
        release: "4.3.0",
      },
      {
        value: "0.85 s",
        metric: "part of that difference from the GPS noon small-angle approximation alone",
        source: "same cases",
        release: "4.3.0",
      },
      {
        value: "1e-13 rad",
        metric: "yaw difference outside turns",
        source: "same cases",
        release: "4.3.0",
      },
      {
        value: "−3.08674 rad",
        metric: "Orekit yaw from a fresh provider",
        source: "gnss_attitude_orekit.json, case gps_beta_p0p3, GPS Block IIF at 7,720 s",
        release: "4.3.0",
      },
      {
        value: "−1.49264 rad",
        metric: "Orekit yaw at the same instant after the provider evaluated the earlier samples in time order",
        source: "same case and instant",
        release: "4.3.0",
      },
    ],
  },
  { title: "ECLIPSE GEOMETRY", text: "Against the 40-digit Montenbruck and Gill reference, Earth and Moon eclipse fractions agree within 1e-13, and combined eclipses agree with quadrature within 1e-12. Every fraction stays within [0, 1], where floating-point error in Orekit 13.1.10’s formula gives grazing values up to 1.423e-6 outside." },
  {
    title: "MEAN EQUATOR AND EQUINOX OF DATE",
    text:
      "Since 4.3.0, GCRS ↔ mean-of-date transforms apply the EME2000 frame bias and IAU 2006 precession at split TT, following Orekit 13.1.10’s IERS 2010 mean-of-date rotation. The figures below were measured on 4.2.0, which evaluated the rotation at TDB, and describe that earlier path.",
    evidence: [
      {
        value: "5.9e-15",
        metric: "rotation agreement with Orekit 13.1.10’s IERS 2010 mean-of-date frame, evaluated at Orekit’s TT",
        source: "epochs from 1990 to 2050",
        release: "4.2.0",
      },
      {
        value: "1.44e-14",
        metric: "the same agreement evaluated at sidereon’s TDB, after accounting for frame bias",
        source: "epochs from 1990 to 2050",
        release: "4.2.0",
      },
    ],
  },
];

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function validationCardHtml(card: ValidationCard): string {
  const evidence = card.evidence?.length
    ? `<dl class="valid-evidence">${card.evidence
        .map(
          (e) =>
            `<dt>${escapeHtml(e.value)}</dt><dd>${escapeHtml(e.metric)} · ${escapeHtml(e.source)} · ` +
            `<span class="valid-release">sidereon ${escapeHtml(e.release)}</span></dd>`,
        )
        .join("")}</dl>`
    : "";
  return `<div class="valid-card"><h3>${escapeHtml(card.title)}</h3><p>${escapeHtml(card.text)}</p>${evidence}</div>`;
}
