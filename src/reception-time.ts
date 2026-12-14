// One reception instant for a RINEX observation epoch. The epoch fields are read
// in the file's own time system; the solver works in GPS time; UTC exists only
// for display. Fractional seconds are kept throughout.

export interface CivilTime {
  year: number;
  month: number; // 1..12
  day: number;
  hour: number;
  minute: number;
  second: number; // fractional seconds of minute
}

export interface ReceptionInstant {
  scale: string; // the file's time system, e.g. "GPST"
  file: CivilTime; // epoch fields as written, in `scale`
  gpsJ2000S: number; // GPS seconds since 2000-01-01T12:00:00 GPST
  gpsWeek: number;
  gpsSecondOfWeekS: number;
  gpsSecondOfDayS: number;
  gpsDayOfYear: number; // 1-based, fractional: 175.5 is noon GPST on day 175
  gpsMinusUtcS: number | null; // leap-second count, null when no header states it
  utc: CivilTime | null; // display only; null when the leap-second count is unknown
}

// 2000-01-01T12:00:00 and 1980-01-06T00:00:00 as plain calendar seconds. GPS
// time has no leap seconds, so calendar arithmetic on GPS fields is exact.
const J2000_CALENDAR_S = 946728000;
const GPS_EPOCH_CALENDAR_S = 315964800;
const SECONDS_PER_DAY = 86400;
const SECONDS_PER_WEEK = 604800;

// Seconds to add to a reading in `scale` to obtain GPS time. Scales that carry
// leap seconds (UTC, GLONASS time) need the GPS-UTC count; without it the
// conversion is undefined and this throws rather than guessing.
export function offsetToGpsS(scale: string, gpsMinusUtcS: number | null): number {
  switch (scale) {
    case "GPST":
    case "GST":
    case "QZSST":
      return 0;
    case "BDT":
      return 14;
    case "TAI":
      return -19;
    case "UTC":
    case "GLONASST":
      if (gpsMinusUtcS === null) {
        throw new Error(`${scale} epoch needs the GPS-UTC leap-second count, which no header states`);
      }
      return (scale === "GLONASST" ? -10800 : 0) + gpsMinusUtcS;
    default:
      throw new Error(`unsupported observation time system ${scale}`);
  }
}

function calendarSeconds(t: CivilTime): number {
  return Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, 0) / 1000 + t.second;
}

// Calendar fields for seconds since 2000-01-01T12:00:00 of the same scale, with
// the fractional second kept on `second`.
export function civilFromJ2000S(j2000S: number): CivilTime {
  const whole = Math.floor(j2000S);
  const d = new Date((whole + J2000_CALENDAR_S) * 1000);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds() + (j2000S - whole),
  };
}

export function receptionInstant(
  file: CivilTime,
  scale: string,
  gpsMinusUtcS: number | null,
): ReceptionInstant {
  const gpsJ2000S = calendarSeconds(file) - J2000_CALENDAR_S + offsetToGpsS(scale, gpsMinusUtcS);
  const gpsSinceEpochS = gpsJ2000S + J2000_CALENDAR_S - GPS_EPOCH_CALENDAR_S;
  const gpsWeek = Math.floor(gpsSinceEpochS / SECONDS_PER_WEEK);
  const gpsSecondOfWeekS = gpsSinceEpochS - gpsWeek * SECONDS_PER_WEEK;
  const gpsSecondOfDayS = gpsSecondOfWeekS % SECONDS_PER_DAY;
  const gps = civilFromJ2000S(gpsJ2000S);
  // Both instants are UTC-calendar midnights, so the quotient is an exact integer.
  const dayIndex = (Date.UTC(gps.year, gps.month - 1, gps.day) - Date.UTC(gps.year, 0, 1)) / 86400000;
  return {
    scale,
    file,
    gpsJ2000S,
    gpsWeek,
    gpsSecondOfWeekS,
    gpsSecondOfDayS,
    gpsDayOfYear: 1 + dayIndex + gpsSecondOfDayS / SECONDS_PER_DAY,
    gpsMinusUtcS,
    utc: gpsMinusUtcS === null ? null : civilFromJ2000S(gpsJ2000S - gpsMinusUtcS),
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

// "2026-06-24 15:32:00" or, with a fraction, "2026-06-24 15:32:00.5".
export function formatCivil(t: CivilTime): string {
  const whole = Math.floor(t.second);
  const frac = (t.second - whole).toFixed(7).replace(/0+$/, "").replace(/\.$/, "").slice(1);
  return `${t.year}-${pad2(t.month)}-${pad2(t.day)} ${pad2(t.hour)}:${pad2(t.minute)}:${pad2(whole)}${frac}`;
}
