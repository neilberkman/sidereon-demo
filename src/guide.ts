// The guide: what to click first, the terms the page uses, and how to read
// each plot. Nothing here is shown until a visitor asks for it: the guide
// button in the bar opens it, each plot's "?" button opens it at that plot,
// and an acronym's tooltip gives its expansion.

export interface QuickStep {
  target: string; // selector the step scrolls to
  title: string;
  text: string;
}

export interface GlossaryEntry {
  term: string;
  name: string; // expansion, also the acronym's tooltip
  text: string;
}

export interface PlotEntry {
  id: string; // used by the plot's "?" button: data-guide="<id>"
  title: string;
  text: string;
}

export const QUICK_START: readonly QuickStep[] = [
  {
    target: "#observer-pair",
    title: "Set an observer",
    text: "Click a point on the globe (drag to turn it first). The skyplot beside it shows every satellite above that point, live.",
  },
  {
    target: "#solve-panel",
    title: "Re-solve a real station",
    text: "In SOLVE, switch the atmosphere corrections and move the elevation mask. Each change re-solves the position of station ABMF in this tab.",
  },
  {
    target: "#rtk-panel",
    title: "Run RTK",
    text: "Press RUN RTK to resolve the baseline between two receivers at Wettzell, Germany, to millimetres.",
  },
  {
    target: "#interfaces",
    title: "See the code",
    text: "Under Interfaces, pick a language to see the same calls in Rust, Python, C, Go, Elixir or JavaScript.",
  },
];

export const GLOSSARY: readonly GlossaryEntry[] = [
  { term: "GNSS", name: "Global navigation satellite system", text: "A satellite positioning system. The page tracks four: GPS (United States), Galileo (European Union), GLONASS (Russia) and BeiDou (China)." },
  { term: "GPS", name: "Global Positioning System", text: "The United States GNSS. Its satellites come in blocks (IIR, IIR-M, IIF, IIIA) that steer their attitude differently." },
  { term: "GLONASS", name: "GLONASS (GLO)", text: "Russia's GNSS." },
  { term: "Galileo", name: "Galileo (GAL)", text: "The European Union's GNSS." },
  { term: "BeiDou", name: "BeiDou (BDS)", text: "China's GNSS." },
  { term: "SPP", name: "Single point positioning", text: "A receiver's position from one epoch of code pseudoranges and the broadcast orbits and clocks, good to metres." },
  { term: "RTK", name: "Real-time kinematic positioning", text: "Positioning relative to a nearby base receiver from differenced carrier phase. Once the whole-cycle ambiguities are fixed, the baseline is good to millimetres or centimetres." },
  { term: "PPP", name: "Precise point positioning", text: "One receiver with precise orbit and clock products, converging to centimetres." },
  { term: "Pseudorange", name: "Pseudorange", text: "A signal's measured travel time times the speed of light. It is \"pseudo\" because it includes the receiver's clock error, which the solve estimates." },
  { term: "Float / fixed", name: "Float and fixed ambiguities", text: "RTK first estimates the carrier-phase ambiguities as real numbers (float), then resolves them to whole cycles (fixed). The ratio test says how clearly the best integer set beats the next." },
  { term: "Wide-lane", name: "Wide-lane combination (WL)", text: "The difference of two carrier phases, with a wavelength of about 86 cm for GPS L1 and L2, whose whole-cycle ambiguity is easier to fix." },
  { term: "SP3", name: "Standard Product 3", text: "The text format for precise satellite orbits and clocks at fixed intervals, published by the IGS analysis centres." },
  { term: "RINEX", name: "Receiver Independent Exchange format", text: "The standard text format for GNSS observations (pseudoranges, carrier phase, signal strength) and for broadcast navigation messages." },
  { term: "RTCM", name: "RTCM 3 messages", text: "Binary messages, defined by the Radio Technical Commission for Maritime Services, that carry real-time GNSS observations and corrections." },
  { term: "NTRIP", name: "Networked Transport of RTCM via Internet Protocol", text: "How RTCM streams are served over HTTP from a caster." },
  { term: "IGS", name: "International GNSS Service", text: "The network of reference stations and analysis centres whose station data and precise products the page uses." },
  { term: "ABMF", name: "IGS station ABMF, Guadeloupe", text: "The reference station whose recorded observations the SPP panel and the hero solve. It is marked with a cyan diamond on the globe, apart from your observer." },
  { term: "TEC", name: "Total electron content", text: "Free electrons along a path through the ionosphere, in TEC units (1 TECU = 10¹⁶ electrons per square metre). It sets the ionospheric delay: about 0.16 m per TECU at GPS L1. VTEC is the vertical TEC." },
  { term: "IONEX", name: "Ionosphere Exchange format", text: "Global maps of vertical TEC on a latitude-longitude grid, here from CODE (AIUB)." },
  { term: "L1", name: "GPS L1", text: "The GPS signal at 1575.42 MHz." },
  { term: "Klobuchar", name: "Klobuchar ionosphere model", text: "The ionospheric delay model whose eight coefficients GPS satellites broadcast. IONO in the solve panel." },
  { term: "Saastamoinen", name: "Saastamoinen troposphere model", text: "A standard model of the delay through the lower atmosphere. TROPO in the solve panel." },
  { term: "Elevation mask", name: "Elevation mask", text: "Satellites lower than this angle above the horizon are left out; their signals cross more atmosphere and are noisier." },
  { term: "DOP", name: "Dilution of precision", text: "How the satellites' geometry scales measurement error into position error (GDOP, PDOP, HDOP, VDOP). Lower is better." },
  { term: "SGP4", name: "Simplified General Perturbations 4", text: "The orbit propagator that goes with TLEs; it moves every satellite on the globe." },
  { term: "TLE", name: "Two-line element set", text: "The compact orbit format published by CelesTrak and Space-Track, propagated with SGP4." },
  { term: "TEME", name: "True equator, mean equinox", text: "The frame SGP4 gives positions in." },
  { term: "GCRS", name: "Geocentric Celestial Reference System", text: "The non-rotating frame centred on the Earth." },
  { term: "ITRS", name: "International Terrestrial Reference System", text: "The frame that rotates with the Earth; ITRF is its realization. Station coordinates are given in it." },
  { term: "ECEF", name: "Earth-centred, Earth-fixed", text: "Cartesian X, Y, Z coordinates that rotate with the Earth." },
  { term: "LLH", name: "Latitude, longitude, height", text: "Geodetic coordinates, height above the ellipsoid." },
  { term: "ENU", name: "East, north, up", text: "Local coordinates around a point." },
  { term: "AZ / EL", name: "Azimuth and elevation", text: "Where a satellite is in the observer's sky: compass bearing, and angle above the horizon." },
  { term: "UTC", name: "Coordinated Universal Time", text: "Civil time, kept within a second of the Earth's rotation by leap seconds." },
  { term: "TDB", name: "Barycentric Dynamical Time", text: "The time scale of solar system ephemerides." },
  { term: "IERS", name: "International Earth Rotation and Reference Systems Service", text: "Publishes the Earth orientation parameters that relate the terrestrial and celestial frames." },
  { term: "WASM", name: "WebAssembly", text: "The compiled form of the Rust engine that runs every calculation in this tab." },
  { term: "TCA", name: "Time of closest approach", text: "When two satellites pass nearest each other." },
  { term: "IOD", name: "Initial orbit determination", text: "An orbit estimated from a few sightings; the lab uses Gibbs' method on three positions." },
  { term: "Yaw", name: "Yaw, nominal yaw and β", text: "GNSS satellites turn about their Earth-pointing axis (yaw) to keep their solar panels facing the Sun. Nominal yaw is the ideal angle. β is the Sun's elevation above the orbit plane; near β = 0 the ideal turn at orbit noon and midnight is faster than the satellite can turn, and each block's law models those turns and its behaviour in the Earth's shadow." },
  { term: "RMS", name: "Root mean square", text: "The typical size of a set of errors." },
  { term: "SPAN", name: "SPAN truth", text: "The reference trajectory of the phone drive, from a GNSS-inertial system in the same car." },
];

export const PLOTS: readonly PlotEntry[] = [
  { id: "plot-globe", title: "Live globe", text: "Dots are satellites, coloured by constellation, at their positions now. Faint rings are orbits; bright lines are the ground tracks of the satellites above your observer. The amber ring is your observer; the cyan diamond is station ABMF." },
  { id: "plot-skyplot", title: "Skyplot", text: "The sky above your observer: the centre is straight up, the rim is the horizon, north is at the top. Each dot is a satellite at its azimuth and elevation now; its arc is its path over the 45 minutes either side. The dashed amber ring is the elevation mask." },
  { id: "plot-solve", title: "Solve scatter", text: "Where each correction set puts station ABMF, relative to the position in its RINEX header at the centre: east to the right, north up, on a logarithmic scale (rings at 1, 3, 10 and 30 m). Nearer the centre is nearer the header position." },
  { id: "plot-tec", title: "TEC map", text: "Vertical TEC over the globe from the IONEX map, coloured by TECU. With an observer set, the readout gives the slant delay along a satellite's line of sight." },
  { id: "plot-coverage", title: "Coverage map", text: "How many satellites are above the elevation mask from each point on the Earth now. Brighter cells see more." },
  { id: "plot-attitude", title: "GNSS attitude chart", text: "One GPS satellite's day. Top: its yaw (solid) and nominal yaw (dashed). The band below marks the law's mode: nominal, noon or midnight turn, shadow. Bottom: the Sun's elevation β above the orbit plane." },
  { id: "plot-track", title: "Track cleanup plot", text: "A phone's raw GNSS fixes from a drive, the filter's track as the fixes arrive, and the smoothed track after the drive, against the SPAN truth. Fixes with wide covariances get little weight, so spikes cannot pull the track." },
  { id: "plot-rtk", title: "RTK plot", text: "The baseline estimate epoch by epoch: the teal path is the float solution converging on the truth at the centre, and the amber dot is the fixed solution." },
];

// Acronyms given a tooltip where they first appear in the page's static copy.
export const TOOLTIP_TERMS: ReadonlySet<string> = new Set([
  "GNSS", "GPS", "SPP", "RTK", "PPP", "SP3", "RINEX", "RTCM", "NTRIP", "TEC", "IONEX", "SGP4", "TLE",
  "IGS", "ABMF", "ECEF", "LLH", "ENU", "TEME", "GCRS", "ITRS", "DOP", "WASM", "TCA", "IOD", "UTC", "TDB", "IERS",
]);
const TOOLTIP_SCOPES = ".hero-sub, .section-head .dek, .panel-head, .subhead, .stage-top, .rtk-explainer, .track-explainer";

const slug = (term: string) => `term-${term.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

function guideHtml(): string {
  const steps = QUICK_START.map(
    (s) => `<li><a class="guide-step" href="${s.target}"><b>${escapeHtml(s.title)}</b> ${escapeHtml(s.text)}</a></li>`,
  ).join("");
  const terms = GLOSSARY.map(
    (g) => `<dt id="${slug(g.term)}" tabindex="-1">${escapeHtml(g.term)} <span>${escapeHtml(g.name)}</span></dt><dd>${escapeHtml(g.text)}</dd>`,
  ).join("");
  const plots = PLOTS.map(
    (p) => `<dt id="${p.id}" tabindex="-1">${escapeHtml(p.title)}</dt><dd>${escapeHtml(p.text)}</dd>`,
  ).join("");
  return `<section aria-labelledby="guide-start"><h3 id="guide-start">Quick start</h3><ol class="guide-steps">${steps}</ol></section>
    <section aria-labelledby="guide-plots"><h3 id="guide-plots">Plots</h3><dl class="guide-list">${plots}</dl></section>
    <section aria-labelledby="guide-terms"><h3 id="guide-terms">Terms</h3><dl class="guide-list">${terms}</dl></section>`;
}

// Wrap the first use of each tooltip acronym in each scope in an <abbr>.
function addTooltips(root: ParentNode): void {
  const names = new Map(GLOSSARY.map((g) => [g.term, g.name]));
  const source = `\\b(${[...TOOLTIP_TERMS].join("|")})\\b`;
  for (const scope of root.querySelectorAll<HTMLElement>(TOOLTIP_SCOPES)) {
    const done = new Set<string>();
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.parentElement?.closest("abbr, button, a, code, select, option, canvas") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    const nodes: Text[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
    for (let node of nodes) {
      for (;;) {
        const pattern = new RegExp(source, "g");
        let found: RegExpExecArray | null = null;
        for (let m = pattern.exec(node.data); m; m = pattern.exec(node.data)) {
          if (!done.has(m[1])) {
            found = m;
            break;
          }
        }
        if (!found) break;
        const term = found[1];
        done.add(term);
        const word = node.splitText(found.index);
        node = word.splitText(term.length);
        const abbr = document.createElement("abbr");
        abbr.title = names.get(term) ?? term;
        word.replaceWith(abbr);
        abbr.append(word);
      }
    }
  }
}

export function setupGuide(): void {
  const dialog = document.getElementById("guide") as HTMLDialogElement | null;
  const body = document.getElementById("guide-body");
  if (!dialog || !body) return;
  body.innerHTML = guideHtml();
  let opener: HTMLElement | null = null;

  const open = (entryId?: string) => {
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    const entry = entryId ? document.getElementById(entryId) : null;
    if (entry) {
      body.querySelectorAll(".is-current").forEach((el) => el.classList.remove("is-current"));
      entry.classList.add("is-current");
      entry.scrollIntoView({ block: "start" });
      entry.focus();
    } else {
      body.scrollTop = 0;
      document.getElementById("guide-close")?.focus();
    }
  };
  dialog.addEventListener("close", () => {
    opener?.focus();
    opener = null;
  });
  document.getElementById("guide-close")?.addEventListener("click", () => dialog.close());
  // A click on the backdrop (outside the card) closes it.
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close();
  });
  document.querySelectorAll<HTMLElement>("[data-guide-open]").forEach((button) => {
    button.addEventListener("click", () => open());
  });
  document.querySelectorAll<HTMLElement>("[data-guide]").forEach((button) => {
    button.addEventListener("click", () => open(button.dataset.guide));
  });
  // A quick-start step closes the guide and goes to its part of the page.
  body.querySelectorAll<HTMLAnchorElement>(".guide-step").forEach((link) => {
    link.addEventListener("click", (e) => {
      const target = document.querySelector<HTMLElement>(link.getAttribute("href") ?? "");
      if (!target) return;
      e.preventDefault();
      opener = null;
      dialog.close();
      const still = document.body.classList.contains("motion-static");
      target.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
      if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
      target.focus({ preventScroll: true });
    });
  });
  addTooltips(document);
}
