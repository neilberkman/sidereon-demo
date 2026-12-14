// Comparison of solves of one recorded epoch: RAW (no atmosphere model) beside
// the selected correction set, both at the same elevation mask. All four
// configurations are solved together once per mask and cached, so selecting a
// correction set shows a stored result instead of solving again.

export type CorrKey = "none" | "iono" | "tropo" | "both";
export const CORR_KEYS: readonly CorrKey[] = ["none", "iono", "tropo", "both"];

export interface Corrections {
  ionosphere: boolean;
  troposphere: boolean;
}

export function corrFor(k: CorrKey): Corrections {
  return {
    ionosphere: k === "iono" || k === "both",
    troposphere: k === "tropo" || k === "both",
  };
}

// Label derived from the correction set present in a result, never from the
// live control, so a result cannot be shown under another configuration's name.
export function corrLabelFor(c: Corrections): string {
  if (c.ionosphere && c.troposphere) return "+IONO+TROPO";
  if (c.ionosphere) return "+IONO";
  if (c.troposphere) return "+TROPO";
  return "RAW";
}

export interface SolveSummary {
  positionM: ArrayLike<number>;
  geodetic: { heightM: number };
  usedSats: string[];
  distanceFromHeaderM: number;
  corrections: Corrections;
  elevationMaskDeg: number;
}

export interface SolveComparison<T extends SolveSummary> {
  raw: T;
  corrected: T;
  deltaM: number; // 3D position change RAW -> corrected
  deltaHeightM: number; // change in ellipsoidal height
  satellitesAdded: string[]; // used by the corrected solve only
  satellitesDropped: string[]; // used by RAW only
}

export function compareSolves<T extends SolveSummary>(raw: T, corrected: T): SolveComparison<T> {
  if (raw.elevationMaskDeg !== corrected.elevationMaskDeg) {
    throw new Error(
      `RAW at ${raw.elevationMaskDeg}° and corrected at ${corrected.elevationMaskDeg}° are not comparable`,
    );
  }
  const rawSet = new Set(raw.usedSats);
  const corrSet = new Set(corrected.usedSats);
  return {
    raw,
    corrected,
    deltaM: Math.hypot(
      corrected.positionM[0] - raw.positionM[0],
      corrected.positionM[1] - raw.positionM[1],
      corrected.positionM[2] - raw.positionM[2],
    ),
    deltaHeightM: corrected.geodetic.heightM - raw.geodetic.heightM,
    satellitesAdded: corrected.usedSats.filter((s) => !rawSet.has(s)).sort(),
    satellitesDropped: raw.usedSats.filter((s) => !corrSet.has(s)).sort(),
  };
}

// Results for one input, keyed by elevation mask. A different input object
// starts an empty cache; the old one is released with it.
export class SolveCache<I extends object, R> {
  private byInput = new WeakMap<I, Map<number, R>>();

  get(input: I, maskDeg: number, compute: () => R): R {
    let byMask = this.byInput.get(input);
    if (!byMask) {
      byMask = new Map();
      this.byInput.set(input, byMask);
    }
    let result = byMask.get(maskDeg);
    if (result === undefined) {
      result = compute();
      byMask.set(maskDeg, result);
    }
    return result;
  }
}

export function fmtLen(m: number): string {
  const a = Math.abs(m);
  if (a < 1e-6) return `${(m * 1e9).toFixed(2)} nm`;
  if (a < 1e-3) return `${(m * 1e6).toFixed(2)} µm`;
  if (a < 1) return `${(m * 1e3).toFixed(3)} mm`;
  return `${m.toFixed(3)} m`;
}

// The timing a result carries: the coarse no-atmosphere fix, then, for a
// corrected configuration only, the corrected re-solve seeded by it.
export interface SolveTimes {
  computeMs: number;
  coarseMs: number;
  correctedMs: number;
  corrections: Corrections;
}

// Whether a result's compute time includes the corrected stage. Decided by the
// correction set, not by the measured time, which can read 0 on a coarse clock.
export function hasCorrectedStage(r: SolveTimes): boolean {
  return r.corrections.ionosphere || r.corrections.troposphere;
}

// A result's compute time, as measured when it was solved, named by the stages
// it covers. RAW is the coarse stage alone.
export function computeCell(r: SolveTimes, digits: number): string {
  return `${r.computeMs.toFixed(digits)} ms · ${hasCorrectedStage(r) ? "coarse + corrected" : "coarse only"}`;
}

// The same with the time of each stage.
export function computeLabel(r: SolveTimes, digits = 1): string {
  return hasCorrectedStage(r)
    ? `${r.computeMs.toFixed(digits)} ms (coarse ${r.coarseMs.toFixed(digits)} + corrected ${r.correctedMs.toFixed(digits)})`
    : `${r.computeMs.toFixed(digits)} ms (coarse only)`;
}

function modelNames(c: Corrections): string {
  const names: string[] = [];
  if (c.ionosphere) names.push("Klobuchar ionosphere");
  if (c.troposphere) names.push("Saastamoinen troposphere");
  return names.join(" and ");
}

// What the selected configuration measurably does relative to RAW at the same
// mask: the position change, the change in distance from the header position
// and any change in the satellites used. It reports, and does not attribute the
// change to one cause.
export function shiftNote<T extends SolveSummary>(cmp: SolveComparison<T>): string {
  const { raw, corrected } = cmp;
  const mask = `mask ${raw.elevationMaskDeg}°`;
  if (!corrected.corrections.ionosphere && !corrected.corrections.troposphere) {
    return (
      `RAW at ${mask} uses broadcast orbits and clocks with no atmosphere model; the fix lies ` +
      `<b>${fmtLen(raw.distanceFromHeaderM)}</b> (3D) from the RINEX header position. Select IONO, TROPO ` +
      `or BOTH to compare a corrected solve of the same epoch at the same mask.`
    );
  }
  const vert = cmp.deltaHeightM;
  const moved =
    `At ${mask}, adding the ${modelNames(corrected.corrections)} moves the fix ` +
    `<b>${cmp.deltaM.toFixed(2)} m</b> from RAW (height ${vert >= 0 ? "+" : "−"}${Math.abs(vert).toFixed(2)} m); ` +
    `its 3D distance from the RINEX header position goes from <b>${fmtLen(raw.distanceFromHeaderM)}</b> ` +
    `to <b>${fmtLen(corrected.distanceFromHeaderM)}</b>. `;
  if (!cmp.satellitesAdded.length && !cmp.satellitesDropped.length) {
    return `${moved}Both solves use the same ${raw.usedSats.length} satellites.`;
  }
  const parts: string[] = [];
  if (cmp.satellitesDropped.length) parts.push(`without ${cmp.satellitesDropped.join(", ")}`);
  if (cmp.satellitesAdded.length) parts.push(`with ${cmp.satellitesAdded.join(", ")}`);
  return (
    `${moved}Satellites used change from ${raw.usedSats.length} to ${corrected.usedSats.length} ` +
    `(${parts.join("; ")}), so the shift includes that change in geometry.`
  );
}
