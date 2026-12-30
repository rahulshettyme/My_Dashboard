# Health Module Standard Operating Procedure (SOP) & Calculations Specification

This document serves as the single source of truth for the features, calculations, and logic rules implemented in the Health (Satellite Data Analysis) Module of the Cropin Dashboard.

---

## 1. Feature Overview & Domain Definitions
The Health Module aggregates satellite indices (primarily from Planet and Sentinel-2 providers) for agricultural plots to determine crop health anomalies. It operates in **three** display modes, selected by the `Mode` dropdown in the Health header (`health-display-mode`):
1. **Legacy Mode (`legacy`)**: Computes deviations from historical normal categories (Greenness, Nutrient Uptake, Water Stress) via `plotDeviationNDVI` / `plotDeviationNDRE` / `plotDeviationLSWI`.
2. **Raw Index Mode (`rawIndex`, i.e. `HEALTH_INDICATORS_DISABLED` = true)**: Switches calculations to direct fractional index mean values (NDVI, NDRE, LSWI) and maps them to fixed mathematical ranges.
3. **Crop Health V2 Mode (`cropMetricsV2`)**: Consumes the revamped `cropMetrics` block (Crop Vigor, Crop Nutrition, Crop Water Status) and adds the Overall Crop Health roll-up. See Section 6.
3. **Plot Risk (PR) Filtered API Execution**: Health data processing and all associated API requests (Sustainability, Satellite, and Germination) are dispatched exclusively for Plot Risk-enabled plots (`window.verifiedHealthPlots`). Plots without PR capability in the project are bypassed to eliminate unnecessary API requests and maintain strict consistency with PR verification.
4. **Script Execution Order (Important for Runtime Behavior)**: `aggregate_dashboard_backup.html` loads scripts as `api.js` (module) → `components/export_manager.js` (defer) → `aggregate_script_backup.js` (defer) → `Aggregate-Data-Testing/health_script.js` (classic script, **no `defer`**). Per HTML parsing rules, the non-deferred `health_script.js` actually executes **first**, synchronously mid-parse, before the deferred scripts run after the document finishes parsing. All Health-module functions (`formatHealthStatus`, `getHealthStatusColor`, `classifyValueToStatus`, `formatGerminationStatus`, `getGerminationColor`, `isWithinAnalysisWindow`, `getPrEnabledPlots`, `handleLoadHealthData`) exist only in `health_script.js` and are unconditionally authoritative — there is no naming collision with `aggregate_script_backup.js` for Health logic. (Note: 15 Yield-prediction helper functions *are* duplicated between the two files; see `YIELD_MODULE_SOP.md` for that collision's runtime implications — it does not affect the Health module.)

---

## 2. Mathematical Calculations & Classification Mappings

### A. Range Classifications (Raw Index Mode)
When `HEALTH_INDICATORS_DISABLED` is `true`, fractional values for NDVI, NDRE, and LSWI are mapped by `classifyValueToStatus(val)` / `getHealthStatusColor(status)` (`Aggregate-Data-Testing/health_script.js`) as follows:
| Value Range (Actual, Open-Ended) | Internal Category | UI Label Mapping | Hex Color |
| :--- | :--- | :--- | :--- |
| `>= 0.66` (no upper cap) | `Normal` | `0.66 - 1` | `#10b981` (Green) |
| `>= 0.33 and < 0.66` | `Early Symptoms Noted` | `0.33 - 0.66` | `#f59e0b` (Yellow) |
| `< 0.33` (no lower floor) | `Plots Need Attention` | `-1 - 0.33` | `#ef4444` (Red) |

**Note (corrected 2026-09-22)**: The code does not clamp values to `[0.66, 1.00]` or `[-1.00, 0.33)` as closed intervals — any value `>= 0.66` (even `> 1`) is classified `Normal`, and any value `< 0.33` (even `< -1`) is classified `Plots Need Attention`. The `1.00` and `-1.00` bounds shown in the UI Label Mapping are fixed display strings only, not enforced numeric caps.

*Internal Status Consistency*: The UI components (charts, legends, filters) store values using internal status keys (`'Normal'`, `'Early Symptoms Noted'`, `'Plots Need Attention'`) and translate them dynamically to ranges using `formatHealthStatus(status)` at render time.

*Untracked "No Data" Bucket (missing from prior SOP)*: Plots whose status resolves to `"-"`/`"No Data"` are counted internally in a `counts['No Data']` bucket but are excluded from the `categories` array used by both the KPI pie chart and legend table, so they never appear as a rendered slice/row and are excluded from "Plots Analyzed (Covered)" totals — although they remain reachable via the base table's category filter code path.

### B. Provider Priorities & Ties
* **Three independent UI toggles govern provider selection** (`getTargetProviderData()` in `health_script.js`):
  1. `health-sentinel-only-toggle` ("Use Sentinel Data Only (Bypass Planet)") — when checked, always returns the Sentinel value regardless of dates.
  2. `health-provider-preference-toggle` ("Show Provider Preference") — when checked (and Sentinel-only is not), always prefers Planet if present, falling back to Sentinel only when Planet is empty (`'-'`). *(Previously undocumented.)*
  3. **Default (neither toggle checked)**: Both providers are compared. If Planet's and Sentinel's capture dates fall on the **same calendar day** (Y/M/D match, not exact timestamp), **Planet is chosen**. If they fall on different calendar days, whichever provider's capture date is genuinely later (by day) is chosen as latest — **Sentinel wins if its capture day is later than Planet's**, contrary to a blanket "Planet is always prioritized."
* **Tie-break in the initial DESC sort of satellite records** (a separate code path from the toggle logic above, used before per-provider extraction) breaks ties only on **exact millisecond timestamp equality**, not same-calendar-day — in practice this rarely fires with real capture timestamps. The `L` (Latest) badge shown in the base details table (Section 3) uses a third, independent rule: a strict `sentinelDate > planetDate` timestamp comparison with no day-grouping or Planet preference. These three "who's latest" rules can disagree on the same row; none is used interchangeably with another.
* **Sentinel-only LSWI**: LSWI (Water Stress) is exclusively supported by Sentinel-2. Planet has no LSWI data.

### C. Analysis Window Logic
* **Window Duration**: Configured via **four independent** UI input fields — one per KPI category (`health-greenness-window`, `health-nitrogen-window`, `health-water-window`, `health-germination-window`). There is no single global window.
* **Window Defaults (tenant-configurable)**: On login, `fetchHealthAggregationConfig()` (`aggregate_script_backup.js`) calls tenant-config `name=Health-Aggregation` (`/services/farm/api/tenant-config?name=Health-Aggregation`) and `resolveHealthWindowDefaults()` / `applyHealthWindowDefaults()` (`health_script.js`) set the inputs:
  * Greenness ← `data.ndvi`, Nutrient Uptake ← `data.ndre`, Water Stress ← `data.lswi`.
  * Germination is **not configurable** and always defaults to **30 days**.
  * If the tenant has no config (204 / error / no `data`) or a value is null, missing, non-numeric or ≤ 0, that KPI falls back to **15 days**.
  * Users can still override any window manually and click **Apply Filter**; only the initial default changes.
* **Date Range Bounds**: Started from today (inclusive) going back $N$ days.
  * Range: `[today - windowDays + 1, today]` (`isWithinAnalysisWindow()`).
  * Today's capture records are fully included.
* **Exclusion Classification**: Plots that are not harvested but fall outside the active analysis window date range are classified as `Excluded (<Status>)` and omitted from the active KPI aggregates (although they remain visible in the base details table).

### D. Harvest Filtering
Two **independent** checkboxes control harvested-plot visibility (not a single unified mechanism):
* **`health-include-harvested`** ("KPI" checkbox): Drives KPI/pie-chart aggregation counts. It only affects the **base details table** while a KPI category drill-down filter is currently active (`activeHealthFilter` set) — in that state, unchecking it filters harvested plots (`isHarvested === 'Yes'`) out of the table to align row counts with the KPI card counts.
* **`health-hide-harvested-base-table`** ("base table" checkbox): Independently filters the base details table directly **at all times**, regardless of whether a KPI drilldown is active — `displayResults = hideHarvested ? filteredResults.filter(r => r.isHarvested !== 'Yes') : filteredResults`.
* With no KPI drilldown active, base-table harvested-plot visibility is governed **solely** by `health-hide-harvested-base-table`, independent of the KPI checkbox's state.

### D2. Pre-Germination Exclusion
* **Source**: the satellite API record's top-level `isPreGermination` key.
* **Latest record only**: after invalid/post-harvest records are filtered out and the rest sorted DESC, only the latest record (`validRecords[0]`) is checked, via `getLatestPreGerminationStatus()` (`health_script.js`). If the latest capture is pre-germination, all older captures are too, so no other record is checked. `true` or `'true'` gives `'Yes'`; a missing or false key gives `'No'`; no valid records gives `'-'`. The result is stored as `res.isPreGermination`.
* **Aggregation**: `getHealthKpiResults(results, includeHarvested)` builds the KPI input for **all** KPI cards (Greenness/NDVI, Nutrient/NDRE, Water Stress/LSWI, and Germination). It applies the `health-include-harvested` rule and **always** drops plots where `isPreGermination === 'Yes'`. It is used by `renderHealthKPIDashboard`, `handleHealthApplyFilter`, and the base table's KPI drill-down filter, so drill-down rows match the KPI counts. Summary cards (Total / Covered / Harvested) are not affected.
* **Base table**: a `Pre-Germination` column (after Harvested Date) shows `Yes` (amber) / `No` / `-`. With no drill-down active, pre-germination plots are still listed.

### E. Germination KPI Mappings (Indicators Enabled Only)
* **Availability**: Germination is available **only when health indicators are present/enabled** (`HEALTH_INDICATORS_DISABLED` = false). It is completely hidden when they are disabled.
* **Loading Mechanism**: A checkbox wrapper (`id="health-load-germination-wrapper"`) is presented next to the Load Health Data button in the enabled mode. Hitting `/services/farm/api/plot-risk/germination` happens only if checked.
* **Consider only Planet Filtering**: A checkbox (`id="health-germination-only-planet"`) allows filtering the Germination Pie Chart and KPI summaries to only use Planet data, ignoring Sentinel entries. The base detail table drilldown row filtering respects this checked state to align table rows with chart categories, while the cell contents continue to present both providers for comparison.
* **Status & Color Mapping** (`formatGerminationStatus()`; value is lowercased and trimmed before comparison, so matching is case-insensitive, not a literal camelCase compare):
  * `'good'` / `'normal'` $\to$ `'Good'` (Green, `#10b981`)
  * `'moderate'` $\to$ `'Moderate'` (Yellow, `#f59e0b`)
  * `'needsattention'` (exact) or any value containing the substring `'attention'` $\to$ `'Need Attention'` (Red, `#ef4444`)

---

## 6. Crop Health V2 (`cropMetricsV2` Mode)

### A0. Crop Health V2 Uses a DIFFERENT Satellite Endpoint
This is the single most important fact about V2 and the cause of an "everything shows `-`" dashboard:
| Mode | Endpoint | `cropMetrics` shape |
| :--- | :--- | :--- |
| `legacy`, `rawIndex` | `/services/farm/api/plot-risk/satellite` (v1) | OLD (`plotDeviationNDVI/NDRE/LSWI`) |
| `cropMetricsV2` | `/services/farm/api/plot-risk/**v2**/satellite` | NEW (`overallCropVigor` / `overallCropNutrition` / `overallCropWaterStatus` + percentage splits) |

* **Proxy**: `GET /api/user-aggregate/satellite-v2` (`server.js`), params `caIds`, `sortBy=capturedDateTime`, `orderBy=ASC`, `size=1000`.
* **Opt-in**: the `Load V2 Satellite Data` checkbox (`health-load-v2-satellite-checkbox`) next to the Load button. Selecting `Crop Health V2` in the Mode dropdown ticks it automatically; it is fetched **in parallel with** v1, so once loaded, switching display mode remains a pure re-render.
* **Both feeds are kept**: `extractSatelliteResult(records, harvestDateObj, caIdForLog, v2Records)` reads legacy/raw values from the v1 records and V2 verdicts from `v2Records` (via `extractV2Selections`). When `v2Records` is omitted it falls back to the v1 set — which is how an un-migrated tenant produces `metricsShape: 'legacy'` and blank V2 columns.
* If v1 fails but v2 returns, the V2 columns still render from the v2 feed.
* **Pre-germination follows the feed**: `getPreGerminationForMode(res, mode)` returns the v2 feed's flag in V2 mode (`isPreGerminationV2`) and the v1 flag otherwise, falling back to v1 when v2 was not loaded. `getHealthKpiResults(results, includeHarvested, mode)` takes the mode for this reason.

### A. Display Mode Selection & Single-Pass Extraction
* **Mode resolution**: `resolveHealthDisplayMode(v2Config, indicatorsDisabled)` (`health_script.js`) — an explicit V2 config (`data.enabled === true`) wins; otherwise `rawIndex` when `HEALTH_INDICATORS_DISABLED` is true, else `legacy`. **No tenant-config key exists for V2 yet**: `fetchHealthIndicatorsConfig()` (`aggregate_script_backup.js`) currently passes `null` as `v2Config`, so the mode seeds to legacy/rawIndex and the header dropdown is the only way to reach V2. Pass the real payload there once backend names a key.
* **`applyHealthDisplayMode(mode)`** stores `window.healthDisplayMode` and keeps the legacy alias `window.healthIndicatorsDisabled` in sync (true only for `rawIndex`), so untouched call sites (e.g. `formatHealthStatus`) keep behaving as before. `getHealthDisplayMode()` treats the dropdown as authoritative when present.
* **Single-pass extraction**: `extractRecordValues()` inside `handleLoadHealthData` pulls **all three modes' fields** from every selected record in one pass (raw means, legacy deviations, V2 verdicts + percentage splits). Switching modes is therefore a pure re-render with **no second API call**.
* **Record eligibility**: a Planet/Sentinel record is selected as "latest" for legacy/rawIndex when it has **either** `statistics.ndvi` **or** `cropMetrics[0]`.
* **V2 has its own record selection (`metricRecords`)**: the newest capture can carry `statistics` but an **empty `cropMetrics`**, which would make every V2 verdict `-`. V2 therefore selects the latest record that actually **carries a verdict** (`hasV2Verdicts` — at least one non-null `overallCropVigor` / `overallCropNutrition` / `overallCropWaterStatus`), falling back past captures that do not — independently for the latest Planet record, the latest Sentinel record, the PL record, and the Sentinel-only PL Crop Water Status record. Legacy/rawIndex selection is untouched.
* **Consequence — V2 dates differ**: because of the above, the date shown for a V2 indicator can be *older* than the latest capture shown in legacy/rawIndex. V2 therefore stores its own date fields (`planetV2Date`, `sentinelV2Date`, `plV2Date`, `plWaterStatusDate`), routed through `getHealthValueField(type, mode)`, and the base table's `L` (Latest) badge compares the two dates actually rendered in that cell rather than a single global pair.
* **`cropMetrics: [{}]` is NOT an observation (critical)**: the API very commonly returns an **empty object** in `cropMetrics[0]` for captures that have not been scored yet. `{}` is truthy, so a bare `cropMetrics[0]` existence check wrongly admits those captures — they then roll up to `-` and both the selection and the observation history fill with blanks. Every V2 read therefore goes through `hasV2Verdicts(record)`, never a truthiness check. Live example: caId 5993051 (qazone2) returns 24 records — 9 CMK, **14 with `cropMetrics: [{}]`**, and exactly **1 scored** (2026-12-01).
* **`metricsShape` diagnostic (per plot)**: `extractSatelliteResult` classifies the plot's valid records as:
  * `v2` — at least one capture carries an `overallCrop*` verdict.
  * `legacy` — only the **old** shape (`plotDeviation*`) is present. There is no V2 observation at all, so `planetV2` / `sentinelV2` are `null` and V2 columns show `-`; legacy mode reads the same plot fine.
  * `empty` — `cropMetrics` is present but an empty object on every capture: the plot exists and has imagery, but **nothing has been scored yet**.
  * `none` — no `cropMetrics[0]` on any valid record.
  `scoredObservations` carries the count of verdict-bearing captures. Counts of `legacy`, `empty` and `none` plots are appended to the Health status line after a V2-mode load, so an all-`-` dashboard explains itself without opening DevTools. **A mixed tenant is expected mid-migration**: some plots return the new shape while others still return the old one.
* **Testability**: the whole satellite extraction (filter → sort → latest Planet/Sentinel → PL → V2 selection → pre-germination → `metricsShape`) lives in the exported pure function `extractSatelliteResult(records, harvestDateObj, caIdForLog)`, regression-tested against a real QA2 payload fixture at `Aggregate-Data-Testing/fixtures/satellite_6008401.json`.

### B. Status Mapping
`formatCropMetricStatus(val)` maps `overallCropVigor` / `overallCropNutrition` / `overallCropWaterStatus` **verbatim** (case- and separator-insensitive):
| API value | Display status | Hex Color |
| :--- | :--- | :--- |
| `optimal` | `Optimal` | `#10b981` (Green) |
| `subOptimal` | `Sub-Optimal` | `#f59e0b` (Yellow) |
| `critical` | `Critical` | `#ef4444` (Red) |
| anything else / missing | `-` (No Data) | — |

**The percentage splits are never used to derive the verdict.** Observed counter-example: a Sentinel capture with `moderateVigor: 33.9` is `optimal` while a Planet capture with `moderateVigor: 35.18` is `subOptimal` — thresholds differ by provider/backend. `cropVigor` / `cropNutrition` / `cropWaterStatus` percentages are carried only as a base-table cell tooltip (`formatMetricPctTooltip`).

**Crop Water Status remains Sentinel-only** in V2, exactly as LSWI was: Planet `cropMetrics` entries carry no `cropWaterStatus`. `getHealthValueField(type, mode)` returns `p: null` for `water` in every mode.

### C. Overall Crop Health Roll-Up
* **Categories**: `Normal` / `Moderate Stress` / `High Stress`, rendered by a dedicated full-width card (`health-overall-card`) above the KPI grid, with its own analysis-window input (`health-overall-window`, default 15) and the same pie + legend + drill-down behaviour as the other cards. Shown in V2 mode only.
* **Precedence** (`getOverallHealthStatus(statuses)`): any `Critical` → `High Stress`; else any `Sub-Optimal` → `Moderate Stress`; else `Normal`. Contributors that resolve to `-` are **ignored**, not treated as stress; if no contributor is usable the result is `-`.
* **It is never a simultaneous 4-way combination.** The crop's phase decides which inputs are read. `resolveOverallHealthForPlot(res, mode, germinationLoaded)` applies these four rules **in order** — the first match wins:

  | # | Phase | Inputs considered | `overallSource` | In KPI aggregation? |
  |---|---|---|---|---|
  | 1 | **Pre-germination** (`getPreGerminationForMode` = `Yes`) | **none** → status `-` | `Pre-Germination` | **No** — dropped by `getHealthKpiResults` |
  | 2 | Inside the **germination window** (germination loaded and `inGerminationWindow = 'Yes'`) | **germination only** | `Germination` | Yes |
  | 3 | Past pre-germination, **no germination data** (not loaded, or no window/record for this plot) | the **three indicators** | `Indicators` | Yes |
  | 4 | Past pre-germination, **window closed** (`inGerminationWindow = 'No'`), health data available | the **three indicators** | `Indicators` | Yes |
  | 5 | Window closed, **no health data at all**, germination verdict available | **germination** (carried forward) | `Germination (No Health Data)` | Yes |

  **In one sentence**: once the germination window closes it is always health data *when available*; with none, the plot keeps showing its germination verdict as the latest known state until the next health capture arrives, for as long as that verdict stays inside the germination analysis window.

  * **Germination and health are never combined.** After the window, a poor germination verdict cannot drag down an all-optimal health verdict (Rule 4), and an all-optimal germination verdict cannot rescue a stressed health one. Germination only acts when health data is entirely absent (Rule 5).
  * **"No health data" means all three indicators are `-`.** A partial loss (e.g. Crop Water Status missing) is still health data and stays on Rule 4 — it does **not** trigger the fallback.
  * **Rule 5 needs germination loaded.** Without the germination feed there is nothing to fall back to and the plot is `-`.
* **Analysis windows: Overall has none of its own.**
  * **One window rule, shared by everything that judges an indicator** — `indicatorWithinOwnWindow(res, type, date, windowDaysMap)`. The Overall roll-up, the severity breakdown, the driving indicator, the partial-coverage count and the Affected Indicators column all go through it. **They must agree**: an indicator too old to count towards Overall must not be reported as an affected indicator, or the panel contradicts the verdict it sits beside. Filtering is applied only when a `windowDaysMap` is passed, so the pure functions stay testable; every render path builds one with `buildHealthWindowDaysMap()` and threads it through.
  * **Every contributor is filtered by its OWN configured window** before the roll-up — Crop Vigor by the vigor window, germination by the germination window, and so on. `resolveOverallHealthForPlot(res, mode, germinationLoaded, windowDaysMap)` drops an out-of-date contributor rather than counting it; Overall is then just the aggregate of whatever is still in date. A stale `Critical` therefore cannot drag a plot to High Stress once its own window has passed.
  * **Overall's displayed window is derived: the largest of the three INDICATOR windows** (`getOverallWindowDays` = `max(greenness, nitrogen, water)`). The `health-overall-window` input is read-only and rewritten on every render.
  * **Germination is deliberately NOT part of that maximum.** Germination and health are never combined for a plot, so germination's longer window (e.g. 30 days) says nothing about the health aggregation period and must not stretch the displayed window (confirmed 2026-12-28).
  * **The Overall card therefore applies no window filter of its own** — `isWithinWindow` is forced true for `type === 'overall'`. Each contributor was already filtered by its own window during the roll-up, so anything that survived is in date by definition. This is load-bearing: a Rule 5 germination verdict is legitimately *older* than the indicator window (25 days against 15), and re-checking `overallDate` here would bucket it as `Excluded` and drop a plot that must aggregate.
  * `buildHealthWindowDaysMap()` reads all four inputs once per render; `HEALTH_DEFAULT_WINDOW_DAYS` supplies 15/15/15/30 when an input is missing. **A harvested plot bypasses window filtering entirely**, matching the existing card-level rule.
  * Worked example — vigor/nutrition/water 15 days, germination 30 days. Overall window shows **15**:

  | Plot state | Overall | Source | Aggregated? |
  |---|---|---|---|
  | Pre-germination | `-` | `Pre-Germination` | **No** |
  | In germination window, germ `Need Attention` | `High Stress` | `Germination` | Yes |
  | Outside window, no health, germ at 25 d | `High Stress` | `Germination (No Health Data)` | Yes |
  | Outside window, no health, germ at 40 d | `-` | `Indicators` | Yes (as `No Data`) |
  | Outside window, health present, germ `Need Attention` | from health only | `Indicators` | Yes |
  | Vigor `critical` at 20 d, Nutrition/Water `optimal` at 5 d | `Normal` | `Indicators` | Yes (stale Critical dropped) |

  Worked example — tenant config germination 30 days, indicators 15 days:

  | Plot state | Overall | Source | Window applied |
  |---|---|---|---|
  | Pre-germination | `-` | `Pre-Germination` | n/a (excluded) |
  | Window open, germination Good | `Normal` | `Germination` | 30 d |
  | Window closed, health available | from indicators | `Indicators` | 15 d |
  | Window closed, no health, germination Good | `Normal` | `Germination (No Health Data)` | 30 d |
  | Window closed, no health, no germination | `-` | `Indicators` | 15 d |

  * **Rule 1 must be an explicit gate.** The API can and does score a pre-germination capture, so without the gate the plot renders an indicator-derived verdict it should not have. Pre-germination is checked **before** the window because it is the earlier phase: a plot flagged pre-germination with an open window still resolves to `-`.
  * **Rule 1 also applies to the observation history.** `buildHealthHistory` skips pre-germination captures (boolean `true` or string `'Yes'`), so they cannot enter the Trend.
  * **Rules 2 and 4 are mutually exclusive, not cumulative.** Inside the window, all-optimal indicators can neither rescue nor worsen a poor germination verdict; after the window, a poor germination verdict must not leak into the status.
  * **Rule 2 does not fall back.** In-window with no germination value resolves to `-` (No Data), *not* to the indicators. **This state should never arise**: the window is an attribute *of* a germination record, so it cannot exist without a verdict to judge (confirmed by the data-generation rules, 2026-12-21). The `-` is a defensive floor, and if it ever shows in the UI it is a data-integrity signal worth reporting, not an expected display.
  * **Rule 1 wins over Rule 2 even though the combination should not occur.** A plot flagged pre-germination with an open germination window resolves to `-` / `Pre-Germination` (confirmed 2026-12-21).
  * **Resolved 2026-12-21** (was an open question): a plot past its window with no scored health data **retains its germination verdict** rather than dropping to `-`. See Rule 5.
  * **`-` is never a silent `Normal`.** `getOverallHealthStatus` returns `-` when no contributor is usable, and the KPI cards bucket those plots under `No Data`.
* `decorateOverallHealth(results, mode, germinationLoaded)` stamps `overallHealth` / `overallDate` / `overallSource` onto each result and is called at the top of `renderHealthKPIDashboard`, `renderHealthSatelliteTable` and `handleHealthApplyFilter`, since the roll-up depends on the provider toggles and so must be re-derived at render time.

### D. Germination Window Gating
* **Source**: `analysisWindow.window_start` / `window_end` on the **latest Planet** germination record (`resolveGerminationWindow`) — Planet-only, matching the module's existing germination convention.
* **Resolved from the harvest-filtered record set, not the raw one.** The window is an attribute of a germination record and must never outlive it. Reading it from `gData.records` while the verdict came from `validGermRecords` let a plot harvested *before* its window closed report `inGerminationWindow: 'Yes'` with no verdict, yielding a silent `-`. `germWindow` is therefore computed after the harvest filter, from `validGermRecords`. Sentinel records and Planet records lacking `analysisWindow` are ignored; no Planet record with a window ⇒ no window (`-`).
* **`Consider only Planet` is ON by default** for the Germination card (`health-germination-only-planet`), matching the module's Planet-first germination convention and the source the analysis window is read from.
* **Open/closed** (`isGerminationWindowOpen`): compares **calendar days**, not timestamps — `window_end` arrives as a UTC-midnight stamp but denotes a day, so the end day is read from its **UTC** components and the reference day (default today) from **local** components. The end day is inclusive. `formatUtcDateToDMY()` renders window dates from the same UTC components so the displayed date always matches the date used for gating.
* **Effect**: in V2 mode the Crop Vigor / Crop Nutrition / Crop Water Status cards bucket in-window plots into a dedicated **`Excluded (In Germination Window)`** row (constant `GERM_WINDOW_EXCLUSION`), separate from the existing outside-window `Excluded (<Status>)` rows, and exclude them from those cards' totals. The Germination card and the Overall card still count them.
* Stored per plot as `germWindowStart` / `germWindowEnd` / `inGerminationWindow` (`Yes` / `No` / `-`). Also captured: `cropGerminationPerc` and `das`.

### E0. Phase 2 — Stress Analytics (V2 mode only)
Rendered by `renderHealthStressPanel()` into `health-stress-panel`, beside the Overall donut, mirroring the application's Plot Health Summary.
* **Observation history** (`buildHealthHistory(v2Records, harvestDateObj, limit=6)`): valid V2 records are grouped by capture **day**, newest first, limit 6. Within a day, Crop Vigor / Crop Nutrition prefer **Planet** and Crop Water Status is **Sentinel-only**. A metric missing on a day is **carried forward** from the most recent earlier day that had it — the same idea as the app card's `fallback: true`. Each entry records `status`, per-indicator statuses, `criticalCount` and which metrics were `fallbacks`. Stored per plot as `healthHistory`; surfaced as the Trend column's tooltip.
* **Trend** (`computeHealthTrend`) — per **"Crop health trend logic", Pavan Reddy, 2026-12-29**. It is **not** decided by the rolled-up Overall status. It compares the current capture with the previous one in three stages, each used only when the one before it is inconclusive:

  | # | Test | Result |
  |---|---|---|
  | 0 | No indicator has a reading in **both** captures | `-` (NOT AVAILABLE) |
  | 1 | Critical count change `> 0` / `< 0` | Deteriorating / Improving |
  | 2 | Sub-Optimal count change `> 0` / `< 0` | Deteriorating / Improving |
  | 3 | Mean area-severity change `> +1` / `< −1` (`HEALTH_TREND_TOLERANCE`) | Deteriorating / Improving |
  | 4 | otherwise | Stable |

  * **Area severity** (`computeAreaSeverity`, field map in `AREA_SEVERITY_SPEC`):
    * Vigor = `(lowVigor + 0.5 × moderateVigor) ÷ (low + moderate + normal) × 100`
    * Nutrition = `(severeDeficiency + 0.5 × mildDeficiency) ÷ (severe + mild + sufficient) × 100`
    * Water = `(severeWaterDeficit + 0.5 × mildWaterDeficit) ÷ (severe + mild + sufficient) × 100`
    * Germination = `yetToConfirm ÷ (germinated + yetToConfirm) × 100` (`computeGerminationSeverity`), falling back to `100 − cropGerminationPerc`, the same quantity.
    * The **`...Area` object is preferred** over the percentage one, as the spec asks. The formula is a ratio, so both give the same number; area is the source of record. A zero total is **no reading**, not a severity of `0`.
  * **Stage 3 is what the status alone cannot see.** Verified on the real QA2 payload for caId 6008401: `Normal` on both 2026-12-16 and 2026-12-17 with identical Critical and Sub-Optimal counts, but vigor severity fell 16.97 → 5.69 and nutrition 6.74 → 0, a mean change of −6.0 → **Improving**. Rank-based logic reported `Stable`.
  * **Only indicators with a reading in BOTH captures are compared.** Counting one present in a single capture would let a *missing* reading look like a recovery: an indicator that disappears drops out of the Critical count and the plot would report Improving on no evidence.
  * **Germination stage** (spec §4): a capture whose day is **on or before the germination window end** uses **germination alone** — vigor, nutrition and water are ignored for both the entry's status and the trend (`trendIndicatorsFor`, `entry.germinationStage`). Outside the window germination is ignored. `buildHealthHistory(v2Records, harvestDateObj, limit, { germWindow, germRecords })` takes the window and the harvest-filtered germination records; with no germination data a plot is never in the germination stage.
  * **A single capture is `-`.** This **reverses** the 2026-12-21 rule (no previous → `Normal` reads `Improving`), which was compensating for history the satellite feed does not expose; the app reaches `IMPROVING` from its own stored card history, not from one capture.
* **Only scored captures are observations**: `buildHealthHistory` admits a record only when `hasV2Verdicts` is true. Days whose captures hold `cropMetrics: [{}]` are skipped entirely rather than entering the history as `-`; otherwise the Trend column shows a bare `-` beside a large, meaningless observation count. The base table prints `N scored obs` plus the reason the trend is unavailable (`no scored captures yet` / `needs 2 scored observations`).
* **Our Trend is satellite-derived; the app's has a different basis**: the app card's `trend` comes from its own **stored card history** (`previousStressStatus` / `previousCaptureDateTime`), which can reference a date carrying no verdict in the satellite feed. Live example: caId 5993051 — the app's previous card is `HIGH` on 2026-11-05, a date the feed has no verdict for, yet both land on `Improving` through different routes. The two can therefore disagree even when both are right; the Overall/indicator comparison is the stronger check. The Match tooltip prints both trends and the app's basis.
* **Severity Breakdown** (`getSeverityBreakdown`): **High Stress plots only**, bucketed by how many of the three indicators are `Critical` (3 / 2 / 1).
* **Driving Indicator** (`getDrivingIndicator`): the indicator `Critical` on the most High Stress plots, with the share of those plots. If no plot is High Stress it falls back to the indicator `Sub-Optimal` on the most Moderate Stress plots; `basis` names which rule produced the answer. Ties resolve to the first of greenness → nitrogen → water.
* **Affected Indicators** (base-table column): red chips for `Critical` indicators, amber for `Sub-Optimal`.

### E1. App Comparison Layer (read-only)
Opt-in via the `Load App Plot Summary (compare)` checkbox; one call per plot through `GET /api/user-aggregate/crop-health-summary` → `/services/analytics/api/crop-health/plot-summary?caId=`. **It never feeds our KPIs.**
* `extractAppPlotSummary(json)` flattens the card: `overall` (via `mapAppStressStatus`: `NORMAL`→Normal, `MODERATE`→Moderate Stress, `HIGH`→High Stress; anything else `-`), `tierName`, `captureDate`, `trend`, `criticalScore`, `areaSeverity`, `previousStatus`/`previousDate`, `cropStageName`, harvest window, and per-`metricType` entries (`VIGOR`, `NUTRITION`, `WATER_STATUS`, `GERMINATION`) carrying `metricStatus`, `provider`, `captureDateTime`, percentage split, `normalizedSeverity`, `cloudPercentage` and `fallback`.
* **Base table** gains an `App (API)` column (app Overall + date + trend + critical score, then one line per metric with provider, date and a `⚠` when `fallback` is true) and a `Match` column (`compareHealthToApp`). Per-indicator agreement (`compareIndicatorToApp`) is in that cell's tooltip.
* **Either side missing is `-`, never a mismatch.** `summarizeAppComparison` reports `match` / `mismatch` / `notComparable` over plots that returned a card; plots with no card are not counted.
* A banner above the table shows `Overall match: X/Y · Mismatches: Z · Not comparable: N` with a **Show mismatches only** filter (`health-mismatch-only`).

### E. Base Table
* **Panel block order and content**: blocks run **most severe first** — High Stress, Moderate Stress, Normal (`getAllSeverityBreakdowns` reverses `OVERALL_HEALTH_CATEGORIES`, which keeps its own order for the pie legend).
  * **Every block carries a trend row**, labelled by scope: `Trend — High Stress plots`, `Trend — Moderate Stress plots`, `Trend — Normal plots`, and the panel's own `Trend — all plots`. Keep the labels distinct — identical headings make the panel look like it is rendering twice.
  * **One calculator, one renderer.** `buildHealthTrendSummary(results, { overallStatus, requireVerdict })` is **the** place trend counts are derived, and the panel's local `trendRow(summary, opts)` is the only thing that renders them. Four rows built from one function cannot drift apart in how they count or what they open. The summary returns `total` (plots in scope), `counted` (those with a known trend) and `excluded` (dropped by `requireVerdict`) so every row can explain its own numbers.
  * **The three bucket rows partition the all-plots row** — a regression test asserts the sums match, which is the quickest way to spot a scoping slip.
  * **Normal shows a Trend row only, no severity breakdown.** A Normal plot has nothing wrong to break down — every indicator it carries is Optimal — so that block reports how those plots are *moving* (`summarizeHealthTrend(results, 'Normal')`), scoped to Normal plots only.
* **The overall Trend counts only plots with a current verdict** (`getTrendEligibleResults`). `healthTrend` comes from `healthHistory`, which `buildHealthHistory` builds **without applying any analysis window**, so a plot whose last capture is 40 days old has no Overall verdict yet still carries a trend from stale history. Counting those made the Trend totals **exceed Plots Analyzed** and reported movement for plots the dashboard is otherwise ignoring. The section footnotes how many plots it covers and how many were left out. Its drill-down passes `requireVerdict: true` so it opens exactly the rows it counted.
* **Partial coverage — why a bucket can hold a plot judged on fewer than 3 indicators.** `getOverallHealthStatus` **ignores** missing contributors rather than treating them as stress, so `['Optimal','Optimal','-']` is `Normal`. The usual cause is that **Crop Water Status is Sentinel-only**: a Planet-only plot has no water verdict at all. An indicator outside its own analysis window drops out the same way. This is correct, but a verdict drawn from 2 indicators is weaker evidence than one drawn from 3, so each block reports `N of M judged on fewer than 3 indicators` (`countPartialCoverage`), clickable to those rows. `isPartialCoverage` is `1..2` known indicators — **zero known is No Data, not partial**.
* **Panel drill-downs**: every number in the stress panel opens the base table on exactly the rows it counts, via `activeHealthFilter.kind`:
  * `severity` — one Overall bucket narrowed to N indicators at that bucket's driving status (`matchesSeverityCell`).
  * `trend` — plots with that `healthTrend`, optionally narrowed to one Overall bucket (the Normal block passes its own bucket; the global Trend section does not).
  * `coverage` — plots in one bucket judged on fewer than three indicators.
  * `analyzed` — every plot one KPI card counted, from its **`Plots Analyzed (Covered)`** heading. Available on all five cards.
    * **One bucket decision, shared.** `getHealthKpiBucket(res, type, mode, windowDays)` returns the plot's bucket (`No Data` / `Excluded (<Status>)` / `Excluded (In Germination Window)` / the plain status) and is called by **both** `renderHealthCategoryKPI` and `isAnalyzedForCard`, so the heading and the table it opens cannot drift. Only a plain status counts as analyzed.
    * **The filter rebuilds the card's pool.** The cards count over `getHealthKpiResults`, which drops pre-germination plots always and harvested plots unless `health-include-harvested` is ticked; the table renders the full result set. The drill-down therefore re-applies both rules, and **snapshots `includeHarvested` at click time** so a later toggle cannot make the row count disagree with the number that was clicked.
  * `indicatorStatus` — the driving-indicator line. It carries `overallStatus` as well, because the headline count is "indicator at status **within one bucket**"; narrowing on the indicator alone would overshoot the number shown.
  * **A click clears the search box and all status dropdowns first** (`clearHealthTableNarrowing`). A leftover narrowing would silently intersect with the cell clicked, so the table would show fewer rows than the number advertised.
  * **A zero is not clickable** — nothing to show, and a dead click reads as a bug.
  * `matchesPanelFilter` is used by both the panel counts and the table, so a cell and the table it opens can never disagree; a regression test asserts every cell's count equals its drill-down's row count.
  * **Ordering**: panel filters read `overallHealth` / `healthTrend`, so they are applied *after* `decorateOverallHealth`, not in the early `activeHealthFilter` block with the legacy card filters (which have no `kind`).
* **Status filters (one multi-select panel per column)**: Overall Health plus the three indicators; Germination and **Germination Window** when germination is loaded; **Pre-Germination** always. `getStatusFilterTypes(mode, showGermination)` decides the columns — Overall only exists in V2 mode — and each panel's options come from `getStatusFilterOptions(type, mode)`: the mode's own categories plus `No Data` for a status column, or the fixed lifecycle list for the other two, so the bar relabels itself with the display mode.
  * **Germination lifecycle columns** (`HEALTH_LIFECYCLE_FILTERS`) filter on *where the plot sits in the timeline*, which is what decides whether its indicator readings are used at all:
    * `germWindow` — `Open` / `Closed` / **`No Window`**. `inGerminationWindow` of `-` is **No Window**, a distinct answer from `Closed`: a window cannot exist without germination data, so the plot never had one. Collapsing the two would hide exactly the plots whose germination never loaded.
    * `preGermination` — `Yes` / `No`, read through `getPreGerminationForMode` so it follows the active mode's own flag and falls back to v1 when v2 did not load.
  * **Values OR within a column, columns AND across** (`matchesStatusFilters`), so a tester can ask for Crop Vigor (`Critical` OR `Sub-Optimal`) **and** Overall `High Stress`. Each filter holds an **array**; `[]` means All. `toStatusFilterArray` also accepts a bare string, so an older single-value filter still works.
  * **`Clear N` counts narrowed COLUMNS, not ticked values** (`countActiveStatusFilters`) — two values in one column is one narrowing, and counting values would overstate how much the table is filtered.
  * **The panel is a `<details>` whose open state lives in `healthOpenFilterPanel`**, not in the DOM. Each tick re-renders the table by `innerHTML`, which would otherwise collapse the panel after every single selection and make multi-select unusable. The summary shows the chosen value by name when one is picked and `N selected` beyond that, so a narrowed column is never silently narrowed.
  * Every empty form of a status (`undefined` / `null` / `''` / `'-'`) collapses to one **`No Data`** option via `normalizeFilterStatus`, which is itself selectable — useful for finding plots the feed has not scored.
  * State lives in the module-level `healthTableStatusFilters`, **not** in the DOM, because the table container is re-rendered by `innerHTML` on every change and DOM-held selections would reset. A `Clear N` button and a `N of M plots` count appear once any filter is set.
  * **Ordering matters**: the status filter runs *after* `decorateOverallHealth`, since the Overall filter reads `res.overallHealth`, which does not exist until that call stamps it.
* **Plot search (`health-plot-search`)**: matches **plot name or CA ID**, case-insensitively. A plain query is treated as **one phrase**, so `Zoom A 2` finds that plot instead of every row containing `a` or `2`; **commas or newlines OR the terms**, which is what a pasted list of names or CA IDs looks like. The input lives in the section header, outside the re-rendered container, so typing never loses focus. A notice above the table reports `showing N of M plots`.
* **Frozen headers and frozen plot-name column**: the table sits in its own scroll box (`.health-table-scroll`, `max-height: 72vh`) so `position: sticky` has a scrolling ancestor. `th.health-th` sticks to the top, `td.health-plot-cell` to the left, and the corner cell sits above both (`z-index` 4 / 3 / 2). **Header backgrounds must stay opaque** — the original translucent cyan let scrolled rows show through. `border-collapse` is `separate` because sticky cells lose their borders under `collapse`.
* **`Hide only V1 plots` (checkbox `health-hide-v1-plots`, ON by default)**: hides plots the V2 revamp has not reached — the `No card` rows. `isV1OnlyPlot(res, appLoaded)` calls a plot V1-only when it has **no scored V2 capture of its own** (`metricsShape !== 'v2'`) **and** no app card. Applied in V2 mode only.
  * A plot with its own V2 data is never hidden, card or not.
  * A plot with no V2 data of ours but an app card **stays visible** — that disagreement is exactly what the comparison column exists to surface.
  * The app card is consulted **only when the comparison feed was loaded**; otherwise every plot would look cardless and the filter would empty the table.
  * The count of hidden plots is shown above the table, so an empty-looking table is never a mystery.
 in V2 Mode
Columns become: Plot Name · **Overall Health** · **Trend** · **Affected Indicators** · *(App (API) · Match, when comparison is loaded)* · Crop Vigor (P / S) · Crop Nutrition (P / S) · Crop Water Status (Sentinel) · Germination (P / S) · **Germination Window** · Harvested · Harvested Date · Pre-Germination. The three-line `P: / S: / PL:` cell layout and the `L` (Latest) badge are unchanged in all modes; only the rendered value differs (status word in legacy/V2, 3-decimal mean in rawIndex). The Overall Health cell shows status, date and whether it came `via Germination` or `via Indicators`.

---

## 3. Previous Latest (PL) Logic
To provide a comparison timeline:
1. **Date Selection**: After sorting all valid capture records DESC (latest first), the PL record is selected by filtering out all records captured on the same calendar day as the latest record. The **first record from a strictly previous calendar day** is selected as the Previous Latest (`PL`) record.
   * **Correction (2026-09-22)**: There is no explicit "prefer Planet" step at the PL-selection stage. `plCandidates[0]` is simply the next record, in the already-DESC-sorted order, after same-day-as-latest records are removed — whichever provider's record is chronologically later (of the two, on that earlier day) is picked. Planet is only favored here as an inherited side-effect of the global sort's tie-break, which fires solely on **exact millisecond timestamp equality** (practically never with real capture times) — not a per-day Planet preference.
2. **Sentinel-only LSWI PL**: Because LSWI is Sentinel-only, the PL water stress value is extracted by filtering out all Sentinel records captured on the same calendar day as the latest Sentinel record. The **first Sentinel record from a strictly previous Sentinel calendar day** is selected as the PL water stress record. (Confirmed matching code.)
3. **UI Layout**:
   * **KPI Grid Columns**: Rendered as 3 columns (`repeat(3, 1fr)`) by default. If Germination is active and loaded, the grid adjusts to a symmetric **2x2 columns** (`repeat(2, 1fr)`) layout to provide ample space for cards to breathe.
   * Greenness / Nutrient / Germination columns: Display:
     * Planet: `P: <date> : <status_or_value>` + `L` badge if Planet is latest (or `P: -` if empty)
     * Sentinel: `S: <date> : <status_or_value>` + `L` badge if Sentinel is latest (or `S: -` if empty)
     * PL: `PL: <provider> : <date> : <status_or_value>` (or `PL: -` if empty)
   * Water Stress column: Displays:
     * Latest: `<date> : <status_or_value>` (no L badge, or `-` if empty)
     * PL: `PL: <date> : <status_or_value>` (no provider prefix, or `PL: -` if empty)

---

## 4. Change Log (Feature & Logic Audit Trail)
* **2026-08-07**: Implemented `HEALTH_INDICATORS_DISABLED` toggle mapping raw index means to status ranges.
* **2026-08-07**: Fixed color mapping boundary overlaps in `getHealthStatusColor` using range prefixes.
* **2026-08-07**: Integrated dynamic in-place table filtering upon clicking category KPI lists or pie slices.
* **2026-08-10**: Added the Previous Latest (PL) row calculation and cross-column status mappings.
* **2026-08-10**: Aligned base details table row visibility filters with the KPI include-harvested states to resolve count mismatch.
* **2026-08-10**: Refined LSWI PL extraction to pull from the 2nd Sentinel record instead of the overall 2nd capture.
* **2026-08-10**: Injected inline date metadata directly into PL status displays.
* **2026-08-11**: Updated analysis window bounds to start from today (inclusive) instead of yesterday.
* **2026-08-12**: Updated PL and PL LSWI calculations to filter out same-day captures, resolving overlap issues by forcing PL to always refer to a strictly previous calendar day.
* **2026-10-19**: Analysis window defaults now sourced from tenant-config `Health-Aggregation` (NDVI→Greenness, NDRE→Nutrient Uptake, LSWI→Water Stress; fallback 15). Germination default changed to a fixed 30 days.
* **2026-08-12**: Refined details table formatting to display formatted capture dates inline for all Planet and Sentinel status cells.
* **2026-08-12**: Added a compact inline `L` (Latest) badge next to the newest provider in Greenness and Nutrient cells, omitting it from Sentinel-only Water Stress.
* **2026-08-12**: Removed the redundant Capture Date column from the base details table to optimize screen layout space.
* **2026-08-12**: Integrated "Germination" Crop Health Risk KPI card and table column with conditional load checkbox beside the Load Health Data button.
* **2026-08-13**: Optimized the grid layout to a symmetric 2x2 style when Germination is selected to resolve layout squishing.
* **2026-08-14**: Added the "Consider only Planet" checkbox to the Germination card header to filter the pie chart, KPI counts, and active drilldown table rows exclusively to Planet data.
* **2026-09-01**: Restricted Health data loading (`handleLoadHealthData`) to execute exclusively against Plot Risk (PR) enabled plots (`window.verifiedHealthPlots`) instead of all project plots (`plotsData`), preventing API requests for non-PR plots and synchronizing batch processing indicators.
* **2026-09-22**: SOP Accuracy Audit — corrected drift between documented formulas and actual code (per the new SOP Update Constraint in `AGENTS.md`). No application code was changed; documentation only. Corrections: range classification bounds are open-ended (`>= 0.66` / `< 0.33`), not closed intervals; documented the previously-missing third provider toggle (`health-provider-preference-toggle`) and the same-calendar-day (not exact-tie) Planet preference rule, plus the separate exact-timestamp tie-break used by the initial sort and the independent strict-`>` rule used by the base-table `L` badge; corrected analysis window default to 15 days only (removed unimplemented "30 days") and documented that it is four independent per-category inputs, not one global window; split the single "Harvest Filtering" rule into its two actually-independent checkboxes (`health-include-harvested` vs. `health-hide-harvested-base-table`); clarified germination status matching is case-insensitive substring/exact matching on a lowercased+trimmed value, not a literal camelCase compare; corrected PL provider-priority claim (no explicit Planet-preference step at PL selection); documented the previously-missing "No Data" bucket exclusion from KPI totals/chart; documented actual script load order (`health_script.js` executes before `aggregate_script_backup.js` despite markup order) confirming no naming collision affects Health-module functions specifically.
* **2026-12-30 (trend per status, one component)**: Every status block now carries its own trend row, not just Normal. Added `buildHealthTrendSummary(results, { overallStatus, requireVerdict })` as the single trend calculator and a single `trendRow` renderer, used by all four rows; a test asserts the three bucket rows sum to the all-plots row and that every cell opens exactly the rows it counted. See Section 6 E.
* **2026-12-30 (severity breakdown ignored the analysis window)**: `getIndicatorsAtStatus` had no window awareness, so the severity breakdown, driving indicator, partial-coverage count and Affected Indicators column counted readings the Overall roll-up had already discarded as out of date. Reported case: `RS NHP Cotton A 3|CA-1` was bucketed as **3 indicators Critical** on a Crop Water Status reading from 25-12 while the water window was 26-12 → 30-12; it is 2. Extracted the shared `indicatorWithinOwnWindow` and threaded `windowDaysMap` through every analytic path. See Section 6 C.
* **2026-12-30 (multi-select filters, germination lifecycle)**: Base-table status filters are now **multi-select** — each column holds an array, values OR within a column and columns still AND across (`toStatusFilterArray`, `matchesStatusFilters`). Added two germination lifecycle columns, **Germination Window** (`Open` / `Closed` / `No Window`) and **Pre-Germination** (`Yes` / `No`), via `HEALTH_LIFECYCLE_FILTERS` / `getStatusFilterOptions` / `getStatusFilterLabel` / `getStatusFilterOptionLabel`. The dropdown became a `<details>` panel of checkboxes whose open state is held in `healthOpenFilterPanel` so a re-render cannot close it mid-selection; `handleHealthStatusFilterChange` is replaced by `handleHealthStatusFilterToggle` plus `clearHealthStatusFilterColumn`. See Section 6 E.
* **2026-12-30 (analyzed drill-down)**: `Plots Analyzed (Covered)` is now clickable on every KPI card, opening the base table on exactly the plots that card counted (`activeHealthFilter.kind = 'analyzed'`, `showHealthAnalyzedDrillDown`). Extracted the per-plot bucket decision out of `renderHealthCategoryKPI` into **`getHealthKpiBucket`**, now the single source of truth behind both the card counts and the drill-down, with `isAnalyzedForCard` on top of it. The filter re-applies the card's pool rules (no pre-germination; harvested only when included) and snapshots `includeHarvested` at click time. A zero stays unclickable. See Section 6 E.
* **2026-12-29 (trend algorithm per spec)**: Replaced the status-rank trend with the algorithm in "Crop health trend logic" (Pavan Reddy, 2026-12-29): Critical count change, then Sub-Optimal count change, then **mean area-severity change** against a tolerance of 1, then Stable; `-` when no indicator has a reading in both captures. Added `computeAreaSeverity` / `computeGerminationSeverity` and the `AREA_SEVERITY_SPEC` field map; history entries now carry `statusByType`, `severities`, `subOptimalCount` and `germinationStage`. Germination-stage captures use germination alone. **Reverses the 2026-12-21 single-capture rule** — one capture is now `-`. See Section 6 E0.
* **2026-12-29 (trend sections reconciled)**: Gave the two trend sections distinct labels (`Trend — Normal plots` vs `Trend — all plots`), which otherwise read as a duplicate render. Fixed a real inconsistency behind them: the overall Trend counted plots with **no current Overall verdict**, because `buildHealthHistory` applies no analysis window, so a plot whose last capture was long out of window still carried a trend. Trend totals could therefore exceed Plots Analyzed. The section now counts only `getTrendEligibleResults`, footnotes what it excluded, and its drill-down carries `requireVerdict`. See Section 6 E.
* **2026-12-28 (panel order and Normal block)**: Stress panel blocks now run most severe first (High → Moderate → Normal). The Normal block shows a **Trend** breakdown scoped to Normal plots instead of a severity one, since a Normal plot has no stressed indicators to break down. Each block reports how many of its plots were judged on **fewer than three indicators** (`countPartialCoverage`), answering why a Normal plot need not have three Optimal indicators — Crop Water Status is Sentinel-only, so a Planet-only plot has none. See Section 6 E.
* **2026-12-28 (severity breakdown for all buckets, clickable panel)**: `getSeverityBreakdown(results, mode, overallStatus)` now takes a bucket and counts indicators at **that bucket's driving status** — Critical for High Stress, Sub-Optimal for Moderate Stress, Optimal for Normal (`OVERALL_DRIVING_STATUS`); `getAllSeverityBreakdowns` renders one block per bucket. Every panel number (severity cells, trend cells, the driving-indicator count) is now clickable and opens the base table on exactly those rows, clearing any search or status filter first. See Section 6 E.
* **2026-12-28 (status filters)**: Added per-column status filters to the base table (Overall + the three indicators + Germination), ANDed together, with a selectable `No Data` bucket and a `Clear N` button. Columns and option labels follow the display mode. See Section 6 E.
* **2026-12-28 (table usability)**: Added a plot search (name or CA ID; phrase by default, comma-separated for lists) and froze the base table's column headers plus the plot-name column, for tables running to hundreds of rows. See Section 6 E.
* **2026-12-28 (hide V1-only plots)**: Added the `Hide only V1 plots` base-table checkbox, ON by default, hiding plots with no Crop Health V2 data (the `No card` rows) via the new exported `isV1OnlyPlot`. The hidden count is reported above the table. See Section 6 E.
* **2026-12-28 (Overall window excludes germination)**: `getOverallWindowDays` is now `max(greenness, nitrogen, water)` — germination is excluded, because germination and health are never combined for a plot so germination's longer window says nothing about the health aggregation period. The Overall card consequently applies **no** window filter of its own (contributors are already filtered individually), which is what keeps a 25-day germination verdict in the aggregation under a 15-day indicator window. See Section 6 C.
* **2026-12-28 (Overall analysis window)**: Overall no longer has a window of its own. Each contributor is now filtered by its **own** configured window inside `resolveOverallHealthForPlot` (new `windowDaysMap` argument, built by `buildHealthWindowDaysMap`), so a stale indicator is dropped from the roll-up instead of counting as stress. The Overall card's window is **derived** as the largest contributor window (`getOverallWindowDays`) and its input is read-only. Replaces the per-source window switch added on 2026-12-21. Also: `Consider only Planet` now defaults to ON for the Germination card. See Section 6 C.
* **2026-12-21 (germination carry-forward after the window)**: Added Rule 5. Once the germination window closes the plot uses health data **when available**; with no health data at all it now keeps showing its germination verdict (`overallSource = 'Germination (No Health Data)'`) instead of dropping to `-`, for both plot status and aggregation. Germination and health are still never combined, and a partial indicator loss does not trigger the fallback. Added `effectiveWindowDays` so a germination-sourced Overall is judged against the germination analysis window (e.g. 30 days) rather than the shorter indicator window (e.g. 15 days). See Section 6 C.
* **2026-12-21 (germination window scope)**: `resolveGerminationWindow` is now fed the **harvest-filtered** germination records rather than the raw set. A plot harvested before its germination window closed previously reported `inGerminationWindow: 'Yes'` with no germination verdict, so its status silently fell to `-` — the window outliving the record it came from. See Section 6 D.
* **2026-12-21 (phase rules audited)**: Audited the four phase rules for plot status and aggregation. Rules 2-4 (germination window / no germination data / window closed) were already correct. **Rule 1 was broken at plot level**: `resolveOverallHealthForPlot` never checked pre-germination, so a scored pre-germination capture produced an indicator-derived verdict, and `buildHealthHistory` let pre-germination days into the Trend. Aggregation was already correct. Added the explicit pre-germination gate (ahead of the window check) and excluded pre-germination captures from the history. See Section 6 C.
* **2026-12-21 (trend rule simplified)**: Trend no longer requires two observations. With no previous observation the current state decides — `Normal` = `Improving`, anything else = `Deteriorating`; `-` only when there is no current observation. Matches the app card's behaviour on caId 5993051. See Section 6 E0.
* **2026-12-21 (empty-cropMetrics fix)**: Fixed the empty Trend column. `cropMetrics: [{}]` (an empty object, the common live shape for unscored captures) was passing a truthiness check and being treated as an observation, so history filled with `-` statuses and `computeHealthTrend` could never compare two known ranks. Added `hasV2Verdicts` / `hasLegacyDeviations`, used them for V2 selection, `metricsShape` and `buildHealthHistory`; added the `empty` shape and `scoredObservations`; the Trend cell now labels a first observation and states why a trend is unavailable; the App (API) trend is rendered as a coloured chip (`mapAppTrend`) and the Match tooltip reports both trends with the app's basis. Verified against live QA2 caId 5993051. See Sections 6 A and 6 E0.
* **2026-12-18 (Phase 2)**: Added stress analytics and the app comparison layer. Per-plot observation history with carry-forward (`buildHealthHistory`), Trend (`computeHealthTrend`), Severity Breakdown, Driving Indicator and a stress panel beside the Overall donut; Trend and Affected Indicators columns in the base table. Added the read-only app comparison via the new `/api/user-aggregate/crop-health-summary` proxy, with App (API) and Match columns, a match/mismatch banner and a "Show mismatches only" filter. See Sections 6 E0 and 6 E1.
* **2026-12-18 (UI fix)**: Health KPI grid tracks changed from `1fr` to `minmax(0, 1fr)` (plus `min-width: 0` in `style.css`); grid items default to `min-width: auto`, so the analysis-window row made each card refuse to shrink and pushed the third card (LSWI in rawIndex mode) outside the section.
* **2026-12-18 (endpoint fix)**: Crop Health V2 reads `/services/farm/api/plot-risk/v2/satellite` via the new `/api/user-aggregate/satellite-v2` proxy — the v1 endpoint returns the OLD cropMetrics shape, which was the real cause of blank V2 columns. Added the `Load V2 Satellite Data` checkbox (auto-ticked by the V2 mode), parallel v1+v2 fetch, `extractV2Selections()` over the v2 feed, and mode-aware pre-germination via `getPreGerminationForMode()`. See Section 6 A0.
* **2026-12-18 (diagnostics)**: Extracted the satellite pipeline into the exported pure function `extractSatelliteResult()` and regression-tested it against a real QA2 payload fixture. Added per-plot `metricsShape` (`v2` / `legacy` / `none`) so plots still returning the OLD `cropMetrics` shape are reported in the Health status line and the console instead of silently rendering `-`.
* **2026-12-18 (fix)**: V2 record selection now falls back past captures whose `cropMetrics` is empty, with its own date fields and a per-cell `L` badge; added a `[Health V2]` console diagnostic for plots whose records carry no `cropMetrics` at all.
* **2026-12-18**: **Crop Health V2 (Phase 1)**. Added the `cropMetricsV2` display mode alongside `legacy` and `rawIndex`, selectable from a new header dropdown (`health-display-mode`) so all three can be compared on one loaded dataset without re-fetching. Greenness→**Crop Vigor**, Nutrient Uptake→**Crop Nutrition**, Water Stress→**Crop Water Status**, read verbatim from `overallCropVigor` / `overallCropNutrition` / `overallCropWaterStatus`. Added the **Overall Crop Health** card (Normal / Moderate Stress / High Stress) and the germination-window gating rule with its own `Excluded (In Germination Window)` bucket. Satellite extraction reworked to a single pass covering all three modes; new result fields `planetNdvi/Ndre`, `sentinelNdvi/Ndre/Lswi`, `planetVigor/Nutrition`, `sentinelVigor/Nutrition/WaterStatus`, their `*Pct` splits, PL equivalents, and `germWindowStart/End` + `inGerminationWindow`. See Section 6. Phase 2 (severity breakdown, trend, driving indicator, app plot-summary comparison column) is not included.
* **2026-12-04**: Added Pre-Germination exclusion. The latest valid satellite record's `isPreGermination` is checked (that record only), and plots flagged `Yes` are excluded from all KPI aggregation and drill-downs via `getHealthKpiResults`. Added a `Pre-Germination` column to the base details table.



