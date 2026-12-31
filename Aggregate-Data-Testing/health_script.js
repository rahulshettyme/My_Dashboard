// --- Global Health Chart Instances ---
var healthGreennessPieChart = null;
var healthNitrogenPieChart = null;
var healthWaterPieChart = null;
var healthGerminationPieChart = null;
var healthOverallPieChart = null;

// --- State Variables ---
var currentHealthResults = null;
var healthTableSortCol = 'plotName';
var healthTableSortOrder = 'asc';
var activeHealthHarvestWindowFilter = null;
var activeHealthFilter = null; // Filter for details table
var lastHealthProcessedPlots = [];
var lastHealthHarvestTasks = [];
var lastHealthCollectedDetails = [];

/**
 * Handle UI toggle changes for Health Dashboard
 */
function handleHealthToggleChange() {
    if (currentHealthResults) {
        renderHealthKPIDashboard(currentHealthResults);
    }
}

/**
 * Clear Health UI and State
 */
function clearHealthUI() {
    currentHealthResults = null;
    window.lastSatelliteResults = null;
    activeHealthFilter = null;
    if (typeof window !== 'undefined') {
        window.verifiedHealthPlots = null;
    }
    
    // Destroy charts if they exist
    if (healthGreennessPieChart) { healthGreennessPieChart.destroy(); healthGreennessPieChart = null; }
    if (healthNitrogenPieChart) { healthNitrogenPieChart.destroy(); healthNitrogenPieChart = null; }
    if (healthWaterPieChart) { healthWaterPieChart.destroy(); healthWaterPieChart = null; }
    if (healthGerminationPieChart) { healthGerminationPieChart.destroy(); healthGerminationPieChart = null; }
    if (healthOverallPieChart) { healthOverallPieChart.destroy(); healthOverallPieChart = null; }
    
    // Reset status label
    const healthStatus = document.getElementById('health-status');
    if (healthStatus) healthStatus.textContent = '';
    
    // Hide Health content container
    const healthCardsContainer = document.getElementById('health-cards-container');
    if (healthCardsContainer) healthCardsContainer.classList.add('hidden');
    
    // Hide base table wrapper
    const wrapper = document.getElementById('base-health-table-wrapper');
    if (wrapper) wrapper.classList.add('hidden');
    const text = document.getElementById('toggle-health-table-text');
    if (text) text.textContent = 'View Base Plot Data';
    const btn = document.getElementById('toggle-health-table-btn');
    if (btn) btn.innerHTML = '<i class="fas fa-table"></i> <span id="toggle-health-table-text">View Base Plot Data</span>';
    
    // Hide drilldown container
    const drilldown = document.getElementById('health-kpi-drilldown-container');
    if (drilldown) drilldown.classList.add('hidden');
}

/**
 * Determine which provider's data to use for a given status type (greenness or nitrogen)
 * based on selected options.
 */
function getTargetProviderData(res, type, modeOverride) {
    const sentinelOnly = document.getElementById('health-sentinel-only-toggle')?.checked || false;
    const showProviderPref = document.getElementById('health-provider-preference-toggle')?.checked || false;

    const mode = modeOverride || getHealthDisplayMode();
    const f = getHealthValueField(type, mode);

    // 1. If Sentinel Only is requested, always use Sentinel.
    if (sentinelOnly) {
        return {
            val: f.s ? res[f.s] : '-',
            date: res[f.sDate]
        };
    }

    // Determine values and dates
    const planetVal = f.p ? res[f.p] : '-';
    const planetDate = res[f.pDate];
    const sentinelVal = f.s ? res[f.s] : '-';
    const sentinelDate = res[f.sDate];

    // 2. If Show Provider Preference is checked, use the current default logic:
    // Prefer Planet if available, fallback to Sentinel.
    if (showProviderPref) {
        const useSentinel = planetVal === '-';
        return {
            val: useSentinel ? sentinelVal : planetVal,
            date: useSentinel ? sentinelDate : planetDate
        };
    }

    // 3. Otherwise, by default, Show Latest Data (remove provider preference filter):
    // Compare dates to choose the latest record. If on the same day, prefer Planet.
    if (planetVal !== '-' && sentinelVal !== '-') {
        const pDate = new Date(planetDate);
        const sDate = new Date(sentinelDate);
        const pTime = isNaN(pDate.getTime()) ? 0 : pDate.getTime();
        const sTime = isNaN(sDate.getTime()) ? 0 : sDate.getTime();

        const isSameDay = !isNaN(pDate.getTime()) && !isNaN(sDate.getTime()) &&
                          pDate.getFullYear() === sDate.getFullYear() &&
                          pDate.getMonth() === sDate.getMonth() &&
                          pDate.getDate() === sDate.getDate();

        if (isSameDay) {
            return { val: planetVal, date: planetDate };
        } else if (pTime > sTime) {
            return { val: planetVal, date: planetDate };
        } else {
            return { val: sentinelVal, date: sentinelDate };
        }
    } else if (planetVal !== '-') {
        return { val: planetVal, date: planetDate };
    } else {
        return { val: sentinelVal, date: sentinelDate };
    }
}

/**
 * Helper to get the list of Plot Risk (PR) enabled plots to process for Health.
 * Health analysis should only hit APIs for plots with PR enabled.
 */
/**
 * Pre-Germination check: looks ONLY at the latest valid satellite record (records must already be
 * filtered and sorted DESC). If the latest capture is pre-germination, all older captures are too,
 * so no other record needs checking. Returns 'Yes' / 'No', or '-' when there are no records.
 */
function getLatestPreGerminationStatus(sortedValidRecords) {
    if (!Array.isArray(sortedValidRecords) || sortedValidRecords.length === 0) return '-';
    const flag = sortedValidRecords[0]?.isPreGermination;
    return (flag === true || flag === 'true') ? 'Yes' : 'No';
}

/* =========================================================================
 * Crop Health V2 (cropMetrics revamp) — display modes, status mapping,
 * overall roll-up and germination-window gating.
 * ========================================================================= */

var HEALTH_MODE_LEGACY = 'legacy';
var HEALTH_MODE_RAW = 'rawIndex';
var HEALTH_MODE_V2 = 'cropMetricsV2';

var OVERALL_HEALTH_CATEGORIES = ['Normal', 'Moderate Stress', 'High Stress'];
var CROP_METRIC_CATEGORIES = ['Optimal', 'Sub-Optimal', 'Critical'];
var GERM_WINDOW_EXCLUSION = 'Excluded (In Germination Window)';
/**
 * `overallSource` when the germination window has closed but no health data is available:
 * the plot keeps its germination verdict until the next health capture arrives. Judged
 * against the germination analysis window, not the indicator one.
 */
var OVERALL_SOURCE_GERM_FALLBACK = 'Germination (No Health Data)';

/** Fallbacks when a card's window input is missing or unreadable. */
var HEALTH_DEFAULT_WINDOW_DAYS = { greenness: 15, nitrogen: 15, water: 15, germination: 30 };

/** The analysis window configured for one card type, in days. */
function getHealthWindowDays(type) {
    const el = (typeof document !== 'undefined') ? document.getElementById(`health-${type}-window`) : null;
    const v = el ? parseInt(el.value, 10) : NaN;
    if (!isNaN(v) && v > 0) return v;
    return HEALTH_DEFAULT_WINDOW_DAYS[type] || 15;
}

/** Every contributor's configured window, read once per render. */
function buildHealthWindowDaysMap() {
    return {
        greenness: getHealthWindowDays('greenness'),
        nitrogen: getHealthWindowDays('nitrogen'),
        water: getHealthWindowDays('water'),
        germination: getHealthWindowDays('germination')
    };
}

/**
 * The Overall card's displayed analysis window: the LARGEST of the three INDICATOR
 * windows. Germination is deliberately excluded — germination and health are never
 * combined for a plot, so germination's longer window (e.g. 30 days) says nothing
 * about the health aggregation period and must not stretch the displayed window.
 * A germination-sourced plot is governed by the germination window instead, applied
 * per contributor inside resolveOverallHealthForPlot.
 */
function getOverallWindowDays(windowDaysMap) {
    const m = windowDaysMap || buildHealthWindowDaysMap();
    return Math.max(m.greenness, m.nitrogen, m.water);
}

/**
 * Default display mode. `v2Config` is the tenant-config payload for the crop-health
 * revamp (not yet wired to a live key — pass null until backend names one);
 * `indicatorsDisabled` is the existing HEALTH_INDICATORS_DISABLED flag.
 * An explicit V2 config wins over the legacy flag.
 */
function resolveHealthDisplayMode(v2Config, indicatorsDisabled) {
    if (v2Config && (v2Config.enabled === true || v2Config.enabled === 'true')) return HEALTH_MODE_V2;
    return indicatorsDisabled ? HEALTH_MODE_RAW : HEALTH_MODE_LEGACY;
}

/**
 * Active display mode. The header dropdown is authoritative when present so the
 * same loaded dataset can be re-rendered in any mode without re-fetching.
 */
function getHealthDisplayMode() {
    if (typeof document !== 'undefined' && document.getElementById) {
        const sel = document.getElementById('health-display-mode');
        if (sel && sel.value) return sel.value;
    }
    if (typeof window !== 'undefined' && window.healthDisplayMode) return window.healthDisplayMode;
    const disabled = (typeof window !== 'undefined') && window.healthIndicatorsDisabled;
    return disabled ? HEALTH_MODE_RAW : HEALTH_MODE_LEGACY;
}

/**
 * Sets the active mode and keeps the legacy `healthIndicatorsDisabled` alias in sync
 * so untouched call sites elsewhere keep behaving as before.
 */
function applyHealthDisplayMode(mode) {
    const resolved = (mode === HEALTH_MODE_RAW || mode === HEALTH_MODE_V2) ? mode : HEALTH_MODE_LEGACY;
    if (typeof window !== 'undefined') {
        window.healthDisplayMode = resolved;
        window.healthIndicatorsDisabled = (resolved === HEALTH_MODE_RAW);
    }
    const sel = (typeof document !== 'undefined' && document.getElementById) ? document.getElementById('health-display-mode') : null;
    if (sel) sel.value = resolved;
    return resolved;
}

function handleHealthDisplayModeChange() {
    const sel = document.getElementById('health-display-mode');
    const mode = applyHealthDisplayMode(sel ? sel.value : HEALTH_MODE_LEGACY);
    if (typeof updateGerminationCheckboxVisibility === 'function') updateGerminationCheckboxVisibility();

    // V2 verdicts come from a different endpoint, so selecting V2 ticks its loader.
    const v2Checkbox = document.getElementById('health-load-v2-satellite-checkbox');
    if (v2Checkbox && mode === HEALTH_MODE_V2 && !v2Checkbox.checked) v2Checkbox.checked = true;

    activeHealthFilter = null;
    if (currentHealthResults) {
        renderHealthKPIDashboard(currentHealthResults);
        // Switching into V2 without v2 data loaded can only render "-"
        if (mode === HEALTH_MODE_V2 && !currentHealthResults.some(r => r.metricsShape === 'v2')) {
            const healthStatus = document.getElementById('health-status');
            if (healthStatus) {
                healthStatus.textContent = 'Crop Health V2 selected — click "Load Health Data" to fetch V2 satellite data.';
                healthStatus.style.color = '#f59e0b';
            }
        }
    }
}

/**
 * Maps the API's overallCropVigor / overallCropNutrition / overallCropWaterStatus
 * verdict to a display status. Matching is case/separator insensitive.
 */
function formatCropMetricStatus(val) {
    if (val === undefined || val === null || val === '-' || val === '') return '-';
    const v = String(val).toLowerCase().trim().replace(/[\s_-]/g, '');
    if (v === 'optimal') return 'Optimal';
    if (v === 'suboptimal') return 'Sub-Optimal';
    if (v === 'critical') return 'Critical';
    return '-';
}

function getCropMetricStatusColor(status) {
    if (status === 'Optimal') return '#10b981';
    if (status === 'Sub-Optimal') return '#f59e0b';
    if (status === 'Critical') return '#ef4444';
    return 'var(--text-secondary)';
}

function getOverallHealthColor(status) {
    if (status === 'Normal') return '#10b981';
    if (status === 'Moderate Stress') return '#f59e0b';
    if (status === 'High Stress') return '#ef4444';
    return 'var(--text-secondary)';
}

/**
 * Overall roll-up: any Critical -> High Stress; else any Sub-Optimal -> Moderate Stress;
 * else Normal. Returns '-' when no contributor has a usable status.
 */
function getOverallHealthStatus(statuses) {
    if (!Array.isArray(statuses)) return '-';
    const valid = statuses.map(formatCropMetricStatus).filter(s => s !== '-');
    if (valid.length === 0) return '-';
    if (valid.indexOf('Critical') !== -1) return 'High Stress';
    if (valid.indexOf('Sub-Optimal') !== -1) return 'Moderate Stress';
    return 'Normal';
}

/** Germination verdict mapped onto the Optimal / Sub-Optimal / Critical scale. */
function germinationToMetricStatus(germValue) {
    const g = formatGerminationStatus(germValue);
    if (g === 'Good') return 'Optimal';
    if (g === 'Moderate') return 'Sub-Optimal';
    if (g === 'Need Attention') return 'Critical';
    return '-';
}

/**
 * Germination analysis window, taken from the latest PLANET germination record's
 * `analysisWindow` (Planet-only, matching the module's existing germination convention).
 */
function resolveGerminationWindow(germRecords) {
    if (!Array.isArray(germRecords) || germRecords.length === 0) return null;
    const planet = germRecords.filter(r =>
        String(r && r.provider || '').toLowerCase() === 'planet' && r.analysisWindow && r.analysisWindow.window_end
    );
    if (planet.length === 0) return null;
    planet.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    const w = planet[0].analysisWindow;
    return { start: w.window_start || '-', end: w.window_end };
}

/**
 * `window_end` arrives as a UTC midnight timestamp but means a calendar DAY, so this
 * compares calendar days (end inclusive) rather than timestamps — otherwise the window
 * would close hours early or late depending on the viewer's timezone offset.
 */
function utcDayKey(dateStr) {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return null;
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function localDayKey(date) {
    const d = date ? new Date(date) : new Date();
    if (isNaN(d.getTime())) return null;
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Open while the reference day (default today) is on or before `window_end`'s day. */
function isGerminationWindowOpen(windowObj, referenceDate) {
    if (!windowObj || !windowObj.end) return false;
    const endDay = utcDayKey(windowObj.end);
    if (!endDay) return false;
    const refDay = localDayKey(referenceDate);
    if (!refDay) return false;
    return refDay <= endDay;
}

/** DD-MM-YYYY from a UTC-midnight date string, so window dates render as sent. */
function formatUtcDateToDMY(dateStr) {
    const key = utcDayKey(dateStr);
    if (!key) return '-';
    const parts = key.split('-');
    return `${parts[2]}-${parts[1]}-${parts[0]}`;
}

/** The three status buckets a KPI card renders, per card type and mode. */
function getHealthCategories(type, mode) {
    if (type === 'overall') return OVERALL_HEALTH_CATEGORIES.slice();
    if (type === 'germination') return ['Good', 'Moderate', 'Need Attention'];
    if (mode === HEALTH_MODE_V2) return CROP_METRIC_CATEGORIES.slice();
    return ['Normal', 'Early Symptoms Noted', 'Plots Need Attention'];
}

function getHealthCategoryLabel(type, mode, cat) {
    if (type === 'overall' || mode === HEALTH_MODE_V2) {
        return type === 'germination' ? formatGerminationStatus(cat) : cat;
    }
    if (type === 'germination') return formatGerminationStatus(cat);
    return formatHealthStatus(cat);
}

function getHealthCategoryColorFor(type, mode, cat) {
    if (type === 'overall') return getOverallHealthColor(cat);
    if (type === 'germination') return getGerminationColor(formatGerminationStatus(cat));
    if (mode === HEALTH_MODE_V2) return getCropMetricStatusColor(cat);
    return getHealthStatusColor(cat);
}

/**
 * Which result fields hold a given card's value, per mode. Water Stress / Crop Water
 * Status is Sentinel-only in every mode (Planet carries no LSWI and no cropWaterStatus).
 */
function getHealthValueField(type, mode) {
    if (type === 'germination') {
        return {
            p: 'planetGermination', s: 'sentinelGermination', pl: 'plGermination',
            pDate: 'planetGermDate', sDate: 'sentinelGermDate',
            plDate: 'plGermDate', plProvider: 'plGermProvider'
        };
    }
    if (mode === HEALTH_MODE_V2) {
        // V2 selects the latest record that actually carries cropMetrics, which can be
        // older than the overall latest capture — hence its own date fields.
        const d = { pDate: 'planetV2Date', sDate: 'sentinelV2Date', plDate: 'plV2Date', plProvider: 'plV2Provider' };
        if (type === 'greenness') return Object.assign({ p: 'planetVigor', s: 'sentinelVigor', pl: 'plVigor' }, d);
        if (type === 'nitrogen') return Object.assign({ p: 'planetNutrition', s: 'sentinelNutrition', pl: 'plNutrition' }, d);
        return Object.assign({ p: null, s: 'sentinelWaterStatus', pl: 'plWaterStatus' }, d, { plDate: 'plWaterStatusDate' });
    }
    const dates = { pDate: 'planetDate', sDate: 'sentinelDate', plDate: 'plDate', plProvider: 'plProvider' };
    if (mode === HEALTH_MODE_RAW) {
        if (type === 'greenness') return Object.assign({ p: 'planetNdvi', s: 'sentinelNdvi', pl: 'plNdvi' }, dates);
        if (type === 'nitrogen') return Object.assign({ p: 'planetNdre', s: 'sentinelNdre', pl: 'plNdre' }, dates);
        return Object.assign({ p: null, s: 'sentinelLswi', pl: 'plLswi' }, dates, { plDate: 'plWaterDate' });
    }
    if (type === 'greenness') return Object.assign({ p: 'planetGreenness', s: 'sentinelGreenness', pl: 'plGreenness' }, dates);
    if (type === 'nitrogen') return Object.assign({ p: 'planetNitrogen', s: 'sentinelNitrogen', pl: 'plNitrogen' }, dates);
    return Object.assign({ p: null, s: 'sentinelWaterStress', pl: 'plWaterStress' }, dates, { plDate: 'plWaterDate' });
}

/** Turns a raw value into its display status for the given card type and mode. */
function classifyHealthValue(type, val, mode) {
    if (type === 'overall') return (OVERALL_HEALTH_CATEGORIES.indexOf(val) !== -1) ? val : '-';
    if (type === 'germination') return formatGerminationStatus(val);
    if (mode === HEALTH_MODE_V2) return formatCropMetricStatus(val);
    if (mode === HEALTH_MODE_RAW && !isNaN(val) && val !== '-') return classifyValueToStatus(val);
    let status = formatHealthStatus(val);
    if (status === '0.66 - 1') status = 'Normal';
    if (status === '0.33 - 0.66') status = 'Early Symptoms Noted';
    if (status === '-1 - 0.33') status = 'Plots Need Attention';
    return status;
}

/**
 * Single source of truth for "what value/date/status does this plot show for this card",
 * shared by the KPI aggregation and the base table's drill-down filter.
 */
function getHealthMetricForPlot(res, type, mode) {
    if (!res) return { val: '-', date: '-', status: '-' };
    if (type === 'overall') {
        return { val: res.overallHealth || '-', date: res.overallDate || '-', status: classifyHealthValue('overall', res.overallHealth, mode) };
    }

    let val = '-', date = '-';
    if (type === 'water') {
        const f = getHealthValueField('water', mode);
        val = res[f.s];
        date = res[f.sDate];
    } else if (type === 'germination') {
        const onlyPlanet = (typeof document !== 'undefined' && document.getElementById)
            ? (document.getElementById('health-germination-only-planet')?.checked || false)
            : false;
        if (onlyPlanet) {
            val = res.planetGermination;
            date = res.planetGermDate;
        } else {
            const t = getTargetProviderData(res, 'germination', mode);
            val = t.val;
            date = t.date;
        }
    } else {
        const t = getTargetProviderData(res, type, mode);
        val = t.val;
        date = t.date;
    }

    if (val === undefined || val === null) val = '-';
    if (!date) date = '-';
    return { val, date, status: classifyHealthValue(type, val, mode) };
}

/**
 * Per-plot Overall Crop Health. Inside the germination window the plot is judged on
 * germination alone; once the window closes it is judged on the three satellite
 * indicators. When germination data was not loaded, the three indicators are used.
 */
/**
 * Is one indicator's reading still inside ITS OWN configured analysis window?
 *
 * The single rule used by everything that judges an indicator: the Overall roll-up,
 * the severity breakdown, the driving indicator and the Affected Indicators column.
 * They must agree — an indicator that is too old to count towards Overall must not be
 * reported as an affected indicator either, or the panel contradicts the verdict.
 *
 * A harvested plot keeps its last reading whatever its age, matching the card rule.
 * With no window map nothing is filtered, which keeps the pure functions testable.
 */
function indicatorWithinOwnWindow(res, type, date, windowDaysMap) {
    if (res && res.isHarvested === 'Yes') return true;
    if (!windowDaysMap) return true;
    const days = windowDaysMap[type];
    if (!days) return true;
    return isWithinAnalysisWindow(date, days);
}

function resolveOverallHealthForPlot(res, mode, germinationLoaded, windowDaysMap) {
    if (!res || mode !== HEALTH_MODE_V2) return { status: '-', date: '-', source: '-' };

    // Each contributor counts only while its OWN configured window is open: Crop Vigor
    // by the vigor window, germination by the germination window, and so on. Overall is
    // then just the aggregate of whatever is still in date. A harvested plot keeps its
    // last values, matching the card-level rule.
    const harvested = res.isHarvested === 'Yes';
    const inOwnWindow = (type, date) => indicatorWithinOwnWindow(res, type, date, windowDaysMap);

    // Rule 1 — during pre-germination nothing is considered, for the plot status as
    // well as for aggregation. The API can still score a pre-germination capture, so
    // this must be an explicit gate: without it the plot shows an indicator-derived
    // verdict it should not have. Checked before the germination window because
    // pre-germination is the earlier phase.
    if (getPreGerminationForMode(res, mode) === 'Yes') {
        return { status: '-', date: '-', source: 'Pre-Germination', contributors: [] };
    }

    if (germinationLoaded && res.inGerminationWindow === 'Yes') {
        const g = getHealthMetricForPlot(res, 'germination', mode);
        const gIn = inOwnWindow('germination', g.date);
        return {
            status: gIn ? getOverallHealthStatus([germinationToMetricStatus(g.val)]) : '-',
            date: g.date,
            source: 'Germination',
            // Germination is the 4th indicator, and inside the window it is the ONLY
            // live one: the three health indicators are not used at all.
            contributors: gIn ? ['germination'] : []
        };
    }

    const live = ['greenness', 'nitrogen', 'water']
        .map(t => ({ t, m: getHealthMetricForPlot(res, t, mode) }))
        .filter(x => inOwnWindow(x.t, x.m.date));
    const parts = live.map(x => x.m);
    // Contributors are the ones that actually carry a reading, which is what the
    // Affected Indicators column and the severity breakdown count.
    const liveTypes = live
        .filter(x => x.m && x.m.status !== '-' && x.m.status !== HEALTH_NO_DATA_FILTER)
        .map(x => x.t);
    const indicatorStatus = getOverallHealthStatus(parts.map(p => p.status));

    // Rules 3/4 — once the window has closed it is always health data WHEN AVAILABLE.
    // With no health data the plot keeps showing its germination verdict as the latest
    // known state until the next health capture arrives, rather than dropping to No Data.
    // The fallback is judged against the GERMINATION analysis window (tenant config, e.g.
    // 30 days), not the shorter indicator window — see renderHealthCategoryKPI.
    if (indicatorStatus === '-' && germinationLoaded) {
        const g = getHealthMetricForPlot(res, 'germination', mode);
        const gStatus = inOwnWindow('germination', g.date)
            ? getOverallHealthStatus([germinationToMetricStatus(g.val)])
            : '-';
        if (gStatus !== '-') {
            return { status: gStatus, date: g.date, source: OVERALL_SOURCE_GERM_FALLBACK, contributors: ['germination'] };
        }
    }

    const times = parts
        .map(p => new Date(p.date).getTime())
        .filter(t => !isNaN(t));
    const latest = times.length ? new Date(Math.max.apply(null, times)).toISOString() : '-';
    return {
        status: indicatorStatus,
        date: latest,
        source: 'Indicators',
        contributors: liveTypes
    };
}

/** The value shown in a base-table cell: a numeric mean in rawIndex mode, a status elsewhere. */
function formatHealthDisplayValue(type, val, mode) {
    if (mode === HEALTH_MODE_RAW) {
        if (val === undefined || val === null || val === '-' || isNaN(val)) return '-';
        return parseFloat(val).toFixed(3);
    }
    return classifyHealthValue(type, val, mode);
}

function getHealthDisplayColor(type, val, mode) {
    const status = classifyHealthValue(type, val, mode);
    if (type === 'overall') return getOverallHealthColor(status);
    if (type === 'germination') return getGerminationColor(status);
    if (mode === HEALTH_MODE_V2) return getCropMetricStatusColor(status);
    return getHealthStatusColor(status);
}

/** "normalVigor: 88.57%, moderateVigor: 0%" — shown as a cell tooltip in V2 mode. */
function formatMetricPctTooltip(pctObj) {
    if (!pctObj || typeof pctObj !== 'object') return '';
    return Object.keys(pctObj).map(k => `${k}: ${pctObj[k]}%`).join(', ');
}

/** Human label for a card type under the active mode (titles, banners, headers). */
function getHealthTypeLabel(type, mode) {
    if (type === 'overall') return 'Overall Health';
    if (type === 'germination') return 'Germination';
    if (mode === HEALTH_MODE_V2) {
        return type === 'greenness' ? 'Crop Vigor' : (type === 'nitrogen' ? 'Crop Nutrition' : 'Crop Water Status');
    }
    if (mode === HEALTH_MODE_RAW) {
        return type === 'greenness' ? 'NDVI' : (type === 'nitrogen' ? 'NDRE' : 'LSWI');
    }
    return type === 'greenness' ? 'Greenness' : (type === 'nitrogen' ? 'Nutrient' : 'Water Stress');
}

/**
 * A record only counts as V2 data when its cropMetrics[0] actually carries a verdict.
 * The API commonly returns `cropMetrics: [{}]` — an EMPTY object — for captures that
 * have not been scored yet. That is truthy, so a bare `cropMetrics[0]` check wrongly
 * treats those captures as observations and yields blank statuses.
 */
function hasV2Verdicts(record) {
    const m = record && record.metrics && record.metrics.cropMetrics && record.metrics.cropMetrics[0];
    if (!m) return false;
    return ['overallCropVigor', 'overallCropNutrition', 'overallCropWaterStatus']
        .some(k => m[k] !== undefined && m[k] !== null);
}

/** The pre-revamp cropMetrics shape (deviation categories). */
function hasLegacyDeviations(record) {
    const m = record && record.metrics && record.metrics.cropMetrics && record.metrics.cropMetrics[0];
    if (!m) return false;
    return ['plotDeviationNDVI', 'plotDeviationNDRE', 'plotDeviationLSWI']
        .some(k => m[k] !== undefined && m[k] !== null);
}

/** `trend` from the app card, mapped to our labels. */
/**
 * A "V1-only" plot has no Crop Health V2 data at all: no scored V2 capture of its own
 * and no app card (the "No card" rows). These are plots the revamp has not reached, so
 * they carry no V2 verdict to validate and only add noise to the base table.
 *
 * The app card is only consulted when the comparison feed was actually loaded —
 * otherwise every plot would look cardless and the filter would hide the whole table.
 */
/**
 * Base-table plot search. Matches the plot name or the CA ID, case-insensitively.
 *
 * A plain query is treated as ONE phrase, so "Zoom A 2" finds that plot rather than
 * every row containing "a" or "2". Use commas (or newlines) to OR several terms, which
 * is what a pasted list of plot names or CA IDs looks like.
 */
/**
 * Base-table status filters, one per column. Each holds an ARRAY of selected values;
 * an empty array means "All". Values within a column OR together, columns AND together.
 * Lives here rather than in the DOM because the table is re-rendered by innerHTML.
 */
var healthTableStatusFilters = {
    overall: [], greenness: [], nitrogen: [], water: [], germination: [],
    germWindow: [], preGermination: [], affectedCount: []
};

/** Which filter panel is open, so a re-render does not close it mid-selection. */
var healthOpenFilterPanel = '';

var HEALTH_NO_DATA_FILTER = 'No Data';

/**
 * Germination lifecycle columns. These are not statuses from `getHealthCategories`;
 * they describe where the plot sits in the germination timeline, which is what decides
 * whether its indicator readings are used at all.
 */
var HEALTH_LIFECYCLE_FILTERS = {
    germWindow: ['Open', 'Closed', 'No Window'],
    preGermination: ['Yes', 'No']
};

/**
 * How many indicators are driving the plot's status - the size of the Affected
 * Indicators column, without caring which ones. Germination counts as the 4th
 * indicator, so a germination-driven plot answers 1.
 */
var HEALTH_AFFECTED_COUNT_OPTIONS = ['0', '1', '2', '3'];

/** A filter value as an array, so a legacy single string still works. */
function toStatusFilterArray(val) {
    if (Array.isArray(val)) return val.filter(v => v !== '' && v !== null && v !== undefined);
    if (val === '' || val === null || val === undefined) return [];
    return [val];
}

/** A status as the filter compares it: every empty form collapses to 'No Data'. */
function normalizeFilterStatus(val) {
    if (val === undefined || val === null || val === '' || val === '-') return HEALTH_NO_DATA_FILTER;
    return val;
}

/**
 * The value a row shows for one filter column, under the active mode.
 *
 * For the three health indicators in V2 mode this is the status **as the dashboard
 * used it**, not the raw reading: an indicator that is not a contributor - suppressed
 * because the germination window is open, or stale against its own analysis window -
 * reports `No Data`. Filtering must follow the same health logic as the status itself,
 * or `Crop Vigor: Critical` returns plots whose Crop Vigor was never considered.
 * The raw per-provider readings stay visible in that plot's own column.
 */
function getRowStatusForFilter(res, type, mode) {
    if (!res) return HEALTH_NO_DATA_FILTER;
    if (type === 'germWindow') {
        // A window cannot exist without germination data, so '-' is "no window", a
        // distinct answer from "closed" - the plot never had one.
        if (res.inGerminationWindow === 'Yes') return 'Open';
        if (res.inGerminationWindow === 'No') return 'Closed';
        return 'No Window';
    }
    if (type === 'preGermination') {
        const v = getPreGerminationForMode(res, mode);
        return (v === 'Yes' || v === 'No') ? v : HEALTH_NO_DATA_FILTER;
    }
    if (type === 'affectedCount') {
        return String(getAffectedIndicators(res, mode).types.length);
    }
    if (type === 'overall') return normalizeFilterStatus(res.overallHealth);
    if (mode === HEALTH_MODE_V2 && ['greenness', 'nitrogen', 'water'].indexOf(type) !== -1) {
        if (getOverallContributors(res, mode).indexOf(type) === -1) return HEALTH_NO_DATA_FILTER;
        return normalizeFilterStatus(getContributorStatus(res, type, mode));
    }
    const m = getHealthMetricForPlot(res, type, mode);
    return normalizeFilterStatus(m && m.status);
}

/**
 * Status filters AND across columns and OR within a column, so a tester can ask for
 * e.g. Crop Vigor (Critical OR Sub-Optimal) AND germination window Open.
 */
function matchesStatusFilters(res, filters, mode) {
    if (!filters) return true;
    return Object.keys(filters).every(type => {
        const want = toStatusFilterArray(filters[type]);
        if (want.length === 0) return true;
        const have = getRowStatusForFilter(res, type, mode);
        return want.some(w => normalizeFilterStatus(w) === have);
    });
}

function filterResultsByStatus(results, filters, mode) {
    if (!Array.isArray(results)) return [];
    return results.filter(r => matchesStatusFilters(r, filters, mode));
}

/** How many COLUMNS are narrowing, not how many values are ticked. */
function countActiveStatusFilters(filters) {
    if (!filters) return 0;
    return Object.keys(filters).filter(k => toStatusFilterArray(filters[k]).length > 0).length;
}

/** Which columns offer a status filter, given the mode and what is on screen. */
function getStatusFilterTypes(mode, showGermination) {
    const types = (mode === HEALTH_MODE_V2) ? ['overall', 'greenness', 'nitrogen', 'water'] : ['greenness', 'nitrogen', 'water'];
    const withGerm = showGermination ? types.concat(['germination', 'germWindow']) : types;
    // The Affected Indicators column only exists in V2 mode, so its count filter does too.
    const withAffected = (mode === HEALTH_MODE_V2) ? withGerm.concat('affectedCount') : withGerm;
    return withAffected.concat('preGermination');
}

/** Every value one filter column offers, in the order it is shown. */
function getStatusFilterOptions(type, mode) {
    if (type === 'affectedCount') return HEALTH_AFFECTED_COUNT_OPTIONS.slice();
    if (HEALTH_LIFECYCLE_FILTERS[type]) return HEALTH_LIFECYCLE_FILTERS[type].slice();
    return getHealthCategories(type, mode).concat([HEALTH_NO_DATA_FILTER]);
}

/** Column heading for a filter. */
function getStatusFilterLabel(type, mode) {
    if (type === 'germWindow') return 'Germination Window';
    if (type === 'preGermination') return 'Pre-Germination';
    if (type === 'affectedCount') return 'Affected Indicators';
    return getHealthTypeLabel(type, mode);
}

/** Label for one option within a filter column. */
function getStatusFilterOptionLabel(type, mode, value) {
    if (type === 'affectedCount') return value === '0' ? 'None (0)' : `${value} indicator${value === '1' ? '' : 's'}`;
    if (type === 'germWindow') return value === 'No Window' ? 'No window' : `Window ${value.toLowerCase()}`;
    if (type === 'preGermination') return value === 'Yes' ? 'Yes (pre-germination)' : 'No';
    if (value === HEALTH_NO_DATA_FILTER) return HEALTH_NO_DATA_FILTER;
    return getHealthCategoryLabel(type, mode, value);
}

/** Tick or untick one value in one column. */
function handleHealthStatusFilterToggle(type, value, checked) {
    const cur = toStatusFilterArray(healthTableStatusFilters[type]).slice();
    const at = cur.indexOf(value);
    if (checked && at === -1) cur.push(value);
    if (!checked && at !== -1) cur.splice(at, 1);
    healthTableStatusFilters[type] = cur;
    if (currentHealthResults) renderHealthSatelliteTable(currentHealthResults);
}

/** Remember which panel is open, without re-rendering. */
function setHealthFilterPanelOpen(type, isOpen) {
    healthOpenFilterPanel = isOpen ? type : (healthOpenFilterPanel === type ? '' : healthOpenFilterPanel);
}

/** Clear one column back to All. */
function clearHealthStatusFilterColumn(type) {
    healthTableStatusFilters[type] = [];
    if (currentHealthResults) renderHealthSatelliteTable(currentHealthResults);
}

function clearHealthStatusFilters() {
    Object.keys(healthTableStatusFilters).forEach(k => { healthTableStatusFilters[k] = []; });
    if (currentHealthResults) renderHealthSatelliteTable(currentHealthResults);
}

function matchesPlotSearch(res, query) {
    if (!query || !String(query).trim()) return true;
    if (!res) return false;
    const raw = String(query).toLowerCase();
    const terms = (raw.indexOf(',') !== -1 || raw.indexOf('\n') !== -1)
        ? raw.split(/[,\n]+/).map(t => t.trim()).filter(Boolean)
        : [raw.trim()];
    if (terms.length === 0) return true;
    const haystack = `${res.plotName || ''} ${res.caId || ''}`.toLowerCase();
    return terms.some(t => haystack.indexOf(t) !== -1);
}

function filterResultsByPlotSearch(results, query) {
    if (!Array.isArray(results)) return [];
    return results.filter(r => matchesPlotSearch(r, query));
}

function isV1OnlyPlot(res, appLoaded) {
    if (!res) return false;
    if (res.metricsShape === 'v2') return false;
    if (appLoaded && res.appSummary && res.appSummary.overall && res.appSummary.overall !== '-') return false;
    return true;
}

function mapAppTrend(val) {
    if (val === undefined || val === null || val === '') return '-';
    const v = String(val).toUpperCase().trim();
    if (v === 'IMPROVING') return 'Improving';
    if (v === 'DETERIORATING') return 'Deteriorating';
    if (v === 'STABLE') return 'Stable';
    return '-';
}

/* ---------------------------------------------------------------------------
 * Phase 2 analytics: observation history, trend, severity breakdown,
 * driving indicator and affected indicators.
 * ------------------------------------------------------------------------- */

var HEALTH_SEVERITY_RANK = { 'Normal': 0, 'Moderate Stress': 1, 'High Stress': 2 };

/* ---------------------------------------------------------------------------
 * Trend, per "Crop health trend logic" (Pavan Reddy, 2026-12-29).
 *
 * Trend is NOT decided by the rolled-up Overall status. It compares the current
 * capture with the previous one in three stages, each used only when the one before
 * it is inconclusive:
 *   1. Critical count change      (how many indicators are Critical)
 *   2. Sub-Optimal count change
 *   3. Area severity change       (the fine-grained tie-breaker)
 *
 * There is NO tolerance band at stage 3: the sign of the change decides, and Stable
 * requires an exact tie. A tolerance of 1 used to sit here; it was never in the spec
 * and the application applies none (verified on caId 6020792, which the app calls
 * DETERIORATING on a mean severity change of +0.64).
 *
 * "Current" and "previous" are resolved PER INDICATOR, against that indicator's own
 * two most recent readings. Crop Water Status is Sentinel-only, so its capture days
 * differ from Planet-backed Crop Vigor / Crop Nutrition as a matter of course; taking
 * the previous CAPTURE DAY for every indicator alike would compare a carried-forward
 * water reading against itself and silently contribute a change of zero.
 * ------------------------------------------------------------------------- */

/**
 * Where each indicator's area breakdown lives, and which slice is bad / middling / good.
 *   severity = (bad + 0.5 x middling) / (bad + middling + good) x 100
 * The AREA object is preferred over the percentage one, as the spec asks; the ratio is
 * scale-invariant so both give the same number, but area is the source of record.
 */
var AREA_SEVERITY_SPEC = {
    greenness: { area: 'cropVigorArea', pct: 'cropVigor',
                 bad: 'lowVigor', mid: 'moderateVigor', good: 'normalVigor' },
    nitrogen:  { area: 'cropNutritionArea', pct: 'cropNutrition',
                 bad: 'severeDeficiency', mid: 'mildDeficiency', good: 'sufficientNutrition' },
    water:     { area: 'cropWaterStatusArea', pct: 'cropWaterStatus',
                 bad: 'severeWaterDeficit', mid: 'mildWaterDeficit', good: 'sufficientWater' }
};

function toFiniteNumber(v) {
    if (v === undefined || v === null || v === '') return 0;
    const n = Number(v);
    return isFinite(n) ? n : 0;
}

/** Area severity (0-100) for one indicator, or null when the plot has no area data. */
function computeAreaSeverity(cropMetricsObj, type) {
    const spec = AREA_SEVERITY_SPEC[type];
    if (!spec || !cropMetricsObj) return null;
    const src = cropMetricsObj[spec.area] || cropMetricsObj[spec.pct];
    if (!src || typeof src !== 'object') return null;
    const bad = toFiniteNumber(src[spec.bad]);
    const mid = toFiniteNumber(src[spec.mid]);
    const good = toFiniteNumber(src[spec.good]);
    const total = bad + mid + good;
    if (!(total > 0)) return null;
    return ((bad + 0.5 * mid) / total) * 100;
}

/**
 * Germination severity: yetToConfirm / (germinated + yetToConfirm) x 100.
 * Falls back to `100 - cropGerminationPerc`, which is the same quantity when the feed
 * carries only the germinated percentage.
 */
function computeGerminationSeverity(record) {
    const d = (record && record.data) ? record.data : record;
    if (!d || typeof d !== 'object') return null;
    const yet = d.yetToConfirm, germ = d.germinated;
    if (yet !== undefined || germ !== undefined) {
        const y = toFiniteNumber(yet), g = toFiniteNumber(germ);
        if (y + g > 0) return (y / (y + g)) * 100;
    }
    const perc = d.cropGerminationPerc;
    if (perc !== undefined && perc !== null && perc !== '' && isFinite(Number(perc))) {
        return 100 - Number(perc);
    }
    return null;
}

/** The indicators in play for a capture: germination alone during the germination stage. */
function trendIndicatorsFor(entry) {
    return (entry && entry.germinationStage) ? ['germination'] : ['greenness', 'nitrogen', 'water'];
}

function hasTrendReading(entry, type) {
    if (!entry) return false;
    const st = entry.statusByType ? entry.statusByType[type] : undefined;
    const sev = entry.severities ? entry.severities[type] : undefined;
    return (st !== undefined && st !== null && st !== '-') || (sev !== undefined && sev !== null);
}

/**
 * One indicator's reading on one history entry, tagged with the day it was actually
 * CAPTURED on — which is not the entry's own day when the value was carried forward.
 * Entries built before `readingDayByType` existed fall back to the entry day.
 */
function trendReadingAt(entry, type) {
    if (!hasTrendReading(entry, type)) return null;
    const st = entry.statusByType ? entry.statusByType[type] : undefined;
    const sev = entry.severities ? entry.severities[type] : undefined;
    const day = (entry.readingDayByType && entry.readingDayByType[type])
        ? entry.readingDayByType[type]
        : (entry.day || null);
    return { status: st, severity: (sev === undefined ? null : sev), day: day };
}

/**
 * The reading before `cur` for one indicator: the newest entry carrying a reading
 * captured on a DIFFERENT day. Scanning for a different day rather than simply taking
 * history[1] is what keeps Sentinel-only Crop Water Status honest — it reports on its
 * own cadence, so the previous capture day often carries the very same water reading.
 */
function previousTrendReading(history, type, cur) {
    for (let i = 1; i < history.length; i++) {
        const r = trendReadingAt(history[i], type);
        if (!r) continue;
        if (cur && r.day && cur.day && r.day === cur.day) continue;
        return r;
    }
    return null;
}

function countStatusAcross(readings, types, wanted) {
    return types.filter(t => readings[t] && readings[t].status === wanted).length;
}

/**
 * Trend for one plot: its latest reading of each indicator against that indicator's
 * own previous reading.
 *
 * Counts and severities are taken over the indicators that have BOTH a latest and an
 * earlier reading. An indicator present only once is not compared: counting it would
 * let a missing reading look like a recovery, since it drops out of the Critical count
 * and the plot would report Improving on no evidence.
 *
 * An indicator is never compared against itself. Crop Water Status comes only from
 * Sentinel, so it is routinely carried forward onto Planet capture days; pairing day N
 * with day N-1 would hand it the same reading twice and contribute a flat zero to the
 * severity change.
 */
function computeHealthTrend(history) {
    if (!Array.isArray(history) || history.length < 2) return '-';
    const cur = history[0];
    if (!cur) return '-';

    const types = trendIndicatorsFor(cur);
    const current = {}, previous = {};
    const compared = [];
    types.forEach(t => {
        const c = trendReadingAt(cur, t);
        if (!c) return;
        const p = previousTrendReading(history, t, c);
        if (!p) return;
        current[t] = c; previous[t] = p; compared.push(t);
    });
    if (compared.length === 0) return '-';   // NOT AVAILABLE

    const criticalChange = countStatusAcross(current, compared, 'Critical')
                         - countStatusAcross(previous, compared, 'Critical');
    if (criticalChange > 0) return 'Deteriorating';
    if (criticalChange < 0) return 'Improving';

    const subOptimalChange = countStatusAcross(current, compared, 'Sub-Optimal')
                           - countStatusAcross(previous, compared, 'Sub-Optimal');
    if (subOptimalChange > 0) return 'Deteriorating';
    if (subOptimalChange < 0) return 'Improving';

    // Last resort: the area severity of each indicator, averaged over those compared.
    // No tolerance band — the sign decides, and Stable means an exact tie.
    const withSeverity = compared.filter(t =>
        current[t].severity !== null && current[t].severity !== undefined &&
        previous[t].severity !== null && previous[t].severity !== undefined);
    if (withSeverity.length > 0) {
        const delta = withSeverity.reduce((sum, t) => sum + (current[t].severity - previous[t].severity), 0)
                    / withSeverity.length;
        if (delta > 0) return 'Deteriorating';
        if (delta < 0) return 'Improving';
    }
    return 'Stable';
}

/**
 * Per-observation Overall history, newest first, from the V2 record set.
 * Records are grouped by capture DAY; within a day Crop Vigor / Crop Nutrition prefer
 * Planet and Crop Water Status is Sentinel-only. A metric missing on a given day is
 * CARRIED FORWARD from the most recent earlier day that had it — which is what the
 * app's `fallback: true` flag represents on its own card.
 */
function buildHealthHistory(v2Records, harvestDateObj, limit, opts) {
    const germWindow = opts && opts.germWindow;
    const germRecords = (opts && Array.isArray(opts.germRecords)) ? opts.germRecords : [];
    const germEndDay = germWindow && germWindow.end ? utcDayKey(germWindow.end) : null;

    // Latest germination record on or before a given day — the reading in force then.
    const germinationAt = (dayKey) => {
        let best = null;
        germRecords.forEach(r => {
            const k = utcDayKey(r && r.date);
            if (!k || k > dayKey) return;
            if (!best || k > utcDayKey(best.date)) best = r;
        });
        return best;
    };

    const max = limit || 6;
    if (!Array.isArray(v2Records) || v2Records.length === 0) return [];

    const valid = v2Records.filter(r => {
        const b = r.metrics?.errorCodes?.boundaryMetrics;
        if (b === 'discarded' || b === 'cmk') return false;
        if (!hasV2Verdicts(r)) return false;
        // Rule 1 — a pre-germination capture is not an observation, even when scored.
        if (r.isPreGermination === true || r.isPreGermination === 'Yes') return false;
        if (harvestDateObj && r.capturedDateTime) {
            const d = new Date(r.capturedDateTime);
            if (!isNaN(d.getTime()) && d.getTime() > harvestDateObj.getTime()) return false;
        }
        return true;
    });
    if (valid.length === 0) return [];

    // Oldest first so carry-forward can accumulate
    valid.sort((a, b) => new Date(a.capturedDateTime).getTime() - new Date(b.capturedDateTime).getTime());

    const dayKeyOf = (r) => {
        const d = new Date(r.capturedDateTime);
        return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
    };

    const days = [];
    const byDay = {};
    valid.forEach(r => {
        const k = dayKeyOf(r);
        if (!k) return;
        if (!byDay[k]) { byDay[k] = []; days.push(k); }
        byDay[k].push(r);
    });

    let carry = { vigor: '-', nutrition: '-', water: '-' };
    let carrySev = { greenness: null, nitrogen: null, water: null };
    // The day each indicator's value was really captured on. It diverges from the
    // entry's own day whenever a value is carried forward, which for Sentinel-only
    // Crop Water Status is the normal case rather than an exception.
    let carryDay = { greenness: null, nitrogen: null, water: null };
    const history = [];

    days.forEach(day => {
        const recs = byDay[day];
        const planet = recs.find(r => r.provider === 'planet');
        const sentinel = recs.find(r => r.provider === 'sentinel2' || r.provider === 'sentinel');

        const readFrom = (rec, key) => {
            if (!rec) return '-';
            const m = rec.metrics.cropMetrics[0];
            return (m && m[key] !== undefined && m[key] !== null) ? m[key] : '-';
        };

        let vigor = readFrom(planet, 'overallCropVigor');
        if (vigor === '-') vigor = readFrom(sentinel, 'overallCropVigor');
        let nutrition = readFrom(planet, 'overallCropNutrition');
        if (nutrition === '-') nutrition = readFrom(sentinel, 'overallCropNutrition');
        const water = readFrom(sentinel, 'overallCropWaterStatus');

        const fallbacks = [];
        const readingDay = {
            greenness: vigor === '-' ? carryDay.greenness : day,
            nitrogen: nutrition === '-' ? carryDay.nitrogen : day,
            water: water === '-' ? carryDay.water : day
        };
        if (vigor === '-') { vigor = carry.vigor; if (vigor !== '-') fallbacks.push('vigor'); }
        if (nutrition === '-') { nutrition = carry.nutrition; if (nutrition !== '-') fallbacks.push('nutrition'); }
        let waterVal = water;
        if (waterVal === '-') { waterVal = carry.water; if (waterVal !== '-') fallbacks.push('water'); }
        carry = { vigor: vigor, nutrition: nutrition, water: waterVal };
        carryDay = { greenness: readingDay.greenness, nitrogen: readingDay.nitrogen, water: readingDay.water };

        // Area severities, read from the same record the status came from and carried
        // forward on the same rule, so status and severity never describe different days.
        const metricsOf = (rec) => (rec && rec.metrics && rec.metrics.cropMetrics) ? rec.metrics.cropMetrics[0] : null;
        const sevFrom = (type, primary, secondary) => {
            let v = computeAreaSeverity(metricsOf(primary), type);
            if (v === null && secondary) v = computeAreaSeverity(metricsOf(secondary), type);
            return v;
        };
        let sevVigor = sevFrom('greenness', planet, sentinel);
        let sevNutrition = sevFrom('nitrogen', planet, sentinel);
        let sevWater = sevFrom('water', sentinel, null);
        if (sevVigor === null) sevVigor = carrySev.greenness;
        if (sevNutrition === null) sevNutrition = carrySev.nitrogen;
        if (sevWater === null) sevWater = carrySev.water;
        carrySev = { greenness: sevVigor, nitrogen: sevNutrition, water: sevWater };

        // Germination stage: capture day on or before the window end. Only germination
        // counts then; vigor / nutrition / water are ignored for the trend.
        const inGermStage = !!(germEndDay && day <= germEndDay);
        const germRec = inGermStage ? germinationAt(day) : null;
        const germStatus = germRec ? germinationToMetricStatus(germRec.data && germRec.data.cropGermination) : '-';
        const germSeverity = germRec ? computeGerminationSeverity(germRec) : null;
        readingDay.germination = germRec ? utcDayKey(germRec.date) : null;

        const statuses = [vigor, nutrition, waterVal].map(formatCropMetricStatus);
        const statusByType = {
            greenness: formatCropMetricStatus(vigor),
            nitrogen: formatCropMetricStatus(nutrition),
            water: formatCropMetricStatus(waterVal),
            germination: germStatus
        };
        history.push({
            date: recs[recs.length - 1].capturedDateTime,
            day: day,
            status: getOverallHealthStatus(inGermStage ? [germStatus] : statuses),
            vigor: statusByType.greenness,
            nutrition: statusByType.nitrogen,
            water: statusByType.water,
            germination: germStatus,
            germinationStage: inGermStage,
            statusByType: statusByType,
            severities: {
                greenness: sevVigor, nitrogen: sevNutrition, water: sevWater,
                germination: germSeverity
            },
            readingDayByType: readingDay,
            criticalCount: statuses.filter(st => st === 'Critical').length,
            subOptimalCount: statuses.filter(st => st === 'Sub-Optimal').length,
            fallbacks: fallbacks
        });
    });

    return history.reverse().slice(0, max);
}

function getHealthTrendColor(trend) {
    if (trend === 'Improving') return '#10b981';
    if (trend === 'Deteriorating') return '#ef4444';
    if (trend === 'Stable') return 'var(--text-secondary)';
    return 'var(--text-secondary)';
}

function getHealthTrendIcon(trend) {
    if (trend === 'Improving') return '↗';
    if (trend === 'Deteriorating') return '↘';
    if (trend === 'Stable') return '→';
    return '·';
}

/**
 * The indicators that actually drove this plot's Overall verdict.
 *
 * Germination is the 4th indicator. Which indicators are live is decided ONCE, by
 * `resolveOverallHealthForPlot`, and stamped as `overallContributors`; reading it back
 * here is what stops the Affected Indicators column and the severity breakdown from
 * crediting readings the roll-up ignored — an out-of-window reading, or any health
 * reading at all while the germination window is open.
 */
function getOverallContributors(res, mode, windowDaysMap) {
    if (!res || mode !== HEALTH_MODE_V2) return [];
    if (Array.isArray(res.overallContributors)) return res.overallContributors;
    // Not decorated yet: derive from the same function, so the two can never diverge.
    const germLoaded = (res.inGerminationWindow && res.inGerminationWindow !== '-')
        || getHealthMetricForPlot(res, 'germination', mode).status !== '-';
    const o = resolveOverallHealthForPlot(res, mode, !!germLoaded, windowDaysMap);
    return o.contributors || [];
}

/** The status one contributor carries, germination mapped onto the indicator scale. */
function getContributorStatus(res, type, mode) {
    const m = getHealthMetricForPlot(res, type, mode);
    if (type === 'germination') return germinationToMetricStatus(m.val);
    return m.status;
}

/** The contributing indicator types currently at a given status for one plot. */
function getIndicatorsAtStatus(res, mode, wanted, windowDaysMap) {
    if (!res || mode !== HEALTH_MODE_V2) return [];
    return getOverallContributors(res, mode, windowDaysMap)
        .filter(t => getContributorStatus(res, t, mode) === wanted);
}

function getCriticalIndicators(res, mode, windowDaysMap) { return getIndicatorsAtStatus(res, mode, 'Critical', windowDaysMap); }
function getSubOptimalIndicators(res, mode, windowDaysMap) { return getIndicatorsAtStatus(res, mode, 'Sub-Optimal', windowDaysMap); }

/**
 * The indicator status that puts a plot in each Overall bucket. A bucket's severity
 * breakdown counts how many indicators sit at ITS driving status, so the same shape
 * reads sensibly for all three: 3/2/1 Critical for High Stress, 3/2/1 Sub-Optimal for
 * Moderate Stress, 3/2/1 Optimal for Normal.
 */
var OVERALL_DRIVING_STATUS = {
    'High Stress': 'Critical',
    'Moderate Stress': 'Sub-Optimal',
    'Normal': 'Optimal'
};

/**
 * The indicators that are CAUSING this plot's status - the ones at its bucket's driving
 * status, and only those.
 *
 * A High Stress plot is High Stress because something is Critical; a Sub-Optimal
 * reading alongside it is not what put it there, so listing it overstates the damage
 * and disagrees with the severity breakdown, which counts the driving status alone.
 * A Normal plot has nothing affected: `Optimal` is not an affliction.
 */
function getAffectedIndicators(res, mode, windowDaysMap) {
    const none = { types: [], status: '-' };
    if (!res || mode !== HEALTH_MODE_V2) return none;
    const driving = OVERALL_DRIVING_STATUS[res.overallHealth];
    if (!driving || driving === 'Optimal') return none;
    return { types: getIndicatorsAtStatus(res, mode, driving, windowDaysMap), status: driving };
}

/**
 * Plots in one Overall bucket, grouped by how many indicators sit at that bucket's
 * driving status (1 / 2 / 3), mirroring the app's Severity Breakdown.
 */
function getSeverityBreakdown(results, mode, overallStatus, windowDaysMap) {
    const bucket = overallStatus || 'High Stress';
    const wanted = OVERALL_DRIVING_STATUS[bucket];
    const out = { one: 0, two: 0, three: 0, total: 0, status: bucket, driving: wanted || '-' };
    if (!Array.isArray(results) || !wanted) return out;
    results.forEach(res => {
        if (res.overallHealth !== bucket) return;
        out.total++;
        const n = getIndicatorsAtStatus(res, mode, wanted, windowDaysMap).length;
        if (n >= 3) out.three++;
        else if (n === 2) out.two++;
        else if (n === 1) out.one++;
    });
    return out;
}

/**
 * Every bucket's breakdown, most severe FIRST. The panel leads with what needs
 * attention; OVERALL_HEALTH_CATEGORIES keeps its own order for the pie legend.
 */
function getAllSeverityBreakdowns(results, mode, windowDaysMap) {
    return OVERALL_HEALTH_CATEGORIES.slice().reverse().map(st => getSeverityBreakdown(results, mode, st, windowDaysMap));
}

/**
 * How many of the three indicators actually carry a status for this plot.
 *
 * Fewer than 3 is normal and not an error: Crop Water Status is Sentinel-only, so a
 * Planet-only plot has no water verdict, and an indicator outside its own analysis
 * window drops out too. `getOverallHealthStatus` ignores missing contributors rather
 * than treating them as stress, so a plot can be Normal on 2 optimal indicators and
 * one No Data. That verdict is weaker evidence than one drawn from all three, which is
 * why the panel reports it instead of leaving it to be discovered in the table.
 */
function getKnownIndicatorCount(res, mode, windowDaysMap) {
    if (!res || mode !== HEALTH_MODE_V2) return 0;
    return getOverallContributors(res, mode, windowDaysMap).length;
}

/**
 * Partial coverage means evidence is MISSING, so it applies only to a plot judged on
 * the health indicators. A germination-driven plot is judged on germination alone by
 * the phase rules, not for want of data, and flagging it here would read as a gap.
 */
function isPartialCoverage(res, mode, windowDaysMap) {
    const types = getOverallContributors(res, mode, windowDaysMap);
    if (types.indexOf('germination') !== -1) return false;
    return types.length > 0 && types.length < 3;
}

/** Plots in one bucket judged on fewer than three indicators. */
function countPartialCoverage(results, mode, overallStatus, windowDaysMap) {
    if (!Array.isArray(results)) return 0;
    return results.filter(r =>
        (!overallStatus || r.overallHealth === overallStatus) && isPartialCoverage(r, mode, windowDaysMap)).length;
}

/**
 * Does one plot belong in a severity cell? Used by both the panel counts and the
 * drill-down, so a cell and the table it opens can never disagree.
 */
function matchesSeverityCell(res, mode, overallStatus, count, windowDaysMap) {
    if (!res || res.overallHealth !== overallStatus) return false;
    const wanted = OVERALL_DRIVING_STATUS[overallStatus];
    if (!wanted) return false;
    const n = getIndicatorsAtStatus(res, mode, wanted, windowDaysMap).length;
    return count >= 3 ? n >= 3 : n === count;
}

/**
 * Which indicator drives the most stressed plots. Critical indicators on High Stress
 * plots are counted first; if there are none, Sub-Optimal indicators on Moderate
 * Stress plots are used instead, so the card still says something useful.
 */
function getDrivingIndicator(results, mode, windowDaysMap) {
    const none = { type: null, label: '-', plots: 0, pct: 0, basis: '-' };
    if (!Array.isArray(results) || mode !== HEALTH_MODE_V2) return none;

    const tally = (plots, picker) => {
        const counts = { greenness: 0, nitrogen: 0, water: 0, germination: 0 };
        plots.forEach(res => picker(res).forEach(t => { counts[t]++; }));
        const best = Object.keys(counts).reduce((a, b) => counts[b] > counts[a] ? b : a, 'greenness');
        return counts[best] > 0 ? { type: best, plots: counts[best] } : null;
    };

    const high = results.filter(r => r.overallHealth === 'High Stress');
    let hit = tally(high, r => getCriticalIndicators(r, mode, windowDaysMap));
    let basis = 'Critical indicators on High Stress plots';
    let pool = high;

    if (!hit) {
        const moderate = results.filter(r => r.overallHealth === 'Moderate Stress');
        hit = tally(moderate, r => getSubOptimalIndicators(r, mode, windowDaysMap));
        basis = 'Sub-Optimal indicators on Moderate Stress plots';
        pool = moderate;
    }
    if (!hit) return none;

    return {
        type: hit.type,
        label: getHealthTypeLabel(hit.type, mode),
        plots: hit.plots,
        pct: pool.length > 0 ? Math.round((hit.plots / pool.length) * 100) : 0,
        basis: basis,
        // What the count actually measures, so the drill-down can reproduce it exactly
        indicatorStatus: basis.indexOf('Critical') === 0 ? 'Critical' : 'Sub-Optimal',
        overallStatus: basis.indexOf('Critical') === 0 ? 'High Stress' : 'Moderate Stress'
    };
}

/** Improving / Deteriorating / Stable counts across plots. */
/**
 * Plots eligible for the panel's overall Trend: those that currently HAVE an Overall
 * verdict.
 *
 * A trend is computed from `healthHistory`, which `buildHealthHistory` builds without
 * applying any analysis window. So a plot whose last capture is 40 days old has no
 * Overall verdict (its indicators fell out of their windows) yet still carries a trend
 * from stale history. Counting those made the Trend totals exceed Plots Analyzed and
 * reported movement for plots the dashboard is otherwise ignoring.
 */
function getTrendEligibleResults(results) {
    if (!Array.isArray(results)) return [];
    return results.filter(r => r && r.overallHealth && r.overallHealth !== '-');
}

/**
 * THE one place trend counts are derived, for any scope. Every trend row on the
 * dashboard goes through it, so a bucket's row and the all-plots row can never be
 * built on different populations.
 *
 *   options.overallStatus  limit to one Overall bucket ('High Stress', ...)
 *   options.requireVerdict drop plots with no current Overall verdict
 *
 * Returns the counts plus `total` (plots in scope), `counted` (those with a known
 * trend) and `excluded` (dropped by requireVerdict), so a caller can always explain
 * its own numbers instead of leaving a gap between them and the plot count.
 */
function buildHealthTrendSummary(results, options) {
    const opts = options || {};
    const all = Array.isArray(results) ? results : [];
    const pool = opts.requireVerdict ? getTrendEligibleResults(all) : all;
    const scoped = opts.overallStatus
        ? pool.filter(r => r && r.overallHealth === opts.overallStatus)
        : pool;
    const counts = summarizeHealthTrend(scoped);
    counts.total = scoped.length;
    counts.counted = counts.improving + counts.deteriorating + counts.stable;
    counts.excluded = all.length - pool.length;
    counts.overallStatus = opts.overallStatus || '';
    counts.requireVerdict = !!opts.requireVerdict;
    return counts;
}

function summarizeHealthTrend(results, overallStatus) {
    const out = { improving: 0, deteriorating: 0, stable: 0, unknown: 0 };
    if (!Array.isArray(results)) return out;
    results.forEach(res => {
        if (overallStatus && res.overallHealth !== overallStatus) return;
        const t = res.healthTrend || '-';
        if (t === 'Improving') out.improving++;
        else if (t === 'Deteriorating') out.deteriorating++;
        else if (t === 'Stable') out.stable++;
        else out.unknown++;
    });
    return out;
}

/* ---------------------------------------------------------------------------
 * App comparison layer: the analytics plot-summary card, shown side by side with
 * our own computation so mismatches are visible without leaving the dashboard.
 * Read-only — it never feeds our KPIs.
 * ------------------------------------------------------------------------- */

/** `stressStatus` / `cropHealthTierName` mapped onto our Overall scale. */
function mapAppStressStatus(val) {
    if (val === undefined || val === null || val === '') return '-';
    const v = String(val).toUpperCase().trim().replace(/[\s_-]/g, '');
    if (v === 'NORMAL') return 'Normal';
    if (v === 'MODERATE' || v === 'MODERATESTRESS') return 'Moderate Stress';
    if (v === 'HIGH' || v === 'HIGHSTRESS') return 'High Stress';
    return '-';
}

/** Our card type -> the app's metricType. */
function appMetricTypeFor(type) {
    if (type === 'greenness') return 'VIGOR';
    if (type === 'nitrogen') return 'NUTRITION';
    if (type === 'water') return 'WATER_STATUS';
    if (type === 'germination') return 'GERMINATION';
    return null;
}

/** Flattens the plot-summary payload into the fields the base table renders. */
function extractAppPlotSummary(json) {
    if (!json || typeof json !== 'object') return null;
    const card = json.card || null;
    const metrics = {};
    if (card && Array.isArray(card.metrics)) {
        card.metrics.forEach(m => {
            if (!m || !m.metricType) return;
            metrics[m.metricType] = {
                status: m.metricStatus || '-',
                provider: m.provider || '-',
                date: m.captureDateTime || '-',
                pct: m.cropMetricsData || null,
                normalizedSeverity: (m.normalizedSeverity === undefined || m.normalizedSeverity === null) ? '-' : m.normalizedSeverity,
                cloudPercentage: (m.cloudPercentage === undefined || m.cloudPercentage === null) ? '-' : m.cloudPercentage,
                // true when the metric was carried over from an older health card
                fallback: m.fallback === true
            };
        });
    }
    return {
        overall: mapAppStressStatus(card && (card.stressStatus || card.cropHealthTierName)),
        overallRaw: card ? (card.stressStatus || '-') : '-',
        tierName: card ? (card.cropHealthTierName || '-') : '-',
        captureDate: card ? (card.captureDateTime || '-') : '-',
        trend: card ? (card.trend || '-') : '-',
        criticalScore: (card && card.criticalScore !== undefined && card.criticalScore !== null) ? card.criticalScore : '-',
        areaSeverity: (card && card.areaSeverity !== undefined && card.areaSeverity !== null) ? card.areaSeverity : '-',
        previousStatus: mapAppStressStatus(json.previousStressStatus),
        previousDate: json.previousCaptureDateTime || '-',
        cropStageName: json.cropStageName || '-',
        harvestWindowStartDate: json.harvestWindowStartDate || '-',
        harvestWindowEndDate: json.harvestWindowEndDate || '-',
        metrics: metrics
    };
}

/**
 * Compares our Overall Crop Health with the app's. Returns 'Match', 'Mismatch', or
 * '-' when either side has nothing to compare (never counted as a mismatch).
 */
function compareHealthToApp(ourOverall, appOverall) {
    const a = (ourOverall && ourOverall !== '-') ? ourOverall : null;
    const b = (appOverall && appOverall !== '-') ? appOverall : null;
    if (!a || !b) return '-';
    return a === b ? 'Match' : 'Mismatch';
}

/** Per-indicator agreement: our status vs the app's metricStatus for the same metric. */
function compareIndicatorToApp(ourStatus, appMetric) {
    if (!appMetric || !appMetric.status || appMetric.status === '-') return '-';
    const appStatus = formatCropMetricStatus(appMetric.status);
    if (!ourStatus || ourStatus === '-' || appStatus === '-') return '-';
    return ourStatus === appStatus ? 'Match' : 'Mismatch';
}

/** Tally of Match / Mismatch / not-comparable across the rendered rows. */
function summarizeAppComparison(results, mode) {
    const out = { match: 0, mismatch: 0, notComparable: 0, total: 0 };
    if (!Array.isArray(results)) return out;
    results.forEach(res => {
        if (!res.appSummary) return;
        out.total++;
        const v = compareHealthToApp(res.overallHealth, res.appSummary.overall);
        if (v === 'Match') out.match++;
        else if (v === 'Mismatch') out.mismatch++;
        else out.notComparable++;
    });
    return out;
}

/** Stamps overallHealth / overallDate / overallSource / healthTrend before rendering. */
function decorateOverallHealth(results, mode, germinationLoaded, windowDaysMap) {
    if (!Array.isArray(results)) return results;
    const windows = windowDaysMap || ((mode === HEALTH_MODE_V2 && typeof document !== 'undefined')
        ? buildHealthWindowDaysMap() : null);
    results.forEach(res => {
        const o = resolveOverallHealthForPlot(res, mode, germinationLoaded, windows);
        res.overallHealth = o.status;
        res.overallDate = o.date;
        res.overallSource = o.source;
        res.overallContributors = o.contributors || [];
        res.healthTrend = (mode === HEALTH_MODE_V2) ? computeHealthTrend(res.healthHistory) : '-';
    });
    return results;
}

/**
 * Results eligible for KPI aggregation: drops harvested plots unless includeHarvested is set,
 * and always drops plots whose latest satellite record is pre-germination.
 */
function getHealthKpiResults(results, includeHarvested, mode) {
    if (!Array.isArray(results)) return [];
    return results.filter(r => (includeHarvested || r.isHarvested !== 'Yes') && getPreGerminationForMode(r, mode) !== 'Yes');
}

/**
 * Pre-germination comes from whichever satellite feed the active mode reads: the v2
 * endpoint in Crop Health V2 mode, the v1 endpoint otherwise. Falls back to the v1
 * value when v2 data was not loaded.
 */
function getPreGerminationForMode(res, mode) {
    if (!res) return '-';
    if (mode === HEALTH_MODE_V2 && res.isPreGerminationV2 && res.isPreGerminationV2 !== '-') {
        return res.isPreGerminationV2;
    }
    return res.isPreGermination;
}

function getPrEnabledPlots() {
    if (typeof window !== 'undefined' && window.verifiedHealthPlots && Array.isArray(window.verifiedHealthPlots)) {
        return window.verifiedHealthPlots;
    }
    return [];
}

/**
 * Pulls every display mode's fields off one satellite record in a single pass:
 * raw index means, legacy deviations, and the Crop Health V2 verdicts + percentage splits.
 */
function extractRecordValues(record) {
    const stats = record.metrics?.statistics || null;
    const m = record.metrics?.cropMetrics?.[0] || null;
    const pick = (obj, key) => (obj && obj[key] !== undefined && obj[key] !== null) ? obj[key] : '-';
    return {
        date: record.capturedDateTime,
        // Raw index means (rawIndex mode)
        ndvi: stats && stats.ndvi ? stats.ndvi.mean : '-',
        ndre: stats && stats.ndre ? stats.ndre.mean : '-',
        lswi: stats && stats.lswi ? stats.lswi.mean : '-',
        // Historical deviations (legacy mode)
        greenness: pick(m, 'plotDeviationNDVI'),
        nitrogen: pick(m, 'plotDeviationNDRE'),
        waterStress: pick(m, 'plotDeviationLSWI'),
        // Crop Health V2 verdicts + their percentage splits
        vigor: pick(m, 'overallCropVigor'),
        nutrition: pick(m, 'overallCropNutrition'),
        waterStatus: pick(m, 'overallCropWaterStatus'),
        vigorPct: m && m.cropVigor ? m.cropVigor : null,
        nutritionPct: m && m.cropNutrition ? m.cropNutrition : null,
        waterPct: m && m.cropWaterStatus ? m.cropWaterStatus : null,
        hasData: !!((stats && stats.ndvi) || m)
    };
}

/**
 * Crop Health V2 selection over a record set. V2 verdicts come from the
 * `/plot-risk/v2/satellite` endpoint; v1 still returns the OLD cropMetrics shape.
 * Picks the latest record that actually CARRIES cropMetrics, independently for the
 * latest Planet record, the latest Sentinel record, the PL record and the
 * Sentinel-only PL Crop Water Status record, and reports which shape the data is in.
 */
function extractV2Selections(records, harvestDateObj, caIdForLog) {
    const empty = { planetV2: null, sentinelV2: null, plV2: null, plWaterV2: null, plWaterV2Date: '-', metricsShape: 'none', scoredObservations: 0, preGerminationV2: '-' };
    if (!Array.isArray(records) || records.length === 0) return empty;

    const validRecords = records.filter(record => {
        const boundaryStatus = record.metrics?.errorCodes?.boundaryMetrics;
        if (boundaryStatus === 'discarded' || boundaryStatus === 'cmk') return false;
        if (harvestDateObj && record.capturedDateTime) {
            const d = new Date(record.capturedDateTime);
            if (!isNaN(d.getTime()) && d.getTime() > harvestDateObj.getTime()) return false;
        }
        return true;
    });
    if (validRecords.length === 0) return empty;

    validRecords.sort((a, b) => {
        const tA = new Date(a.capturedDateTime).getTime();
        const tB = new Date(b.capturedDateTime).getTime();
        if (tA !== tB) return tB - tA;
        return (b.provider === 'planet' ? 1 : 0) - (a.provider === 'planet' ? 1 : 0);
    });

    const getCalendarDay = (dateStr) => {
        if (!dateStr || dateStr === '-') return '';
        const d = new Date(dateStr);
        return isNaN(d.getTime()) ? '' : d.toDateString();
    };

    const metricRecords = validRecords.filter(hasV2Verdicts);

    let planetV2 = null, sentinelV2 = null;
    for (const record of metricRecords) {
        if (record.provider === 'planet' && !planetV2) planetV2 = extractRecordValues(record);
        if ((record.provider === 'sentinel2' || record.provider === 'sentinel') && !sentinelV2) sentinelV2 = extractRecordValues(record);
        if (planetV2 && sentinelV2) break;
    }

    let plV2 = null;
    if (metricRecords.length > 0) {
        const latestDay = getCalendarDay(metricRecords[0].capturedDateTime);
        const cands = metricRecords.filter(r => getCalendarDay(r.capturedDateTime) !== latestDay);
        if (cands.length > 0) {
            plV2 = extractRecordValues(cands[0]);
            plV2.provider = cands[0].provider === 'planet' ? 'Planet' : 'Sentinel';
        }
    }

    const sentinelMetricRecords = metricRecords.filter(r => r.provider === 'sentinel2' || r.provider === 'sentinel');
    let plWaterV2 = null, plWaterV2Date = '-';
    if (sentinelMetricRecords.length > 0) {
        const latestDay = getCalendarDay(sentinelMetricRecords[0].capturedDateTime);
        const cands = sentinelMetricRecords.filter(r => getCalendarDay(r.capturedDateTime) !== latestDay);
        if (cands.length > 0) {
            plWaterV2 = extractRecordValues(cands[0]);
            plWaterV2Date = cands[0].capturedDateTime;
        }
    }

    // Which cropMetrics shape is this plot's data actually in?
    //   v2     -> at least one capture carries overallCrop* verdicts
    //   legacy -> only the pre-revamp plotDeviation* categories
    //   empty  -> cropMetrics present but an empty object (capture not scored yet)
    //   none   -> no cropMetrics at all
    let metricsShape = 'none';
    if (metricRecords.length > 0) {
        metricsShape = 'v2';
    } else if (validRecords.some(hasLegacyDeviations)) {
        metricsShape = 'legacy';
        console.warn(`[Health V2] Plot ${caIdForLog}: cropMetrics present but in the OLD shape (no overallCrop* verdicts). V2 columns will show "-".`);
    } else if (validRecords.some(r => r.metrics && r.metrics.cropMetrics && r.metrics.cropMetrics[0])) {
        metricsShape = 'empty';
        console.warn(`[Health V2] Plot ${caIdForLog}: ${validRecords.length} valid record(s), all with EMPTY cropMetrics ({}) — no capture has been scored yet.`);
    } else {
        console.warn(`[Health V2] Plot ${caIdForLog}: ${validRecords.length} valid record(s), none carrying cropMetrics.`);
    }

    const scoredObservations = metricRecords.length;

    return {
        planetV2, sentinelV2, plV2, plWaterV2, plWaterV2Date, metricsShape, scoredObservations,
        preGerminationV2: getLatestPreGerminationStatus(validRecords)
    };
}

/**
 * Pure satellite extraction: filters invalid/post-harvest records, sorts DESC, then
 * resolves the latest Planet/Sentinel records, the PL records, the V2 (cropMetrics)
 * selections and the pre-germination flag. Exported so it can be regression-tested
 * against real API payloads without a browser.
 */
function extractSatelliteResult(records, harvestDateObj, caIdForLog, v2Records) {
    if (!Array.isArray(records)) return null;
    // 1. Filter out invalid/cmk records and post-harvest records
    const validRecords = records.filter(record => {
        const boundaryStatus = record.metrics?.errorCodes?.boundaryMetrics;
        if (boundaryStatus === 'discarded' || boundaryStatus === 'cmk') return false;

        if (harvestDateObj && record.capturedDateTime) {
            const recordDateObj = new Date(record.capturedDateTime);
            if (!isNaN(recordDateObj.getTime()) && recordDateObj.getTime() > harvestDateObj.getTime()) {
                return false;
            }
        }
        return true;
    });

    // 2. Sort DESC with priority to Planet on tie
    validRecords.sort((a, b) => {
        const tA = new Date(a.capturedDateTime).getTime();
        const tB = new Date(b.capturedDateTime).getTime();
        if (tA !== tB) {
            return tB - tA; // DESC
        }
        // Planet priority on tie
        const pA = a.provider === 'planet' ? 1 : 0;
        const pB = b.provider === 'planet' ? 1 : 0;
        return pB - pA;
    });

    // 3. Extract the latest Planet and Sentinel records.
    // Every mode's fields are pulled in a single pass so switching the
    // display mode later is a pure re-render with no second API call.

    let planetData = null, sentinelData = null;
    for (const record of validRecords) {
        if (record.provider === 'planet' && !planetData) {
            const v = extractRecordValues(record);
            if (v.hasData) planetData = v;
        }
        if ((record.provider === 'sentinel2' || record.provider === 'sentinel') && !sentinelData) {
            const v = extractRecordValues(record);
            if (v.hasData) sentinelData = v;
        }
        if (planetData && sentinelData) break;
    }

    // Helper to get calendar day (e.g. "Mon Aug 10 2026")
    const getCalendarDay = (dateStr) => {
        if (!dateStr || dateStr === '-') return '';
        const d = new Date(dateStr);
        return isNaN(d.getTime()) ? '' : d.toDateString();
    };

    // 3b. Crop Health V2 selection. The V2 verdicts live on a DIFFERENT endpoint
    // (/plot-risk/v2/satellite); v1 still returns the old cropMetrics shape. When the
    // caller supplies v2Records we read those, otherwise we fall back to this record set.
    const v2 = extractV2Selections(Array.isArray(v2Records) ? v2Records : records, harvestDateObj, caIdForLog);
    const planetV2 = v2.planetV2, sentinelV2 = v2.sentinelV2, plV2 = v2.plV2;
    const plWaterV2 = v2.plWaterV2, plWaterV2Date = v2.plWaterV2Date;
    const metricsShape = v2.metricsShape, preGerminationV2 = v2.preGerminationV2;
    const scoredObservations = v2.scoredObservations;

    // 4. Extract the PL record (for Greenness & Nitrogen)
    // Must be strictly from a previous calendar day than the overall latest record (validRecords[0])
    let plData = null;
    if (validRecords.length > 0) {
        const latestDay = getCalendarDay(validRecords[0].capturedDateTime);
        const plCandidates = validRecords.filter(r => getCalendarDay(r.capturedDateTime) !== latestDay);
        
        if (plCandidates.length > 0) {
            const rec = plCandidates[0];
            plData = extractRecordValues(rec);
            plData.provider = rec.provider === 'planet' ? 'Planet' : 'Sentinel';
        }
    }

    // 5. Extract PL Water Stress from a previous Sentinel capture day (since LSWI is Sentinel-only)
    // Must be strictly from a previous calendar day than the latest Sentinel record (sentinelRecords[0])
    const sentinelRecords = validRecords.filter(r => r.provider === 'sentinel2' || r.provider === 'sentinel');
    let plWater = null;
    let plWaterDateVal = '-';
    if (sentinelRecords.length > 0) {
        const latestSentinelDay = getCalendarDay(sentinelRecords[0].capturedDateTime);
        const plSentinelCandidates = sentinelRecords.filter(r => getCalendarDay(r.capturedDateTime) !== latestSentinelDay);

        if (plSentinelCandidates.length > 0) {
            const secSentinel = plSentinelCandidates[0];
            plWaterDateVal = secSentinel.capturedDateTime;
            plWater = extractRecordValues(secSentinel);
        }
    }
    if (plData) {
        plData.waterStress = plWater ? plWater.waterStress : '-';
        plData.lswi = plWater ? plWater.lswi : '-';
        plData.waterStatus = plWater ? plWater.waterStatus : '-';
        plData.waterDate = plWaterDateVal;
    }

    // 6. Pre-Germination: check only the latest valid record (older ones are implied)
    const preGermination = getLatestPreGerminationStatus(validRecords);

    return { planetData, sentinelData, plData, preGermination, planetV2, sentinelV2, plV2, plWaterV2, plWaterV2Date, metricsShape, scoredObservations, preGerminationV2 };
}

/**
 * Main entry point to load Health Data
 */
async function handleLoadHealthData() {
    if (typeof selectedProjectIds !== 'undefined' && selectedProjectIds.length === 0) {
        alert("Please select at least one project first.");
        return;
    }

    const targetPlots = getPrEnabledPlots();
    if (targetPlots.length === 0) {
        if (typeof plotsData !== 'undefined' && plotsData.length > 0) {
            alert("No Plot Risk-enabled plots found for the selected project(s). Health data is only loaded for plots with PR enabled.");
        } else {
            alert("Please click '🔍 Verify & Load Plots' first to identify compatible plots.");
        }
        return;
    }

    const loadHealthBtn = document.getElementById('load-health-data-btn');
    const healthInfo = document.getElementById('health-info');
    const healthStatus = document.getElementById('health-status');
    const healthCardsContainer = document.getElementById('health-cards-container');
    const healthEmptyState = document.getElementById('health-empty-state');
    
    const legacyHealthContent = document.getElementById('legacy-health-content');
    if (legacyHealthContent) legacyHealthContent.classList.remove('hidden');

    const baseUrl = getServerUrl();

    // Loading State
    if (loadHealthBtn) {
        loadHealthBtn.disabled = true;
        loadHealthBtn.innerHTML = '⌛ Loading Health Data...';
        loadHealthBtn.style.opacity = '0.7';
    }
    
    if (healthInfo) healthInfo.classList.remove('hidden');
    if (healthStatus) {
        healthStatus.textContent = "Analyzing " + targetPlots.length + " Plot Risk-Enabled plots...";
        healthStatus.style.color = "var(--primary-color)";
    }

    const healthResults = [];
    const BATCH_SIZE = 5;

    const satBase = getEnvironmentBaseUrl(currentEnvironment);
    const isProxy = satBase.includes('localhost') || satBase.includes('127.0.0.1') || satBase.includes('/api/user-aggregate');

    async function processPlotHealth(plot) {
        try {
            const sUrl = `${baseUrl}/api/user-aggregate/sustainability?environment=${encodeURIComponent(currentEnvironment)}&caIds=${encodeURIComponent(plot.caId)}`;
            const satUrl = isProxy 
                ? `${satBase}/api/user-aggregate/satellite?environment=${encodeURIComponent(currentEnvironment)}&sortBy=capturedDateTime&orderBy=DESC&size=30&caIds=${plot.caId}`
                : `${satBase}/services/farm/api/plot-risk/satellite?sortBy=capturedDateTime&orderBy=DESC&size=30&caIds=${plot.caId}`;

            const loadGermCheckbox = document.getElementById('health-load-germination-checkbox');
            const shouldLoadGerm = getHealthDisplayMode() !== HEALTH_MODE_RAW && loadGermCheckbox && loadGermCheckbox.checked;

            // Crop Health V2 verdicts live on a different endpoint (plot-risk/v2/satellite).
            // Fetched alongside v1 when requested, so switching display mode stays a re-render.
            const loadV2Checkbox = document.getElementById('health-load-v2-satellite-checkbox');
            const shouldLoadV2 = !!(loadV2Checkbox && loadV2Checkbox.checked);
            const satV2Url = isProxy
                ? `${satBase}/api/user-aggregate/satellite-v2?environment=${encodeURIComponent(currentEnvironment)}&sortBy=capturedDateTime&orderBy=ASC&size=1000&caIds=${plot.caId}`
                : `${satBase}/services/farm/api/plot-risk/v2/satellite?sortBy=capturedDateTime&orderBy=ASC&size=1000&caIds=${plot.caId}`;

            // App plot-summary card (comparison only — never feeds our KPIs)
            const loadAppCheckbox = document.getElementById('health-load-app-summary-checkbox');
            const shouldLoadApp = !!(loadAppCheckbox && loadAppCheckbox.checked);
            const appUrl = `${baseUrl}/api/user-aggregate/crop-health-summary?environment=${encodeURIComponent(currentEnvironment)}&caId=${encodeURIComponent(plot.caId)}`;
            let appSummary = null;
            const appPromise = shouldLoadApp
                ? fetch(appUrl, { headers: { 'Authorization': `Bearer ${authToken}`, 'ngrok-skip-browser-warning': 'true' } })
                    .then(r => (r.ok && r.status !== 204) ? r.json() : null)
                    .then(j => { appSummary = extractAppPlotSummary(j); })
                    .catch(e => { console.error(`[Health Compare] Plot ${plot.caId}: plot-summary fetch failed`, e); })
                : Promise.resolve();

            let satV2Records = null;
            const satV2Promise = shouldLoadV2
                ? fetch(satV2Url, { headers: { 'Authorization': `Bearer ${authToken}`, 'ngrok-skip-browser-warning': 'true' } })
                    .then(r => (r.ok && r.status !== 204) ? r.json() : null)
                    .then(j => { satV2Records = (j && j.records) ? j.records : null; })
                    .catch(e => { console.error(`[Health V2] Plot ${plot.caId}: v2 satellite fetch failed`, e); })
                : Promise.resolve();

            let sResp, satResp, gResp;
            let gData = { records: [] };

            if (shouldLoadGerm) {
                const germUrl = `${baseUrl}/api/user-aggregate/germination?environment=${encodeURIComponent(currentEnvironment)}&caIds=${plot.caId}`;
                [sResp, satResp, gResp] = await Promise.all([
                    fetch(sUrl, { headers: { 'Authorization': `Bearer ${authToken}`, 'ngrok-skip-browser-warning': 'true' } }),
                    fetch(satUrl, { headers: { 'Authorization': `Bearer ${authToken}`, 'ngrok-skip-browser-warning': 'true' } }),
                    fetch(germUrl, { headers: { 'Authorization': `Bearer ${authToken}`, 'ngrok-skip-browser-warning': 'true' } })
                ]);
                if (gResp.ok) {
                    try {
                        gData = await gResp.json();
                    } catch (e) {
                        console.error('Failed to parse germination data:', e);
                    }
                }
            } else {
                [sResp, satResp] = await Promise.all([
                    fetch(sUrl, { headers: { 'Authorization': `Bearer ${authToken}`, 'ngrok-skip-browser-warning': 'true' } }),
                    fetch(satUrl, { headers: { 'Authorization': `Bearer ${authToken}`, 'ngrok-skip-browser-warning': 'true' } })
                ]);
            }

            // Handle Sustainability
            let sData = {};
            if (sResp.ok && sResp.status !== 204) {
                const tempData = await sResp.json();
                sData = Array.isArray(tempData) ? (tempData[0] || {}) : tempData;
                if (window.sustainabilityCache) window.sustainabilityCache[plot.caId] = sData;
            }

            const rawHarvestDate = sData.harvestDate || null;
            const harvestDateObj = rawHarvestDate ? new Date(rawHarvestDate) : null;
            if (harvestDateObj && !isNaN(harvestDateObj.getTime())) {
                harvestDateObj.setHours(23, 59, 59, 999);
            }

            // Handle Satellite
            await Promise.all([satV2Promise, appPromise]);

            let satResult = null;
            if (satResp.ok) {
                const result = await satResp.json();
                if (result && result.records) {
                    satResult = extractSatelliteResult(result.records, harvestDateObj, plot.caId, satV2Records);
                }
            } else if (satV2Records) {
                // v1 failed but v2 came back — still render the V2 columns
                satResult = extractSatelliteResult(satV2Records, harvestDateObj, plot.caId, satV2Records);
            }

            // Handle Germination records
            let planetGerm = null, sentinelGerm = null, plGerm = null;
            let germWindow = null;
            let germRecordsForTrend = [];
            if (shouldLoadGerm && gData && gData.records) {
                const getCalendarDay = (dateStr) => {
                    if (!dateStr || dateStr === '-') return '';
                    const d = new Date(dateStr);
                    return isNaN(d.getTime()) ? '' : d.toDateString();
                };

                const validGermRecords = gData.records.filter(record => {
                    if (harvestDateObj && record.date) {
                        const recordDateObj = new Date(record.date);
                        if (!isNaN(recordDateObj.getTime()) && recordDateObj.getTime() > harvestDateObj.getTime()) {
                            return false;
                        }
                    }
                    return true;
                });

                // Germination analysis window (Planet-only, latest record) — drives the
                // "other indicators are not used until the window closes" rule.
                // Resolved from the SAME harvest-filtered record set as the germination
                // verdict: the window is an attribute OF a germination record, so it must
                // never outlive the record it came from. Reading it from the raw set let a
                // plot harvested before its window closed report inGerminationWindow 'Yes'
                // with no verdict to judge, producing a silent '-'.
                germWindow = resolveGerminationWindow(validGermRecords);
                germRecordsForTrend = validGermRecords;

                validGermRecords.sort((a, b) => {
                    const tA = new Date(a.date).getTime();
                    const tB = new Date(b.date).getTime();
                    if (tA !== tB) {
                        return tB - tA;
                    }
                    const pA = (a.provider || '').toLowerCase() === 'planet' ? 1 : 0;
                    const pB = (b.provider || '').toLowerCase() === 'planet' ? 1 : 0;
                    return pB - pA;
                });

                for (const record of validGermRecords) {
                    const provider = (record.provider || '').toLowerCase();
                    if (provider === 'planet' && !planetGerm) {
                        planetGerm = {
                            date: record.date,
                            value: record.data?.cropGermination || '-',
                            perc: record.data?.cropGerminationPerc || null,
                            das: record.data?.das
                        };
                    }
                    if ((provider === 'sentinel2' || provider === 'sentinel') && !sentinelGerm) {
                        sentinelGerm = {
                            date: record.date,
                            value: record.data?.cropGermination || '-',
                            perc: record.data?.cropGerminationPerc || null,
                            das: record.data?.das
                        };
                    }
                    if (planetGerm && sentinelGerm) break;
                }

                if (validGermRecords.length > 0) {
                    const latestGermDay = getCalendarDay(validGermRecords[0].date);
                    const plGermCandidates = validGermRecords.filter(r => getCalendarDay(r.date) !== latestGermDay);
                    if (plGermCandidates.length > 0) {
                        const rec = plGermCandidates[0];
                        plGerm = {
                            date: rec.date,
                            provider: (rec.provider || '').toLowerCase() === 'planet' ? 'Planet' : 'Sentinel',
                            value: rec.data?.cropGermination || '-'
                        };
                    }
                }
            }

            const pd = satResult?.planetData || null;
            const sd = satResult?.sentinelData || null;
            const pl = satResult?.plData || null;
            const pv2 = satResult?.planetV2 || null;
            const sv2 = satResult?.sentinelV2 || null;
            const plv2 = satResult?.plV2 || null;

            const isHarvestedToggle = (sData.harvested == true || sData.harvested === 'true' || sData.harvested === 1 || !!rawHarvestDate);
            
            const formatDate = (dateStr) => {
                if (!dateStr || dateStr === '-') return "-";
                const d = new Date(dateStr);
                if (isNaN(d.getTime())) return dateStr;
                const dd = String(d.getDate()).padStart(2, '0');
                const mm = String(d.getMonth() + 1).padStart(2, '0');
                return `${dd}-${mm}-${d.getFullYear()}`;
            };

            return {
                plotName: plot.name,
                caId: plot.caId,
                projectId: plot.projectId,
                isHarvested: isHarvestedToggle ? "Yes" : "No",
                harvestedDate: formatDate(rawHarvestDate),
                isPreGermination: satResult?.preGermination || '-',
                metricsShape: satResult?.metricsShape || 'none',
                scoredObservations: satResult?.scoredObservations || 0,
                appSummary: appSummary,
                // 20 days, not 6: Crop Water Status is Sentinel-only and reports on its
                // own cadence, so its PREVIOUS reading can sit several Planet-only
                // capture days back. The Trend tooltip still shows the newest 6.
                healthHistory: buildHealthHistory(satV2Records, harvestDateObj, 20,
                    { germWindow: germWindow, germRecords: germRecordsForTrend }),
                isPreGerminationV2: satResult?.preGerminationV2 || '-',
                // --- Satellite: latest Planet ---
                planetDate: pd ? pd.date : '-',
                planetGreenness: pd ? pd.greenness : '-',
                planetNitrogen: pd ? pd.nitrogen : '-',
                planetNdvi: pd ? pd.ndvi : '-',
                planetNdre: pd ? pd.ndre : '-',
                // Crop Health V2 uses its own "latest record carrying cropMetrics" selection
                planetV2Date: pv2 ? pv2.date : '-',
                planetVigor: pv2 ? pv2.vigor : '-',
                planetNutrition: pv2 ? pv2.nutrition : '-',
                planetVigorPct: pv2 ? pv2.vigorPct : null,
                planetNutritionPct: pv2 ? pv2.nutritionPct : null,
                // --- Satellite: latest Sentinel ---
                sentinelDate: sd ? sd.date : '-',
                sentinelWaterStress: sd ? sd.waterStress : '-',
                sentinelGreenness: sd ? sd.greenness : '-',
                sentinelNitrogen: sd ? sd.nitrogen : '-',
                sentinelNdvi: sd ? sd.ndvi : '-',
                sentinelNdre: sd ? sd.ndre : '-',
                sentinelLswi: sd ? sd.lswi : '-',
                sentinelV2Date: sv2 ? sv2.date : '-',
                sentinelVigor: sv2 ? sv2.vigor : '-',
                sentinelNutrition: sv2 ? sv2.nutrition : '-',
                sentinelWaterStatus: sv2 ? sv2.waterStatus : '-',
                sentinelVigorPct: sv2 ? sv2.vigorPct : null,
                sentinelNutritionPct: sv2 ? sv2.nutritionPct : null,
                sentinelWaterPct: sv2 ? sv2.waterPct : null,
                // --- PL (Previous Latest) ---
                plDate: pl ? pl.date : '-',
                plProvider: pl ? pl.provider : '-',
                plGreenness: pl ? pl.greenness : '-',
                plNitrogen: pl ? pl.nitrogen : '-',
                plNdvi: pl ? pl.ndvi : '-',
                plNdre: pl ? pl.ndre : '-',
                plV2Date: plv2 ? plv2.date : '-',
                plV2Provider: plv2 ? plv2.provider : '-',
                plVigor: plv2 ? plv2.vigor : '-',
                plNutrition: plv2 ? plv2.nutrition : '-',
                plWaterStatusDate: satResult?.plWaterV2Date || '-',
                plWaterStress: pl ? pl.waterStress : '-',
                plLswi: pl ? pl.lswi : '-',
                plWaterStatus: satResult?.plWaterV2 ? satResult.plWaterV2.waterStatus : '-',
                plWaterDate: pl ? pl.waterDate : '-',

                // --- Germination ---
                planetGermDate: planetGerm ? planetGerm.date : '-',
                planetGermination: planetGerm ? planetGerm.value : '-',
                planetGermPerc: planetGerm ? planetGerm.perc : null,
                planetGermDas: planetGerm && planetGerm.das !== undefined ? planetGerm.das : '-',
                sentinelGermDate: sentinelGerm ? sentinelGerm.date : '-',
                sentinelGermination: sentinelGerm ? sentinelGerm.value : '-',
                sentinelGermPerc: sentinelGerm ? sentinelGerm.perc : null,
                plGermDate: plGerm ? plGerm.date : '-',
                plGermProvider: plGerm ? plGerm.provider : '-',
                plGermination: plGerm ? plGerm.value : '-',

                // --- Germination analysis window (Planet-only) ---
                germWindowStart: germWindow ? germWindow.start : '-',
                germWindowEnd: germWindow ? germWindow.end : '-',
                inGerminationWindow: germWindow ? (isGerminationWindowOpen(germWindow) ? 'Yes' : 'No') : '-'
            };
        } catch (error) {
            console.error(`Error processing health for plot ${plot.caId}:`, error);
            return null;
        }
    }

    try {
        for (let i = 0; i < targetPlots.length; i += BATCH_SIZE) {
            const batch = targetPlots.slice(i, i + BATCH_SIZE);
            const batchResults = await Promise.all(batch.map(p => processPlotHealth(p)));
            batchResults.forEach(res => { if (res) healthResults.push(res); });
            if (healthStatus) healthStatus.textContent = `Processing plots: ${Math.min(i + BATCH_SIZE, targetPlots.length)}/${targetPlots.length}`;
        }

        currentHealthResults = healthResults;
        window.lastSatelliteResults = healthResults;
        
        // Render Dashboard
        renderHealthKPIDashboard(healthResults);
        renderHealthSatelliteTable(healthResults);

        if (healthCardsContainer) healthCardsContainer.classList.remove('hidden');
        if (healthEmptyState) healthEmptyState.classList.add('hidden');

        if (healthStatus) {
            let msg = `Health Analysis Complete. ${healthResults.length} plots processed.`;
            if (getHealthDisplayMode() === HEALTH_MODE_V2) {
                const legacyShape = healthResults.filter(r => r.metricsShape === 'legacy').length;
                const noneShape = healthResults.filter(r => r.metricsShape === 'none').length;
                const emptyShape = healthResults.filter(r => r.metricsShape === 'empty').length;
                if (legacyShape > 0) msg += ` ⚠ ${legacyShape} plot(s) still return the OLD cropMetrics shape — their V2 columns show "-".`;
                if (emptyShape > 0) msg += ` ⚠ ${emptyShape} plot(s) have captures with empty cropMetrics ({}) — not scored yet.`;
                if (noneShape > 0) msg += ` ⚠ ${noneShape} plot(s) have no cropMetrics at all.`;
            }
            healthStatus.textContent = msg;
            healthStatus.style.color = "var(--primary-color)";
        }
    } finally {
        if (loadHealthBtn) {
            loadHealthBtn.disabled = false;
            loadHealthBtn.innerHTML = '❤️ Load Health Data';
            loadHealthBtn.style.opacity = '1';
        }
    }
}

/**
 * Helper to classify a numeric mean satellite index (NDVI, NDRE, LSWI) into category
 */
function classifyValueToStatus(val) {
    if (val === undefined || val === null || val === '-' || isNaN(val)) return '-';
    const num = parseFloat(val);
    if (num >= 0.66) return 'Normal';
    if (num >= 0.33 && num < 0.66) return 'Early Symptoms Noted';
    return 'Plots Need Attention';
}

/**
 * Satellite Status Formatting
 */
function formatHealthStatus(status) {
    if (!status || status === '-') return "-";

    if (window.healthIndicatorsDisabled) {
        let s = status;
        if (!isNaN(status)) {
            s = classifyValueToStatus(status);
        }
        if (s === 'normal' || s === 'Normal') return '0.66 - 1';
        if (s === 'early_symptoms_noted' || s === 'Early Symptoms Noted') return '0.33 - 0.66';
        if (s === 'plots_need_attention' || s === 'Plots Need Attention') return '-1 - 0.33';
        return s;
    }

    if (status === 'normal' || status === 'Normal') return 'Normal';
    if (status === 'plots_need_attention' || status === 'Plots Need Attention') return 'Plots Need Attention';
    if (status === 'early_symptoms_noted' || status === 'Early Symptoms Noted') return 'Early Symptoms Noted';
    return status.split('_').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

function getHealthStatusColor(status) {
    if (!status || status === '-') return 'var(--text-secondary)';
    const s = status.toLowerCase();
    if (s.includes('normal') || s.startsWith('0.66')) return '#10b981';
    if (s.includes('attention') || s.startsWith('-1')) return '#ef4444';
    if (s.includes('early') || s.startsWith('0.33')) return '#f59e0b';
    return 'var(--text-primary)';
}

function formatGerminationStatus(val) {
    if (!val || val === '-') return '-';
    const v = val.toString().toLowerCase().trim();
    if (v === 'good' || v === 'normal') return 'Good';
    if (v === 'moderate') return 'Moderate';
    if (v === 'needsattention' || v.includes('attention')) return 'Need Attention';
    return val;
}

function getGerminationColor(status) {
    if (status === 'Good') return '#10b981'; // Green
    if (status === 'Moderate') return '#f59e0b'; // Yellow
    if (status === 'Need Attention') return '#ef4444'; // Red
    return 'var(--text-secondary)';
}

function getEnvironmentBaseUrl(env) {
    if (env === 'QA2') return 'https://sf-v2-gcp.cropin.co.in/qa2';
    return getServerUrl(); 
}


/**
 * Toggle Visibility for Detail Table
 */
function toggleHealthTableVisibility() {
    const wrapper = document.getElementById('base-health-table-wrapper');
    const text = document.getElementById('toggle-health-table-text');
    const btn = document.getElementById('toggle-health-table-btn');
    if (!wrapper || !text) return;

    if (wrapper.classList.contains('hidden')) {
        wrapper.classList.remove('hidden');
        text.textContent = 'Hide Base Plot Data';
        if (btn) btn.innerHTML = '<i class="fas fa-eye-slash"></i> <span id="toggle-health-table-text">Hide Base Plot Data</span>';
    } else {
        wrapper.classList.add('hidden');
        text.textContent = 'View Base Plot Data';
        if (btn) btn.innerHTML = '<i class="fas fa-table"></i> <span id="toggle-health-table-text">View Base Plot Data</span>';
    }
}

/**
 * Dashboard Rendering
 */
function renderHealthKPIDashboard(results) {
    if (!results) return;

    // Update card titles based on HEALTH_INDICATORS_DISABLE config
    const greenTitle = document.getElementById('health-greenness-title-text');
    const nitrogenTitle = document.getElementById('health-nitrogen-title-text');
    const waterTitle = document.getElementById('health-water-title-text');

    const mode = getHealthDisplayMode();

    if (mode === HEALTH_MODE_RAW) {
        if (greenTitle) greenTitle.innerHTML = '<i class="fas fa-leaf"></i> NDVI';
        if (nitrogenTitle) nitrogenTitle.innerHTML = '<i class="fas fa-microchip"></i> NDRE';
        if (waterTitle) waterTitle.innerHTML = '<i class="fas fa-tint"></i> LSWI';
    } else if (mode === HEALTH_MODE_V2) {
        if (greenTitle) greenTitle.innerHTML = '<i class="fas fa-leaf"></i> Crop Vigor';
        if (nitrogenTitle) nitrogenTitle.innerHTML = '<i class="fas fa-microchip"></i> Crop Nutrition';
        if (waterTitle) waterTitle.innerHTML = '<i class="fas fa-tint"></i> Crop Water Status';
    } else {
        if (greenTitle) greenTitle.innerHTML = '<i class="fas fa-leaf"></i> Crop Greenness Status';
        if (nitrogenTitle) nitrogenTitle.innerHTML = '<i class="fas fa-microchip"></i> Nutrient Uptake';
        if (waterTitle) waterTitle.innerHTML = '<i class="fas fa-tint"></i> Water Stress Status';
    }

    // Summary Cards (Always follow the fixed logic)
    updateHealthSummaryCards(results);

    // Germination availability (needed before the Overall roll-up is derived)
    const loadGermCheckbox = document.getElementById('health-load-germination-checkbox');
    const showGermination = mode !== HEALTH_MODE_RAW && loadGermCheckbox && loadGermCheckbox.checked;

    // Stamp each plot's Overall Crop Health before any card aggregates it
    decorateOverallHealth(results, mode, !!showGermination);

    // KPI Charts & Drill-downs (Filtered by toggle)
    const includeHarvested = document.getElementById('health-include-harvested')?.checked || false;
    const kpiResults = getHealthKpiResults(results, includeHarvested, mode);

    // Overall Crop Health card (V2 mode only)
    const overallCard = document.getElementById('health-overall-card');
    if (mode === HEALTH_MODE_V2) {
        if (overallCard) overallCard.classList.remove('hidden');
        renderHealthCategoryKPI('overall', kpiResults);
        renderHealthStressPanel(kpiResults, mode);
    } else if (overallCard) {
        overallCard.classList.add('hidden');
    }

    renderHealthCategoryKPI('greenness', kpiResults);
    renderHealthCategoryKPI('nitrogen', kpiResults);
    renderHealthCategoryKPI('water', kpiResults);

    const germinationCard = document.getElementById('health-germination-card');
    const grid = document.getElementById('health-kpi-grid');

    if (showGermination) {
        if (germinationCard) germinationCard.classList.remove('hidden');
        if (grid) grid.style.gridTemplateColumns = 'repeat(2, minmax(0, 1fr))';
        renderHealthCategoryKPI('germination', kpiResults);
    } else {
        if (germinationCard) germinationCard.classList.add('hidden');
        if (grid) grid.style.gridTemplateColumns = 'repeat(3, minmax(0, 1fr))';
    }

    // Also ensure the base detail table is updated if it's currently visible
    renderHealthSatelliteTable(results);
}

function updateHealthSummaryCards(results) {
    // Total plots: All the eligible plots
    const totalPlots = (typeof plotsData !== 'undefined' && plotsData.length > 0) ? plotsData.length : results.length;
    
    // Plots Harvested: count of harvested
    const plotsHarvested = results.filter(r => r.isHarvested === "Yes").length;
    
    // PR Enabled: all compatible plots loaded in results
    const prPlots = getPrEnabledPlots();
    const plotsCovered = prPlots.length > 0 ? prPlots.length : results.length;
    
    document.getElementById('health-stat-total-plots').textContent = totalPlots;
    document.getElementById('health-stat-plots-covered').textContent = plotsCovered;
    document.getElementById('health-stat-plots-harvested').textContent = plotsHarvested;
}

/**
 * Helper to format a Date object as DD-MM-YYYY
 */
function formatDateToDMY(date) {
    const dd = String(date.getDate()).padStart(2, '0');
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    return `${dd}-${mm}-${date.getFullYear()}`;
}

/**
 * Helper to check if a date string is within the last N days from today, including today.
 */
function isWithinAnalysisWindow(dateStr, windowDays) {
    if (!dateStr || dateStr === '-') return false;
    const recordDate = new Date(dateStr);
    if (isNaN(recordDate.getTime())) return false;

    // Get today's date at midnight local time
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Get record date at midnight local time
    const record = new Date(recordDate);
    record.setHours(0, 0, 0, 0);

    // Lower bound: today - windowDays + 1 (since today is included)
    const startLimit = new Date(today);
    startLimit.setDate(today.getDate() - windowDays + 1);

    // Return true if startLimit <= record <= today
    return record.getTime() >= startLimit.getTime() && record.getTime() <= today.getTime();
}

/**
 * Resolves default analysis window days per KPI from the tenant's Health-Aggregation config data.
 * Missing/invalid values fall back to 15; germination is not configurable and is always 30.
 */
function resolveHealthWindowDefaults(configData) {
    const pick = (val) => {
        const n = Number(val);
        return (val !== null && val !== undefined && val !== '' && Number.isInteger(n) && n > 0) ? n : 15;
    };
    const data = configData || {};
    return {
        greenness: pick(data.ndvi),
        nitrogen: pick(data.ndre),
        water: pick(data.lswi),
        germination: 30
    };
}

/**
 * Writes resolved window defaults into the per-KPI Analysis Window inputs.
 */
function applyHealthWindowDefaults(configData) {
    const defaults = resolveHealthWindowDefaults(configData);
    Object.keys(defaults).forEach(type => {
        const input = document.getElementById(`health-${type}-window`);
        if (input) input.value = defaults[type];
    });
    return defaults;
}

/**
 * Handle apply filter action for individual KPI modules
 */
function handleHealthApplyFilter(type) {
    if (currentHealthResults) {
        const mode = getHealthDisplayMode();
        const loadGermCheckbox = document.getElementById('health-load-germination-checkbox');
        const showGermination = mode !== HEALTH_MODE_RAW && loadGermCheckbox && loadGermCheckbox.checked;
        decorateOverallHealth(currentHealthResults, mode, !!showGermination);

        const includeHarvested = document.getElementById('health-include-harvested')?.checked || false;
        const kpiResults = getHealthKpiResults(currentHealthResults, includeHarvested, mode);
        renderHealthCategoryKPI(type, kpiResults);

        // Germination feeds the Overall roll-up while its window is open, so keep it in step
        if (type === 'germination' && mode === HEALTH_MODE_V2) {
            renderHealthCategoryKPI('overall', kpiResults);
        }
    }
}

/**
 * Analysis window to judge one plot's value against, in days. Only the Overall card
 * differs: it spans the largest configured contributor window instead of a window of
 * its own, because its contributors are filtered individually before the roll-up.
 */
function effectiveWindowDays(type, res, windowDays) {
    if (type !== 'overall') return windowDays;
    return getOverallWindowDays();
}

/**
 * Which bucket one plot falls into on a KPI card — the single source of truth behind
 * both the card's counts and the `Plots Analyzed (Covered)` drill-down, so a cell and
 * the table it opens can never disagree.
 *
 * Returns the germination-window exclusion, `No Data`, `Excluded (<Status>)`, or the
 * plain status, which is the only form that counts as analyzed.
 */
function getHealthKpiBucket(res, type, mode, windowDays) {
    if (!res) return 'No Data';
    const germWindowGated = (mode === HEALTH_MODE_V2) && ['greenness', 'nitrogen', 'water'].indexOf(type) !== -1;
    if (germWindowGated && res.inGerminationWindow === 'Yes') return GERM_WINDOW_EXCLUSION;

    const metric = getHealthMetricForPlot(res, type, mode);
    const status = metric.status;
    if (status === '-' || status === 'No Data') return 'No Data';

    // The Overall card applies no window of its own: its contributors were already
    // filtered by their own windows inside resolveOverallHealthForPlot.
    let isWithinWindow = true;
    if (type !== 'overall') {
        const days = effectiveWindowDays(type, res, windowDays);
        isWithinWindow = days ? isWithinAnalysisWindow(metric.date, days) : true;
    }
    if (res.isHarvested !== 'Yes' && !isWithinWindow) return `Excluded (${status})`;
    return status;
}

/** Is this plot one of the card's `Plots Analyzed (Covered)`? */
function isAnalyzedForCard(res, type, mode, windowDays) {
    const bucket = getHealthKpiBucket(res, type, mode, windowDays);
    return getHealthCategories(type, mode).indexOf(bucket) !== -1;
}

function renderHealthCategoryKPI(type, results) {
    const sentinelOnly = document.getElementById('health-sentinel-only-toggle')?.checked || false;
    
    // Read the window input for this type:
    const windowInputId = `health-${type}-window`;
    const windowInput = document.getElementById(windowInputId);
    let windowDays = windowInput ? parseInt(windowInput.value, 10) : (type === 'germination' ? 30 : 15);
    if (type === 'overall') {
        // Derived, not configurable: the largest indicator/germination window.
        windowDays = getOverallWindowDays();
        if (windowInput) {
            windowInput.value = windowDays;
            windowInput.readOnly = true;
            windowInput.title = 'Derived: the largest configured indicator window (germination excluded). Each contributor is filtered by its own window before the roll-up, so this card applies no further filter.';
        }
    }

    // Display the date window range
    const dateWindowEl = document.getElementById(`health-${type}-date-window`);
    if (dateWindowEl) {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const endLimit = new Date(today); // Today (inclusive)
        const startLimit = new Date(today);
        startLimit.setDate(today.getDate() - windowDays + 1); // today - windowDays + 1
        dateWindowEl.innerHTML = `<i class="far fa-calendar-alt"></i> Window: ${formatDateToDMY(startLimit)} to ${formatDateToDMY(endLimit)}`;
    }

    const mode = getHealthDisplayMode();
    const categories = getHealthCategories(type, mode);
    // In V2 mode the three satellite indicators are not used while the germination
    // window is still open; those plots get their own exclusion bucket.
    const germWindowGated = (mode === HEALTH_MODE_V2) && ['greenness', 'nitrogen', 'water'].indexOf(type) !== -1;

    const counts = { 'No Data': 0 };
    const plotBuckets = { 'No Data': [] };
    categories.forEach(c => {
        counts[c] = 0;
        counts[`Excluded (${c})`] = 0;
        plotBuckets[c] = [];
        plotBuckets[`Excluded (${c})`] = [];
    });
    if (germWindowGated) {
        counts[GERM_WINDOW_EXCLUSION] = 0;
        plotBuckets[GERM_WINDOW_EXCLUSION] = [];
    }

    results.forEach(res => {
        const metric = getHealthMetricForPlot(res, type, mode);
        const date = metric.date;
        const status = metric.status;

        // One decision, shared with the drill-down, so the card and the table agree.
        const bucket = getHealthKpiBucket(res, type, mode, windowDays);

        if (counts[bucket] !== undefined) {
            counts[bucket]++;
            const shown = (bucket === 'No Data') ? '-' : status;
            plotBuckets[bucket].push({ name: res.plotName, status: shown, date: date });
        }
    });

    const data = categories.map(c => counts[c]);
    const total = data.reduce((a, b) => a + b, 0);

    const analyzedEl = document.getElementById(`health-${type}-analyzed`);
    if (analyzedEl) {
        const label = `Plots Analyzed (Covered): ${total}`;
        // A zero is not clickable - nothing to show, and a dead click reads as a bug.
        if (total > 0) {
            analyzedEl.innerHTML = `<span role="button" tabindex="0"
                onclick="showHealthAnalyzedDrillDown('${type}')"
                onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();showHealthAnalyzedDrillDown('${type}');}"
                title="Show these ${total} plots in the table"
                style="cursor: pointer; text-decoration: underline dotted; text-underline-offset: 3px;">${label}</span>`;
        } else {
            analyzedEl.textContent = label;
        }
    }

    // Pie Chart
    const canvas = document.getElementById(`health-${type}-pie`);
    if (canvas) {
        let chartRef = (type === 'greenness' ? healthGreennessPieChart : (type === 'nitrogen' ? healthNitrogenPieChart : (type === 'water' ? healthWaterPieChart : (type === 'overall' ? healthOverallPieChart : healthGerminationPieChart))));
        if (chartRef) chartRef.destroy();

        const ctx = canvas.getContext('2d');
        const newChart = new Chart(ctx, {
            type: 'pie',
            data: {
                labels: categories.map(c => getHealthCategoryLabel(type, mode, c)),
                datasets: [{
                    data: data,
                    backgroundColor: categories.map(c => getHealthCategoryColorFor(type, mode, c)),
                    borderWidth: 0
                }]
            },
            options: {
                responsive: true, maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                onClick: (e, elements) => {
                    if (elements.length > 0) {
                        const idx = elements[0].index;
                        showHealthDrillDown(type, categories[idx], plotBuckets[categories[idx]]);
                    }
                }
            }
        });
        if (type === 'greenness') healthGreennessPieChart = newChart;
        else if (type === 'nitrogen') healthNitrogenPieChart = newChart;
        else if (type === 'water') healthWaterPieChart = newChart;
        else if (type === 'overall') healthOverallPieChart = newChart;
        else healthGerminationPieChart = newChart;
    }

    // Table next to Pie
    const tableId = `health-${type}-table`;
    const container = document.getElementById(tableId);
    if (container) {
        let html = '<table style="width: 100%; border-collapse: collapse; font-size: 0.9rem;"><tbody>';
        categories.forEach((cat, idx) => {
            const count = counts[cat];
            const pct = total > 0 ? Math.round((count / total) * 100) : 0;
            const color = getHealthCategoryColorFor(type, mode, cat);
            const displayCatName = getHealthCategoryLabel(type, mode, cat);
            html += `
                <tr style="cursor: pointer; border-bottom: 1px solid var(--border-color);" onclick='showHealthDrillDown("${type}", "${cat}", ${JSON.stringify(plotBuckets[cat]).replace(/'/g, "&apos;")})'>
                    <td style="padding: 0.5rem 0; color: var(--text-secondary);">${displayCatName}</td>
                    <td style="padding: 0.5rem 0; text-align: right; font-weight: 700; color: ${color};">${count} (${pct}%)</td>
                </tr>
            `;
        });

        // Excluded rows matching each status
        const excludedCategories = categories.map(c => `Excluded (${c})`);
        html += `
            <tr style="background: rgba(255, 255, 255, 0.05); pointer-events: none;">
                <td colspan="2" style="padding: 0.4rem 0 0.2rem 0; font-size: 0.75rem; color: var(--text-secondary); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; border-bottom: 1px solid var(--border-color);">Excluded (Outside Window)</td>
            </tr>
        `;
        excludedCategories.forEach((cat, idx) => {
            const count = counts[cat];
            const color = ['rgba(16, 185, 129, 0.6)', 'rgba(245, 158, 11, 0.6)', 'rgba(239, 68, 68, 0.6)'][idx];
            const displayLabel = getHealthCategoryLabel(type, mode, cat.replace('Excluded (', '').replace(')', ''));
            html += `
                <tr style="cursor: pointer; border-bottom: 1px solid var(--border-color); opacity: 0.7;" onclick='showHealthDrillDown("${type}", "${cat}", ${JSON.stringify(plotBuckets[cat]).replace(/'/g, "&apos;")})'>
                    <td style="padding: 0.5rem 0; color: var(--text-secondary); font-style: italic; padding-left: 0.5rem;">${displayLabel}</td>
                    <td style="padding: 0.5rem 0; text-align: right; font-weight: 700; color: ${color};">${count}</td>
                </tr>
            `;
        });

        // Plots still inside the germination window: indicators are not applied yet
        if (germWindowGated) {
            html += `
                <tr style="background: rgba(255, 255, 255, 0.05); pointer-events: none;">
                    <td colspan="2" style="padding: 0.4rem 0 0.2rem 0; font-size: 0.75rem; color: var(--text-secondary); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; border-bottom: 1px solid var(--border-color);">Excluded (Germination Window)</td>
                </tr>
                <tr style="cursor: pointer; border-bottom: 1px solid var(--border-color); opacity: 0.7;" onclick='showHealthDrillDown("${type}", "${GERM_WINDOW_EXCLUSION}", ${JSON.stringify(plotBuckets[GERM_WINDOW_EXCLUSION]).replace(/'/g, "&apos;")})'>
                    <td style="padding: 0.5rem 0; color: var(--text-secondary); font-style: italic; padding-left: 0.5rem;">In Germination Window</td>
                    <td style="padding: 0.5rem 0; text-align: right; font-weight: 700; color: rgba(168, 85, 247, 0.8);">${counts[GERM_WINDOW_EXCLUSION]}</td>
                </tr>
            `;
        }

        html += '</tbody></table>';
        container.innerHTML = html;
    }

    // Insight
    const insightEl = document.getElementById(`health-${type}-insight`);
    if (insightEl) {
        if (type === 'overall') {
            const pct = (c) => total > 0 ? Math.round((counts[c] / total) * 100) : 0;
            insightEl.textContent = `Overall crop health shows ${pct('Normal')}% Normal, ${pct('Moderate Stress')}% Moderate Stress and ${pct('High Stress')}% High Stress across ${total} plots.`;
        } else if (mode === HEALTH_MODE_V2 && type !== 'germination') {
            const pct = (c) => total > 0 ? Math.round((counts[c] / total) * 100) : 0;
            const label = type === 'greenness' ? 'Crop Vigor' : (type === 'nitrogen' ? 'Crop Nutrition' : 'Crop Water Status');
            let note = '';
            if (germWindowGated && counts[GERM_WINDOW_EXCLUSION] > 0) {
                note = ` ${counts[GERM_WINDOW_EXCLUSION]} plot(s) are excluded while still inside the germination window.`;
            }
            insightEl.textContent = `${label} shows ${pct('Optimal')}% Optimal, ${pct('Sub-Optimal')}% Sub-Optimal and ${pct('Critical')}% Critical.${note}`;
        } else if (type === 'germination') {
            const goodPct = total > 0 ? Math.round((counts['Good'] / total) * 100) : 0;
            const modPct = total > 0 ? Math.round((counts['Moderate'] / total) * 100) : 0;
            const attnPct = total > 0 ? Math.round((counts['Need Attention'] / total) * 100) : 0;
            insightEl.textContent = `The crop germination data shows that ${goodPct}% is in the Good range, ${modPct}% is in the Moderate range, and ${attnPct}% is in the Need Attention range.`;
        } else {
            const normPct = total > 0 ? Math.round((counts['Normal'] / total) * 100) : 0;
            const attnPct = total > 0 ? Math.round((counts['Plots Need Attention'] / total) * 100) : 0;
            const earlyPct = total > 0 ? Math.round((counts['Early Symptoms Noted'] / total) * 100) : 0;
            
            let displayType = type === 'nitrogen' ? 'nutrient' : type;
            let normalLabel = 'Normal';
            let attnLabel = 'Needs Attention';
            let earlyLabel = 'Early Symptoms';

            if (mode === HEALTH_MODE_RAW) {
                displayType = type === 'greenness' ? 'NDVI' : (type === 'nitrogen' ? 'NDRE' : 'LSWI');
                normalLabel = '0.66 - 1';
                attnLabel = '-1 - 0.33';
                earlyLabel = '0.33 - 0.66';
            }
            
            insightEl.textContent = `The crop ${displayType} data shows that ${normPct}% is in the ${normalLabel} range, ${attnPct}% is in the ${attnLabel} range, and ${earlyPct}% is in the ${earlyLabel} range.`;
        }
    }
}

/**
 * Severity Breakdown / Trend / Driving Indicator panel beside the Overall donut,
 * mirroring the application's Plot Health Summary.
 */
function renderHealthStressPanel(results, mode) {
    const el = document.getElementById('health-stress-panel');
    if (!el) return;

    const windowDays = buildHealthWindowDaysMap();
    const breakdowns = getAllSeverityBreakdowns(results, mode, windowDays);
    const trend = buildHealthTrendSummary(results, { requireVerdict: true });
    const driver = getDrivingIndicator(results, mode, windowDays);

    // Every number opens the base table on exactly the rows it counts. A zero is not
    // clickable: there is nothing to show, and a dead click reads as a bug.
    const clickable = (count, onclick, title) => count > 0
        ? `cursor: pointer;" onclick="${onclick}" title="${title}"`
        : `opacity: 0.45;" title="No plots"`;

    const sevCell = (count, label, color, onclick, title) => `
        <div style="flex: 1; min-width: 120px; border-radius: 6px; padding: 0.3rem 0.4rem; margin: -0.3rem -0.4rem;
                    transition: background 0.15s; ${clickable(count, onclick, title)}
            onmouseover="this.style.background='rgba(255,255,255,0.05)'" onmouseout="this.style.background='transparent'">
            <div style="font-size: 1.5rem; font-weight: 700; color: var(--text-primary);">${String(count).padStart(2, '0')}
                <span style="font-size: 0.75rem; font-weight: 500; color: var(--text-secondary);">Plots</span></div>
            <div style="font-size: 0.78rem; color: var(--text-secondary); display: flex; align-items: center; gap: 0.35rem;">
                <span style="width: 9px; height: 9px; border-radius: 50%; background: ${color}; display: inline-block;"></span>${label}
            </div>
        </div>`;

    // One trend row, used by every status block and by the all-plots section, so the
    // four rows cannot drift apart in how they count or what they open.
    const trendRow = (summary, opts) => {
        const o = opts || {};
        const cells = [
            trendCell(summary.improving, 'Improving', '#10b981', '↗', summary.overallStatus, summary.requireVerdict),
            trendCell(summary.deteriorating, 'Deteriorating', '#ef4444', '↘', summary.overallStatus, summary.requireVerdict),
            trendCell(summary.stable, 'Stable', 'var(--text-secondary)', '→', summary.overallStatus, summary.requireVerdict)
        ].join('');
        const notes = [];
        if (summary.requireVerdict) {
            notes.push(`Covers the ${summary.total} plot${summary.total === 1 ? '' : 's'} with a current Overall verdict`
                + (summary.excluded > 0 ? `; ${summary.excluded} with no verdict ${summary.excluded === 1 ? 'is' : 'are'} not counted` : ''));
        }
        if (summary.unknown > 0) {
            notes.push(`${summary.unknown} ${summary.unknown === 1 ? 'has' : 'have'} no trend yet`);
        }
        return `
            <div style="font-size: 0.75rem; color: var(--text-secondary); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; margin: ${o.inset ? '0.75rem 0 0.4rem' : '0 0 0.5rem'};">
                ${o.icon || ''} ${o.title} <span style="font-weight: 400; text-transform: none;">(vs previous observation)</span>
            </div>
            <div style="display: flex; gap: 1rem; flex-wrap: wrap;">${cells}</div>
            ${notes.length ? `<div style="margin-top: 0.5rem; font-size: 0.72rem; color: var(--text-secondary); font-style: italic;">${notes.join('. ')}.</div>` : ''}`;
    };

    const trendCell = (count, label, color, icon, bucket, requireVerdict) => `
        <div style="flex: 1; min-width: 120px; border-radius: 6px; padding: 0.3rem 0.4rem; margin: -0.3rem -0.4rem;
                    transition: background 0.15s; ${clickable(count, `showHealthTrendDrillDown('${label}', '${bucket || ''}', ${requireVerdict ? 'true' : 'false'})`, `Show the ${count} ${bucket ? bucket + ' ' : ''}${label} plot(s)`)}
            onmouseover="this.style.background='rgba(255,255,255,0.05)'" onmouseout="this.style.background='transparent'">
            <div style="font-size: 1.5rem; font-weight: 700; color: var(--text-primary);">${String(count).padStart(2, '0')}
                <span style="font-size: 0.75rem; font-weight: 500; color: var(--text-secondary);">Plots</span></div>
            <div style="font-size: 0.78rem; color: ${color};">${icon} ${label}</div>
        </div>`;

    // One Severity Breakdown block per Overall bucket, each counting the indicators at
    // that bucket's own driving status (Critical / Sub-Optimal / Optimal).
    const severityBlock = (b) => {
        const color = getOverallHealthColor(b.status);
        const dot = { 3: ['#7f1d1d', '#92400e', '#065f46'], 2: ['#c2410c', '#b45309', '#059669'], 1: ['#f97316', '#f59e0b', '#34d399'] };
        const idx = OVERALL_HEALTH_CATEGORIES.indexOf(b.status);

        // A Normal plot has nothing wrong to break down by severity — every indicator
        // it has is Optimal — so that block shows how those plots are MOVING instead.
        const isNormal = b.status === 'Normal';
        const bucketTrend = buildHealthTrendSummary(results, { overallStatus: b.status });
        const body = isNormal
            ? ''
            : [3, 2, 1].map(n => sevCell(
                    n === 3 ? b.three : (n === 2 ? b.two : b.one),
                    `${n} indicator${n === 1 ? '' : 's'} ${b.driving}`,
                    dot[n][idx],
                    `showHealthSeverityDrillDown('${b.status}', ${n})`,
                    `Show the ${b.status} plot(s) with ${n} indicator(s) ${b.driving}`
                )).join('');

        // Why a bucket can hold a plot judged on fewer than three indicators.
        const partial = countPartialCoverage(results, mode, b.status, windowDays);
        const partialNote = partial > 0 ? `
            <div style="margin-top: 0.6rem; font-size: 0.72rem; color: var(--text-secondary); font-style: italic;">
                <span style="cursor: pointer; text-decoration: underline dotted; text-underline-offset: 3px;"
                    onclick="showHealthCoverageDrillDown('${b.status}')"
                    title="Show these plots">${partial} of ${b.total}</span>
                judged on fewer than 3 indicators (the rest are No Data — e.g. no Sentinel capture, so no Crop Water Status)
            </div>` : '';

        return `
        <div style="border-bottom: 1px solid var(--border-color); padding-bottom: 0.9rem; margin-bottom: 0.9rem;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.6rem;">
                <span style="font-weight: 700; color: ${color}; font-size: 0.95rem;">
                    <i class="fas fa-${isNormal ? 'circle-check' : 'circle-exclamation'}"></i> ${b.status} Plots</span>
                <span style="font-weight: 700; color: var(--text-primary);">${String(b.total).padStart(2, '0')} Plots</span>
            </div>
            ${isNormal ? '' : `
                <div style="font-size: 0.75rem; color: var(--text-secondary); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 0.5rem;">
                    Severity Breakdown <span style="font-weight: 400; text-transform: none;">(indicators ${b.driving})</span>
                </div>
                <div style="display: flex; gap: 1rem; flex-wrap: wrap;">${body}</div>`}
            ${trendRow(bucketTrend, { title: `Trend — ${b.status} plots`, inset: !isNormal })}
            ${partialNote}
        </div>`;
    };

    el.innerHTML = `
        ${breakdowns.map(severityBlock).join('')}

        <div style="border-bottom: 1px solid var(--border-color); padding-bottom: 0.9rem; margin-bottom: 0.9rem;">
            ${trendRow(trend, { title: 'Trend — all plots', icon: '<i class="fas fa-arrow-trend-up"></i>' })}
        </div>

        <div style="font-size: 0.85rem; color: var(--text-primary); line-height: 1.6;">
            ${driver.type
                ? `<i class="fas fa-droplet" style="color:#06b6d4;"></i> <strong>${driver.label}</strong> is the driving indicator, affecting
                   <strong style="cursor: pointer; text-decoration: underline dotted; text-underline-offset: 3px;"
                       onclick="showHealthDrivingDrillDown('${driver.type}', '${driver.indicatorStatus}', '${driver.overallStatus}')"
                       title="Show the ${driver.plots} ${driver.overallStatus} plot(s) with ${driver.label} ${driver.indicatorStatus}">${String(driver.plots).padStart(2, '0')} plot(s)</strong> (${driver.pct}%)<div style="font-size: 0.72rem; color: var(--text-secondary); font-style: italic;">${driver.basis}</div>`
                : '<span style="color: var(--text-secondary);">No stressed plots — no driving indicator.</span>'}
        </div>
    `;
}

/**
 * Unified Drill-down (now filters base details table instead of separate layout)
 */
function showHealthDrillDown(metric, status, plots) {
    clearHealthTableNarrowing();
    activeHealthFilter = { type: metric, status: status };

    if (currentHealthResults) {
        renderHealthSatelliteTable(currentHealthResults);
    }

    const wrapper = document.getElementById('base-health-table-wrapper');
    if (wrapper && wrapper.classList.contains('hidden')) {
        toggleHealthTableVisibility();
    }

    const tableHeader = document.getElementById('toggle-health-table-btn');
    if (tableHeader) {
        tableHeader.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
}

/**
 * Any drill-down starts from a clean table. A leftover search box or status dropdown
 * would silently intersect with the cell just clicked, so the row count shown would
 * not match the number on the card.
 */
function clearHealthTableNarrowing() {
    Object.keys(healthTableStatusFilters).forEach(k => { healthTableStatusFilters[k] = []; });
    const search = (typeof document !== 'undefined') ? document.getElementById('health-plot-search') : null;
    if (search) search.value = '';
}

/**
 * Drill-down from a Severity Breakdown cell: one Overall bucket, narrowed to plots
 * with exactly N indicators at that bucket's driving status.
 */
function showHealthSeverityDrillDown(overallStatus, count) {
    clearHealthTableNarrowing();
    activeHealthFilter = { kind: 'severity', overallStatus: overallStatus, count: count };
    revealHealthTable();
}

/** Drill-down from a Trend cell. */
function showHealthTrendDrillDown(trend, overallStatus, requireVerdict) {
    clearHealthTableNarrowing();
    activeHealthFilter = {
        kind: 'trend', trend: trend,
        overallStatus: overallStatus || '',
        requireVerdict: !!requireVerdict
    };
    revealHealthTable();
}

/** Drill-down from the partial-coverage note. */
function showHealthCoverageDrillDown(overallStatus) {
    clearHealthTableNarrowing();
    activeHealthFilter = { kind: 'coverage', overallStatus: overallStatus || '' };
    revealHealthTable();
}

/** Drill-down from the driving-indicator line. */
function showHealthDrivingDrillDown(type, status, overallStatus) {
    clearHealthTableNarrowing();
    activeHealthFilter = { kind: 'indicatorStatus', type: type, status: status, overallStatus: overallStatus || '' };
    revealHealthTable();
}

/**
 * Drill-down from a card's `Plots Analyzed (Covered)` count: every plot the card
 * actually counted, across all of its status buckets.
 *
 * `includeHarvested` is snapshotted at click time because the card counts over
 * `getHealthKpiResults`, which drops harvested plots unless that box is ticked. Without
 * it the table would open more rows than the number advertised.
 */
function showHealthAnalyzedDrillDown(type) {
    clearHealthTableNarrowing();
    const includeHarvested = (typeof document !== 'undefined')
        ? !!(document.getElementById('health-include-harvested') || {}).checked
        : false;
    activeHealthFilter = { kind: 'analyzed', type: type, includeHarvested: includeHarvested };
    revealHealthTable();
}

/** Re-render the table, open it if collapsed, and scroll to it. */
function revealHealthTable() {
    if (currentHealthResults) renderHealthSatelliteTable(currentHealthResults);
    const wrapper = document.getElementById('base-health-table-wrapper');
    if (wrapper && wrapper.classList.contains('hidden')) toggleHealthTableVisibility();
    const tableHeader = document.getElementById('toggle-health-table-btn');
    if (tableHeader) tableHeader.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/** Does a row satisfy one of the panel drill-downs? */
function matchesPanelFilter(res, filter, mode, windowDaysMap) {
    if (!filter || !filter.kind) return true;
    if (filter.kind === 'severity') return matchesSeverityCell(res, mode, filter.overallStatus, filter.count, windowDaysMap);
    if (filter.kind === 'trend') {
        if (filter.overallStatus && res.overallHealth !== filter.overallStatus) return false;
        // The panel's overall Trend counts only plots with a current verdict, so its
        // drill-down must exclude the same plots or it opens more rows than it promised.
        if (filter.requireVerdict && (!res.overallHealth || res.overallHealth === '-')) return false;
        return (res.healthTrend || '-') === filter.trend;
    }
    if (filter.kind === 'coverage') {
        if (filter.overallStatus && res.overallHealth !== filter.overallStatus) return false;
        return isPartialCoverage(res, mode, windowDaysMap);
    }
    if (filter.kind === 'analyzed') {
        // Reproduce the card's own pool (getHealthKpiResults) before asking the shared
        // bucket function, or the table admits rows the card never counted.
        if (!filter.includeHarvested && res.isHarvested === 'Yes') return false;
        if (getPreGerminationForMode(res, mode) === 'Yes') return false;
        const days = windowDaysMap ? windowDaysMap[filter.type] : undefined;
        return isAnalyzedForCard(res, filter.type, mode, days);
    }
    if (filter.kind === 'indicatorStatus') {
        // The driving-indicator count is "indicator at status, among plots in one
        // Overall bucket", so the drill-down must narrow on both to match the number.
        if (filter.overallStatus && res.overallHealth !== filter.overallStatus) return false;
        return getRowStatusForFilter(res, filter.type, mode) === filter.status;
    }
    return true;
}

/** Human description of a panel drill-down, for the filter banner. */
function describePanelFilter(filter, mode) {
    if (!filter || !filter.kind) return '';
    if (filter.kind === 'severity') {
        const driving = OVERALL_DRIVING_STATUS[filter.overallStatus] || '-';
        const n = filter.count;
        return `${filter.overallStatus} — ${n}${n >= 3 ? '+' : ''} indicator${n === 1 ? '' : 's'} ${driving}`;
    }
    if (filter.kind === 'trend') {
        return filter.overallStatus ? `${filter.overallStatus} — Trend: ${filter.trend}` : `Trend: ${filter.trend}`;
    }
    if (filter.kind === 'coverage') {
        return `${filter.overallStatus || 'Plots'} judged on fewer than 3 indicators`;
    }
    if (filter.kind === 'analyzed') {
        return `${getHealthTypeLabel(filter.type, mode)} — analyzed (covered) plots`;
    }
    if (filter.kind === 'indicatorStatus') {
        const base = `${getHealthTypeLabel(filter.type, mode)}: ${filter.status}`;
        return filter.overallStatus ? `${base} on ${filter.overallStatus} plots` : base;
    }
    return '';
}

function closeHealthDrillDown(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
}

function clearActiveHealthFilter() {
    activeHealthFilter = null;
    if (currentHealthResults) {
        renderHealthSatelliteTable(currentHealthResults);
    }
}

/**
 * Handle checkbox change to hide harvested plots in the base table
 */
function handleHealthBaseTableToggleChange() {
    if (currentHealthResults) {
        renderHealthSatelliteTable(currentHealthResults);
    }
}

/**
 * Base Table (Remains as detail view)
 */
function renderHealthSatelliteTable(results) {
    const container = document.getElementById('health-table-container');
    const sentinelOnly = document.getElementById('health-sentinel-only-toggle')?.checked || false;
    const showProviderPref = document.getElementById('health-provider-preference-toggle')?.checked || false;
    const hideHarvested = document.getElementById('health-hide-harvested-base-table')?.checked || false;
    const mode = getHealthDisplayMode();
    const loadGermCheckboxEl = document.getElementById('health-load-germination-checkbox');
    const showGermination = mode !== HEALTH_MODE_RAW && loadGermCheckboxEl && loadGermCheckboxEl.checked;
    const isV2 = mode === HEALTH_MODE_V2;
    const showApp = !!document.getElementById('health-load-app-summary-checkbox')?.checked;
    const mismatchOnly = !!document.getElementById('health-mismatch-only')?.checked;
    if (!container) return;

    // Overall Crop Health is derived at render time — stamp it before anything filters on it
    decorateOverallHealth(results, mode, !!showGermination);

    if (!results || results.length === 0) {
        container.innerHTML = '<p style="text-align: center; padding: 2rem; color: var(--text-secondary);">No satellite health data available.</p>';
        return;
    }

    let filteredResults = results;
    if (activeHealthFilter) {
        const includeHarvested = document.getElementById('health-include-harvested')?.checked || false;
        // Align drill-down rows with KPI counts (harvest toggle + pre-germination exclusion)
        filteredResults = getHealthKpiResults(filteredResults, includeHarvested, mode);
    }

    // Panel drill-downs (severity / trend / driving indicator) read overallHealth and
    // healthTrend, which decorateOverallHealth stamps further down, so they are applied
    // after it rather than here.
    if (activeHealthFilter && !activeHealthFilter.kind) {
        const { type, status } = activeHealthFilter;
        const windowInput = document.getElementById(`health-${type}-window`);
        const windowDays = windowInput ? parseInt(windowInput.value, 10) : (type === 'germination' ? 30 : 15);

        filteredResults = filteredResults.filter(res => {
            // Same bucket decision the card itself used, so a slice of the pie opens
            // exactly the plots it counted.
            return getHealthKpiBucket(res, type, mode, windowDays) === status;
        });
    }

    let displayResults = hideHarvested ? filteredResults.filter(r => r.isHarvested !== 'Yes') : filteredResults;

    // Hide plots the V2 revamp has not reached ("No card" rows). On by default: they
    // carry no V2 verdict to validate. Only applied in V2 mode, where the distinction
    // exists at all.
    const searchQuery = document.getElementById('health-plot-search')?.value || '';
    const beforeSearch = displayResults.length;
    displayResults = filterResultsByPlotSearch(displayResults, searchQuery);
    const searchHid = beforeSearch - displayResults.length;

    const hideV1Only = document.getElementById('health-hide-v1-plots')?.checked ?? true;
    let hiddenV1Count = 0;
    if (mode === HEALTH_MODE_V2 && hideV1Only) {
        const before = displayResults.length;
        displayResults = displayResults.filter(r => !isV1OnlyPlot(r, !!showApp));
        hiddenV1Count = before - displayResults.length;
    }

    // Overall must be stamped before the comparison filter/banner can use it
    decorateOverallHealth(displayResults, mode, !!showGermination);
    if (showApp && mismatchOnly) {
        displayResults = displayResults.filter(r => compareHealthToApp(r.overallHealth, r.appSummary && r.appSummary.overall) === 'Mismatch');
    }

    // Status filters run here, after decorateOverallHealth has stamped overallHealth:
    // the Overall filter reads that field, so it must not run before it exists.
    if (activeHealthFilter && activeHealthFilter.kind) {
        displayResults = displayResults.filter(r => matchesPanelFilter(r, activeHealthFilter, mode, buildHealthWindowDaysMap()));
    }

    const statusFilterCount = countActiveStatusFilters(healthTableStatusFilters);
    const beforeStatus = displayResults.length;
    if (statusFilterCount > 0) {
        displayResults = filterResultsByStatus(displayResults, healthTableStatusFilters, mode);
    }
    const statusHid = beforeStatus - displayResults.length;

    let filterBannerHtml = '';
    if (activeHealthFilter && activeHealthFilter.kind) {
        filterBannerHtml = `
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 1rem; flex-wrap: wrap;
                        margin-top: 1rem; padding: 0.6rem 0.9rem; border-radius: 8px;
                        background: rgba(6, 182, 212, 0.08); border: 1px solid rgba(6, 182, 212, 0.35);">
                <span style="font-size: 0.85rem; color: var(--text-primary);">
                    <i class="fas fa-filter"></i> Showing <strong>${describePanelFilter(activeHealthFilter, mode)}</strong>
                    — ${displayResults.length} plot${displayResults.length === 1 ? '' : 's'}
                </span>
                <button onclick="clearActiveHealthFilter()"
                    style="padding: 0.25rem 0.6rem; font-size: 0.75rem; border-radius: 4px; background: transparent;
                           border: 1px solid var(--border-color); color: var(--text-secondary); cursor: pointer;">
                    Clear filter
                </button>
            </div>`;
    } else if (activeHealthFilter) {
        const displayType = getHealthTypeLabel(activeHealthFilter.type, mode);
        const rawStatus = activeHealthFilter.status;
        let displayStatusText;
        if (rawStatus === GERM_WINDOW_EXCLUSION) {
            displayStatusText = 'In Germination Window';
        } else if (rawStatus === 'No Data') {
            displayStatusText = 'No Data';
        } else if (rawStatus.indexOf('Excluded (') === 0) {
            displayStatusText = `Excluded — ${getHealthCategoryLabel(activeHealthFilter.type, mode, rawStatus.replace('Excluded (', '').replace(')', ''))}`;
        } else {
            displayStatusText = getHealthCategoryLabel(activeHealthFilter.type, mode, rawStatus);
        }
        filterBannerHtml = `
            <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(6, 182, 212, 0.08); border: 1px solid rgba(6, 182, 212, 0.2); border-radius: 6px; padding: 0.5rem 1rem; margin-bottom: 1rem;">
                <span style="font-size: 0.85rem; color: var(--text-primary); font-weight: 500;">
                    Showing only plots with status <strong style="color: #06b6d4;">${displayStatusText}</strong> for <strong style="color: #06b6d4;">${displayType}</strong>
                </span>
                <button onclick="clearActiveHealthFilter()" style="padding: 0.25rem 0.5rem; background: #06b6d4; border: none; color: white; border-radius: 4px; font-size: 0.75rem; font-weight: 600; cursor: pointer;">Clear Filter</button>
            </div>
        `;
    }

    // Comparison banner: how many of our Overall verdicts agree with the app's
    if (showApp) {
        const cmp = summarizeAppComparison(hideHarvested ? filteredResults.filter(r => r.isHarvested !== 'Yes') : filteredResults, mode);
        const mismatchColor = cmp.mismatch > 0 ? '#ef4444' : '#10b981';
        filterBannerHtml += `
            <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(168, 85, 247, 0.08); border: 1px solid rgba(168, 85, 247, 0.25); border-radius: 6px; padding: 0.5rem 1rem; margin-bottom: 1rem;">
                <span style="font-size: 0.85rem; color: var(--text-primary); font-weight: 500;">
                    App comparison — Overall match: <strong style="color: #10b981;">${cmp.match}/${cmp.total}</strong>
                    &nbsp;·&nbsp; Mismatches: <strong style="color: ${mismatchColor};">${cmp.mismatch}</strong>
                    &nbsp;·&nbsp; Not comparable: <strong style="color: var(--text-secondary);">${cmp.notComparable}</strong>
                </span>
                <label style="display: flex; align-items: center; gap: 0.4rem; font-size: 0.8rem; color: var(--text-primary); cursor: pointer; font-weight: 600;">
                    <input type="checkbox" id="health-mismatch-only" ${mismatchOnly ? 'checked' : ''} onchange="handleHealthBaseTableToggleChange()">
                    <span>Show mismatches only</span>
                </label>
            </div>
        `;
    }

    // Say what was hidden, so an empty-looking table is never a mystery
    // Status filter bar, built here rather than in the static HTML because the columns
    // and their category names both depend on the active display mode.
    const statusFilterBarHtml = (() => {
        const types = getStatusFilterTypes(mode, !!showGermination);
        const selects = types.map(t => {
            const picked = toStatusFilterArray(healthTableStatusFilters[t]);
            const active = picked.length > 0;
            const isOpen = healthOpenFilterPanel === t;
            // Summary says what is on without opening the panel: one value by name,
            // several by count, so a narrowed column is never silently narrowed.
            const summary = picked.length === 0
                ? 'All'
                : (picked.length === 1 ? getStatusFilterOptionLabel(t, mode, picked[0]) : `${picked.length} selected`);
            const boxes = getStatusFilterOptions(t, mode).map(c => {
                const on = picked.indexOf(c) !== -1;
                return `
                    <label style="display: flex; align-items: center; gap: 0.45rem; padding: 0.25rem 0.1rem;
                                  font-size: 0.78rem; color: var(--text-primary); cursor: pointer; white-space: nowrap;">
                        <input type="checkbox" ${on ? 'checked' : ''}
                            onchange="handleHealthStatusFilterToggle('${t}', '${String(c).replace(/'/g, "\\'")}', this.checked)"
                            style="cursor: pointer;">
                        <span>${getStatusFilterOptionLabel(t, mode, c)}</span>
                    </label>`;
            }).join('');
            return `
                <div style="display: flex; align-items: center; gap: 0.35rem; font-size: 0.78rem; color: var(--text-secondary);">
                    <span style="white-space: nowrap;">${getStatusFilterLabel(t, mode)}</span>
                    <details ${isOpen ? 'open' : ''} ontoggle="setHealthFilterPanelOpen('${t}', this.open)"
                             style="position: relative;">
                        <summary class="health-filter-summary" style="list-style: none; cursor: pointer; padding: 0.25rem 0.5rem; border-radius: 4px;
                                        min-width: 86px; color: var(--text-primary); background: rgba(0,0,0,0.25);
                                        border: 1px solid ${active ? '#06b6d4' : 'var(--border-color)'};">
                            ${summary} <span style="opacity: 0.6;">&#9662;</span>
                        </summary>
                        <div style="position: absolute; z-index: 30; top: calc(100% + 4px); left: 0; min-width: 190px;
                                    padding: 0.5rem 0.6rem; border-radius: 6px; background: #0f2630;
                                    border: 1px solid rgba(6, 182, 212, 0.45); box-shadow: 0 8px 20px rgba(0,0,0,0.45);">
                            ${boxes}
                            ${active ? `
                                <button onclick="clearHealthStatusFilterColumn('${t}')"
                                    style="margin-top: 0.4rem; width: 100%; padding: 0.25rem; font-size: 0.72rem;
                                           border-radius: 4px; background: transparent; cursor: pointer;
                                           border: 1px solid var(--border-color); color: var(--text-secondary);">
                                    Clear this filter
                                </button>` : ''}
                        </div>
                    </details>
                </div>`;
        }).join('');

        return `
            <div style="display: flex; align-items: center; gap: 0.9rem; flex-wrap: wrap; margin-top: 1rem;
                        padding: 0.6rem 0.75rem; border-radius: 8px;
                        background: rgba(6, 182, 212, 0.04); border: 1px solid rgba(6, 182, 212, 0.18);">
                <span style="font-size: 0.78rem; font-weight: 700; color: var(--text-secondary); text-transform: uppercase; letter-spacing: 0.04em;">
                    <i class="fas fa-filter"></i> Status
                </span>
                ${selects}
                ${statusFilterCount > 0 ? `
                    <button onclick="clearHealthStatusFilters()"
                        style="padding: 0.25rem 0.6rem; font-size: 0.75rem; border-radius: 4px; background: transparent;
                               border: 1px solid var(--border-color); color: var(--text-secondary); cursor: pointer;">
                        Clear ${statusFilterCount}
                    </button>
                    <span style="font-size: 0.78rem; color: var(--text-secondary);">
                        ${displayResults.length} of ${beforeStatus} plot${beforeStatus === 1 ? '' : 's'}${statusHid > 0 ? ` (${statusHid} filtered out)` : ''}
                    </span>` : ''}
            </div>`;
    })();

    const searchNoticeHtml = (searchQuery && searchQuery.trim()) ? `
        <div style="margin-top: 0.75rem; padding: 0.5rem 0.75rem; border-radius: 6px; font-size: 0.8rem;
                    background: rgba(6, 182, 212, 0.08); border: 1px solid rgba(6, 182, 212, 0.3);
                    color: var(--text-primary);">
            <i class="fas fa-magnifying-glass"></i> Search <strong>"${searchQuery.trim()}"</strong>:
            showing ${displayResults.length} of ${beforeSearch} plot${beforeSearch === 1 ? '' : 's'}
            ${searchHid > 0 ? `(${searchHid} filtered out)` : ''}
        </div>` : '';

    const hiddenNoticeHtml = hiddenV1Count > 0 ? `
        <div style="margin-top: 0.75rem; padding: 0.5rem 0.75rem; border-radius: 6px; font-size: 0.8rem;
                    background: rgba(148, 163, 184, 0.08); border: 1px solid rgba(148, 163, 184, 0.25);
                    color: var(--text-secondary);">
            <i class="fas fa-eye-slash"></i> ${hiddenV1Count} V1-only plot${hiddenV1Count === 1 ? '' : 's'} hidden
            (no Crop Health V2 data). Untick <strong>Hide only V1 plots</strong> to show them.
        </div>` : '';

    if (displayResults.length === 0) {
        container.innerHTML = filterBannerHtml + statusFilterBarHtml + searchNoticeHtml + hiddenNoticeHtml +
            '<p style="text-align: center; padding: 2rem; color: var(--text-secondary);">No plots matching the active filter.</p>';
        return;
    }

    // Headers stay put while the body scrolls, so a 100-row table never loses its
    // column names. The background must be OPAQUE: the old translucent cyan let rows
    // show through once the header started overlapping them.
    const th = (label) => `<th class="health-th" style="padding: 1rem;">${label}</th>`;

    let html = filterBannerHtml + statusFilterBarHtml + searchNoticeHtml + hiddenNoticeHtml + `
        <div class="metrics-grid" style="grid-template-columns: 1fr; margin-top: 1rem;">
            <div class="metric-card health-table-scroll" style="padding: 0; overflow: auto; max-height: 72vh;">
                <table style="width: 100%; border-collapse: separate; border-spacing: 0; font-size: 0.85rem;">
                    <thead>
                        <tr style="text-align: left;">
                            ${th('Plot Name')}
                            ${isV2 ? th('Overall Health') : ''}
                            ${isV2 ? th('Trend') : ''}
                            ${isV2 ? th('Affected Indicators') : ''}
                            ${showApp ? th('App (API)') : ''}
                            ${showApp ? th('Match') : ''}
                            ${th(getHealthTypeLabel('greenness', mode) + ' (P / S)')}
                            ${th(getHealthTypeLabel('nitrogen', mode) + ' (P / S)')}
                            ${th(getHealthTypeLabel('water', mode) + ' (Sentinel)')}
                            ${showGermination ? th('Germination (P / S)') : ''}
                            ${showGermination ? th('Germination Window') : ''}
                            ${th('Harvested')}
                            ${th('Harvested Date')}
                            ${th('Pre-Germination')}
                        </tr>
                    </thead>
                    <tbody>
    `;

    // Sort results by plotName ascending
    const sortedResults = [...displayResults].sort((a, b) => {
        return (a.plotName || '').localeCompare(b.plotName || '', undefined, { numeric: true, sensitivity: 'base' });
    });

    sortedResults.forEach(res => {
        const formatCellDate = (dateStr) => {
            if (!dateStr || dateStr === '-') return '-';
            const d = new Date(dateStr);
            return isNaN(d.getTime()) ? dateStr : formatDateToDMY(d);
        };

        const lBadgeHtml = ` <span style="background: rgba(6, 182, 212, 0.15); color: #06b6d4; font-size: 0.65rem; padding: 1px 4px; border-radius: 3px; font-weight: 600; display: inline-block; vertical-align: middle;">L</span>`;

        const line = (text, color, extraStyle, tooltip) => `<div style="font-size: 0.8rem; font-weight: 600; color: ${color};${extraStyle || ''}"${tooltip ? ` title="${tooltip}"` : ''}>${text}</div>`;
        const plStyle = ' margin-top: 0.25rem; border-top: 1px dashed rgba(255,255,255,0.1); padding-top: 0.25rem;';

        /**
         * One indicator column: Planet line (skipped for Sentinel-only metrics),
         * Sentinel line, then the PL line — identical layout in all three modes.
         */
        const indicatorCell = (type) => {
            const f = getHealthValueField(type, mode);
            const pctField = { greenness: 'VigorPct', nitrogen: 'NutritionPct', water: 'WaterPct' }[type];
            const planetTip = isV2 && f.p ? formatMetricPctTooltip(res['planet' + pctField]) : '';
            const sentinelTip = isV2 ? formatMetricPctTooltip(res['sentinel' + pctField]) : '';

            // Dates are mode-specific: V2 reads the latest record carrying cropMetrics,
            // which may be older than the latest capture used by legacy/rawIndex.
            const pDateRaw = res[f.pDate];
            const sDateRaw = res[f.sDate];
            const pDateText = formatCellDate(pDateRaw);
            const sDateText = formatCellDate(sDateRaw);

            // The L badge compares the two dates actually shown in this cell
            const sNewer = (() => {
                if (sDateRaw && sDateRaw !== '-' && pDateRaw && pDateRaw !== '-') {
                    return new Date(sDateRaw).getTime() > new Date(pDateRaw).getTime();
                }
                return !!(sDateRaw && sDateRaw !== '-' && (!pDateRaw || pDateRaw === '-'));
            })();
            const pBadge = (!sNewer && pDateRaw && pDateRaw !== '-') ? lBadgeHtml : '';
            const sBadgeHtml = (sNewer && sDateRaw && sDateRaw !== '-') ? lBadgeHtml : '';

            let inner = '';
            if (f.p) {
                const pVal = formatHealthDisplayValue(type, res[f.p], mode);
                const pColor = getHealthDisplayColor(type, res[f.p], mode);
                inner += line((!pDateRaw || pDateRaw === '-') ? 'P: -' : `P: ${pDateText} : ${pVal}${pBadge}`, pColor, '', planetTip);
            }
            const sVal = formatHealthDisplayValue(type, res[f.s], mode);
            const sColor = getHealthDisplayColor(type, res[f.s], mode);
            const sPrefix = f.p ? 'S: ' : '';
            inner += line(
                (!sDateRaw || sDateRaw === '-') ? (f.p ? 'S: -' : '-') : `${sPrefix}${sDateText} : ${sVal}${f.p ? sBadgeHtml : ''}`,
                sColor,
                f.p ? ' margin-top: 0.25rem;' : '',
                sentinelTip
            );

            // PL: water carries no provider prefix (Sentinel-only in every mode)
            const isWater = type === 'water';
            const plRaw = res[f.pl];
            const plDateRaw = res[f.plDate];
            const plDateText = formatCellDate(plDateRaw);
            const plMissing = isWater
                ? (plRaw === '-' || plRaw === undefined)
                : (!plDateRaw || plDateRaw === '-');
            const plVal = formatHealthDisplayValue(type, plRaw, mode);
            const plColor = plMissing ? 'var(--text-secondary)' : getHealthDisplayColor(type, plRaw, mode);
            const plProv = (res[f.plProvider] === 'Planet') ? 'P' : 'S';
            const plText = plMissing
                ? 'PL: -'
                : (isWater ? `PL: ${plDateText} : ${plVal}` : `PL: ${plProv} : ${plDateText} : ${plVal}`);
            inner += line(plText, plColor, plStyle);

            return `<td style="padding: 0.75rem;">${inner}</td>`;
        };

        // Overall Crop Health (V2 only)
        let overallCellHtml = '';
        if (isV2) {
            const oStatus = res.overallHealth || '-';
            const oColor = getOverallHealthColor(oStatus);
            const oDate = formatCellDate(res.overallDate);
            const sourceNote = res.overallSource === 'Germination'
                ? 'Judged on germination only (germination window still open)'
                : 'Judged on Crop Vigor / Nutrition / Water Status';
            overallCellHtml = `
                <td style="padding: 0.75rem;" title="${sourceNote}">
                    <div style="font-size: 0.85rem; font-weight: 700; color: ${oColor};">${oStatus}</div>
                    <div style="font-size: 0.72rem; color: var(--text-secondary); margin-top: 0.2rem;">${oDate === '-' ? '-' : oDate}</div>
                    <div style="font-size: 0.68rem; color: var(--text-secondary); font-style: italic;">${res.overallSource === 'Germination' ? 'via Germination' : 'via Indicators'}</div>
                </td>
            `;
        }

        // Germination Cell
        let germinationCellHtml = '';
        let germWindowCellHtml = '';
        if (showGermination) {
            const planetGermDateFormatted = formatCellDate(res.planetGermDate);
            const sentinelGermDateFormatted = formatCellDate(res.sentinelGermDate);
            const plGermDateFormatted = formatCellDate(res.plGermDate);

            const planetGermStatus = formatGerminationStatus(res.planetGermination);
            const sentinelGermStatus = formatGerminationStatus(res.sentinelGermination);
            const plGermStatus = formatGerminationStatus(res.plGermination);

            const hasSentinelGermNewer = (() => {
                if (res.sentinelGermDate !== '-' && res.planetGermDate !== '-') {
                    const pDate = new Date(res.planetGermDate);
                    const sDate = new Date(res.sentinelGermDate);
                    return sDate.getTime() > pDate.getTime();
                }
                return res.sentinelGermDate !== '-' && res.planetGermDate === '-';
            })();

            const planetGermLBadge = (!hasSentinelGermNewer && res.planetGermDate !== '-') ? lBadgeHtml : '';
            const sentinelGermLBadge = (hasSentinelGermNewer && res.sentinelGermDate !== '-') ? lBadgeHtml : '';

            const plGermProviderText = res.plGermProvider === 'Planet' ? 'P' : 'S';
            const plGermDisplayText = res.plGermDate === '-' ? 'PL: -' : `PL: ${plGermProviderText} : ${plGermDateFormatted} : ${plGermStatus}`;
            const plGermColor = res.plGermDate === '-' ? 'var(--text-secondary)' : getGerminationColor(plGermStatus);

            germinationCellHtml = `
                <td style="padding: 0.75rem;">
                    ${line(res.planetGermDate === '-' ? 'P: -' : `P: ${planetGermDateFormatted} : ${planetGermStatus}${planetGermLBadge}`, getGerminationColor(planetGermStatus), '', formatMetricPctTooltip(res.planetGermPerc))}
                    ${line(res.sentinelGermDate === '-' ? 'S: -' : `S: ${sentinelGermDateFormatted} : ${sentinelGermStatus}${sentinelGermLBadge}`, getGerminationColor(sentinelGermStatus), ' margin-top: 0.25rem;', formatMetricPctTooltip(res.sentinelGermPerc))}
                    ${line(plGermDisplayText, plGermColor, plStyle)}
                </td>
            `;

            const isOpen = res.inGerminationWindow === 'Yes';
            const windowText = res.germWindowEnd && res.germWindowEnd !== '-'
                ? (isOpen ? `Open until ${formatUtcDateToDMY(res.germWindowEnd)}` : `Closed ${formatUtcDateToDMY(res.germWindowEnd)}`)
                : '-';
            const windowTip = (res.germWindowStart && res.germWindowStart !== '-')
                ? `Window: ${formatUtcDateToDMY(res.germWindowStart)} to ${formatUtcDateToDMY(res.germWindowEnd)}${res.planetGermDas !== '-' ? ` | DAS: ${res.planetGermDas}` : ''}`
                : '';
            germWindowCellHtml = `
                <td style="padding: 0.75rem;" title="${windowTip}">
                    <span style="font-size: 0.78rem; font-weight: 600; color: ${isOpen ? '#a855f7' : 'var(--text-secondary)'};">${windowText}</span>
                </td>
            `;
        }

        // --- Trend + Affected Indicators (V2 only) ---
        let trendCellHtml = '', affectedCellHtml = '';
        if (isV2) {
            const tr = res.healthTrend || '-';
            const hist = Array.isArray(res.healthHistory) ? res.healthHistory : [];
            // A trend needs two SCORED observations; captures with empty cropMetrics
            // ({}) are not observations, so say so rather than showing a bare "-".
            let reason = '';
            if (tr === '-') {
                reason = res.metricsShape === 'empty' ? 'no scored captures yet' : 'no V2 observations';
            } else if (hist.length === 1) {
                reason = 'first observation';
            }
            const histTip = hist.length
                ? hist.slice(0, 6).map(h => `${formatCellDate(h.date)}: ${h.status}${h.fallbacks && h.fallbacks.length ? ' (carried: ' + h.fallbacks.join(', ') + ')' : ''}`).join('\n')
                : 'No scored V2 observations for this plot';
            trendCellHtml = `
                <td style="padding: 0.75rem;" title="${histTip}">
                    <div style="font-size: 0.82rem; font-weight: 700; color: ${getHealthTrendColor(tr)};">${getHealthTrendIcon(tr)} ${tr}</div>
                    <div style="font-size: 0.68rem; color: var(--text-secondary); margin-top: 0.2rem;">${hist.length} scored obs</div>
                    ${reason ? `<div style="font-size: 0.65rem; color: var(--text-secondary); font-style: italic;">${reason}</div>` : ''}
                </td>
            `;

            const affectedWindows = buildHealthWindowDaysMap();
            // Only the indicators driving the plot's status, so this cell and the
            // severity breakdown always name the same ones.
            const affected = getAffectedIndicators(res, mode, affectedWindows);
            const affectedColor = affected.status === 'Critical' ? '#ef4444' : '#f59e0b';
            const chip = (t, color) => `<span style="display: inline-block; font-size: 0.68rem; font-weight: 700; padding: 1px 5px; margin: 1px 2px 1px 0; border-radius: 3px; background: ${color}22; color: ${color}; border: 1px solid ${color}55;">${getHealthTypeLabel(t, mode)}</span>`;
            const chips = affected.types.map(t => chip(t, affectedColor)).join('');
            affectedCellHtml = `<td style="padding: 0.75rem;">${chips || '<span style="color: var(--text-secondary);">-</span>'}</td>`;
        }

        // --- App (API) comparison cells ---
        let appCellHtml = '', matchCellHtml = '';
        if (showApp) {
            const a = res.appSummary;
            if (!a) {
                appCellHtml = `<td style="padding: 0.75rem; color: var(--text-secondary); font-size: 0.78rem;">No card</td>`;
                matchCellHtml = `<td style="padding: 0.75rem; color: var(--text-secondary);">-</td>`;
            } else {
                const metricLine = (label, key) => {
                    const m = a.metrics[key];
                    if (!m) return `<div style="font-size: 0.72rem; color: var(--text-secondary);">${label}: -</div>`;
                    const st = formatCropMetricStatus(m.status);
                    const col = key === 'GERMINATION' ? getGerminationColor(formatGerminationStatus(m.status)) : getCropMetricStatusColor(st);
                    const fb = m.fallback ? ` <span title="Carried over from an older health card" style="color:#f59e0b;">⚠</span>` : '';
                    return `<div style="font-size: 0.72rem; color: ${col};" title="${formatMetricPctTooltip(m.pct)} | severity: ${m.normalizedSeverity} | cloud: ${m.cloudPercentage}%">${label}: ${st === '-' ? m.status : st} <span style="color: var(--text-secondary);">(${m.provider} ${formatCellDate(m.date)})</span>${fb}</div>`;
                };
                const appTip = `Tier: ${a.tierName} | Area severity: ${a.areaSeverity} | Previous: ${a.previousStatus} on ${formatCellDate(a.previousDate)} | Stage: ${a.cropStageName} | Harvest window: ${a.harvestWindowStartDate} to ${a.harvestWindowEndDate}`;
                appCellHtml = `
                    <td style="padding: 0.75rem;" title="${appTip}">
                        <div style="font-size: 0.85rem; font-weight: 700; color: ${getOverallHealthColor(a.overall)};">${a.overall === '-' ? (a.overallRaw || '-') : a.overall}</div>
                        <div style="font-size: 0.72rem; color: var(--text-secondary); margin-bottom: 0.25rem;">
                            ${formatCellDate(a.captureDate)} ·
                            <span style="font-weight: 700; color: ${getHealthTrendColor(mapAppTrend(a.trend))}; background: ${getHealthTrendColor(mapAppTrend(a.trend))}1f; padding: 0 4px; border-radius: 3px;">${getHealthTrendIcon(mapAppTrend(a.trend))} ${a.trend}</span>
                            · critical <strong style="color: ${a.criticalScore > 0 ? '#ef4444' : 'var(--text-secondary)'};">${a.criticalScore}</strong>
                        </div>
                        ${metricLine('V', 'VIGOR')}
                        ${metricLine('N', 'NUTRITION')}
                        ${metricLine('W', 'WATER_STATUS')}
                        ${metricLine('G', 'GERMINATION')}
                    </td>
                `;
                const verdict = compareHealthToApp(res.overallHealth, a.overall);
                const vColor = verdict === 'Match' ? '#10b981' : (verdict === 'Mismatch' ? '#ef4444' : 'var(--text-secondary)');
                const vText = verdict === 'Match' ? '✓ Match' : (verdict === 'Mismatch' ? '✗ Mismatch' : '-');
                const perInd = ['greenness', 'nitrogen', 'water']
                    .map(t => `${getHealthTypeLabel(t, mode)}: ${compareIndicatorToApp(getHealthMetricForPlot(res, t, mode).status, a.metrics[appMetricTypeFor(t)])}`)
                    .join(' | ')
                    + `\nTrend — ours: ${res.healthTrend || '-'} | app: ${mapAppTrend(a.trend)} (app basis: previous card ${a.previousStatus} on ${formatCellDate(a.previousDate)})`;
                matchCellHtml = `
                    <td style="padding: 0.75rem;" title="${perInd}">
                        <div style="font-size: 0.8rem; font-weight: 700; color: ${vColor};">${vText}</div>
                        <div style="font-size: 0.68rem; color: var(--text-secondary); margin-top: 0.2rem;">ours: ${res.overallHealth || '-'}</div>
                    </td>
                `;
            }
        }

        html += `
            <tr style="border-bottom: 1px solid var(--border-color)">
                <td class="health-plot-cell" style="padding: 0.75rem; color: var(--text-primary); font-weight: 500;">${res.plotName}</td>
                ${overallCellHtml}
                ${trendCellHtml}
                ${affectedCellHtml}
                ${appCellHtml}
                ${matchCellHtml}
                ${indicatorCell('greenness')}
                ${indicatorCell('nitrogen')}
                ${indicatorCell('water')}
                ${germinationCellHtml}
                ${germWindowCellHtml}
                <td style="padding: 0.75rem; color: ${res.isHarvested === 'Yes' ? '#10b981' : '#f59e0b'}; font-weight: 600;">${res.isHarvested}</td>
                <td style="padding: 0.75rem; color: var(--text-secondary);">${res.harvestedDate || '-'}</td>
                <td style="padding: 0.75rem; color: ${getPreGerminationForMode(res, mode) === 'Yes' ? '#f59e0b' : 'var(--text-secondary)'}; font-weight: 600;">${getPreGerminationForMode(res, mode) || '-'}</td>
            </tr>
        `;
    });

    html += `</tbody></table></div></div>`;
    container.innerHTML = html;
}

/**
 * --- Harvest Status (Health Version) ---
 * Re-added to support the legacy "Load Collected" functionality if needed.
 */
async function handleLoadHealthHarvestStatus() {
    const planTypeId = document.getElementById('health-harvest-plantype-id')?.value?.trim();
    if (!planTypeId) { alert("Please enter a Plantype ID."); return; }
    if (!currentHealthResults) { alert("Please load Health Data first."); return; }

    const btn = document.getElementById('load-health-harvest-status-btn');
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Loading...'; }

    try {
        const tasks = await fetchHealthHarvestTasks(planTypeId);
        renderHealthHarvestStatus(currentHealthResults, tasks);
    } catch (error) {
        console.error("Error loading health harvest status:", error);
    } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = '📥 Load Collected Harvest'; }
    }
}

async function fetchHealthHarvestTasks(planTypeId) {
    const baseUrl = getServerUrl();
    const allTasks = [];
    for (const projectId of selectedProjectIds) {
        try {
            const url = `${baseUrl}/api/user-aggregate/harvest-tasks?environment=${encodeURIComponent(currentEnvironment)}&projectId=${encodeURIComponent(projectId)}&planTypeId=${encodeURIComponent(planTypeId)}`;
            const response = await fetch(url, { headers: { 'Authorization': `Bearer ${authToken}`, 'ngrok-skip-browser-warning': 'true' } });
            const data = await response.json();
            if (response.ok && data.records) allTasks.push(...data.records);
        } catch (e) { console.error(e); }
    }
    return allTasks;
}

function renderHealthHarvestStatus(processedPlots, tasks) {
    const section = document.getElementById('health-harvest-status-section');
    const tbody = document.getElementById('health-harvest-status-tbody');
    const statPlotsEl = document.getElementById('health-stat-harvest-plots-covered');
    const statCollectedEl = document.getElementById('health-stat-harvest-collected');

    if (!section || !tbody) return;

    tbody.innerHTML = '';
    section.classList.remove('hidden');
    lastHealthProcessedPlots = processedPlots;
    lastHealthHarvestTasks = tasks;

    const tasksByPlot = {};
    tasks.forEach(t => { const id = String(t.croppableAreaId); if (!tasksByPlot[id]) tasksByPlot[id] = []; tasksByPlot[id].push(t); });

    // Use currentHealthResults (already contains isHarvested info)
    const harvestedWithData = processedPlots.filter(p => p.isHarvested === 'Yes' && tasksByPlot[String(p.caId)]);

    let totalCollected = 0;
    const coveredCaIds = new Set();
    const detailRows = [];

    const windowAggregates = {
        'Before Window': { count: 0, collected: 0, expected: 0, predicted: 0, color: '#f59e0b' },
        'Within Window': { count: 0, collected: 0, expected: 0, predicted: 0, color: '#10b981' },
        'Post Window': { count: 0, collected: 0, expected: 0, predicted: 0, color: '#3b82f6' }
    };

    harvestedWithData.forEach(plot => {
        const caId = String(plot.caId);
        const plotTasks = tasksByPlot[caId];
        const status = 'Within Window'; // Simplified window logic
        
        const agg = windowAggregates[status];
        if (agg) agg.count++;

        plotTasks.forEach(task => {
            const ton = (parseFloat(task.qty) || 0) * 1; 
            totalCollected += ton;
            if (agg) agg.collected += ton;
            detailRows.push({ name: plot.plotName, date: task.actualClosedDate, qty: task.qty, unit: task.unit, ton: ton });
        });
        coveredCaIds.add(caId);
    });

    tbody.innerHTML = detailRows.map(r => `
        <tr style="border-bottom: 1px solid var(--border-color)">
            <td style="padding: 1rem; color: var(--text-primary); font-weight: 500;">${r.name}</td>
            <td style="padding: 1rem; color: var(--text-secondary);">${r.date}</td>
            <td style="padding: 1rem; color: var(--text-secondary);">-</td>
            <td style="padding: 1rem; color: var(--text-secondary);">-</td>
            <td style="padding: 1rem; color: var(--text-primary); font-weight: 600;">${r.qty}</td>
            <td style="padding: 1rem; color: var(--text-secondary);">${r.unit}</td>
            <td style="padding: 1rem; color: var(--secondary-color); font-weight: 700;">${r.ton.toFixed(2)}</td>
            <td style="padding: 1rem; color: #f59e0b;">NA</td>
        </tr>
    `).join('');

    if (statPlotsEl) statPlotsEl.textContent = `${coveredCaIds.size} / ${processedPlots.filter(p => p.isHarvested === "Yes").length}`;
    if (statCollectedEl) statCollectedEl.textContent = `${totalCollected.toFixed(2)} metric ton`;
    
    document.getElementById('health-harvest-status-results')?.classList.remove('hidden');
    renderHealthHarvestWindowStatus(windowAggregates);
}

function renderHealthHarvestWindowStatus(aggregates) {
    const container = document.getElementById('health-harvest-window-status-container');
    const tbody = document.getElementById('health-harvest-window-summary-tbody');
    if (!container || !tbody) return;

    container.classList.remove('hidden');
    const statuses = ['Before Window', 'Within Window', 'Post Window'];
    tbody.innerHTML = statuses.map(s => {
        const d = aggregates[s];
        return `
            <tr style="border-bottom: 1px solid var(--border-color)">
                <td style="padding: 1.25rem 1rem; font-weight: 500; color: #60a5fa;">${s}</td>
                <td style="padding: 1.25rem 1rem; text-align: center; color: var(--text-primary);">${d.count}</td>
                <td style="padding: 1.25rem 1rem; text-align: center; color: #10b981;">${d.collected.toFixed(2)}</td>
                <td style="padding: 1.25rem 1rem; text-align: center;">-</td>
                <td style="padding: 1.25rem 1rem; text-align: center; color: #f59e0b;">NA</td>
            </tr>
        `;
    }).join('');

    // Reusing the global chart var from top if it were defined, but we'll use a local check
    const canvas = document.getElementById('health-harvest-window-pie-chart');
    if (canvas) {
        // We might need a global for this pie too if it needs destroying
        if (window.healthHarvestWindowPieChart) window.healthHarvestWindowPieChart.destroy();
        window.healthHarvestWindowPieChart = new Chart(canvas.getContext('2d'), {
            type: 'pie',
            data: {
                labels: statuses,
                datasets: [{ data: statuses.map(s => aggregates[s].count), backgroundColor: statuses.map(s => aggregates[s].color) }]
            },
            options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
        });
    }
}

// =============================================
// DYNAMIC UNIT CONVERSION SYSTEM (TESTABLE ENGINE)
// =============================================
function resolveUnitId(unitType, candidateKeys, masterData = null) {
    const data = masterData || (typeof window !== 'undefined' ? window.tenantUnitMasterCache : null);
    if (!data || !Array.isArray(data['unit-master'])) return null;

    const targetType = (unitType || '').toLowerCase();
    const candidates = (Array.isArray(candidateKeys) ? candidateKeys : [candidateKeys])
        .filter(k => k !== null && k !== undefined)
        .map(k => String(k).trim().toLowerCase());

    if (candidates.length === 0) return null;

    const unitsOfType = data['unit-master'].filter(u => 
        (u.unitType || '').toLowerCase() === targetType
    );

    for (const cand of candidates) {
        const match = unitsOfType.find(u => 
            (u.unitCode && u.unitCode.toLowerCase() === cand) ||
            (u.name && u.name.toLowerCase() === cand) ||
            (u.unitSymbol && u.unitSymbol.toLowerCase() === cand) ||
            (u.unitShortCode && u.unitShortCode.toLowerCase() === cand)
        );
        if (match) return match.id;
    }

    for (const cand of candidates) {
        const match = unitsOfType.find(u => {
            const uName = (u.name || '').toLowerCase();
            const uCode = (u.unitCode || '').toLowerCase();
            const uSym = (u.unitSymbol || '').toLowerCase();

            if (targetType === 'mass') {
                if ((cand === 'kgs' || cand === 'kg' || cand === 'kilogram' || cand === 'kilograms') &&
                    (uCode === 'kilogram' || uName === 'kilogram' || uSym === 'kg')) return true;
                if ((cand === 'tonne' || cand === 'tonnes' || cand === 'mt' || cand === 'metric ton' || cand === 'ton (metric)') &&
                    (uCode.includes('metric') || uName.includes('metric') || uSym === 'mt')) return true;
                if ((cand === 'ton' || cand === 'tons' || cand === 'us ton') &&
                    (uCode === 'ton' || uName === 'ton' || uSym === 'ton')) return true;
                if ((cand === 'quintal' || cand === 'qtl') &&
                    (uCode === 'quintal' || uName === 'quintal')) return true;
                if ((cand === 'gram' || cand === 'g') &&
                    (uCode === 'gram' || uName === 'gram' || uSym === 'g')) return true;
            }

            if (targetType === 'area') {
                if ((cand === 'acre' || cand === 'acres' || cand === 'ac') &&
                    (uCode === 'acre' || uName === 'acre' || uSym === 'acre')) return true;
                if ((cand === 'ha' || cand === 'hectare' || cand === 'hectares') &&
                    (uCode === 'hectare' || uName === 'hectare' || uSym === 'ha' || uSym.toLowerCase() === 'hectare')) return true;
                if ((cand === 'sq mt' || cand === 'square meter' || cand === 'sqm') &&
                    (uCode.includes('square_meter') || uName.includes('square meter'))) return true;
                if ((cand === 'bigha') && (uCode === 'bigha' || uName === 'bigha')) return true;
                if ((cand === 'gunta') && (uCode === 'gunta' || uName === 'gunta')) return true;
            }

            return false;
        });
        if (match) return match.id;
    }

    return null;
}

function getFallbackFactor(src, tgt, unitType) {
    const type = (unitType || '').toLowerCase();
    if (type === 'area') {
        const isSrcAcre = src.includes('acre') || src === 'ac';
        const isSrcHa = src.includes('ha') || src.includes('hectare');
        const isTgtAcre = tgt.includes('acre') || tgt === 'ac';
        const isTgtHa = tgt.includes('ha') || tgt.includes('hectare');

        if (isSrcHa && isTgtAcre) return 2.47105;
        if (isSrcAcre && isTgtHa) return 0.404686;
        return 1.0;
    }
    if (type === 'mass') {
        const toTon = (u) => {
            if (u.includes('metric') || u === 'tonne' || u === 'tonnes' || u === 'mt') return 1.0;
            if (u === 'kgs' || u === 'kg' || u.includes('kilogram')) return 0.001;
            if (u === 'ton' || u === 'tons') return 0.9071847;
            if (u === 'quintal') return 0.1;
            if (u === 'gram' || u === 'g') return 0.000001;
            return 1.0;
        };
        const srcToTon = toTon(src);
        const tgtToTon = toTon(tgt);
        return tgtToTon > 0 ? (srcToTon / tgtToTon) : 1.0;
    }
    return 1.0;
}

function getDynamicFactor(srcCandidate, tgtCandidate, unitType, masterData = null) {
    const data = masterData || (typeof window !== 'undefined' ? window.tenantUnitMasterCache : null);

    const sStr = String(Array.isArray(srcCandidate) ? srcCandidate[0] : srcCandidate || '').trim().toLowerCase();
    const tStr = String(Array.isArray(tgtCandidate) ? tgtCandidate[0] : tgtCandidate || '').trim().toLowerCase();

    if (sStr === tStr) return 1.0;

    const srcId = resolveUnitId(unitType, srcCandidate, data);
    const tgtId = resolveUnitId(unitType, tgtCandidate, data);

    if (srcId !== null && tgtId !== null) {
        if (srcId === tgtId) return 1.0;

        if (data && Array.isArray(data['unit-conversion'])) {
            const direct = data['unit-conversion'].find(r => 
                Number(r.fromUnitId) === Number(srcId) && Number(r.toUnitId) === Number(tgtId)
            );
            if (direct && !isNaN(parseFloat(direct.conversionFactor))) {
                return parseFloat(direct.conversionFactor);
            }

            const reciprocal = data['unit-conversion'].find(r => 
                Number(r.fromUnitId) === Number(tgtId) && Number(r.toUnitId) === Number(srcId)
            );
            if (reciprocal && !isNaN(parseFloat(reciprocal.conversionFactor)) && parseFloat(reciprocal.conversionFactor) !== 0) {
                return 1.0 / parseFloat(reciprocal.conversionFactor);
            }
        }
    }

    return getFallbackFactor(sStr, tStr, unitType);
}

function convertYield(valueInTonnePerHa, targetUnit, masterData = null) {
    const [massUnit, areaUnit] = targetUnit.split('_');
    const massFactor = getDynamicFactor(['METRIC_TON', 'Ton (Metric)', 'MT', 'Tonnes'], massUnit, 'Mass', masterData);
    const areaFactor = getDynamicFactor(['HECTARE', 'Hectare', 'ha'], areaUnit, 'Area', masterData);
    return areaFactor > 0 ? (valueInTonnePerHa * massFactor / areaFactor) : valueInTonnePerHa;
}

function convertHarvest(valueInTonnes, targetUnit, masterData = null) {
    const massFactor = getDynamicFactor(['METRIC_TON', 'Ton (Metric)', 'MT', 'Tonnes'], targetUnit, 'Mass', masterData);
    return valueInTonnes * massFactor;
}

function formatTrendDate(dateStr) {
    if (!dateStr) return '';
    const parts = dateStr.split('T')[0].split('-');
    if (parts.length === 3) {
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const mIdx = parseInt(parts[1], 10) - 1;
        const day = parseInt(parts[2], 10);
        return `${day < 10 ? '0' + day : day} ${months[mIdx] || ''}`;
    }
    return dateStr;
}

function extractPlotMultiModelData(d, yieldUnitOverride = null, harvestUnitOverride = null, showBiomassAfterTasumi = false) {
    if (!d || !Array.isArray(d.yieldRawRecords)) return null;

    const bDaysRecord = d.yieldRawRecords.find(r => (r.modelType || '').toUpperCase() === 'BIOMASS_DAYS');
    const tasumiRecord = d.yieldRawRecords.find(r => (r.modelType || '').toUpperCase() === 'TASUMI');

    if (!bDaysRecord || !Array.isArray(bDaysRecord.gddPredictions) || bDaysRecord.gddPredictions.length === 0) {
        return null;
    }

    // Trend chart must match the plot card exactly (Section 3B): defaults to the crop's own configured
    // unit (d.yieldMassUnit/d.yieldAreaUnit/d.harvestUnit from the Variety API), never the global
    // "active display unit" (getDataYieldUnit()/getDataHarvestUnit()) — see aggregate_script_backup.js's
    // copy of this function for the live behavior. yieldUnitOverride/harvestUnitOverride remain as a
    // test-only escape hatch for deterministic unit assertions.
    const yMassUnit = yieldUnitOverride
        ? (yieldUnitOverride.split('_')[0] || 'kilogram').toLowerCase()
        : (d.yieldMassUnit || d.harvestUnit || 'kilogram').toLowerCase();
    const yAreaUnit = yieldUnitOverride
        ? (yieldUnitOverride.split('_')[1] || 'ha').toLowerCase()
        : (d.yieldAreaUnit || 'ha').toLowerCase();
    const harvestUnit = harvestUnitOverride || (d.harvestUnit || 'kilogram').toLowerCase();

    const convertYieldToPlotUnit = (valueInTonnePerHa) => {
        const massFactor = getDynamicFactor(['METRIC_TON', 'Ton (Metric)', 'MT', 'Tonnes'], yMassUnit, 'Mass');
        const areaFactor = getDynamicFactor(['HECTARE', 'Hectare', 'ha'], yAreaUnit, 'Area');
        return areaFactor > 0 ? (valueInTonnePerHa * massFactor / areaFactor) : valueInTonnePerHa;
    };

    let tasumiYieldAvg = null;
    let tasumiYieldMin = null;
    let tasumiYieldMax = null;
    let tasumiHarvestAvg = null;
    let tasumiHarvestMin = null;
    let tasumiHarvestMax = null;
    let tasumiDateStr = null;
    let tasumiISODate = null;

    if (tasumiRecord && tasumiRecord.parameters) {
        const p = tasumiRecord.parameters;
        const rawYAvg = parseFloat(p.yieldAvg || p.yieldMin || 0);
        const rawYMin = parseFloat(p.yieldMin !== undefined ? p.yieldMin : rawYAvg);
        const rawYMax = parseFloat(p.yieldMax !== undefined ? p.yieldMax : rawYAvg);

        const rawHAvg = parseFloat(p.productionAvg || p.productionMin || 0);
        const rawHMin = parseFloat(p.productionMin !== undefined ? p.productionMin : rawHAvg);
        const rawHMax = parseFloat(p.productionMax !== undefined ? p.productionMax : rawHAvg);

        tasumiYieldAvg = parseFloat(convertYieldToPlotUnit(rawYAvg).toFixed(2));
        tasumiYieldMin = parseFloat(convertYieldToPlotUnit(Math.min(rawYMin, rawYMax)).toFixed(2));
        tasumiYieldMax = parseFloat(convertYieldToPlotUnit(Math.max(rawYMin, rawYMax)).toFixed(2));

        tasumiHarvestAvg = parseFloat(convertHarvest(rawHAvg, harvestUnit).toFixed(2));
        tasumiHarvestMin = parseFloat(convertHarvest(Math.min(rawHMin, rawHMax), harvestUnit).toFixed(2));
        tasumiHarvestMax = parseFloat(convertHarvest(Math.max(rawHMin, rawHMax), harvestUnit).toFixed(2));

        const rawTasumiDate = tasumiRecord.predictionDate || tasumiRecord.createdDateTime || tasumiRecord.modifiedDateTime || null;
        if (rawTasumiDate) {
            const rawStr = String(rawTasumiDate);
            const m = rawStr.match(/^\d{4}-\d{2}-\d{2}/);
            tasumiISODate = m ? m[0] : (new Date(rawTasumiDate).toISOString().substring(0, 10));
        }

        tasumiDateStr = tasumiRecord.predictionDate 
            ? formatTrendDate(tasumiRecord.predictionDate.substring(0, 10)) 
            : (tasumiRecord.createdDateTime ? formatTrendDate(tasumiRecord.createdDateTime.substring(0, 10)) : 'Latest');
    }

    // Sort biomass days progression chronologically
    const sortedGdd = [...bDaysRecord.gddPredictions].sort((a, b) => (a.cutoff_date || '').localeCompare(b.cutoff_date || ''));

    // Filter biomass days progression if showBiomassAfterTasumi is false (default) and tasumi prediction exists
    let effectiveGdd = sortedGdd;
    const shouldHide = !showBiomassAfterTasumi;
    if (shouldHide && tasumiISODate && tasumiYieldAvg !== null) {
        effectiveGdd = sortedGdd.filter(p => {
            if (!p.cutoff_date) return true;
            const bDateStr = String(p.cutoff_date);
            const m = bDateStr.match(/^\d{4}-\d{2}-\d{2}/);
            const bISODate = m ? m[0] : (new Date(p.cutoff_date).toISOString().substring(0, 10));
            // Stop showing biomass after tasumi; if both have data on same day, consider tasumi only
            return bISODate < tasumiISODate;
        });
    }

    const labels = [];
    const yieldBiomassData = [];
    const yieldBiomassMin = [];
    const yieldBiomassMax = [];
    const harvestBiomassData = [];
    const harvestBiomassMin = [];
    const harvestBiomassMax = [];

    effectiveGdd.forEach(p => {
        labels.push(formatTrendDate(p.cutoff_date));

        const rawYAvg = parseFloat(p.yieldAvg || p.yield_days || p.yieldMin || 0);
        const rawYMin = parseFloat(p.yieldMin !== undefined ? p.yieldMin : rawYAvg);
        const rawYMax = parseFloat(p.yieldMax !== undefined ? p.yieldMax : rawYAvg);

        const rawHAvg = parseFloat(p.productionAvg || p.productionMin || 0);
        const rawHMin = parseFloat(p.productionMin !== undefined ? p.productionMin : rawHAvg);
        const rawHMax = parseFloat(p.productionMax !== undefined ? p.productionMax : rawHAvg);

        yieldBiomassData.push(parseFloat(convertYieldToPlotUnit(rawYAvg).toFixed(2)));
        yieldBiomassMin.push(parseFloat(convertYieldToPlotUnit(Math.min(rawYMin, rawYMax)).toFixed(2)));
        yieldBiomassMax.push(parseFloat(convertYieldToPlotUnit(Math.max(rawYMin, rawYMax)).toFixed(2)));

        harvestBiomassData.push(parseFloat(convertHarvest(rawHAvg, harvestUnit).toFixed(2)));
        harvestBiomassMin.push(parseFloat(convertHarvest(Math.min(rawHMin, rawHMax), harvestUnit).toFixed(2)));
        harvestBiomassMax.push(parseFloat(convertHarvest(Math.max(rawHMin, rawHMax), harvestUnit).toFixed(2)));
    });

    const unifiedYieldTrend = [...yieldBiomassData];
    const unifiedYieldMin = [...yieldBiomassMin];
    const unifiedYieldMax = [...yieldBiomassMax];

    const unifiedHarvestTrend = [...harvestBiomassData];
    const unifiedHarvestMin = [...harvestBiomassMin];
    const unifiedHarvestMax = [...harvestBiomassMax];

    const unifiedLabels = [...labels];

    if (tasumiYieldAvg !== null) {
        unifiedLabels.push(tasumiDateStr || 'Latest');
        unifiedYieldTrend.push(tasumiYieldAvg);
        unifiedYieldMin.push(tasumiYieldMin);
        unifiedYieldMax.push(tasumiYieldMax);

        unifiedHarvestTrend.push(tasumiHarvestAvg);
        unifiedHarvestMin.push(tasumiHarvestMin);
        unifiedHarvestMax.push(tasumiHarvestMax);
    }

    const stdYield = parseFloat(Number(d.y1 || 0).toFixed(2));
    const reYield = parseFloat(Number(d.y2 || 0).toFixed(2));

    // Maximum Attainable Yield/Harvest is a non-mandatory variety config value — never calculated or
    // estimated. maxAttainableYieldPlotUnit/maxAttainableHarvestPlotUnit are already in the SAME basis
    // as d.y1/d.h1 (Max Attainable always shares Expected Yield's unit — Section 3G.5), so they're used
    // raw here exactly like stdYield/stdHarvest, with no unit conversion. If the variety has none
    // configured, the reference line is simply omitted from the trend chart (see createTrendChart's
    // `opts.maxVal > 0` gate) rather than synthesizing a substitute value.
    let maxAttainableYield = null;
    const rawMaxPlotUnit = (d.maxAttainableYieldPlotUnit !== undefined && d.maxAttainableYieldPlotUnit !== null)
        ? d.maxAttainableYieldPlotUnit
        : (d._processed && d._processed.maxAttainableYieldPlotUnit !== undefined ? d._processed.maxAttainableYieldPlotUnit : null);
    if (rawMaxPlotUnit !== null && !isNaN(rawMaxPlotUnit)) {
        maxAttainableYield = parseFloat(Number(rawMaxPlotUnit).toFixed(2));
    }

    const stdHarvest = parseFloat(Number(d.h1 || 0).toFixed(2));
    const reHarvest = parseFloat(Number(d.h2 || 0).toFixed(2));

    let maxAttainableHarvest = null;
    const rawMaxHarvestPlotUnit = (d.maxAttainableHarvestPlotUnit !== undefined && d.maxAttainableHarvestPlotUnit !== null)
        ? d.maxAttainableHarvestPlotUnit
        : (d._processed && d._processed.maxAttainableHarvestPlotUnit !== undefined ? d._processed.maxAttainableHarvestPlotUnit : null);
    if (rawMaxHarvestPlotUnit !== null && !isNaN(rawMaxHarvestPlotUnit)) {
        maxAttainableHarvest = parseFloat(Number(rawMaxHarvestPlotUnit).toFixed(2));
    }

    return {
        labels: unifiedLabels,
        biomassLabels: labels,
        yieldTrend: unifiedYieldTrend,
        yieldMinTrend: unifiedYieldMin,
        yieldMaxTrend: unifiedYieldMax,
        harvestTrend: unifiedHarvestTrend,
        harvestMinTrend: unifiedHarvestMin,
        harvestMaxTrend: unifiedHarvestMax,
        stdYield, reYield, maxAttainableYield,
        stdHarvest, reHarvest, maxAttainableHarvest,
        tasumi: {
            yieldAvg: tasumiYieldAvg,
            yieldMin: tasumiYieldMin,
            yieldMax: tasumiYieldMax,
            harvestAvg: tasumiHarvestAvg,
            harvestMin: tasumiHarvestMin,
            harvestMax: tasumiHarvestMax,
            date: tasumiDateStr,
            index: tasumiYieldAvg !== null ? (unifiedLabels.length - 1) : -1
        }
    };
}

function resolveYieldPredictionRules(records) {
    if (!Array.isArray(records) || records.length === 0) return null;

    const getRecordTime = (r) => {
        if (!r) return 0;
        const isTasumi = (r.modelType || '').trim().toUpperCase() === 'TASUMI';
        const dateStr = isTasumi 
            ? (r.predictionDate || r.createdDateTime || r.modifiedDateTime)
            : (r.modifiedDateTime || r.predictionDate || r.createdDateTime);
        if (!dateStr) return 0;
        const t = new Date(dateStr).getTime();
        return isNaN(t) ? 0 : t;
    };

    // 1. Use TASUMI data as yield and harvest data plot if it is present
    const tasumiRecords = records.filter(r => (r.modelType || '').trim().toUpperCase() === 'TASUMI');
    if (tasumiRecords.length > 0) {
        tasumiRecords.sort((a, b) => getRecordTime(b) - getRecordTime(a));
        const r = tasumiRecords[0];
        const p = r.parameters || {};
        return {
            yieldMin: p.yieldMin !== undefined ? p.yieldMin : (r.yieldMin !== undefined ? r.yieldMin : 'NA'),
            yieldMax: p.yieldMax !== undefined ? p.yieldMax : (r.yieldMax !== undefined ? r.yieldMax : 'NA'),
            yieldAvg: p.yieldAvg || p.yieldMin || r.yieldAvg || r.yieldMin || 'NA',
            productionMin: p.productionMin !== undefined ? p.productionMin : (r.productionMin !== undefined ? r.productionMin : 'NA'),
            productionMax: p.productionMax !== undefined ? p.productionMax : (r.productionMax !== undefined ? r.productionMax : 'NA'),
            productionAvg: p.productionAvg || p.productionMin || r.productionAvg || r.productionMin || 'NA',
            modelType: 'TASUMI'
        };
    }

    // 2. If TASUMI not present, use the latest BIOMASS_DAYS values (do not use aggregate of all available biomass data)
    const biomassDaysRecords = records.filter(r => (r.modelType || '').trim().toUpperCase() === 'BIOMASS_DAYS');
    if (biomassDaysRecords.length > 0) {
        biomassDaysRecords.sort((a, b) => getRecordTime(b) - getRecordTime(a));
        const r = biomassDaysRecords[0];
        if (Array.isArray(r.gddPredictions) && r.gddPredictions.length > 0) {
            const sortedGdd = [...r.gddPredictions].sort((a, b) => (a.cutoff_date || '').localeCompare(b.cutoff_date || ''));
            const latestGdd = sortedGdd[sortedGdd.length - 1];
            return {
                yieldMin: latestGdd.yieldMin !== undefined ? latestGdd.yieldMin : (r.parameters && r.parameters.yieldMin !== undefined ? r.parameters.yieldMin : (r.yieldMin !== undefined ? r.yieldMin : 'NA')),
                yieldMax: latestGdd.yieldMax !== undefined ? latestGdd.yieldMax : (r.parameters && r.parameters.yieldMax !== undefined ? r.parameters.yieldMax : (r.yieldMax !== undefined ? r.yieldMax : 'NA')),
                yieldAvg: latestGdd.yieldAvg || latestGdd.yield_days || (r.parameters && (r.parameters.yieldAvg || r.parameters.yieldMin)) || r.yieldAvg || 'NA',
                productionMin: latestGdd.productionMin !== undefined ? latestGdd.productionMin : (r.parameters && r.parameters.productionMin !== undefined ? r.parameters.productionMin : (r.productionMin !== undefined ? r.productionMin : 'NA')),
                productionMax: latestGdd.productionMax !== undefined ? latestGdd.productionMax : (r.parameters && r.parameters.productionMax !== undefined ? r.parameters.productionMax : (r.productionMax !== undefined ? r.productionMax : 'NA')),
                productionAvg: latestGdd.productionAvg || (r.parameters && (r.parameters.productionAvg || r.parameters.productionMin)) || r.productionAvg || 'NA',
                modelType: 'BIOMASS_DAYS'
            };
        }
        const p = r.parameters || r;
        if (p && (p.yieldMin !== undefined || p.productionMin !== undefined || p.yieldAvg !== undefined || p.productionAvg !== undefined)) {
            return {
                yieldMin: p.yieldMin !== undefined ? p.yieldMin : 'NA',
                yieldMax: p.yieldMax !== undefined ? p.yieldMax : 'NA',
                yieldAvg: p.yieldAvg || p.yieldMin || 'NA',
                productionMin: p.productionMin !== undefined ? p.productionMin : 'NA',
                productionMax: p.productionMax !== undefined ? p.productionMax : 'NA',
                productionAvg: p.productionAvg || p.productionMin || 'NA',
                modelType: 'BIOMASS_DAYS'
            };
        }
    }

    // 3. If none present, mark plot as NA and dont use for aggregation
    return null;
}

function sortYieldBaseData(rows) {
    if (!Array.isArray(rows) || rows.length === 0) return rows || [];

    const getTextVal = (row, keys) => {
        for (let k of keys) {
            const foundKey = Object.keys(row).find(rk => rk.toLowerCase().includes(k.toLowerCase()));
            if (foundKey) return row[foundKey];
        }
        return '';
    };

    const getRowPlotName = (r) => {
        if (!r) return '';
        if (r._processed && r._processed.name) return r._processed.name;
        if (r['Plot Name']) return r['Plot Name'];
        if (r['CA Name']) return r['CA Name'];
        if (r.name) return r.name;
        if (r.plotName) return r.plotName;
        return getTextVal(r, ['plot name', 'ca name']) || '';
    };

    return [...rows].sort((a, b) => {
        const nameA = String(getRowPlotName(a) || '').trim();
        const nameB = String(getRowPlotName(b) || '').trim();
        return nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: 'base' });
    });
}

function getPlotPredictionModelComparison(d, targetYieldUnit, targetHarvestUnit) {
    const yUnit = targetYieldUnit || (typeof getDataYieldUnit === 'function' ? getDataYieldUnit() : 'tonne_ha');
    const hUnit = targetHarvestUnit || (typeof getDataHarvestUnit === 'function' ? getDataHarvestUnit() : 'tonnes');

    const records = (d && Array.isArray(d.yieldRawRecords) && d.yieldRawRecords) ||
                    (d && d._processed && Array.isArray(d._processed.yieldRawRecords) && d._processed.yieldRawRecords) ||
                    (d && d.row && Array.isArray(d.row.yieldRawRecords) && d.row.yieldRawRecords) ||
                    (Array.isArray(d) ? d : []);

    const getRecordTime = (r) => {
        if (!r) return 0;
        const isTasumi = (r.modelType || '').trim().toUpperCase() === 'TASUMI';
        const dateStr = isTasumi
            ? (r.predictionDate || r.createdDateTime || r.modifiedDateTime)
            : (r.modifiedDateTime || r.predictionDate || r.createdDateTime);
        if (!dateStr) return 0;
        const t = new Date(dateStr).getTime();
        return isNaN(t) ? 0 : t;
    };

    const safeConvertH = (val) => {
        if (val === undefined || val === null || val === 'NA' || isNaN(val)) return null;
        if (typeof convertHarvest === 'function') {
            return convertHarvest(parseFloat(val), hUnit);
        }
        return parseFloat(val);
    };

    const safeConvertY = (val) => {
        if (val === undefined || val === null || val === 'NA' || isNaN(val)) return null;
        if (typeof convertYield === 'function') {
            return convertYield(parseFloat(val), yUnit);
        }
        return parseFloat(val);
    };

    let tasumi = {
        harvestMin: null,
        harvestMax: null,
        yieldMin: null,
        yieldMax: null,
        date: null,
        timestamp: 0,
        available: false
    };

    let biomass = {
        harvestMin: null,
        harvestMax: null,
        yieldMin: null,
        yieldMax: null,
        date: null,
        timestamp: 0,
        available: false
    };

    // 1. Check TASUMI records
    const tasumiRecords = records.filter(r => (r.modelType || '').trim().toUpperCase() === 'TASUMI');
    if (tasumiRecords.length > 0) {
        tasumiRecords.sort((a, b) => getRecordTime(b) - getRecordTime(a));
        const r = tasumiRecords[0];
        const p = r.parameters || {};
        const rawYMin = p.yieldMin !== undefined ? p.yieldMin : r.yieldMin;
        const rawYMax = p.yieldMax !== undefined ? p.yieldMax : r.yieldMax;
        const rawHMin = p.productionMin !== undefined ? p.productionMin : r.productionMin;
        const rawHMax = p.productionMax !== undefined ? p.productionMax : r.productionMax;

        tasumi.harvestMin = safeConvertH(rawHMin);
        tasumi.harvestMax = safeConvertH(rawHMax);
        tasumi.yieldMin = safeConvertY(rawYMin);
        tasumi.yieldMax = safeConvertY(rawYMax);
        tasumi.date = r.predictionDate || r.createdDateTime || r.modifiedDateTime || null;
        tasumi.timestamp = getRecordTime(r);
        tasumi.available = tasumi.harvestMin !== null || tasumi.yieldMin !== null;
    }

    // 2. Check BIOMASS records (BIOMASS_DAYS or BIOMASS)
    const biomassRecords = records.filter(r => {
        const m = (r.modelType || '').trim().toUpperCase();
        return m === 'BIOMASS_DAYS' || m.includes('BIOMASS');
    });
    if (biomassRecords.length > 0) {
        biomassRecords.sort((a, b) => getRecordTime(b) - getRecordTime(a));
        const r = biomassRecords[0];
        if (Array.isArray(r.gddPredictions) && r.gddPredictions.length > 0) {
            const sortedGdd = [...r.gddPredictions].sort((a, b) => (a.cutoff_date || '').localeCompare(b.cutoff_date || ''));
            const latestGdd = sortedGdd[sortedGdd.length - 1];
            const p = r.parameters || {};

            const rawYMin = latestGdd.yieldMin !== undefined ? latestGdd.yieldMin : (p.yieldMin !== undefined ? p.yieldMin : r.yieldMin);
            const rawYMax = latestGdd.yieldMax !== undefined ? latestGdd.yieldMax : (p.yieldMax !== undefined ? p.yieldMax : r.yieldMax);
            const rawHMin = latestGdd.productionMin !== undefined ? latestGdd.productionMin : (p.productionMin !== undefined ? p.productionMin : r.productionMin);
            const rawHMax = latestGdd.productionMax !== undefined ? latestGdd.productionMax : (p.productionMax !== undefined ? p.productionMax : r.productionMax);

            biomass.harvestMin = safeConvertH(rawHMin);
            biomass.harvestMax = safeConvertH(rawHMax);
            biomass.yieldMin = safeConvertY(rawYMin);
            biomass.yieldMax = safeConvertY(rawYMax);
            biomass.date = latestGdd.cutoff_date || r.modifiedDateTime || r.predictionDate || r.createdDateTime || null;
            if (latestGdd.cutoff_date) {
                const ct = new Date(latestGdd.cutoff_date).getTime();
                biomass.timestamp = isNaN(ct) ? 0 : ct;
            }
            if (!biomass.timestamp) {
                biomass.timestamp = getRecordTime(r);
            }
            biomass.available = biomass.harvestMin !== null || biomass.yieldMin !== null;
        } else {
            const p = r.parameters || r;
            const rawYMin = p.yieldMin !== undefined ? p.yieldMin : 'NA';
            const rawYMax = p.yieldMax !== undefined ? p.yieldMax : 'NA';
            const rawHMin = p.productionMin !== undefined ? p.productionMin : 'NA';
            const rawHMax = p.productionMax !== undefined ? p.productionMax : 'NA';

            biomass.harvestMin = safeConvertH(rawHMin);
            biomass.harvestMax = safeConvertH(rawHMax);
            biomass.yieldMin = safeConvertY(rawYMin);
            biomass.yieldMax = safeConvertY(rawYMax);
            biomass.date = r.modifiedDateTime || r.predictionDate || r.createdDateTime || null;
            biomass.timestamp = getRecordTime(r);
            biomass.available = biomass.harvestMin !== null || biomass.yieldMin !== null;
        }
    }

    // 3. Fallback when records is empty but single processed model exists
    if (!tasumi.available && !biomass.available && d && !d.noPrediction) {
        const m = ((d.modelType || (d._processed && d._processed.modelType)) || '').toUpperCase();
        const proc = d._processed || d;
        if (m === 'TASUMI') {
            tasumi.harvestMin = safeConvertH(proc.h3_min);
            tasumi.harvestMax = safeConvertH(proc.h3_max);
            tasumi.yieldMin = safeConvertY(proc.y3_min);
            tasumi.yieldMax = safeConvertY(proc.y3_max);
            tasumi.available = tasumi.harvestMin !== null || tasumi.yieldMin !== null;
        } else if (m === 'BIOMASS_DAYS' || m.includes('BIOMASS')) {
            biomass.harvestMin = safeConvertH(proc.h3_min);
            biomass.harvestMax = safeConvertH(proc.h3_max);
            biomass.yieldMin = safeConvertY(proc.y3_min);
            biomass.yieldMax = safeConvertY(proc.y3_max);
            biomass.available = biomass.harvestMin !== null || biomass.yieldMin !== null;
        }
    }

    // Determine latest model
    let isTasumiLatest = false;
    let isBiomassLatest = false;

    if (tasumi.available && biomass.available) {
        if (biomass.timestamp > tasumi.timestamp) {
            isBiomassLatest = true;
        } else {
            // Tasumi is strictly newer OR timestamps are equal (Tasumi gets priority)
            isTasumiLatest = true;
        }
    } else if (tasumi.available) {
        isTasumiLatest = true;
    } else if (biomass.available) {
        isBiomassLatest = true;
    }

    return {
        tasumi,
        biomass,
        isTasumiLatest,
        isBiomassLatest,
        latestModel: isTasumiLatest ? 'TASUMI' : (isBiomassLatest ? 'BIOMASS' : null)
    };
}

function renderModelCell(tVal, bVal, isTasumiLatest, isBiomassLatest, tDate, bDate) {
    const lBadgeHtml = ` <span style="background: rgba(6, 182, 212, 0.15); color: #06b6d4; font-size: 0.65rem; padding: 1px 4px; border-radius: 3px; font-weight: 600; display: inline-block; vertical-align: middle; margin-left: 3px;" title="Latest Model Prediction">L</span>`;

    const formatVal = (v) => {
        if (v === null || v === undefined || v === 'NA' || isNaN(v)) return '-';
        if (typeof fmtSmart === 'function') return fmtSmart(v);
        const s = Number(v).toFixed(2);
        return s.endsWith('.00') ? s.slice(0, -3) : s;
    };

    const hasTVal = tVal !== null && tVal !== undefined && tVal !== 'NA' && !isNaN(tVal);
    const hasBVal = bVal !== null && bVal !== undefined && bVal !== 'NA' && !isNaN(bVal);

    const tDisplay = hasTVal ? formatVal(tVal) : '-';
    const bDisplay = hasBVal ? formatVal(bVal) : '-';

    const tBadge = (isTasumiLatest && hasTVal) ? lBadgeHtml : '';
    const bBadge = (isBiomassLatest && hasBVal) ? lBadgeHtml : '';

    const tColor = hasTVal ? 'var(--text-primary)' : 'var(--text-secondary)';
    const bColor = hasBVal ? 'var(--text-primary)' : 'var(--text-secondary)';

    const tTitle = tDate ? `Tasumi Date: ${tDate}` : 'Tasumi Model';
    const bTitle = bDate ? `Biomass Date: ${bDate}` : 'Biomass Model';

    return `
        <div style="font-size: 0.8rem; line-height: 1.35; white-space: nowrap;" title="${tTitle}">
            <span style="font-weight: 600; color: #818cf8;">T:</span> <span style="color: ${tColor};">${tDisplay}</span>${tBadge}
        </div>
        <div style="font-size: 0.8rem; line-height: 1.35; margin-top: 2px; white-space: nowrap;" title="${bTitle}">
            <span style="font-weight: 600; color: #34d399;">B:</span> <span style="color: ${bColor};">${bDisplay}</span>${bBadge}
        </div>
    `;
}

function extractVarietyYieldDetails(varietyJson) {
    if (!varietyJson) return { maxAttainableYield: 'NA', expectedYieldUnits: null, referenceAreaUnits: null, expectedYield: null };

    const dataObj = varietyJson.data || varietyJson;
    let locEntry = null;

    if (Array.isArray(dataObj.yieldPerLocation) && dataObj.yieldPerLocation.length > 0) {
        locEntry = dataObj.yieldPerLocation[0];
    } else if (dataObj.yieldPerLocation && typeof dataObj.yieldPerLocation === 'object') {
        locEntry = dataObj.yieldPerLocation;
    }

    if (!locEntry) {
        if (Array.isArray(dataObj.companyYieldPerLocation) && dataObj.companyYieldPerLocation.length > 0) {
            locEntry = dataObj.companyYieldPerLocation[0];
        }
    }

    if (!locEntry) {
        return { maxAttainableYield: 'NA', expectedYieldUnits: null, referenceAreaUnits: null, expectedYield: null };
    }

    // Reads the flat locEntry.maxAttainableYield only. A nested locEntry.data.maxAttainableYield
    // briefly appeared on some payloads (2026-09-22/23) due to an upstream API bug that duplicated
    // the value one level deeper — that nesting is being removed as the source data is corrected, so
    // this intentionally does NOT read locEntry.data.maxAttainableYield. See YIELD_MODULE_SOP.md Section 3G.
    const rawMax = locEntry.maxAttainableYield;
    const maxVal = (rawMax !== undefined && rawMax !== null && rawMax !== '' && !isNaN(parseFloat(rawMax)))
        ? parseFloat(rawMax)
        : 'NA';

    const refArea = locEntry.refrenceAreaUnits || locEntry.referenceAreaUnits || null;
    const expUnit = locEntry.expectedYieldUnits || null;
    const expYield = (locEntry.expectedYield !== undefined && locEntry.expectedYield !== null && !isNaN(parseFloat(locEntry.expectedYield)))
        ? parseFloat(locEntry.expectedYield)
        : null;

    return {
        maxAttainableYield: maxVal,
        expectedYieldUnits: expUnit,
        referenceAreaUnits: refArea,
        expectedYield: expYield
    };
}

/**
 * Checks whether a baseline falls within the predicted min and max range (inclusive).
 */
function isWithinPredictedRange(predMin, predMax, baseline) {
    if (baseline === undefined || baseline === null || isNaN(baseline) || baseline <= 0) {
        return false;
    }
    const hasMin = predMin !== undefined && predMin !== null && !isNaN(predMin);
    const hasMax = predMax !== undefined && predMax !== null && !isNaN(predMax);
    if (!hasMin || !hasMax) return false;

    const low = Math.min(predMin, predMax);
    const high = Math.max(predMin, predMax);
    return baseline >= low && baseline <= high;
}

/**
 * Calculates Card Level percentage difference:
 * - If baseline falls within [min, max], deviation is 0% (within range).
 * - Otherwise, takes the predicted boundary (min or max) that is closest to baseline,
 *   and computes: ((closestVal - baseline) / baseline) * 100
 */
function calculateClosestDiff(predMin, predMax, baseline) {
    if (baseline === undefined || baseline === null || isNaN(baseline) || baseline <= 0) {
        return null;
    }
    const hasMin = predMin !== undefined && predMin !== null && !isNaN(predMin);
    const hasMax = predMax !== undefined && predMax !== null && !isNaN(predMax);
    if (!hasMin && !hasMax) return null;

    if (isWithinPredictedRange(predMin, predMax, baseline)) {
        return 0;
    }

    let closestVal;
    if (hasMin && hasMax) {
        const distMin = Math.abs(predMin - baseline);
        const distMax = Math.abs(predMax - baseline);
        closestVal = distMin <= distMax ? predMin : predMax;
    } else if (hasMin) {
        closestVal = predMin;
    } else {
        closestVal = predMax;
    }
    return ((closestVal - baseline) / baseline) * 100;
}

/**
 * Formats Card Level display:
 * - If baseline falls within [min, max], returns Within Range status with thumbs-up icon.
 * - Otherwise, returns formatted percentage difference (e.g. "↓ 9.90%").
 */
function formatCardLevelDiff(predMin, predMax, baseline) {
    if (baseline === undefined || baseline === null || isNaN(baseline) || baseline <= 0) {
        return { text: '-', html: '<span style="color: var(--text-secondary);">-</span>', isWithinRange: false };
    }
    const hasMin = predMin !== undefined && predMin !== null && !isNaN(predMin);
    const hasMax = predMax !== undefined && predMax !== null && !isNaN(predMax);
    if (!hasMin && !hasMax) {
        return { text: '-', html: '<span style="color: var(--text-secondary);">-</span>', isWithinRange: false };
    }

    if (isWithinPredictedRange(predMin, predMax, baseline)) {
        const thumbsUpSvg = '<svg style="width: 14px; height: 14px; vertical-align: -2px; fill: currentColor; display: inline-block; margin-right: 3px;" viewBox="0 0 24 24"><path d="M1 21h4V9H1v12zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.59 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z"/></svg>';
        return {
            text: 'Within range',
            html: `<span class="value-green" style="font-weight: 600; white-space: nowrap;">${thumbsUpSvg}Within range</span>`,
            isWithinRange: true,
            diff: 0
        };
    }

    const diff = calculateClosestDiff(predMin, predMax, baseline);
    if (diff === null) {
        return { text: '-', html: '<span style="color: var(--text-secondary);">-</span>', isWithinRange: false };
    }
    const absDiff = Math.abs(diff).toFixed(2);
    const arrow = diff >= 0 ? '↑' : '↓';
    const cls = diff >= 0 ? 'value-green' : 'value-red';
    return {
        text: `${arrow} ${absDiff}%`,
        html: `<span class="${cls}">${arrow} ${absDiff}%</span>`,
        isWithinRange: false,
        diff: diff
    };
}

/**
 * Formats Y-axis tick values cleanly without duplicate rounded labels (e.g. 1.5k, 2k, 2.5k instead of 2k, 2k, 3k).
 */
function formatTrendYTick(v) {
    if (v === null || v === undefined || isNaN(v)) return '';
    if (v === 0) return '0';
    const absVal = Math.abs(v);
    if (absVal >= 1000000) {
        const val = v / 1000000;
        return (val % 1 === 0 ? val.toFixed(0) : parseFloat(val.toFixed(2))) + 'M';
    }
    if (absVal >= 1000) {
        const val = v / 1000;
        return (val % 1 === 0 ? val.toFixed(0) : parseFloat(val.toFixed(2))) + 'k';
    }
    return v % 1 === 0 ? v.toString() : parseFloat(v.toFixed(2)).toString();
}

/**
 * Extracts and formats top summary metric values for the enlarged Yield & Growth modal.
 * @param {Object} modelData 
 * @param {string} tab 'yield' or 'harvest'
 */
function extractModalSummaryValues(modelData, tab = 'yield') {
    if (!modelData) return null;
    const isYield = tab === 'yield';

    const formatVal = (v) => {
        if (v === null || v === undefined || v === 'NA' || isNaN(v)) return '-';
        if (typeof fmtSmart === 'function') return fmtSmart(v);
        const s = Number(v).toFixed(2);
        return s.endsWith('.00') ? s.slice(0, -3) : s;
    };

    const stdLabel = isYield ? 'Standard Yield' : 'Standard Harvest';
    const reLabel = isYield ? 'Re-estimated Yield' : 'Re-estimated Harvest';
    const predLabel = isYield ? 'Forecasted Yield' : 'Forecasted Harvest';

    const rawStd = isYield ? modelData.stdYield : modelData.stdHarvest;
    const rawRe = isYield ? modelData.reYield : modelData.reHarvest;
    const unitLabel = isYield ? modelData.yieldUnitLabel : modelData.harvestUnitLabel;

    const stdVal = (rawStd !== undefined && rawStd !== null && !isNaN(rawStd) && Number(rawStd) > 0)
        ? formatVal(rawStd)
        : '-';

    const hasRe = rawRe !== undefined && rawRe !== null && !isNaN(rawRe) && Number(rawRe) > 0;
    const reVal = hasRe ? formatVal(rawRe) : '-';

    const trend = isYield ? modelData.yieldTrend : modelData.harvestTrend;
    const minTrend = isYield ? modelData.yieldMinTrend : modelData.harvestMinTrend;
    const maxTrend = isYield ? modelData.yieldMaxTrend : modelData.harvestMaxTrend;
    const lastIdx = (trend && trend.length > 0) ? trend.length - 1 : -1;

    let latestMin = null;
    let latestMax = null;
    if (isYield) {
        latestMin = (modelData.tasumi && modelData.tasumi.yieldMin !== null)
            ? modelData.tasumi.yieldMin
            : (minTrend && minTrend[lastIdx] !== undefined ? minTrend[lastIdx] : null);
        latestMax = (modelData.tasumi && modelData.tasumi.yieldMax !== null)
            ? modelData.tasumi.yieldMax
            : (maxTrend && maxTrend[lastIdx] !== undefined ? maxTrend[lastIdx] : null);
    } else {
        latestMin = (modelData.tasumi && modelData.tasumi.harvestMin !== null)
            ? modelData.tasumi.harvestMin
            : (minTrend && minTrend[lastIdx] !== undefined ? minTrend[lastIdx] : null);
        latestMax = (modelData.tasumi && modelData.tasumi.harvestMax !== null)
            ? modelData.tasumi.harvestMax
            : (maxTrend && maxTrend[lastIdx] !== undefined ? maxTrend[lastIdx] : null);
    }

    let predVal = '-';
    if (latestMin !== null && latestMax !== null) {
        predVal = `${formatVal(latestMin)} - ${formatVal(latestMax)}`;
    } else if (lastIdx >= 0 && trend && trend[lastIdx] !== undefined) {
        predVal = `${formatVal(trend[lastIdx])}`;
    }

    return {
        stdLabel,
        stdVal,
        stdUnit: unitLabel,
        reLabel,
        reVal,
        reUnit: unitLabel,
        predLabel,
        predVal,
        predUnit: unitLabel
    };
}

if (typeof module !== 'undefined') {
    const fmtYield = (val) => {
        if (val === null || val === undefined || val === 'NA' || isNaN(val)) return '-';
        return Number(val).toFixed(2);
    };

    const fmtHarvest = (val) => {
        if (val === null || val === undefined || val === 'NA' || isNaN(val)) return '-';
        return Number(val).toFixed(2);
    };

    const fmtSmart = (val) => {
        if (val === null || val === undefined || val === 'NA' || isNaN(val)) return '-';
        const s = Number(val).toFixed(2);
        return s.endsWith('.00') ? s.slice(0, -3) : s;
    };

    module.exports = {
        isWithinAnalysisWindow,
        resolveHealthWindowDefaults,
        formatDateToDMY,
        classifyValueToStatus,
        formatHealthStatus,
        getHealthStatusColor,
        formatGerminationStatus,
        getGerminationColor,
        getPrEnabledPlots,
        getLatestPreGerminationStatus,
        effectiveWindowDays,
        getHealthWindowDays,
        buildHealthWindowDaysMap,
        getOverallWindowDays,
        HEALTH_DEFAULT_WINDOW_DAYS,
        getHealthKpiResults,
        getPreGerminationForMode,
        hasV2Verdicts,
        hasLegacyDeviations,
        isV1OnlyPlot,
        matchesPlotSearch,
        matchesStatusFilters,
        matchesPanelFilter,
        getHealthKpiBucket,
        isAnalyzedForCard,
        describePanelFilter,
        filterResultsByStatus,
        getRowStatusForFilter,
        normalizeFilterStatus,
        countActiveStatusFilters,
        getStatusFilterTypes,
        HEALTH_NO_DATA_FILTER,
        HEALTH_LIFECYCLE_FILTERS,
        HEALTH_AFFECTED_COUNT_OPTIONS,
        toStatusFilterArray,
        getStatusFilterOptions,
        getStatusFilterLabel,
        getStatusFilterOptionLabel,
        filterResultsByPlotSearch,
        mapAppTrend,
        buildHealthHistory,
        computeHealthTrend,
        computeAreaSeverity,
        computeGerminationSeverity,
        trendIndicatorsFor,
        hasTrendReading,
        AREA_SEVERITY_SPEC,
        getHealthTrendColor,
        getHealthTrendIcon,
        getIndicatorsAtStatus,
        indicatorWithinOwnWindow,
        getOverallContributors,
        getContributorStatus,
        getAffectedIndicators,
        getCriticalIndicators,
        getSubOptimalIndicators,
        getSeverityBreakdown,
        getAllSeverityBreakdowns,
        getKnownIndicatorCount,
        isPartialCoverage,
        countPartialCoverage,
        matchesSeverityCell,
        OVERALL_DRIVING_STATUS,
        getDrivingIndicator,
        summarizeHealthTrend,
        buildHealthTrendSummary,
        getTrendEligibleResults,
        mapAppStressStatus,
        appMetricTypeFor,
        extractAppPlotSummary,
        compareHealthToApp,
        compareIndicatorToApp,
        summarizeAppComparison,
        extractSatelliteResult,
        extractV2Selections,
        extractRecordValues,
        resolveHealthDisplayMode,
        getHealthDisplayMode,
        applyHealthDisplayMode,
        formatCropMetricStatus,
        getCropMetricStatusColor,
        getOverallHealthColor,
        getOverallHealthStatus,
        germinationToMetricStatus,
        resolveGerminationWindow,
        isGerminationWindowOpen,
        formatUtcDateToDMY,
        getHealthCategories,
        getHealthCategoryLabel,
        getHealthValueField,
        classifyHealthValue,
        getHealthMetricForPlot,
        resolveOverallHealthForPlot,
        decorateOverallHealth,
        formatHealthDisplayValue,
        formatMetricPctTooltip,
        getHealthTypeLabel,
        HEALTH_MODE_LEGACY,
        HEALTH_MODE_RAW,
        HEALTH_MODE_V2,
        GERM_WINDOW_EXCLUSION,
        OVERALL_SOURCE_GERM_FALLBACK,
        resolveUnitId,
        getDynamicFactor,
        getFallbackFactor,
        convertYield,
        convertHarvest,
        fmtYield,
        fmtHarvest,
        fmtSmart,
        formatTrendDate,
        extractPlotMultiModelData,
        resolveYieldPredictionRules,
        sortYieldBaseData,
        getPlotPredictionModelComparison,
        renderModelCell,
        extractVarietyYieldDetails,
        isWithinPredictedRange,
        calculateClosestDiff,
        formatCardLevelDiff,
        formatTrendYTick,
        extractModalSummaryValues
    };
}
