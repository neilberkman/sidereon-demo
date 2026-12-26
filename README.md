# sidereon · marketing site

The landing site for **sidereon**, a GNSS and astrodynamics engine with
interfaces in Rust, Python, C, Go, Elixir, and JavaScript.

## Install

| Language | Install | Registry |
| --- | --- | --- |
| Rust | `cargo add sidereon` | crates.io/crates/sidereon |
| Python | `pip install sidereon` | pypi.org/project/sidereon |
| Elixir | `{:sidereon, "~> 4.12"}` in `mix.exs` | hex.pm/packages/sidereon |
| JavaScript / WASM | `npm i @neilberkman/sidereon` | npmjs.com/package/@neilberkman/sidereon |
| Go | `go get sidereon.dev/go/v4` | pkg.go.dev/sidereon.dev/go/v4 |
| C | link `libsidereon` + the cbindgen header | github.com/neilberkman/sidereon-c |

Primary repo: https://github.com/neilberkman/sidereon

## Page structure

1. **Hero** — the live constellation globe, install switcher, and GitHub link.
2. **Live** — a constellation globe, SPP and RTK positioning, an observer
   skyplot, an IONEX TEC map, GNSS attitude, and track cleanup. Expand the attitude
   panel to inspect individual yaw samples.
3. **Astrodynamics lab** — visibility coverage, conjunction screening, and
   orbit recovery from three positions.
4. **Language interfaces** — TLE propagation, SP3 positioning, and broadcast
   GNSS attitude examples in all six languages.
5. **Capabilities** — positioning, navigation formats, time and frames, force
   models, orbit propagation and fitting, and event prediction.
6. **Validation** — comparisons with published references, including Orekit
   astrodynamics models, IGS orbit products, and Vallado SGP4 vectors.
7. **Footer** — GitHub, registry links, MIT license, and data attribution.

## The live section

Each exhibit fetches its data files once, some when its panel first comes into
view; every solve and re-solve after that runs in the tab, and any other request
is flagged on the panels' pills. The SPP panel solves from ABMF pseudoranges and
broadcast navigation records.
The correction selector enables broadcast Klobuchar ionosphere and Saastamoinen
troposphere corrections. The constellation uses CelesTrak element sets, and its
ground tracks follow the TEME → GCRS → ITRS frame pipeline. The IONEX panel shows
vertical TEC and a representative slant delay.

The globe's controls sit in the corner of the stage it is docked in: zoom,
reset, and a static mode that stops the rotation and the other continuous
motion. Static mode is on by default for visitors who prefer reduced motion.
While zoomed in, the globe is clipped to its stage. The expanded globe view
shows the globe alone across the window, unclipped, with the controls in the
bottom-right corner. The hero marks your observer
(amber ring) apart from ABMF, the station its solve uses (cyan diamond). The
GUIDE button in the bar opens a quick start, an explanation of each plot (also
reached from the plot's "?"), and a glossary of the terms the page uses.

The GNSS attitude panel shows yaw, nominal yaw, and Sun elevation for one GPS
satellite on 2026-06-24 UTC, with the active yaw mode marked along the time axis.
The ABMF navigation file covers part of the day. The panel extrapolates one
broadcast fit per satellite across the day and uses the default TDB Earth
orientation for the trajectory. The expanded view lists UTC and TDB epochs,
yaw, nominal yaw, Sun elevation, and mode. Since 4.5.0, `GnssAttitudeProvider`
reuses solved geometric turn windows across the 145 epochs with bit-identical
yaw. With 4.7.0 in Node.js on an Apple M1 Max, a day takes about 0.9 s for G09,
1.4 s for G15, 0.15 s for the other Block IIR and IIF satellites, and 0.05 s for
Block IIIA. While it computes, the panel counts the epochs done and draws them;
a failure offers a retry.

## Bundled real data

The panels use data bundled with the site.
The scheduled `refresh-tle` workflow (twice daily) is the only thing that talks
to the providers: CelesTrak group files, with a per-group Space-Track (18 SDS)
fallback that keeps the CelesTrak name lines, a 2-hour guard so no group is
fetched more often than CelesTrak updates it, and a stop on 403/404. Builds and
visitors never fetch; they use the committed files and `tle-refresh.json`
(refresh time and source per group). `npm run fetch-data` is a manual local
refresh under the same 2-hour guard.

| File | What it is |
| --- | --- |
| `abmf_obs.rnx` | IGS ABMF RINEX observations for the SPP exhibit. |
| `abmf_nav.rnx` | IGS ABMF RINEX navigation records from 2026-06-24 for SPP and GNSS attitude. |
| `global.ionex` | A global IONEX vertical-TEC map (AIUB/CODE). |
| `gps-ops.tle`, `galileo.tle`, `glo-ops.tle`, `beidou.tle` | Real CelesTrak element sets. |
| `land110.json` | Natural Earth land polygons for coastlines. |

## Build and run

Requires Node `^20.19.0 || >=22.12.0` and the published
`@neilberkman/sidereon` WASM package.

```
npm install
npm run dev
npm run build
npm run preview
```

`scripts/shoot.mjs` drives Playwright to capture the section screenshots under
`screenshots/` and to assert zero console errors. `scripts/verify-solve.mjs`
loads every exhibit, takes the page offline and re-solves, and requires the
pill to read "COMPUTED IN THIS TAB" with no unexpected request.
`scripts/verify-unavailable.mjs` answers the track and RTK files, then the
engine binary, with 404 and requires both panels to keep stating the failure
through a resize, a scroll away and back, and the speed slider.
`scripts/verify-attitude-inputs.mjs` answers the element sets with 404, holds
them until the attitude panel has drawn, and answers the ABMF observation file
with 404; each time the attitude panel must draw G09 from one request for the
navigation file, with no uncaught page error. The first two cases also switch
the sub-solar toggle on and off before the globe exists.
`scripts/verify-attitude.mjs` also checks the attitude progress, that the mode
band of a day still computing stops at its last computed epoch, the stop when
another satellite is picked, and a retry after the navigation file fails.
`scripts/verify-readability.mjs` checks every text run and canvas label at
800 px and 1440 px for an 11 px floor (12 px for the nav and controls) and WCAG
AA contrast. `scripts/verify-globe.mjs` checks the clip of the zoomed globe
while the page scrolls, the controls' placement, the cursor states, the static
mode, the expanded globe view and the hero's observer line.
`scripts/verify-guide.mjs` checks the guide.

Data attribution: CelesTrak, IGS / CODE, AIUB, IERS, Natural Earth.
MIT licensed.
