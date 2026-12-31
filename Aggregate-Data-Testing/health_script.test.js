const assert = require('assert');
const healthScript = require('./health_script.js');
const satelliteFixture = require('./fixtures/satellite_6008401.json');
const { selectYieldPredictionParameters, extractGrowthStageData } = require('../server.js');

// Ratchets forward to tests.length after every task — represents "tests that existed
// before the CURRENT task's changes", not a fixed historical constant. If this is not
// bumped, "new" count keeps counting tests added in past sessions as if they were new.
const baselineCount = 94;

const tests = [
    {
        name: 'formatDateToDMY',
        fn: () => {
            const d1 = new Date('2026-08-07T12:00:00Z');
            assert.strictEqual(healthScript.formatDateToDMY(d1), '07-08-2026', 'Date formatting mismatch for 2026-08-07');
        }
    },
    {
        name: 'isWithinAnalysisWindow',
        fn: () => {
            const today = new Date();
            
            // Today (should be included now)
            const todayStr = today.toISOString();
            assert.strictEqual(healthScript.isWithinAnalysisWindow(todayStr, 15), true, 'Today must be included in the analysis window');

            // Yesterday (should be included)
            const yesterday = new Date(today);
            yesterday.setDate(today.getDate() - 1);
            const yesterdayStr = yesterday.toISOString();
            assert.strictEqual(healthScript.isWithinAnalysisWindow(yesterdayStr, 15), true, 'Yesterday must be inside the analysis window');

            // 15 days ago (should be outside a 15-day window including today)
            const oldDate = new Date(today);
            oldDate.setDate(today.getDate() - 15);
            const oldDateStr = oldDate.toISOString();
            assert.strictEqual(healthScript.isWithinAnalysisWindow(oldDateStr, 15), false, '15 days ago must be outside 15-day window');
        }
    },
    {
        name: 'resolveHealthWindowDefaults (Health-Aggregation config present)',
        fn: () => {
            const d = healthScript.resolveHealthWindowDefaults({ ndre: 20, ndvi: 10, lswi: 5 });
            assert.deepStrictEqual(d, { greenness: 10, nitrogen: 20, water: 5, germination: 30 }, 'NDVI->greenness, NDRE->nitrogen, LSWI->water, germination fixed 30');
        }
    },
    {
        name: 'resolveHealthWindowDefaults (no config / invalid values fall back to current defaults)',
        fn: () => {
            const fallback = { greenness: 15, nitrogen: 15, water: 15, germination: 30 };
            assert.deepStrictEqual(healthScript.resolveHealthWindowDefaults(null), fallback, 'null config -> 15/15/15/30');
            assert.deepStrictEqual(healthScript.resolveHealthWindowDefaults(undefined), fallback, 'undefined config -> 15/15/15/30');
            assert.deepStrictEqual(healthScript.resolveHealthWindowDefaults({}), fallback, 'empty data -> 15/15/15/30');
            assert.deepStrictEqual(
                healthScript.resolveHealthWindowDefaults({ ndvi: null, ndre: 0, lswi: 'abc' }),
                fallback,
                'null / zero / non-numeric values fall back to 15'
            );
            assert.deepStrictEqual(
                healthScript.resolveHealthWindowDefaults({ ndvi: 7 }),
                { greenness: 7, nitrogen: 15, water: 15, germination: 30 },
                'Partially configured tenant: only the present key overrides'
            );
            assert.strictEqual(healthScript.resolveHealthWindowDefaults({ germination: 5 }).germination, 30, 'Germination is not configurable');
        }
    },
    {
        name: 'classifyValueToStatus',
        fn: () => {
            assert.strictEqual(healthScript.classifyValueToStatus(0.72), 'Normal', '0.72 should classify as Normal');
            assert.strictEqual(healthScript.classifyValueToStatus(0.66), 'Normal', '0.66 (boundary) should classify as Normal');
            assert.strictEqual(healthScript.classifyValueToStatus(0.50), 'Early Symptoms Noted', '0.50 should classify as Early Symptoms Noted');
            assert.strictEqual(healthScript.classifyValueToStatus(0.33), 'Early Symptoms Noted', '0.33 (boundary) should classify as Early Symptoms Noted');
            assert.strictEqual(healthScript.classifyValueToStatus(0.20), 'Plots Need Attention', '0.20 should classify as Plots Need Attention');
            assert.strictEqual(healthScript.classifyValueToStatus('-'), '-', 'Non-numeric symbol should return -');
        }
    },
    {
        name: 'formatHealthStatus (legacy mode)',
        fn: () => {
            global.window.healthIndicatorsDisabled = false;
            assert.strictEqual(healthScript.formatHealthStatus('normal'), 'Normal', 'normal -> Normal in legacy mode');
            assert.strictEqual(healthScript.formatHealthStatus('plots_need_attention'), 'Plots Need Attention', 'plots_need_attention -> Plots Need Attention');
        }
    },
    {
        name: 'formatHealthStatus (index mode)',
        fn: () => {
            global.window.healthIndicatorsDisabled = true;
            assert.strictEqual(healthScript.formatHealthStatus('Normal'), '0.66 - 1', 'Normal -> 0.66 - 1 in index mode');
            assert.strictEqual(healthScript.formatHealthStatus('Early Symptoms Noted'), '0.33 - 0.66', 'Early Symptoms -> 0.33 - 0.66');
            assert.strictEqual(healthScript.formatHealthStatus('Plots Need Attention'), '-1 - 0.33', 'Attention -> -1 - 0.33');
            assert.strictEqual(healthScript.formatHealthStatus('0.72'), '0.66 - 1', 'Numeric string 0.72 -> 0.66 - 1 in index mode');
            assert.strictEqual(healthScript.formatHealthStatus('0.45'), '0.33 - 0.66', 'Numeric string 0.45 -> 0.33 - 0.66');
        }
    },
    {
        name: 'getHealthStatusColor',
        fn: () => {
            assert.strictEqual(healthScript.getHealthStatusColor('Normal'), '#10b981', 'Normal should be green');
            assert.strictEqual(healthScript.getHealthStatusColor('Early Symptoms Noted'), '#f59e0b', 'Early Symptoms should be yellow');
            assert.strictEqual(healthScript.getHealthStatusColor('Plots Need Attention'), '#ef4444', 'Attention should be red');
            assert.strictEqual(healthScript.getHealthStatusColor('0.66 - 1'), '#10b981', '0.66 - 1 range should be green');
            assert.strictEqual(healthScript.getHealthStatusColor('0.33 - 0.66'), '#f59e0b', '0.33 - 0.66 range should be yellow');
            assert.strictEqual(healthScript.getHealthStatusColor('-1 - 0.33'), '#ef4444', 'Negative range should be red');
        }
    },
    {
        name: 'newFeatureRegressionCheck',
        fn: () => {
            global.window.healthIndicatorsDisabled = true;
            assert.strictEqual(healthScript.formatHealthStatus(0.66), '0.66 - 1', '0.66 boundary value must map to range 0.66 - 1');
        }
    },
    {
        name: 'plSameDayFilteringLogic',
        fn: () => {
            const getCalendarDay = (dateStr) => {
                if (!dateStr || dateStr === '-') return '';
                const d = new Date(dateStr);
                return isNaN(d.getTime()) ? '' : d.toDateString();
            };

            const validRecords = [
                { capturedDateTime: '2026-08-10T12:00:00Z', provider: 'planet' },
                { capturedDateTime: '2026-08-10T08:00:00Z', provider: 'sentinel' },
                { capturedDateTime: '2026-08-05T09:00:00Z', provider: 'sentinel' }
            ];

            const latestDay = getCalendarDay(validRecords[0].capturedDateTime);
            const plCandidates = validRecords.filter(r => getCalendarDay(r.capturedDateTime) !== latestDay);

            assert.strictEqual(plCandidates.length, 1, 'Should filter out all records from the same day as latest');
            assert.strictEqual(plCandidates[0].capturedDateTime, '2026-08-05T09:00:00Z', 'PL candidate should be from a previous day');
            assert.strictEqual(plCandidates[0].provider, 'sentinel', 'PL candidate provider should match');
        }
    },
    {
        name: 'preGermination_latest_record_only_and_kpi_exclusion',
        fn: () => {
            const { getLatestPreGerminationStatus, getHealthKpiResults } = healthScript;
            // Only the latest (index 0 of DESC-sorted records) is checked
            assert.strictEqual(getLatestPreGerminationStatus([{ isPreGermination: true }, { isPreGermination: false }]), 'Yes');
            assert.strictEqual(getLatestPreGerminationStatus([{ isPreGermination: false }, { isPreGermination: true }]), 'No');
            assert.strictEqual(getLatestPreGerminationStatus([{ isPreGermination: 'true' }]), 'Yes', 'String "true" counts as pre-germination');
            assert.strictEqual(getLatestPreGerminationStatus([{ provider: 'sentinel2' }]), 'No', 'Missing key means not pre-germination');
            assert.strictEqual(getLatestPreGerminationStatus([]), '-');
            assert.strictEqual(getLatestPreGerminationStatus(null), '-');

            const results = [
                { plotName: 'A', isHarvested: 'No', isPreGermination: 'No' },
                { plotName: 'B', isHarvested: 'No', isPreGermination: 'Yes' },
                { plotName: 'C', isHarvested: 'Yes', isPreGermination: 'No' },
                { plotName: 'D', isHarvested: 'Yes', isPreGermination: 'Yes' },
                { plotName: 'E', isHarvested: 'No', isPreGermination: '-' }
            ];
            assert.deepStrictEqual(getHealthKpiResults(results, false).map(r => r.plotName), ['A', 'E']);
            assert.deepStrictEqual(getHealthKpiResults(results, true).map(r => r.plotName), ['A', 'C', 'E']);
            assert.deepStrictEqual(getHealthKpiResults(null, true), []);
        }
    },
    {
        name: 'formatGerminationStatus',
        fn: () => {
            assert.strictEqual(healthScript.formatGerminationStatus('good'), 'Good', 'good should format to Good');
            assert.strictEqual(healthScript.formatGerminationStatus('normal'), 'Good', 'normal should format to Good');
            assert.strictEqual(healthScript.formatGerminationStatus('moderate'), 'Moderate', 'moderate should format to Moderate');
            assert.strictEqual(healthScript.formatGerminationStatus('needsAttention'), 'Need Attention', 'needsAttention should format to Need Attention');
            assert.strictEqual(healthScript.formatGerminationStatus('attention'), 'Need Attention', 'attention should format to Need Attention');
            assert.strictEqual(healthScript.formatGerminationStatus('-'), '-', '- should format to -');
        }
    },
    {
        name: 'getGerminationColor',
        fn: () => {
            assert.strictEqual(healthScript.getGerminationColor('Good'), '#10b981', 'Good status should color green');
            assert.strictEqual(healthScript.getGerminationColor('Moderate'), '#f59e0b', 'Moderate status should color yellow');
            assert.strictEqual(healthScript.getGerminationColor('Need Attention'), '#ef4444', 'Need Attention status should color red');
        }
    },
    {
        name: 'getPrEnabledPlots',
        fn: () => {
            global.window.verifiedHealthPlots = undefined;
            assert.deepStrictEqual(healthScript.getPrEnabledPlots(), [], 'Should return empty array when verifiedHealthPlots is undefined');

            global.window.verifiedHealthPlots = [];
            assert.deepStrictEqual(healthScript.getPrEnabledPlots(), [], 'Should return empty array when verifiedHealthPlots is empty');

            const mockPlots = [
                { caId: '101', name: 'Plot 101' },
                { caId: '102', name: 'Plot 102' }
            ];
            global.window.verifiedHealthPlots = mockPlots;
            const result = healthScript.getPrEnabledPlots();
            assert.strictEqual(result.length, 2, 'Should return only PR-enabled plots');
            assert.strictEqual(result[0].caId, '101');
            assert.strictEqual(result[1].caId, '102');
        }
    },
    {
        name: 'selectYieldPredictionParameters_TASUMI_priority',
        fn: () => {
            const samplePayload = {
                totalItems: 3,
                records: [
                    {
                        modelType: 'TASUMI',
                        modifiedDateTime: '2026-09-03T12:17:06.726Z',
                        parameters: {
                            yieldMin: '7.535',
                            yieldMax: '8.328',
                            yieldAvg: '7.932',
                            productionMin: '9.209',
                            productionMax: '10.179',
                            productionAvg: '9.694'
                        }
                    },
                    {
                        modelType: 'BIOMASS_GDD',
                        modifiedDateTime: '2026-09-07T01:55:50.090Z',
                        parameters: {
                            yieldMin: '12.643',
                            yieldMax: '13.973'
                        }
                    },
                    {
                        modelType: 'BIOMASS_DAYS',
                        modifiedDateTime: '2026-09-07T01:55:50.357Z',
                        parameters: {
                            yieldMin: '32.625',
                            yieldMax: '36.059',
                            productionMin: '39.872',
                            productionMax: '44.07'
                        }
                    }
                ]
            };

            const result = selectYieldPredictionParameters(samplePayload);
            assert.ok(result, 'Result should not be null');
            assert.strictEqual(result.modelType, 'TASUMI', 'TASUMI should be prioritized');
            assert.strictEqual(result.yieldMin, '7.535');
            assert.strictEqual(result.productionMin, '9.209');
        }
    },
    {
        name: 'selectYieldPredictionParameters_BIOMASS_DAYS_fallback',
        fn: () => {
            const samplePayloadNoTasumi = {
                totalItems: 2,
                records: [
                    {
                        modelType: 'BIOMASS_GDD',
                        modifiedDateTime: '2026-09-07T01:55:50.090Z',
                        parameters: { yieldMin: '12.643' }
                    },
                    {
                        modelType: 'BIOMASS_DAYS',
                        modifiedDateTime: '2026-09-07T01:55:50.357Z',
                        parameters: {
                            yieldMin: '32.625',
                            yieldMax: '36.059',
                            productionMin: '39.872',
                            productionMax: '44.07'
                        }
                    }
                ]
            };

            const result = selectYieldPredictionParameters(samplePayloadNoTasumi);
            assert.ok(result, 'Result should not be null');
            assert.strictEqual(result.modelType, 'BIOMASS_DAYS', 'BIOMASS_DAYS should be selected as fallback');
            assert.strictEqual(result.yieldMin, '32.625');
            assert.strictEqual(result.productionMin, '39.872');
        }
    },
    {
        name: 'selectYieldPredictionParameters_latest_date_selection',
        fn: () => {
            const multipleTasumi = {
                records: [
                    {
                        modelType: 'TASUMI',
                        modifiedDateTime: '2026-08-01T00:00:00.000Z',
                        parameters: { yieldMin: '5.000', productionMin: '6.000' }
                    },
                    {
                        modelType: 'TASUMI',
                        modifiedDateTime: '2026-09-01T00:00:00.000Z',
                        parameters: { yieldMin: '8.500', productionMin: '10.000' }
                    }
                ]
            };

            const result = selectYieldPredictionParameters(multipleTasumi);
            assert.ok(result, 'Result should not be null');
            assert.strictEqual(result.yieldMin, '8.500', 'Should select the latest TASUMI record by date');
            assert.strictEqual(result.productionMin, '10.000');
        }
    },
    {
        name: 'resolveUnitId_dynamic_lookup_without_hardcoded_ids',
        fn: () => {
            const mockCustomTenant = {
                'unit-master': [
                    { id: 999, name: 'Metric Ton', unitSymbol: 'MT', unitType: 'Mass', unitCode: 'METRIC_TON' },
                    { id: 888, name: 'Kilogram', unitSymbol: 'kg', unitType: 'Mass', unitCode: 'KILOGRAM' },
                    { id: 777, name: 'Acre', unitSymbol: 'ac', unitType: 'Area', unitCode: 'ACRE' },
                    { id: 666, name: 'Hectare', unitSymbol: 'ha', unitType: 'Area', unitCode: 'HECTARE' },
                    { id: 555, name: 'Ton', unitSymbol: 'ton', unitType: 'Mass', unitCode: 'TON' }
                ],
                'unit-conversion': []
            };

            // Resolving Mass units with non-standard tenant IDs
            assert.strictEqual(healthScript.resolveUnitId('Mass', 'kgs', mockCustomTenant), 888, 'Kgs should resolve to 888');
            assert.strictEqual(healthScript.resolveUnitId('Mass', 'Kilogram', mockCustomTenant), 888, 'Kilogram should resolve to 888');
            assert.strictEqual(healthScript.resolveUnitId('Mass', ['METRIC_TON', 'Ton (Metric)'], mockCustomTenant), 999, 'Metric Ton should resolve to 999');
            assert.strictEqual(healthScript.resolveUnitId('Mass', 'ton', mockCustomTenant), 555, 'US Ton should resolve to 555');

            // Resolving Area units
            assert.strictEqual(healthScript.resolveUnitId('Area', 'ha', mockCustomTenant), 666, 'Hectare should resolve to 666');
            assert.strictEqual(healthScript.resolveUnitId('Area', 'acre', mockCustomTenant), 777, 'Acre should resolve to 777');
            assert.strictEqual(healthScript.resolveUnitId('Area', 'unknown_unit', mockCustomTenant), null, 'Unknown unit should return null');
        }
    },
    {
        name: 'getDynamicFactor_direct_and_reciprocal_rules',
        fn: () => {
            const mockMaster = {
                'unit-master': [
                    { id: 10, name: 'Kilogram', unitSymbol: 'kg', unitType: 'Mass', unitCode: 'KILOGRAM' },
                    { id: 20, name: 'Metric Ton', unitSymbol: 'MT', unitType: 'Mass', unitCode: 'METRIC_TON' },
                    { id: 30, name: 'Hectare', unitSymbol: 'ha', unitType: 'Area', unitCode: 'HECTARE' },
                    { id: 40, name: 'Acre', unitSymbol: 'ac', unitType: 'Area', unitCode: 'ACRE' }
                ],
                'unit-conversion': [
                    // Direct rule: Kilogram (10) -> Metric Ton (20) = 0.001
                    { id: 1, fromUnitId: 10, toUnitId: 20, conversionFactor: 0.001, unitType: 'Mass' },
                    // Direct rule: Hectare (30) -> Acre (40) = 2.47105
                    { id: 2, fromUnitId: 30, toUnitId: 40, conversionFactor: 2.47105, unitType: 'Area' }
                ]
            };

            // Identity
            assert.strictEqual(healthScript.getDynamicFactor('kg', 'kg', 'Mass', mockMaster), 1.0, 'Same unit should yield factor 1.0');

            // Direct rule: Kg to MT
            const kgToMt = healthScript.getDynamicFactor('kg', 'MT', 'Mass', mockMaster);
            assert.strictEqual(kgToMt, 0.001, 'Kg -> MT should be 0.001');

            // Reciprocal rule: MT to Kg (1 / 0.001 = 1000)
            const mtToKg = healthScript.getDynamicFactor('MT', 'kg', 'Mass', mockMaster);
            assert.strictEqual(mtToKg, 1000, 'MT -> Kg should be 1000 via reciprocal rule');

            // Direct rule: Ha to Acre
            const haToAcre = healthScript.getDynamicFactor('ha', 'acre', 'Area', mockMaster);
            assert.strictEqual(haToAcre, 2.47105, 'Ha -> Acre should be 2.47105');

            // Reciprocal rule: Acre to Ha (1 / 2.47105 ~= 0.404686)
            const acreToHa = healthScript.getDynamicFactor('acre', 'ha', 'Area', mockMaster);
            assert.ok(Math.abs(acreToHa - 0.404686) < 0.0001, 'Acre -> Ha should be approximately 0.404686');
        }
    },
    {
        name: 'convertYield_and_convertHarvest_calculation',
        fn: () => {
            const mockMaster = {
                'unit-master': [
                    { id: 1, name: 'Kilogram', unitSymbol: 'kg', unitType: 'Mass', unitCode: 'KILOGRAM' },
                    { id: 2, name: 'Metric Ton', unitSymbol: 'MT', unitType: 'Mass', unitCode: 'METRIC_TON' },
                    { id: 3, name: 'Hectare', unitSymbol: 'ha', unitType: 'Area', unitCode: 'HECTARE' },
                    { id: 4, name: 'Acre', unitSymbol: 'ac', unitType: 'Area', unitCode: 'ACRE' }
                ],
                'unit-conversion': [
                    { id: 1, fromUnitId: 2, toUnitId: 1, conversionFactor: 1000.0, unitType: 'Mass' },
                    { id: 2, fromUnitId: 3, toUnitId: 4, conversionFactor: 2.47105, unitType: 'Area' }
                ]
            };

            // AI predicted harvest: 15.0 Metric Tonnes -> User unit: kgs
            const harvestInKg = healthScript.convertHarvest(15.0, 'kgs', mockMaster);
            assert.strictEqual(harvestInKg, 15000.0, '15 MT must convert to 15,000 Kgs');

            // AI predicted yield: 10.0 Tonnes/Ha -> User unit: kgs_acre
            // Mass factor: MT -> Kg = 1000
            // Area factor: Ha -> Acre = 2.47105
            // Yield factor = 1000 / 2.47105 = 404.686267
            // 10.0 * 404.686267 = 4046.86267
            const yieldInKgAcre = healthScript.convertYield(10.0, 'kgs_acre', mockMaster);
            assert.ok(Math.abs(yieldInKgAcre - 4046.86267) < 0.01, '10 Tonnes/Ha must convert to ~4046.86 Kg/Acre');

            // 1:1 Metric Tonnes/Ha -> tonne_ha
            const yieldInTonneHa = healthScript.convertYield(5.5, 'tonne_ha', mockMaster);
            assert.strictEqual(yieldInTonneHa, 5.5, '5.5 Tonne/Ha must remain 5.5');
        }
    },
    {
        name: 'dynamic_conversion_fallback_behavior',
        fn: () => {
            // Test with null masterData - should gracefully fallback to standard constants
            const haToAcreFallback = healthScript.getDynamicFactor('ha', 'acre', 'Area', null);
            assert.strictEqual(haToAcreFallback, 2.47105, 'Fallback for Ha -> Acre should be 2.47105');

            const acreToHaFallback = healthScript.getDynamicFactor('acre', 'ha', 'Area', null);
            assert.strictEqual(acreToHaFallback, 0.404686, 'Fallback for Acre -> Ha should be 0.404686');

            const mtToKgFallback = healthScript.getDynamicFactor('tonne', 'kgs', 'Mass', null);
            assert.strictEqual(mtToKgFallback, 1000, 'Fallback for Tonne -> Kgs should be 1000');
        }
    },
    {
        name: 'formatTrendDate_date_formatting',
        fn: () => {
            assert.strictEqual(healthScript.formatTrendDate('2026-05-31'), '31 May', '2026-05-31 -> 31 May');
            assert.strictEqual(healthScript.formatTrendDate('2026-06-10T00:00:00.000Z'), '10 Jun', '2026-06-10 -> 10 Jun');
            assert.strictEqual(healthScript.formatTrendDate('2026-08-29'), '29 Aug', '2026-08-29 -> 29 Aug');
            assert.strictEqual(healthScript.formatTrendDate(''), '', 'Empty string -> empty');
        }
    },
    {
        name: 'extractPlotMultiModelData_biomass_and_tasumi_trend',
        fn: () => {
            const mockPlotWithBothModels = {
                y1: 15000,
                y2: 15000,
                h1: 45300,
                h2: 45300,
                yieldRawRecords: [
                    {
                        modelType: 'TASUMI',
                        createdDateTime: '2026-09-03T00:00:00.000Z',
                        parameters: {
                            yieldAvg: '7.932',
                            yieldMin: '7.535',
                            yieldMax: '8.328',
                            productionAvg: '9.694',
                            productionMin: '9.209',
                            productionMax: '10.179'
                        }
                    },
                    {
                        modelType: 'BIOMASS_DAYS',
                        gddPredictions: [
                            { cutoff_date: '2026-05-31', yieldAvg: 4.942, yieldMin: 4.695, yieldMax: 5.189, productionAvg: 6.04, productionMin: 5.738, productionMax: 6.342 },
                            { cutoff_date: '2026-06-10', yieldAvg: 9.63, yieldMin: 9.15, yieldMax: 10.11, productionAvg: 11.768, productionMin: 11.18, productionMax: 12.35 },
                            { cutoff_date: '2026-08-29', yieldAvg: 34.34, yieldMin: 32.62, yieldMax: 36.05, productionAvg: 41.971, productionMin: 39.87, productionMax: 44.07 }
                        ]
                    }
                ]
            };

            const data = healthScript.extractPlotMultiModelData(mockPlotWithBothModels, 'kgs_acre', 'kgs');
            assert.ok(data, 'Data should not be null when BIOMASS_DAYS is present');
            assert.strictEqual(data.labels.length, 4, 'Should contain 3 biomass points + 1 latest TASUMI point');
            assert.strictEqual(data.labels[0], '31 May');
            assert.strictEqual(data.labels[2], '29 Aug');
            assert.strictEqual(data.labels[3], '03 Sep', 'Last point label should be TASUMI created date');

            // TASUMI yieldAvg: 7.932 Tonnes/Ha * ~404.686267 = ~3209.97 Kg/Acre
            assert.ok(data.tasumi.yieldAvg > 3200 && data.tasumi.yieldAvg < 3220, 'TASUMI yieldAvg should convert to ~3209.97 Kg/Acre');
            // TASUMI harvestAvg: 9.694 Tonnes * 1000 = 9694 Kgs
            assert.strictEqual(data.tasumi.harvestAvg, 9694, 'TASUMI harvestAvg should convert to 9,694 Kgs');

            // Reference standards
            assert.strictEqual(data.stdYield, 15000);
            assert.strictEqual(data.stdHarvest, 45300);

            // Test when BIOMASS_DAYS is absent
            const plotWithoutBiomass = {
                yieldRawRecords: [{ modelType: 'TASUMI', parameters: {} }]
            };
            assert.strictEqual(healthScript.extractPlotMultiModelData(plotWithoutBiomass), null, 'Should return null when BIOMASS_DAYS is absent');
        }
    },
    {
        name: 'extractPlotMultiModelData_min_max_and_avg_trend_arrays',
        fn: () => {
            const mockPlot = {
                y1: 15000,
                y2: 12000,
                h1: 45300,
                h2: 36240,
                yieldRawRecords: [
                    {
                        modelType: 'TASUMI',
                        createdDateTime: '2026-09-03T00:44:12.088Z',
                        parameters: {
                            yieldAvg: '7.932',
                            yieldMin: '7.535',
                            yieldMax: '8.328',
                            productionAvg: '9.694',
                            productionMin: '9.209',
                            productionMax: '10.179'
                        }
                    },
                    {
                        modelType: 'BIOMASS_DAYS',
                        gddPredictions: [
                            { cutoff_date: '2026-08-04', yieldAvg: 26.0425, yieldMin: 24.74, yieldMax: 27.345, productionAvg: 31.828, productionMin: 30.236, productionMax: 33.42 }
                        ]
                    }
                ]
            };

            const data = healthScript.extractPlotMultiModelData(mockPlot, 'kgs_acre', 'kgs');
            assert.ok(data.yieldMinTrend, 'yieldMinTrend array must exist');
            assert.ok(data.yieldMaxTrend, 'yieldMaxTrend array must exist');
            assert.ok(data.harvestMinTrend, 'harvestMinTrend array must exist');
            assert.ok(data.harvestMaxTrend, 'harvestMaxTrend array must exist');

            // Point 0 (04 Aug Biomass Days):
            // yieldMin: 24.74 * 404.686267 = ~10011.94
            // yieldMax: 27.345 * 404.686267 = ~11066.15
            // yieldAvg: 26.0425 * 404.686267 = ~10539.04
            assert.ok(data.yieldMinTrend[0] > 10000 && data.yieldMinTrend[0] < 10020, 'Point 0 yieldMin should be ~10011.94');
            assert.ok(data.yieldMaxTrend[0] > 11050 && data.yieldMaxTrend[0] < 11080, 'Point 0 yieldMax should be ~11066.15');
            assert.ok(data.yieldTrend[0] > 10530 && data.yieldTrend[0] < 10550, 'Point 0 yieldAvg should be ~10539.04');

            // Point 1 (03 Sep TASUMI):
            // yieldMin: 7.535 * 404.686267 = ~3049.31
            // yieldMax: 8.328 * 404.686267 = ~3370.23
            // yieldAvg: 7.932 * 404.686267 = ~3209.97
            assert.ok(data.yieldMinTrend[1] > 3040 && data.yieldMinTrend[1] < 3060, 'TASUMI yieldMin should be ~3049.31');
            assert.ok(data.yieldMaxTrend[1] > 3360 && data.yieldMaxTrend[1] < 3380, 'TASUMI yieldMax should be ~3370.23');
            assert.ok(data.yieldTrend[1] > 3200 && data.yieldTrend[1] < 3220, 'TASUMI yieldAvg should be ~3209.97');

            // Harvest values for TASUMI (converted to Kgs):
            assert.strictEqual(data.harvestMinTrend[1], 9209, 'TASUMI harvestMin should be 9209 Kgs');
            assert.strictEqual(data.harvestMaxTrend[1], 10179, 'TASUMI harvestMax should be 10179 Kgs');
            assert.strictEqual(data.harvestTrend[1], 9694, 'TASUMI harvestAvg should be 9694 Kgs');
        }
    },
    {
        name: 'selectYieldPredictionParameters_neither_present_returns_null',
        fn: () => {
            // Rule 3: If neither TASUMI nor BIOMASS_DAYS is present, return null (mark as NA, do not aggregate)
            const payloadOtherModelsOnly = {
                records: [
                    {
                        modelType: 'BIOMASS_GDD',
                        parameters: { yieldMin: '10.0', productionMin: '12.0' }
                    },
                    {
                        modelType: 'NDVI_HISTORICAL',
                        parameters: { yieldMin: '11.0', productionMin: '13.0' }
                    }
                ]
            };

            const result = selectYieldPredictionParameters(payloadOtherModelsOnly);
            assert.strictEqual(result, null, 'Should return null when neither TASUMI nor BIOMASS_DAYS is present');

            const emptyPayload = { records: [] };
            assert.strictEqual(selectYieldPredictionParameters(emptyPayload), null, 'Empty records should return null');
        }
    },
    {
        name: 'resolveYieldPredictionRules_three_rule_verification',
        fn: () => {
            // Rule 1: TASUMI present -> Use TASUMI
            const recordsWithBoth = [
                {
                    modelType: 'BIOMASS_DAYS',
                    modifiedDateTime: '2026-09-07T01:55:50.357Z',
                    gddPredictions: [
                        { cutoff_date: '2026-05-31', yieldMin: 4.695, yieldAvg: 4.89, productionMin: 5.68, productionAvg: 5.98 },
                        { cutoff_date: '2026-08-29', yieldMin: 32.62, yieldAvg: 34.34, productionMin: 39.87, productionAvg: 41.97 }
                    ]
                },
                {
                    modelType: 'TASUMI',
                    modifiedDateTime: '2026-09-03T12:17:06.726Z',
                    parameters: {
                        yieldMin: '7.535',
                        yieldMax: '8.328',
                        yieldAvg: '7.932',
                        productionMin: '9.209',
                        productionMax: '10.179',
                        productionAvg: '9.694'
                    }
                }
            ];

            const tasumiResult = healthScript.resolveYieldPredictionRules(recordsWithBoth);
            assert.strictEqual(tasumiResult.modelType, 'TASUMI');
            assert.strictEqual(tasumiResult.yieldMin, '7.535');
            assert.strictEqual(tasumiResult.productionMin, '9.209');

            // Rule 2: TASUMI not present -> Use latest BIOMASS_DAYS cutoff date values (not an average across dates)
            const recordsBiomassOnly = [
                {
                    modelType: 'BIOMASS_DAYS',
                    modifiedDateTime: '2026-09-07T01:55:50.357Z',
                    gddPredictions: [
                        { cutoff_date: '2026-05-31', yieldMin: 4.695, yieldAvg: 4.89, productionMin: 5.68, productionAvg: 5.98 },
                        { cutoff_date: '2026-08-29', yieldMin: 32.62, yieldAvg: 34.34, productionMin: 39.87, productionAvg: 41.97 }
                    ]
                }
            ];

            const biomassResult = healthScript.resolveYieldPredictionRules(recordsBiomassOnly);
            assert.strictEqual(biomassResult.modelType, 'BIOMASS_DAYS');
            assert.strictEqual(biomassResult.yieldMin, 32.62, 'Should pick latest cutoff date (2026-08-29), not earlier cutoff date');
            assert.strictEqual(biomassResult.productionMin, 39.87, 'Should pick latest cutoff date (2026-08-29)');

            // Rule 3: Neither present -> Return null (mark as NA, do not aggregate)
            const recordsNeither = [
                {
                    modelType: 'BIOMASS_GDD',
                    parameters: { yieldMin: '15.0' }
                }
            ];
            assert.strictEqual(healthScript.resolveYieldPredictionRules(recordsNeither), null, 'Should return null when neither model is present');
            assert.strictEqual(healthScript.resolveYieldPredictionRules([]), null, 'Empty array should return null');
        }
    },
    {
        name: 'sortYieldBaseData_name_ascending_natural_sort',
        fn: () => {
            const unsortedRows = [
                { 'Plot Name': 'Plot 10', 'Audited Area': 2.5 },
                { 'Plot Name': 'Plot 2', 'Audited Area': 1.8 },
                { 'Plot Name': 'Plot 1', 'Audited Area': 3.0 },
                { 'Plot Name': 'Alpha Plot', 'Audited Area': 1.2 },
                { 'Plot Name': 'Plot 20', 'Audited Area': 4.1 }
            ];

            const sorted = healthScript.sortYieldBaseData(unsortedRows);
            const sortedNames = sorted.map(r => r['Plot Name']);
            assert.deepStrictEqual(sortedNames, ['Alpha Plot', 'Plot 1', 'Plot 2', 'Plot 10', 'Plot 20'], 'Rows should be sorted naturally by plot name ascending');

            // Test with unstructured keys (e.g. CA Name or _processed)
            const unstructuredRows = [
                { 'CA Name': 'Zone B' },
                { 'CA Name': 'Zone A' },
                { _processed: { name: 'Zone C' } }
            ];
            const sortedUnstructured = healthScript.sortYieldBaseData(unstructuredRows);
            assert.strictEqual(sortedUnstructured[0]['CA Name'], 'Zone A');
            assert.strictEqual(sortedUnstructured[1]['CA Name'], 'Zone B');
            assert.strictEqual(sortedUnstructured[2]._processed.name, 'Zone C');

            // Empty array
            assert.deepStrictEqual(healthScript.sortYieldBaseData([]), []);
        }
    },
    {
        name: 'getPlotPredictionModelComparison_and_renderModelCell_multi_model_display',
        fn: () => {
            // Case 1: Both models present, TASUMI is newer by predictionDate
            const plotTasumiNewer = {
                yieldRawRecords: [
                    {
                        modelType: 'TASUMI',
                        predictionDate: '2026-09-03T12:00:00.000Z',
                        createdDateTime: '2026-08-01T00:00:00.000Z',
                        parameters: {
                            yieldMin: '7.5',
                            yieldMax: '8.5',
                            productionMin: '9.2',
                            productionMax: '10.2'
                        }
                    },
                    {
                        modelType: 'BIOMASS_DAYS',
                        createdDateTime: '2026-08-01T00:00:00.000Z',
                        gddPredictions: [
                            { cutoff_date: '2026-08-29', yieldMin: 6.0, yieldMax: 7.0, productionMin: 8.0, productionMax: 9.0 }
                        ]
                    }
                ]
            };

            const comp1 = healthScript.getPlotPredictionModelComparison(plotTasumiNewer, 'tonne_ha', 'tonnes');
            assert.strictEqual(comp1.isTasumiLatest, true, 'Tasumi should be marked as latest');
            assert.strictEqual(comp1.isBiomassLatest, false, 'Biomass should not be latest');
            assert.strictEqual(comp1.tasumi.harvestMin, 9.2);
            assert.strictEqual(comp1.biomass.harvestMin, 8.0);

            const cellHtml1 = healthScript.renderModelCell(
                comp1.tasumi.harvestMin,
                comp1.biomass.harvestMin,
                comp1.isTasumiLatest,
                comp1.isBiomassLatest,
                comp1.tasumi.date,
                comp1.biomass.date
            );

            // Verify TASUMI is on top line and has L badge
            const tIndex1 = cellHtml1.indexOf('T:');
            const bIndex1 = cellHtml1.indexOf('B:');
            assert.ok(tIndex1 < bIndex1, 'Tasumi (T:) must always be on top of Biomass (B:)');
            const lines1 = cellHtml1.split('</div>');
            const tLine1 = lines1.find(l => l.includes('T:'));
            const bLine1 = lines1.find(l => l.includes('B:'));
            assert.ok(tLine1.includes('>L<'), 'T: must have L badge when Tasumi is latest');
            assert.ok(tLine1.includes('9.20'), 'T: must display formatted value 9.20');
            assert.ok(!bLine1.includes('>L<'), 'B: must not have L badge when Biomass is older');
            assert.ok(bLine1.includes('8'), 'B: must display formatted value 8');

            // Case 2: Exact user scenario: TASUMI modifiedDateTime is 2026-09-04, but predictionDate is 2026-08-14.
            // BIOMASS cutoff_date is 2026-08-29.
            // When using predictionDate for TASUMI, BIOMASS (08-29) is newer than TASUMI (08-14), so BIOMASS must be latest!
            const plotBiomassNewer = {
                yieldRawRecords: [
                    {
                        id: '6a98c2da07951eb9a0711c53',
                        createdDateTime: '2026-09-03T00:44:10.287Z',
                        modifiedDateTime: '2026-09-04T00:13:25.370Z',
                        modelType: 'TASUMI',
                        predictionDate: '2026-08-14T00:00:00.000+00:00',
                        parameters: {
                            yieldMin: '7.541',
                            yieldMax: '8.335',
                            productionMin: '9.216',
                            productionMax: '10.186'
                        }
                    },
                    {
                        modelType: 'BIOMASS_DAYS',
                        createdDateTime: '2026-08-01T00:00:00.000Z',
                        gddPredictions: [
                            { cutoff_date: '2026-08-29', yieldMin: 6.0, yieldMax: 7.0, productionMin: 8.0, productionMax: 9.0 }
                        ]
                    }
                ]
            };

            const comp2 = healthScript.getPlotPredictionModelComparison(plotBiomassNewer, 'tonne_ha', 'tonnes');
            assert.strictEqual(comp2.isBiomassLatest, true, 'Biomass (2026-08-29) should be latest because Tasumi predictionDate is 2026-08-14 (not modifiedDateTime 2026-09-04)');
            assert.strictEqual(comp2.isTasumiLatest, false, 'Tasumi should not be latest when its predictionDate is older than Biomass cutoff_date');
            assert.strictEqual(comp2.tasumi.date, '2026-08-14T00:00:00.000+00:00', 'Tasumi date should be its predictionDate');

            const cellHtml2 = healthScript.renderModelCell(
                comp2.tasumi.harvestMin,
                comp2.biomass.harvestMin,
                comp2.isTasumiLatest,
                comp2.isBiomassLatest,
                comp2.tasumi.date,
                comp2.biomass.date
            );
            // Verify TASUMI is still on top line, but B has the L badge
            const tIndex2 = cellHtml2.indexOf('T:');
            const bIndex2 = cellHtml2.indexOf('B:');
            assert.ok(tIndex2 < bIndex2, 'Tasumi (T:) must always be on top even when Biomass is latest');
            const lines2 = cellHtml2.split('</div>');
            const tLine2 = lines2.find(l => l.includes('T:'));
            const bLine2 = lines2.find(l => l.includes('B:'));
            assert.ok(!tLine2.includes('>L<'), 'T: must not have L badge when Biomass is newer');
            assert.ok(bLine2.includes('>L<'), 'B: must have L badge when Biomass is latest');

            // Case 3: Only TASUMI present
            const plotTasumiOnly = {
                yieldRawRecords: [
                    {
                        modelType: 'TASUMI',
                        createdDateTime: '2026-09-01T00:00:00.000Z',
                        parameters: { yieldMin: '5.5', yieldMax: '6.5', productionMin: '7.5', productionMax: '8.5' }
                    }
                ]
            };
            const comp3 = healthScript.getPlotPredictionModelComparison(plotTasumiOnly, 'tonne_ha', 'tonnes');
            assert.strictEqual(comp3.isTasumiLatest, true);
            assert.strictEqual(comp3.isBiomassLatest, false);
            assert.strictEqual(comp3.biomass.harvestMin, null);
            const cellHtml3 = healthScript.renderModelCell(
                comp3.tasumi.harvestMin,
                comp3.biomass.harvestMin,
                comp3.isTasumiLatest,
                comp3.isBiomassLatest,
                comp3.tasumi.date,
                comp3.biomass.date
            );
            const lines3 = cellHtml3.split('</div>');
            const tLine3 = lines3.find(l => l.includes('T:'));
            const bLine3 = lines3.find(l => l.includes('B:'));
            assert.ok(tLine3.includes('>L<'), 'T: must have L badge when it is only model');
            assert.ok(tLine3.includes('7.50'), 'T: must display 7.50');
            assert.ok(!bLine3.includes('>L<'), 'B: must not have L badge');
            assert.ok(bLine3.includes('-'), 'B: must show dash when absent');

            // Case 4: Neither present (NA)
            const plotNeither = { yieldRawRecords: [] };
            const comp4 = healthScript.getPlotPredictionModelComparison(plotNeither, 'tonne_ha', 'tonnes');
            assert.strictEqual(comp4.isTasumiLatest, false);
            assert.strictEqual(comp4.isBiomassLatest, false);
            const cellHtml4 = healthScript.renderModelCell(
                comp4.tasumi.harvestMin,
                comp4.biomass.harvestMin,
                comp4.isTasumiLatest,
                comp4.isBiomassLatest,
                comp4.tasumi.date,
                comp4.biomass.date
            );
            assert.ok(!cellHtml4.includes('>L<'), 'Neither model should receive L badge when empty');
            assert.ok(cellHtml4.includes('T:</span> <span style="color: var(--text-secondary);">-</span>'));
            assert.ok(cellHtml4.includes('B:</span> <span style="color: var(--text-secondary);">-</span>'));
        }
    },
    {
        name: 'extractVarietyYieldDetails_and_maxAttainableYield_conversion',
        fn: () => {
            // 1. Standard variety payload (user sample) — maxAttainableYield is read flat, directly on
            // the yieldPerLocation entry, matching the corrected/current upstream API shape (a nested
            // locEntry.data.maxAttainableYield briefly appeared 2026-09-22/23 due to an upstream API bug
            // that has since been rolled back — see case 1b below and YIELD_MODULE_SOP.md Section 3G).
            const sampleVarietyPayload = {
                id: 23454,
                name: 'RS EY after 35% Potato',
                data: {
                    yieldPerLocation: [
                        {
                            _uid: 1,
                            expectedYield: 15000,
                            refrenceAreaUnits: 'ACRE',
                            expectedYieldUnits: 'KILOGRAM',
                            maxAttainableYield: 28000
                        }
                    ]
                }
            };

            const extracted = healthScript.extractVarietyYieldDetails(sampleVarietyPayload);
            assert.strictEqual(extracted.maxAttainableYield, 28000, 'Should extract maxAttainableYield 28000');
            assert.strictEqual(extracted.expectedYieldUnits, 'KILOGRAM');
            assert.strictEqual(extracted.referenceAreaUnits, 'ACRE');
            assert.strictEqual(extracted.expectedYield, 15000);

            // 1b. Rolled back 2026-09-24: a nested locEntry.data.maxAttainableYield (an upstream API bug
            // present 2026-09-22/23, now being corrected at the source) must be IGNORED — only the flat
            // locEntry.maxAttainableYield is read. A payload with ONLY the nested form (no flat sibling)
            // must resolve to 'NA', proving the nested path is no longer consulted.
            const varietyWithOnlyNestedMax = {
                id: 23455,
                data: {
                    yieldPerLocation: [
                        {
                            _uid: 1,
                            data: { maxAttainableYield: 10 },
                            expectedYield: 5.68,
                            refrenceAreaUnits: 'HECTARE',
                            expectedYieldUnits: 'METRIC_TON'
                        }
                    ]
                }
            };
            const extractedNestedOnly = healthScript.extractVarietyYieldDetails(varietyWithOnlyNestedMax);
            assert.strictEqual(extractedNestedOnly.maxAttainableYield, 'NA', 'A nested-only locEntry.data.maxAttainableYield (no flat sibling) must resolve to NA, not be read as the corrupted-data fallback');
            assert.strictEqual(extractedNestedOnly.expectedYield, 5.68, 'expectedYield (flat, unaffected by the nesting bug) should still extract correctly');

            // 2. Unit conversion to standard Tonnes/Ha
            const massToTon = healthScript.getDynamicFactor('KILOGRAM', ['METRIC_TON', 'Ton (Metric)', 'MT', 'Tonnes'], 'Mass');
            const areaToHa = healthScript.getDynamicFactor('ACRE', ['HECTARE', 'Hectare', 'ha'], 'Area');
            const maxAttainableTonHa = areaToHa > 0 ? (extracted.maxAttainableYield * massToTon) / areaToHa : 0;
            assert.ok(Math.abs(maxAttainableTonHa - 69.19) < 0.1, `Expected ~69.19 Tonnes/Ha, got ${maxAttainableTonHa}`);

            // 3. Conversion to target units
            const displayInTonHa = healthScript.convertYield(maxAttainableTonHa, 'tonne_ha');
            assert.strictEqual(displayInTonHa.toFixed(2), '69.19');
            const displayInKgsAcre = healthScript.convertYield(maxAttainableTonHa, 'kgs_acre');
            assert.strictEqual(Math.round(displayInKgsAcre), 28000);

            // 4. Missing maxAttainableYield in variety - must not fail, defaults to 'NA'
            const varietyWithoutMax = {
                id: 9999,
                data: {
                    yieldPerLocation: [
                        { expectedYield: 10000, expectedYieldUnits: 'KILOGRAM', refrenceAreaUnits: 'ACRE' }
                    ]
                }
            };
            const extractedNoMax = healthScript.extractVarietyYieldDetails(varietyWithoutMax);
            assert.strictEqual(extractedNoMax.maxAttainableYield, 'NA', 'Should return NA when maxAttainableYield is not present');

            // 5. Empty / null variety payload - must not fail, defaults to 'NA'
            assert.strictEqual(healthScript.extractVarietyYieldDetails(null).maxAttainableYield, 'NA');
            assert.strictEqual(healthScript.extractVarietyYieldDetails({}).maxAttainableYield, 'NA');

            // 6. Verification with extractPlotMultiModelData
            // Maximum Attainable Yield/Harvest always share Expected Yield/Harvest's own unit basis
            // (Section 3G.5) — so maxAttainableYieldPlotUnit/maxAttainableHarvestPlotUnit are used raw
            // by the chart, exactly like y1/h1 (stdYield/stdHarvest), with no separate unit conversion.
            const plotWithVariety = {
                name: 'Test Plot',
                y1: 10,
                y2: 12,
                h1: 20,
                h2: 24,
                auditedArea: 2,
                areaUnit: 'ha',
                maxAttainableYieldPlotUnit: 15,
                maxAttainableHarvestPlotUnit: 30,
                yieldRawRecords: [
                    {
                        modelType: 'BIOMASS_DAYS',
                        gddPredictions: [
                            { cutoff_date: '2026-08-20', yieldAvg: 14.0, yieldMin: 12.0, yieldMax: 16.0, productionAvg: 28.0, productionMin: 24.0, productionMax: 32.0 }
                        ]
                    }
                ]
            };
            const chartData = healthScript.extractPlotMultiModelData(plotWithVariety, 'tonne_ha', 'tonnes');
            assert.strictEqual(chartData.maxAttainableYield, 15, 'Chart reference line should use raw maxAttainableYieldPlotUnit, same basis as stdYield');
            assert.strictEqual(chartData.maxAttainableHarvest, 30, 'Chart reference line should use raw maxAttainableHarvestPlotUnit, same basis as stdHarvest');

            // 7. No heuristic fallback: Maximum Attainable is a non-mandatory config value and must
            // never be calculated/estimated when absent — extractPlotMultiModelData should return null
            // (not a 1.85x/1.2x synthesized value), so the chart's `opts.maxVal > 0` gate omits the line.
            const plotWithoutMaxAttainable = { ...plotWithVariety, maxAttainableYieldPlotUnit: undefined, maxAttainableHarvestPlotUnit: undefined };
            const chartDataNoMax = healthScript.extractPlotMultiModelData(plotWithoutMaxAttainable, 'tonne_ha', 'tonnes');
            assert.strictEqual(chartDataNoMax.maxAttainableYield, null, 'Should be null (not a heuristic estimate) when variety has no configured maxAttainableYield');
            assert.strictEqual(chartDataNoMax.maxAttainableHarvest, null, 'Should be null (not a heuristic estimate) when variety has no configured maxAttainableHarvest');

            // 8. Trend chart must default to the plot's own crop-configured unit (yieldMassUnit/
            // yieldAreaUnit), matching the card, NOT the global active-display-unit selector — verified
            // here by omitting the yieldUnitOverride/harvestUnitOverride args entirely.
            const plotWithOwnUnits = {
                name: 'Plot Own Units',
                y1: 10,
                y2: 12,
                h1: 20,
                h2: 24,
                auditedArea: 2,
                areaUnit: 'ha',
                yieldMassUnit: 'ton',
                yieldAreaUnit: 'hectare',
                harvestUnit: 'ton',
                maxAttainableYieldPlotUnit: 15,
                maxAttainableHarvestPlotUnit: 30,
                yieldRawRecords: [
                    {
                        modelType: 'TASUMI',
                        predictionDate: '2026-08-20',
                        parameters: { yieldAvg: 8, yieldMin: 7, yieldMax: 9, productionAvg: 16, productionMin: 14, productionMax: 18 }
                    },
                    {
                        modelType: 'BIOMASS_DAYS',
                        gddPredictions: [
                            { cutoff_date: '2026-08-01', yieldAvg: 6, yieldMin: 5, yieldMax: 7, productionAvg: 12, productionMin: 10, productionMax: 14 }
                        ]
                    }
                ]
            };
            const ownUnitData = healthScript.extractPlotMultiModelData(plotWithOwnUnits);
            const expectedMassFactor = healthScript.getDynamicFactor(['METRIC_TON', 'Ton (Metric)', 'MT', 'Tonnes'], 'ton', 'Mass');
            const expectedTasumiYieldAvg = parseFloat((8 * expectedMassFactor).toFixed(2));
            assert.strictEqual(ownUnitData.tasumi.yieldAvg, expectedTasumiYieldAvg, 'Forecasted/Tasumi trend must convert using the plot yieldMassUnit/yieldAreaUnit, not a global display unit');
            // Same-order-of-magnitude check: Forecasted and Standard/Max Attainable must land in the SAME
            // unit scale (both ~single/double digits here), never a ~1000x mismatch as with kgs_acre.
            assert.ok(Math.abs(ownUnitData.tasumi.yieldAvg - ownUnitData.stdYield) < ownUnitData.stdYield, 'Forecasted trend and Standard Yield should be in a comparable unit scale');
        }
    },
    {
        name: 'calculateClosestDiff_card_level_logic_and_baseline_precedence',
        fn: () => {
            // Case 1: Exact scenario from user's image (outside range):
            // Expected = 1250, Re-estimated = 1250
            // Predicted = 1019.00 - 1126.24
            // 1250 is outside [1019.00, 1126.24]
            // distMin = |1019.00 - 1250| = 231.00
            // distMax = |1126.24 - 1250| = 123.76
            // Closest is 1126.24 -> ((1126.24 - 1250) / 1250) * 100 = -9.9008% (↓ 9.90%)
            const predMin = 1019.00;
            const predMax = 1126.24;
            const baseline1250 = 1250;

            assert.strictEqual(healthScript.isWithinPredictedRange(predMin, predMax, baseline1250), false, '1250 should be outside [1019.00, 1126.24]');
            const closestDiff = healthScript.calculateClosestDiff(predMin, predMax, baseline1250);
            assert.strictEqual(closestDiff.toFixed(2), '-9.90', 'Should match -9.90% from user image closest value');

            const formattedOutOfRange = healthScript.formatCardLevelDiff(predMin, predMax, baseline1250);
            assert.strictEqual(formattedOutOfRange.isWithinRange, false);
            assert.strictEqual(formattedOutOfRange.text, '↓ 9.90%');
            assert.ok(formattedOutOfRange.html.includes('value-red'), 'Should have value-red styling');

            // Case 2: Within range scenario (user's new requirement):
            // If baseline falls within [min, max], show 'Within range' with green thumbs up icon
            // baseline = 1100, predMin = 950, predMax = 1200
            assert.strictEqual(healthScript.isWithinPredictedRange(950, 1200, 1100), true, '1100 is within [950, 1200]');
            assert.strictEqual(healthScript.calculateClosestDiff(950, 1200, 1100), 0, 'Deviation should be 0 when within range');

            const formattedWithinRange = healthScript.formatCardLevelDiff(950, 1200, 1100);
            assert.strictEqual(formattedWithinRange.isWithinRange, true);
            assert.strictEqual(formattedWithinRange.text, 'Within range');
            assert.ok(formattedWithinRange.html.includes('Within range'), 'HTML must contain Within range');
            assert.ok(formattedWithinRange.html.includes('<svg'), 'HTML must contain thumbs-up SVG icon');
            assert.ok(formattedWithinRange.html.includes('value-green'), 'HTML must have value-green class');

            // Boundary values (inclusive)
            assert.strictEqual(healthScript.isWithinPredictedRange(950, 1200, 950), true, 'Min boundary is within range');
            assert.strictEqual(healthScript.isWithinPredictedRange(950, 1200, 1200), true, 'Max boundary is within range');

            // Case 3: Outside range below min
            // baseline = 800, predMin = 950, predMax = 1200 -> closest is 950 -> +18.75%
            assert.strictEqual(healthScript.isWithinPredictedRange(950, 1200, 800), false);
            const diffBelowMin = healthScript.calculateClosestDiff(950, 1200, 800);
            assert.strictEqual(diffBelowMin.toFixed(2), '18.75');
            const formattedBelowMin = healthScript.formatCardLevelDiff(950, 1200, 800);
            assert.strictEqual(formattedBelowMin.text, '↑ 18.75%');
            assert.ok(formattedBelowMin.html.includes('value-green'));

            // Case 4: Outside range above max
            // baseline = 1300, predMin = 950, predMax = 1200 -> closest is 1200 -> -7.69%
            assert.strictEqual(healthScript.isWithinPredictedRange(950, 1200, 1300), false);
            const diffAboveMax = healthScript.calculateClosestDiff(950, 1200, 1300);
            assert.strictEqual(diffAboveMax.toFixed(2), '-7.69');
            const formattedAboveMax = healthScript.formatCardLevelDiff(950, 1200, 1300);
            assert.strictEqual(formattedAboveMax.text, '↓ 7.69%');
            assert.ok(formattedAboveMax.html.includes('value-red'));

            // Case 5: Baseline precedence: If re-estimated is present (> 0), use re-estimated, else expected
            const plotWithRe = { y1: 1000, y2: 1200, h1: 5000, h2: 6000 };
            const yieldBaselineWithRe = (plotWithRe.y2 > 0) ? plotWithRe.y2 : plotWithRe.y1;
            const harvestBaselineWithRe = (plotWithRe.h2 > 0) ? plotWithRe.h2 : plotWithRe.h1;
            assert.strictEqual(yieldBaselineWithRe, 1200, 'Yield primary baseline must be re-estimated when present');
            assert.strictEqual(harvestBaselineWithRe, 6000, 'Harvest primary baseline must be re-estimated when present');

            const plotWithoutRe = { y1: 1000, y2: 0, h1: 5000, h2: 0 };
            const yieldBaselineWithoutRe = (plotWithoutRe.y2 > 0) ? plotWithoutRe.y2 : plotWithoutRe.y1;
            const harvestBaselineWithoutRe = (plotWithoutRe.h2 > 0) ? plotWithoutRe.h2 : plotWithoutRe.h1;
            assert.strictEqual(yieldBaselineWithoutRe, 1000, 'Yield primary baseline must fall back to expected when re-estimated is 0');
            assert.strictEqual(harvestBaselineWithoutRe, 5000, 'Harvest primary baseline must fall back to expected when re-estimated is 0');

            // Case 6: Edge cases - invalid baseline or predictions
            assert.strictEqual(healthScript.isWithinPredictedRange(100, 200, 0), false);
            assert.strictEqual(healthScript.calculateClosestDiff(100, 200, 0), null, 'Zero baseline returns null');
            assert.strictEqual(healthScript.calculateClosestDiff(100, 200, null), null, 'Null baseline returns null');
            assert.strictEqual(healthScript.calculateClosestDiff(NaN, NaN, 1000), null, 'NaN predictions return null');
            assert.strictEqual(healthScript.formatCardLevelDiff(100, 200, null).text, '-');
            assert.strictEqual(healthScript.formatCardLevelDiff(NaN, NaN, 1000).text, '-');

            // Case 7: Aggregate Card Level calculations (Yield Tonnes/Ha & Harvest Tonnes)
            // 7a: Aggregate Yield within range
            const aggYieldExp = 8.5;
            const aggYieldRe = 8.7;
            const aggYieldMin = 7.0;
            const aggYieldMax = 9.2;
            const aggYieldPrimaryBaseline = (aggYieldRe > 0) ? aggYieldRe : aggYieldExp;
            const aggYieldFormatted = healthScript.formatCardLevelDiff(aggYieldMin, aggYieldMax, aggYieldPrimaryBaseline);
            assert.strictEqual(aggYieldFormatted.isWithinRange, true, 'Aggregate yield should be within range');
            assert.strictEqual(aggYieldFormatted.text, 'Within range');
            assert.ok(aggYieldFormatted.html.includes('Within range'));

            // 7b: Aggregate Harvest outside range with Re-estimated precedence
            const aggHarvExp = 100.0;
            const aggHarvRe = 110.0;
            const aggHarvMin = 80.0;
            const aggHarvMax = 95.0;
            const aggHarvPrimaryBaseline = (aggHarvRe > 0) ? aggHarvRe : aggHarvExp;
            const aggHarvFormatted = healthScript.formatCardLevelDiff(aggHarvMin, aggHarvMax, aggHarvPrimaryBaseline);
            assert.strictEqual(aggHarvFormatted.isWithinRange, false, 'Aggregate harvest should be outside range');
            assert.strictEqual(aggHarvFormatted.text, '↓ 13.64%', 'Should compute closest boundary 95 vs 110 (-13.64%)');
            assert.ok(aggHarvFormatted.html.includes('value-red'));

            // 7c: Aggregate Harvest sub-line vs Expected
            const aggHarvExpFormatted = healthScript.formatCardLevelDiff(aggHarvMin, aggHarvMax, aggHarvExp);
            assert.strictEqual(aggHarvExpFormatted.text, '↓ 5.00%', 'Should compute closest boundary 95 vs 100 (-5.00%)');
        }
    },
    {
        name: 'formatTrendYTick_scale_formatting_no_duplicate_labels',
        fn: () => {
            // Case 1: Exact user screenshot scenario (500 to 3000 in steps of 500)
            // Old bug: [500, 1000, 1500, 2000, 2500, 3000] produced ['500', '1k', '2k', '2k', '3k', '3k'] (duplicates!)
            // New fix: produces ['500', '1k', '1.5k', '2k', '2.5k', '3k'] with 0 duplicate labels.
            const userValues = [500, 1000, 1500, 2000, 2500, 3000];
            const formatted = userValues.map(healthScript.formatTrendYTick);
            assert.deepStrictEqual(
                formatted,
                ['500', '1k', '1.5k', '2k', '2.5k', '3k'],
                'Should format intermediate thousand ticks with decimals, eliminating duplicate labels'
            );
            const uniqueSet = new Set(formatted);
            assert.strictEqual(uniqueSet.size, formatted.length, 'Every Y-axis tick label must be unique');

            // Case 2: Intermediate quarter-thousand steps (e.g. Harvest 1250, 2750)
            assert.strictEqual(healthScript.formatTrendYTick(1250), '1.25k');
            assert.strictEqual(healthScript.formatTrendYTick(2750), '2.75k');
            assert.strictEqual(healthScript.formatTrendYTick(10000), '10k');
            assert.strictEqual(healthScript.formatTrendYTick(12500), '12.5k');

            // Case 3: Decimal yield values in Tonnes/Ha (e.g. 0 to 12 Tonnes/Ha)
            assert.strictEqual(healthScript.formatTrendYTick(0), '0');
            assert.strictEqual(healthScript.formatTrendYTick(2.5), '2.5');
            assert.strictEqual(healthScript.formatTrendYTick(5), '5');
            assert.strictEqual(healthScript.formatTrendYTick(7.5), '7.5');
            assert.strictEqual(healthScript.formatTrendYTick(10), '10');

            // Case 4: Millions (large harvest projects)
            assert.strictEqual(healthScript.formatTrendYTick(1000000), '1M');
            assert.strictEqual(healthScript.formatTrendYTick(1500000), '1.5M');
            assert.strictEqual(healthScript.formatTrendYTick(2000000), '2M');

            // Case 5: Edge cases (null, undefined, NaN)
            assert.strictEqual(healthScript.formatTrendYTick(null), '');
            assert.strictEqual(healthScript.formatTrendYTick(undefined), '');
            assert.strictEqual(healthScript.formatTrendYTick(NaN), '');
        }
    },
    {
        name: 'extractPlotMultiModelData_showBiomassAfterTasumi_option',
        fn: () => {
            const mockPlotWithBoth = {
                y1: 15,
                y2: 18,
                h1: 30,
                h2: 36,
                auditedArea: 2.0,
                areaUnit: 'Acre',
                yieldRawRecords: [
                    {
                        modelType: 'BIOMASS_DAYS',
                        gddPredictions: [
                            { cutoff_date: '2026-05-31', yieldAvg: 5.0, yieldMin: 4.5, yieldMax: 5.5, productionAvg: 10.0, productionMin: 9.0, productionMax: 11.0 },
                            { cutoff_date: '2026-06-15', yieldAvg: 8.0, yieldMin: 7.5, yieldMax: 8.5, productionAvg: 16.0, productionMin: 15.0, productionMax: 17.0 },
                            { cutoff_date: '2026-08-14', yieldAvg: 12.0, yieldMin: 11.0, yieldMax: 13.0, productionAvg: 24.0, productionMin: 22.0, productionMax: 26.0 }, // Same day as Tasumi
                            { cutoff_date: '2026-08-29', yieldAvg: 15.0, yieldMin: 14.0, yieldMax: 16.0, productionAvg: 30.0, productionMin: 28.0, productionMax: 32.0 }  // After Tasumi
                        ]
                    },
                    {
                        modelType: 'TASUMI',
                        predictionDate: '2026-08-14T00:00:00.000Z',
                        parameters: {
                            yieldAvg: 14.0,
                            yieldMin: 13.0,
                            yieldMax: 15.0,
                            productionAvg: 28.0,
                            productionMin: 26.0,
                            productionMax: 30.0
                        }
                    }
                ]
            };

            // Case 1: showBiomassAfterTasumi is false (default behavior)
            // By default: Trend chart does NOT show biomass data after Tasumi
            // Same-day: If both have data on same day, consider Tasumi only (biomass on 14 Aug dropped)
            const defaultData = healthScript.extractPlotMultiModelData(mockPlotWithBoth, 'tonne_ha', 'tonnes', false);
            assert.ok(defaultData, 'Should return valid chart data');
            assert.strictEqual(defaultData.biomassLabels.length, 2, 'By default, biomass labels should only retain dates strictly before Tasumi');
            assert.deepStrictEqual(
                defaultData.biomassLabels,
                ['31 May', '15 Jun'],
                'Biomass on 14 Aug (same day) and 29 Aug (after) must be excluded by default'
            );
            assert.strictEqual(defaultData.labels.length, 3, 'Unified chart labels should have 2 biomass points + 1 tasumi point');
            assert.deepStrictEqual(
                defaultData.labels,
                ['31 May', '15 Jun', '14 Aug'],
                'Default trend should end cleanly at Tasumi on 14 Aug'
            );
            assert.strictEqual(defaultData.tasumi.index, 2, 'Tasumi point index should be at end (index 2)');
            assert.strictEqual(defaultData.yieldTrend[2], 14.0, 'Final point in yieldTrend should be Tasumi value');

            // Case 2: showBiomassAfterTasumi is true (user opt-in by checking the checkbox)
            // Shows all biomass points along with Tasumi
            const optInData = healthScript.extractPlotMultiModelData(mockPlotWithBoth, 'tonne_ha', 'tonnes', true);
            assert.ok(optInData, 'Should return valid chart data');
            assert.strictEqual(optInData.biomassLabels.length, 4, 'When Show Biomass after Tasumi is checked, all 4 biomass dates must be included');
            assert.deepStrictEqual(
                optInData.biomassLabels,
                ['31 May', '15 Jun', '14 Aug', '29 Aug'],
                'Full biomass progression retained when opted in'
            );
            assert.strictEqual(optInData.labels.length, 5, 'Unified labels should include 4 biomass points + 1 tasumi point');
            assert.deepStrictEqual(
                optInData.labels,
                ['31 May', '15 Jun', '14 Aug', '29 Aug', '14 Aug']
            );

            // Case 3: Plot with only BIOMASS_DAYS (no TASUMI present)
            const plotWithoutTasumi = {
                y1: 10,
                h1: 20,
                yieldRawRecords: [
                    {
                        modelType: 'BIOMASS_DAYS',
                        gddPredictions: [
                            { cutoff_date: '2026-05-31', yieldAvg: 5.0, yieldMin: 4.5, yieldMax: 5.5, productionAvg: 10.0, productionMin: 9.0, productionMax: 11.0 },
                            { cutoff_date: '2026-08-29', yieldAvg: 15.0, yieldMin: 14.0, yieldMax: 16.0, productionAvg: 30.0, productionMin: 28.0, productionMax: 32.0 }
                        ]
                    }
                ]
            };
            const noTasumiDefault = healthScript.extractPlotMultiModelData(plotWithoutTasumi, 'tonne_ha', 'tonnes', false);
            assert.strictEqual(noTasumiDefault.labels.length, 2, 'When Tasumi is absent, all biomass points should remain by default');
            assert.deepStrictEqual(noTasumiDefault.labels, ['31 May', '29 Aug']);

            // Case 4: Plot where all biomass points are on or after Tasumi date
            const plotBiomassAfterTasumiOnly = {
                y1: 10,
                h1: 20,
                yieldRawRecords: [
                    {
                        modelType: 'BIOMASS_DAYS',
                        gddPredictions: [
                            { cutoff_date: '2026-08-14', yieldAvg: 12.0, yieldMin: 11.0, yieldMax: 13.0, productionAvg: 24.0, productionMin: 22.0, productionMax: 26.0 },
                            { cutoff_date: '2026-08-29', yieldAvg: 15.0, yieldMin: 14.0, yieldMax: 16.0, productionAvg: 30.0, productionMin: 28.0, productionMax: 32.0 }
                        ]
                    },
                    {
                        modelType: 'TASUMI',
                        predictionDate: '2026-08-14T00:00:00.000Z',
                        parameters: {
                            yieldAvg: 14.0,
                            yieldMin: 13.0,
                            yieldMax: 15.0,
                            productionAvg: 28.0,
                            productionMin: 26.0,
                            productionMax: 30.0
                        }
                    }
                ]
            };
            // Default (false): only Tasumi remains
            const onlyTasumiRemains = healthScript.extractPlotMultiModelData(plotBiomassAfterTasumiOnly, 'tonne_ha', 'tonnes', false);
            assert.strictEqual(onlyTasumiRemains.biomassLabels.length, 0, 'No biomass points should remain before 14 Aug by default');
            assert.deepStrictEqual(onlyTasumiRemains.labels, ['14 Aug'], 'Only Tasumi should remain on 14 Aug');
            assert.strictEqual(onlyTasumiRemains.yieldTrend.length, 1);
            assert.strictEqual(onlyTasumiRemains.yieldTrend[0], 14.0);

            // Opt-in (true): both biomass points + Tasumi shown
            const allShown = healthScript.extractPlotMultiModelData(plotBiomassAfterTasumiOnly, 'tonne_ha', 'tonnes', true);
            assert.strictEqual(allShown.biomassLabels.length, 2);
            assert.strictEqual(allShown.labels.length, 3);
        }
    },
    {
        name: 'extractModalSummaryValues_enlarged_modal_yield_and_harvest',
        fn: () => {
            const mockModelData = {
                stdYield: 15000,
                reYield: 12500,
                stdHarvest: 45300,
                reHarvest: 38000,
                yieldUnitLabel: 'Kilogram/Acre',
                harvestUnitLabel: 'Kilogram',
                yieldTrend: [3000, 3200],
                yieldMinTrend: [2800, 3049.31],
                yieldMaxTrend: [3100, 3370.23],
                harvestTrend: [8000, 9500],
                harvestMinTrend: [7500, 9209],
                harvestMaxTrend: [8500, 10179],
                tasumi: {
                    yieldMin: 3049.31,
                    yieldMax: 3370.23,
                    harvestMin: 9209,
                    harvestMax: 10179
                }
            };

            // Case 1: Yield Tab
            const yieldSummary = healthScript.extractModalSummaryValues(mockModelData, 'yield');
            assert.strictEqual(yieldSummary.stdLabel, 'Standard Yield');
            assert.strictEqual(yieldSummary.stdVal, '15000');
            assert.strictEqual(yieldSummary.stdUnit, 'Kilogram/Acre');
            assert.strictEqual(yieldSummary.reLabel, 'Re-estimated Yield');
            assert.strictEqual(yieldSummary.reVal, '12500');
            assert.strictEqual(yieldSummary.reUnit, 'Kilogram/Acre');
            assert.strictEqual(yieldSummary.predLabel, 'Forecasted Yield');
            assert.strictEqual(yieldSummary.predVal, '3049.31 - 3370.23');
            assert.strictEqual(yieldSummary.predUnit, 'Kilogram/Acre');

            // Case 2: Harvest Tab
            const harvestSummary = healthScript.extractModalSummaryValues(mockModelData, 'harvest');
            assert.strictEqual(harvestSummary.stdLabel, 'Standard Harvest');
            assert.strictEqual(harvestSummary.stdVal, '45300');
            assert.strictEqual(harvestSummary.stdUnit, 'Kilogram');
            assert.strictEqual(harvestSummary.reLabel, 'Re-estimated Harvest');
            assert.strictEqual(harvestSummary.reVal, '38000');
            assert.strictEqual(harvestSummary.reUnit, 'Kilogram');
            assert.strictEqual(harvestSummary.predLabel, 'Forecasted Harvest');
            assert.strictEqual(harvestSummary.predVal, '9209 - 10179');
            assert.strictEqual(harvestSummary.predUnit, 'Kilogram');

            // Case 3: When Re-estimated is 0 or absent
            const mockNoRe = {
                stdYield: 15000,
                reYield: 0,
                stdHarvest: 45300,
                reHarvest: null,
                yieldUnitLabel: 'Kilogram/Acre',
                harvestUnitLabel: 'Kilogram',
                yieldTrend: [3200],
                harvestTrend: [9500],
                tasumi: { yieldMin: null, yieldMax: null, harvestMin: null, harvestMax: null }
            };
            const noReYield = healthScript.extractModalSummaryValues(mockNoRe, 'yield');
            assert.strictEqual(noReYield.reVal, '-');
            const noReHarvest = healthScript.extractModalSummaryValues(mockNoRe, 'harvest');
            assert.strictEqual(noReHarvest.reVal, '-');

            // Case 4: When Standard is 0 or absent
            const mockNoStd = {
                stdYield: 0,
                reYield: 12000,
                stdHarvest: null,
                reHarvest: 35000,
                yieldUnitLabel: 'Tonnes/Ha',
                harvestUnitLabel: 'Tonnes',
                yieldTrend: [10],
                harvestTrend: [25],
                tasumi: { yieldMin: null, yieldMax: null, harvestMin: null, harvestMax: null }
            };
            const noStdYield = healthScript.extractModalSummaryValues(mockNoStd, 'yield');
            assert.strictEqual(noStdYield.stdVal, '-');
            assert.strictEqual(noStdYield.reVal, '12000');
            const noStdHarvest = healthScript.extractModalSummaryValues(mockNoStd, 'harvest');
            assert.strictEqual(noStdHarvest.stdVal, '-');
            assert.strictEqual(noStdHarvest.reVal, '35000');
        }
    },
    {
        name: 'fmtHarvest_and_fmtYield_two_decimal_points_roundoff',
        fn: () => {
            // Test fmtHarvest with 2 decimal points roundoff
            assert.strictEqual(healthScript.fmtHarvest(1.524), '1.52', '1.524 should round to 1.52');
            assert.strictEqual(healthScript.fmtHarvest(2.555), '2.56', '2.555 should round to 2.56');
            assert.strictEqual(healthScript.fmtHarvest(2), '2.00', '2 should format to 2.00');
            assert.strictEqual(healthScript.fmtHarvest(0), '0.00', '0 should format to 0.00');
            assert.strictEqual(healthScript.fmtHarvest('1.524'), '1.52', 'string 1.524 should round to 1.52');
            assert.strictEqual(healthScript.fmtHarvest(12345.678), '12345.68', '12345.678 should round to 12345.68');

            // Test fallbacks
            assert.strictEqual(healthScript.fmtHarvest(null), '-', 'null should return -');
            assert.strictEqual(healthScript.fmtHarvest(undefined), '-', 'undefined should return -');
            assert.strictEqual(healthScript.fmtHarvest('NA'), '-', 'NA should return -');
            assert.strictEqual(healthScript.fmtHarvest(NaN), '-', 'NaN should return -');

            // Test fmtYield consistency
            assert.strictEqual(healthScript.fmtYield(1.524), '1.52', 'fmtYield 1.524 should round to 1.52');
            assert.strictEqual(healthScript.fmtYield(2.555), '2.56', 'fmtYield 2.555 should round to 2.56');
            assert.strictEqual(healthScript.fmtYield(null), '-', 'fmtYield null should return -');
        }
    },
    {
        name: 'extractGrowthStageData_dailyInterpretation_and_latest_stage_extraction',
        fn: () => {
            const mockGrowthApiResponse = {
                "totalItems": 32,
                "currentPageItems": 20,
                "currentPage": 0,
                "totalPages": 2,
                "units": {},
                "records": [
                    {
                        "id": "6ab09effd58eb647f9c18f3a",
                        "createdDateTime": "2026-09-21T03:05:18.851Z",
                        "modifiedDateTime": "2026-09-21T03:05:18.851Z",
                        "date": "2026-09-20T00:00:00Z",
                        "boundaryId": "605160125660",
                        "cropGrowthStage": {
                            "cropStageName": "Tuber Initiation",
                            "gdd": 544.35,
                            "dd": 18.25,
                            "dayProgression": 1.62,
                            "seasonProgression": 48.38666666666666,
                            "stageInterpretation": "Emergence stage was normal-growing compared to its historical condition.",
                            "overAllInterpretation": "Expected Crop maturity date range is 31-10-2026 to 04-11-2026",
                            "dailyInterpretation": "Normal Growth",
                            "harvestWindowStartDate": "2026-10-31T00:00:00Z",
                            "harvestWindowEndDate": "2026-11-04T00:00:00Z"
                        }
                    },
                    {
                        "id": "6aaf4d4bb6a7bbfb8340a406",
                        "date": "2026-09-19T00:00:00Z",
                        "cropGrowthStage": {
                            "cropStageName": "Emergence",
                            "dailyInterpretation": "Slow Growth"
                        }
                    }
                ]
            };

            const result = extractGrowthStageData(mockGrowthApiResponse, '605160125660');
            assert.strictEqual(result.caId, '605160125660', 'caId should match');
            assert.strictEqual(result.cropStageName, 'Tuber Initiation', 'cropStageName should match latest record');
            assert.strictEqual(result.dailyInterpretation, 'Normal Growth', 'dailyInterpretation should match latest record');
            assert.strictEqual(result.seasonProgression, 48.38666666666666, 'seasonProgression should match latest record');
            assert.strictEqual(result.harvestWindowStartDate, '2026-10-31T00:00:00Z', 'harvestWindowStartDate should match latest record');
            assert.strictEqual(result.harvestWindowEndDate, '2026-11-04T00:00:00Z', 'harvestWindowEndDate should match latest record');

            // Fallback when dailyInterpretation is missing
            const mockNoInterpretation = {
                records: [
                    {
                        cropGrowthStage: {
                            cropStageName: 'Flowering'
                        }
                    }
                ]
            };
            const resultNoInterp = extractGrowthStageData(mockNoInterpretation, '123');
            assert.strictEqual(resultNoInterp.dailyInterpretation, '-', 'Missing dailyInterpretation should fallback to "-"');

            // Fallback when records are empty
            const resultEmpty = extractGrowthStageData({ records: [] }, '123');
            assert.strictEqual(resultEmpty._rawEmpty, true, 'Empty records should return _rawEmpty flag');
        }
    },
    {
        name: 'computeProgressionMetrics_stacked_bins_and_insights_calculation',
        fn: () => {
            const fs = require('fs');
            const vm = require('vm');
            const path = require('path');

            const dummyEl = {
                addEventListener: () => {},
                appendChild: () => {},
                style: {},
                classList: { add: () => {}, remove: () => {}, contains: () => false },
                setAttribute: () => {},
                getAttribute: () => null,
                innerHTML: '',
                textContent: ''
            };

            const dom = {
                addEventListener: () => {},
                getElementById: () => dummyEl,
                querySelector: () => dummyEl,
                querySelectorAll: () => [],
                createElement: () => ({ ...dummyEl })
            };

            const contextObj = {
                console: { log: () => {}, warn: () => {}, error: () => {} },
                document: dom,
                location: { href: '', search: '', pathname: '' },
                sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
                localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
                setTimeout: () => {},
                clearTimeout: () => {},
                setInterval: () => {},
                clearInterval: () => {},
                navigator: { userAgent: 'node' },
                Chart: function() { this.destroy = () => {}; },
                XLSX: {},
                api: { getEnvironments: () => Promise.resolve([]), getDb: () => Promise.resolve({}) }
            };
            contextObj.window = contextObj;
            contextObj.global = contextObj;

            const context = vm.createContext(contextObj);
            const exportManagerPath = path.join(__dirname, '../components/export_manager.js');
            const exportManagerCode = fs.readFileSync(exportManagerPath, 'utf8');
            vm.runInContext(exportManagerCode, context, { filename: 'components/export_manager.js' });

            const aggScriptPath = path.join(__dirname, '../aggregate_script_backup.js');
            const aggScriptCode = fs.readFileSync(aggScriptPath, 'utf8');
            vm.runInContext(aggScriptCode, context, { filename: 'aggregate_script_backup.js' });

            const computeMetrics = context.computeProgressionMetrics;
            assert.strictEqual(typeof computeMetrics, 'function', 'computeProgressionMetrics must be defined');

            // Construct 100 mock plots matching the design screenshot
            const mockPlots = [];
            // 9 harvested plots
            for (let i = 0; i < 9; i++) {
                mockPlots.push({
                    plotName: `Harvested Plot ${i}`,
                    isHarvested: 'Yes',
                    progression: '100',
                    dailyInterpretation: 'Normal Growth'
                });
            }

            // 91 active plots:
            // Bin 0 (0-20%): 8 plots (4 slow, 4 normal)
            for (let i = 0; i < 4; i++) mockPlots.push({ plotName: `P_B0_S_${i}`, isHarvested: 'No', progression: '15', dailyInterpretation: 'Slow Growth' });
            for (let i = 0; i < 4; i++) mockPlots.push({ plotName: `P_B0_N_${i}`, isHarvested: 'No', progression: '18', dailyInterpretation: 'Normal Growth' });

            // Bin 1 (20-40%): 20 plots (10 slow, 8 normal, 2 fast)
            for (let i = 0; i < 10; i++) mockPlots.push({ plotName: `P_B1_S_${i}`, isHarvested: 'No', progression: '30', dailyInterpretation: 'Slow Growth' });
            for (let i = 0; i < 8; i++) mockPlots.push({ plotName: `P_B1_N_${i}`, isHarvested: 'No', progression: '35', dailyInterpretation: 'Normal Growth' });
            for (let i = 0; i < 2; i++) mockPlots.push({ plotName: `P_B1_F_${i}`, isHarvested: 'No', progression: '38', dailyInterpretation: 'Fast Growth' });

            // Bin 2 (40-60%): 25 plots (15 slow, 10 normal)
            for (let i = 0; i < 15; i++) mockPlots.push({ plotName: `P_B2_S_${i}`, isHarvested: 'No', progression: '50', dailyInterpretation: 'Slow Growth' });
            for (let i = 0; i < 10; i++) mockPlots.push({ plotName: `P_B2_N_${i}`, isHarvested: 'No', progression: '55', dailyInterpretation: 'Normal Growth' });

            // Bin 3 (60-80%): 15 plots (6 slow, 8 normal, 1 fast)
            for (let i = 0; i < 6; i++) mockPlots.push({ plotName: `P_B3_S_${i}`, isHarvested: 'No', progression: '70', dailyInterpretation: 'Slow Growth' });
            for (let i = 0; i < 8; i++) mockPlots.push({ plotName: `P_B3_N_${i}`, isHarvested: 'No', progression: '75', dailyInterpretation: 'Normal Growth' });
            for (let i = 0; i < 1; i++) mockPlots.push({ plotName: `P_B3_F_${i}`, isHarvested: 'No', progression: '78', dailyInterpretation: 'Fast Growth' });

            // Bin 4 (80-100%): 23 plots (10 slow, 10 normal, 3 fast - matching Callout 1 tooltip!)
            for (let i = 0; i < 10; i++) mockPlots.push({ plotName: `P_B4_S_${i}`, isHarvested: 'No', progression: '90', dailyInterpretation: 'Slow Growth' });
            for (let i = 0; i < 10; i++) mockPlots.push({ plotName: `P_B4_N_${i}`, isHarvested: 'No', progression: '95', dailyInterpretation: 'Normal Growth' });
            for (let i = 0; i < 3; i++) mockPlots.push({ plotName: `P_B4_F_${i}`, isHarvested: 'No', progression: '98', dailyInterpretation: 'Fast Growth' });

            // 1. Scenario: Hide Harvested Plots IS selected (hideHarvested = true)
            const metricsHidden = computeMetrics(mockPlots, 100, null, true);
            assert.strictEqual(metricsHidden.totalPlotsCount, 100, 'Total plots count should be 100');
            assert.strictEqual(metricsHidden.harvestedCount, 9, 'Harvested plots count should be 9');
            assert.strictEqual(metricsHidden.analysisCount, 91, 'Plots under analysis count should be 91 when hideHarvested is true');
            assert.strictEqual(metricsHidden.slowPlotsCount, 45, 'Slow growth plots count should be 45');
            assert.strictEqual(metricsHidden.normalPlotsCount, 40, 'Normal growth plots count should be 40');
            assert.strictEqual(metricsHidden.fastPlotsCount, 6, 'Fast growth plots count should be 6');
            assert.strictEqual(metricsHidden.onTrackCount, 46, 'On track count (normal + fast) should be 46');

            // Check bins for hideHarvested = true
            assert.strictEqual(metricsHidden.bins[0].allPlots.length, 8, 'Bin 0 - 20% should have 8 plots');
            assert.strictEqual(metricsHidden.bins[1].allPlots.length, 20, 'Bin 20 - 40% should have 20 plots');
            assert.strictEqual(metricsHidden.bins[2].allPlots.length, 25, 'Bin 40 - 60% should have 25 plots');
            assert.strictEqual(metricsHidden.bins[3].allPlots.length, 15, 'Bin 60 - 80% should have 15 plots');
            assert.strictEqual(metricsHidden.bins[4].allPlots.length, 23, 'Bin 80 - 100% should have 23 plots');

            // 2. Scenario: Hide Harvested Plots is NOT selected (default, hideHarvested = false)
            const metricsIncluded = computeMetrics(mockPlots, 100, null, false);
            assert.strictEqual(metricsIncluded.totalPlotsCount, 100, 'Total plots count should be 100');
            assert.strictEqual(metricsIncluded.harvestedCount, 9, 'Harvested plots count should be 9');
            assert.strictEqual(metricsIncluded.analysisCount, 100, 'Plots under analysis count should include harvested (100) when hideHarvested is false');
            assert.strictEqual(metricsIncluded.slowPlotsCount, 45, 'Slow growth plots count should be 45');
            assert.strictEqual(metricsIncluded.normalPlotsCount, 49, 'Normal growth plots count should include 9 harvested plots (40 + 9 = 49)');
            assert.strictEqual(metricsIncluded.fastPlotsCount, 6, 'Fast growth plots count should be 6');
            assert.strictEqual(metricsIncluded.onTrackCount, 55, 'On track count should be 55 (49 normal + 6 fast)');
            // Bin 4 should have 23 active + 9 harvested = 32 plots
            assert.strictEqual(metricsIncluded.bins[4].allPlots.length, 32, 'Bin 4 should include the 9 harvested plots in 80 - 100%');

            // 3. bins[i].totalArea: the Growth Progression chart's bubble overlay (added 2026-09-23,
            // matching the Stage window chart's "{count} Plots, {area} {unit}" bubble) reads this field
            // directly, so it must sum usableArea per bin and treat 'NA' as excluded (not 0).
            // Sourced from usableArea (the real Croppable Area API field), NOT auditedArea — switched
            // 2026-09-23 per explicit request; auditedArea is intentionally absent from this fixture to
            // prove the function no longer reads it (a stray auditedArea would be silently ignored).
            const areaPlots = [
                { plotName: 'A1', isHarvested: 'No', progression: '10', dailyInterpretation: 'Normal Growth', usableArea: 5 },
                { plotName: 'A2', isHarvested: 'No', progression: '15', dailyInterpretation: 'Slow Growth', usableArea: 3.5 },
                { plotName: 'A3', isHarvested: 'No', progression: '90', dailyInterpretation: 'Fast Growth', usableArea: 'NA' },
                { plotName: 'A4', isHarvested: 'No', progression: '95', dailyInterpretation: 'Normal Growth', usableArea: 7.25 }
            ];
            const areaMetrics = computeMetrics(areaPlots, 4, null, false);
            assert.strictEqual(areaMetrics.bins[0].totalArea, 8.5, 'Bin 0 - 20% totalArea should sum usableArea of A1 (5) + A2 (3.5)');
            assert.strictEqual(areaMetrics.bins[4].totalArea, 7.25, "Bin 80 - 100% totalArea should exclude A3's 'NA' usableArea and only sum A4 (7.25)");

            // 4. Per-category area totals (added 2026-09-23 for the "Number of Plots" / "Usable Area"
            // custom legend): slowArea/normalArea/fastArea must sum usableArea by dailyInterpretation
            // category across ALL bins, using the same NA-exclusion rule as bins[i].totalArea.
            assert.strictEqual(areaMetrics.slowArea, 3.5, 'slowArea should be A2 only (3.5)');
            assert.strictEqual(areaMetrics.normalArea, 12.25, 'normalArea should sum A1 (5) + A4 (7.25) = 12.25');
            assert.strictEqual(areaMetrics.fastArea, 0, "fastArea should be 0 since A3 (the only Fast plot) has 'NA' usableArea");
        }
    },
    {
        name: 'buildGrowthProgressionReportInsight_report_testing_message',
        fn: () => {
            const fs = require('fs');
            const vm = require('vm');
            const path = require('path');

            const dummyEl = {
                addEventListener: () => {},
                appendChild: () => {},
                style: {},
                classList: { add: () => {}, remove: () => {}, contains: () => false },
                setAttribute: () => {},
                getAttribute: () => null,
                innerHTML: '',
                textContent: ''
            };
            const dom = {
                addEventListener: () => {},
                getElementById: () => dummyEl,
                querySelector: () => dummyEl,
                querySelectorAll: () => [],
                createElement: () => ({ ...dummyEl })
            };
            const contextObj = {
                console: { log: () => {}, warn: () => {}, error: () => {} },
                document: dom,
                location: { href: '', search: '', pathname: '' },
                sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
                localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
                setTimeout: () => {},
                clearTimeout: () => {},
                setInterval: () => {},
                clearInterval: () => {},
                navigator: { userAgent: 'node' },
                Chart: function() { this.destroy = () => {}; },
                XLSX: {},
                api: { getEnvironments: () => Promise.resolve([]), getDb: () => Promise.resolve({}) }
            };
            contextObj.window = contextObj;
            contextObj.global = contextObj;
            const context = vm.createContext(contextObj);

            const exportManagerPath = path.join(__dirname, '../components/export_manager.js');
            vm.runInContext(fs.readFileSync(exportManagerPath, 'utf8'), context, { filename: 'components/export_manager.js' });
            const aggScriptPath = path.join(__dirname, '../aggregate_script_backup.js');
            vm.runInContext(fs.readFileSync(aggScriptPath, 'utf8'), context, { filename: 'aggregate_script_backup.js' });

            const buildInsight = context.buildGrowthProgressionReportInsight;
            assert.strictEqual(typeof buildInsight, 'function', 'buildGrowthProgressionReportInsight must be defined');

            const mkBin = (label, slow, normal, fast) => ({
                label,
                slowPlots: new Array(slow).fill({}),
                normalPlots: new Array(normal).fill({}),
                fastPlots: new Array(fast).fill({}),
                allPlots: new Array(slow + normal + fast).fill({})
            });

            // 1. Slow peaks alone in one bin; normal and fast peak TOGETHER in a different bin (matches
            // the reference report style: "...while normal and fast growth peak in the X range").
            // Totals decline from bin 0 (32) to bin 4 (10), with the true minimum at bin 4 (10).
            const decliningBins = [
                mkBin('0 - 20%', 10, 12, 10),   // total 32
                mkBin('20 - 40%', 12, 20, 16),  // total 48 (slow peak: 12)
                mkBin('40 - 60%', 8, 28, 20),   // total 56 (normal peak: 28, fast peak: 20 - same bin)
                mkBin('60 - 80%', 6, 14, 15),   // total 35
                mkBin('80 - 100%', 2, 4, 4)     // total 10 (true min)
            ];
            const declining = buildInsight(decliningBins);
            assert.ok(declining.includes('Slow growth is highest in the 20 - 40% range'), `Expected slow peak at 20-40%, got: ${declining}`);
            assert.ok(declining.includes('normal and fast growth peak in the 40 - 60% range'), `Expected normal+fast peak at 40-60%, got: ${declining}`);
            assert.ok(declining.includes('tend to decline as the percentage range increases'), `Expected declining trend, got: ${declining}`);
            assert.ok(declining.includes('lowest levels at 80 - 100%'), `Expected lowest levels at 80-100% (true min, not just last bin), got: ${declining}`);

            // 2. Normal and fast peak in DIFFERENT bins -> two separate clauses, not "normal and fast...".
            const splitPeakBins = [
                mkBin('0 - 20%', 5, 10, 2),    // total 17
                mkBin('20 - 40%', 9, 6, 3),    // total 18 (slow peak: 9)
                mkBin('40 - 60%', 4, 15, 4),   // total 23 (normal peak: 15)
                mkBin('60 - 80%', 3, 5, 12),   // total 20 (fast peak: 12)
                mkBin('80 - 100%', 8, 14, 11)  // total 33 (true max; none of its own category values peak)
            ];
            const splitPeak = buildInsight(splitPeakBins);
            assert.ok(splitPeak.includes('Slow growth is highest in the 20 - 40% range'), `Expected slow peak at 20-40%, got: ${splitPeak}`);
            assert.ok(splitPeak.includes('normal growth peaks in the 40 - 60% range'), `Expected normal peak clause, got: ${splitPeak}`);
            assert.ok(splitPeak.includes('fast growth peaks in the 60 - 80% range'), `Expected fast peak clause, got: ${splitPeak}`);
            assert.ok(!splitPeak.includes('normal and fast growth peak'), `Should not use the combined phrasing when peaks differ, got: ${splitPeak}`);
            assert.ok(splitPeak.includes('tend to increase as the percentage range increases'), `Expected increasing trend, got: ${splitPeak}`);
            assert.ok(splitPeak.includes('highest levels at 80 - 100%'), `Expected highest levels at 80-100% (true max), got: ${splitPeak}`);

            // 3. No slow growth at all -> dedicated branch, no "Slow growth is highest" clause.
            const noSlowBins = [
                mkBin('0 - 20%', 0, 5, 5),
                mkBin('20 - 40%', 0, 5, 5),
                mkBin('40 - 60%', 0, 5, 5),
                mkBin('60 - 80%', 0, 5, 5),
                mkBin('80 - 100%', 0, 5, 5)
            ];
            const noSlow = buildInsight(noSlowBins);
            assert.ok(noSlow.includes('No plots show slow growth'), `Expected no-slow-growth branch, got: ${noSlow}`);
            assert.ok(noSlow.includes('remain relatively consistent'), `Expected steady trend (equal first/last totals), got: ${noSlow}`);

            // 4. No data at all across every bin -> dedicated "no plots" message, not a crash or 'NaN'.
            const emptyBins = [
                mkBin('0 - 20%', 0, 0, 0),
                mkBin('20 - 40%', 0, 0, 0),
                mkBin('40 - 60%', 0, 0, 0),
                mkBin('60 - 80%', 0, 0, 0),
                mkBin('80 - 100%', 0, 0, 0)
            ];
            assert.strictEqual(buildInsight(emptyBins), 'No plots currently under active growth analysis.');

            // 5. Defensive: non-array / empty input must not throw.
            assert.strictEqual(buildInsight(null), '-');
            assert.strictEqual(buildInsight([]), '-');

            // 6. Fixed 2026-09-25 (real-data bug report): when slow, normal, AND fast all peak in the
            // SAME bin (e.g. a heavily skewed dataset where nearly every plot sits in one progression
            // range), the message must combine them into ONE clause, not repeat that same range twice
            // ("Slow growth is highest in the 80-100% range, while normal and fast growth peak in the
            // 80-100% range" was the exact reported bug — the range was correct but stated redundantly).
            const allSamePeakBins = [
                mkBin('0 - 20%', 0, 0, 0),
                mkBin('20 - 40%', 0, 1, 0),
                mkBin('40 - 60%', 1, 2, 0),
                mkBin('60 - 80%', 0, 0, 0),
                mkBin('80 - 100%', 37, 29, 7)   // slow, normal, and fast all peak here
            ];
            const allSamePeak = buildInsight(allSamePeakBins);
            const allSamePeakSentence1 = allSamePeak.split('Overall,')[0];
            assert.strictEqual(
                (allSamePeakSentence1.match(/80 - 100%/g) || []).length, 1,
                `The peak range should appear exactly once in the peak-range sentence (sentence 2's own, separate mention of it as the overall trend max is expected and unrelated), got: ${allSamePeak}`
            );
            assert.ok(allSamePeak.includes('Slow, normal, and fast growth peak in the 80 - 100% range'), `Expected a single combined clause naming all three categories, got: ${allSamePeak}`);

            // 7. Two categories share a peak bin, the third peaks elsewhere (slow+normal merged, fast
            // separate) -> combined clause for slow+normal, separate clause for fast.
            const slowNormalMergeBins = [
                mkBin('0 - 20%', 5, 8, 1),
                mkBin('20 - 40%', 2, 3, 1),
                mkBin('40 - 60%', 1, 2, 9),   // fast peak, separate bin
                mkBin('60 - 80%', 1, 1, 1),
                mkBin('80 - 100%', 1, 1, 1)
            ];
            const slowNormalMerge = buildInsight(slowNormalMergeBins);
            assert.ok(slowNormalMerge.includes('Slow and normal growth peak in the 0 - 20% range'), `Expected combined slow+normal clause, got: ${slowNormalMerge}`);
            assert.ok(slowNormalMerge.includes('fast growth peaks in the 40 - 60% range'), `Expected separate fast clause, got: ${slowNormalMerge}`);
        }
    },
    {
        name: 'browserScripts_syntax_and_global_scope_collision_check',
        fn: () => {
            const fs = require('fs');
            const vm = require('vm');
            const path = require('path');

            const dummyEl = {
                addEventListener: () => {},
                appendChild: () => {},
                style: {},
                classList: { add: () => {}, remove: () => {}, contains: () => false },
                setAttribute: () => {},
                getAttribute: () => null,
                innerHTML: '',
                textContent: ''
            };

            const dom = {
                addEventListener: () => {},
                getElementById: () => dummyEl,
                querySelector: () => dummyEl,
                querySelectorAll: () => [],
                createElement: () => ({ ...dummyEl })
            };

            const contextObj = {
                console: { log: () => {}, warn: () => {}, error: () => {} },
                document: dom,
                location: { href: '', search: '', pathname: '' },
                sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
                localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
                setTimeout: () => {},
                clearTimeout: () => {},
                setInterval: () => {},
                clearInterval: () => {},
                navigator: { userAgent: 'node' },
                Chart: function() { this.destroy = () => {}; },
                XLSX: {},
                api: { getEnvironments: () => Promise.resolve([]), getDb: () => Promise.resolve({}) }
            };
            contextObj.window = contextObj;
            contextObj.global = contextObj;

            const context = vm.createContext(contextObj);

            // 1. Verify components/export_manager.js loads without error
            const exportManagerPath = path.join(__dirname, '../components/export_manager.js');
            const exportManagerCode = fs.readFileSync(exportManagerPath, 'utf8');
            vm.runInContext(exportManagerCode, context, { filename: 'components/export_manager.js' });

            // 2. Verify aggregate_script_backup.js loads without syntax error
            const aggScriptPath = path.join(__dirname, '../aggregate_script_backup.js');
            const aggScriptCode = fs.readFileSync(aggScriptPath, 'utf8');
            vm.runInContext(aggScriptCode, context, { filename: 'aggregate_script_backup.js' });

            // 3. Verify Aggregate-Data-Testing/health_script.js loads into the same global context without identifier collision
            const healthScriptPath = path.join(__dirname, 'health_script.js');
            const healthScriptCode = fs.readFileSync(healthScriptPath, 'utf8');
            vm.runInContext(healthScriptCode, context, { filename: 'Aggregate-Data-Testing/health_script.js' });

            // 4. Assert core application functions exist on window/global
            assert.strictEqual(vm.runInContext('typeof initSearchableDropdown', context), 'function', 'initSearchableDropdown must be defined in global scope');
            assert.strictEqual(vm.runInContext('typeof fmtYield', context), 'function', 'fmtYield must be defined in global scope');
            assert.strictEqual(vm.runInContext('typeof fmtHarvest', context), 'function', 'fmtHarvest must be defined in global scope');
            assert.strictEqual(vm.runInContext('typeof fmtSmart', context), 'function', 'fmtSmart must be defined in global scope');
            assert.strictEqual(vm.runInContext('typeof renderEnvironments', context), 'function', 'renderEnvironments must be defined in global scope');
            assert.strictEqual(vm.runInContext('typeof computeProgressionMetrics', context), 'function', 'computeProgressionMetrics must be defined in global scope');
        }
    },
    {
        name: 'resolveAuditedArea_primary_audited_area_with_harvest_over_yield_fallback',
        fn: () => {
            const fs = require('fs');
            const vm = require('vm');
            const path = require('path');

            const dummyEl = {
                addEventListener: () => {},
                appendChild: () => {},
                style: {},
                classList: { add: () => {}, remove: () => {}, contains: () => false },
                setAttribute: () => {},
                getAttribute: () => null,
                innerHTML: '',
                textContent: ''
            };
            const dom = {
                addEventListener: () => {},
                getElementById: () => dummyEl,
                querySelector: () => dummyEl,
                querySelectorAll: () => [],
                createElement: () => ({ ...dummyEl })
            };
            const contextObj = {
                console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
                document: dom,
                location: { href: '', search: '', pathname: '' },
                sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
                localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
                setTimeout: () => {},
                clearTimeout: () => {},
                setInterval: () => {},
                clearInterval: () => {},
                navigator: { userAgent: 'node' },
                Chart: function() { this.destroy = () => {}; },
                XLSX: {},
                api: { getEnvironments: () => Promise.resolve([]), getDb: () => Promise.resolve({}) }
            };
            contextObj.window = contextObj;
            contextObj.global = contextObj;
            const context = vm.createContext(contextObj);

            const exportManagerPath = path.join(__dirname, '../components/export_manager.js');
            vm.runInContext(fs.readFileSync(exportManagerPath, 'utf8'), context, { filename: 'components/export_manager.js' });
            const aggScriptPath = path.join(__dirname, '../aggregate_script_backup.js');
            vm.runInContext(fs.readFileSync(aggScriptPath, 'utf8'), context, { filename: 'aggregate_script_backup.js' });

            const resolveAuditedArea = context.resolveAuditedArea;
            assert.strictEqual(typeof resolveAuditedArea, 'function', 'resolveAuditedArea must be defined');

            // 1. Primary: a recorded audited area is always used as-is, even if Harvest/Yield disagree.
            const primary = resolveAuditedArea(3.02, 3000, 1000, 1, 1);
            assert.strictEqual(primary.area, 3.02, 'Audited area > 0 must be used unchanged');
            assert.strictEqual(primary.derived, false, 'Audited area > 0 must not be flagged as derived');

            // 2. Fallback: PROD asp CA 3912202 (auditedArea 0, expectedHarvest 3000 KILOGRAM, expectedYield 1000 kg/Acre).
            const fallback = resolveAuditedArea(0, 3000, 1000, 1, 1);
            assert.strictEqual(fallback.area, 3, 'Area must be derived as 3000 / 1000 = 3');
            assert.strictEqual(fallback.derived, true, 'Derived area must be flagged');

            // 3. Missing / non-numeric audited area (e.g. an auditedArea object with no count) also falls back.
            assert.strictEqual(resolveAuditedArea(undefined, 3000, 1000, 1, 1).area, 3);
            assert.strictEqual(resolveAuditedArea({ count: null }, 3000, 1000, 1, 1).area, 3);

            // 4. Units: harvest 3 MT (MT->kg = 1000), yield 1000 kg/Acre, company unit Ha (Ha->Acre = 2.47105)
            //    => 3 Acre in the yield unit => 3 / 2.47105 Ha in the company unit.
            const converted = resolveAuditedArea(0, 3, 1000, 1000, 2.47105);
            assert.ok(Math.abs(converted.area - (3 / 2.47105)) < 1e-9, `Expected ${3 / 2.47105} Ha, got ${converted.area}`);

            // 5. No fallback possible without both Expected Harvest and Expected Yield > 0 -> stays 0, not derived.
            assert.deepStrictEqual({ ...resolveAuditedArea(0, 0, 1000, 1, 1) }, { area: 0, derived: false });
            assert.deepStrictEqual({ ...resolveAuditedArea(0, 3000, null, 1, 1) }, { area: 0, derived: false });
            assert.deepStrictEqual({ ...resolveAuditedArea(0, 3000, 0, 1, 1) }, { area: 0, derived: false });
        }
    },
    {
        name: 'extractGrowthStageHistory_full_season_paged_series',
        fn: () => {
            const { extractGrowthStageHistory } = require('../server.js');
            // Two upstream pages, newest-first (orderBy=DESC), as the growthstage API returns them.
            const page0 = {
                totalPages: 2,
                records: [
                    { id: 'c', date: '2026-03-03T00:00:00Z', cropGrowthStage: { cropStageName: 'Vegetative', seasonProgression: 12.5, dailyInterpretation: 'Fast Growth', stageInterpretation: 'Germination stage was normal.', harvestWindowStartDate: '2026-08-01T00:00:00Z', harvestWindowEndDate: '2026-08-05T00:00:00Z' } },
                    { id: 'c2', date: '2026-03-03T06:00:00Z', cropGrowthStage: { cropStageName: 'Vegetative', seasonProgression: 99 } }, // same day duplicate -> dropped
                    { id: 'b', date: '2026-03-02T00:00:00Z', cropGrowthStage: { cropStageName: 'Germination', seasonProgression: '5.25' } }
                ]
            };
            const page1 = {
                records: [
                    { id: 'a', date: '2026-03-01T00:00:00Z', cropGrowthStage: { cropStageName: 'Germination', seasonProgression: 0 } },
                    { id: 'x', date: 'not-a-date', cropGrowthStage: { cropStageName: 'Germination' } }, // bad date -> skipped
                    { id: 'y', date: '2026-02-28T00:00:00Z', cropGrowthStage: {} }                    // no stage -> skipped
                ]
            };
            const out = extractGrowthStageHistory([page0, page1], '123');
            assert.strictEqual(out.caId, '123');
            assert.strictEqual(out.totalRecords, 3, 'Expected 3 unique-day valid records');
            assert.deepStrictEqual(out.records.map(r => r.date.slice(0, 10)), ['2026-03-01', '2026-03-02', '2026-03-03'], 'Series must be date-ascending');
            assert.strictEqual(out.records[1].seasonProgression, 5.25, 'Numeric strings must be parsed');
            assert.strictEqual(out.records[2].seasonProgression, 12.5, 'Same-day duplicate: first (newest page order) record wins');
            assert.strictEqual(out.records[2].stageInterpretation, 'Germination stage was normal.');
            assert.strictEqual(out.records[0].dailyInterpretation, null, 'Missing interpretation -> null');

            assert.strictEqual(extractGrowthStageHistory([], '1').totalRecords, 0);
            assert.strictEqual(extractGrowthStageHistory({ records: null }, '1').totalRecords, 0, 'Malformed page must not throw');
        }
    },
    {
        name: 'buildCropStageProgressionModel_stage_segments_and_scaling',
        fn: () => {
            const { buildCropStageProgressionModel, classifyGrowthRate, STAGE_COLORS } = require('../components/growth_crop_stage_progression.js');
            const recs = [
                { date: '2026-03-03T00:00:00Z', cropStageName: 'Vegetative', seasonProgression: 10, dailyInterpretation: 'Fast Growth' },
                { date: '2026-03-01T00:00:00Z', cropStageName: 'Germination', seasonProgression: 0 },
                { date: '2026-03-02T00:00:00Z', cropStageName: 'germination', seasonProgression: 4 },
                { date: '2026-03-05T00:00:00Z', cropStageName: 'Flowering', seasonProgression: 130, dailyInterpretation: 'Slow Growth', harvestWindowStartDate: '2026-08-01T00:00:00Z' }
            ];
            const m = buildCropStageProgressionModel(recs);
            assert.strictEqual(m.points.length, 4);
            assert.deepStrictEqual(m.stages.map(s => s.name), ['Germination', 'Vegetative', 'Flowering'], 'Stages are contiguous, case-insensitive, chronological');
            assert.deepStrictEqual(m.stages.map(s => s.days), [2, 2, 1], 'Stage days run until the next stage starts; last stage inclusive');
            assert.deepStrictEqual(m.stages.map(s => s.color), STAGE_COLORS.slice(0, 3), 'Colors assigned in fixed order of first appearance');
            assert.strictEqual(m.points[3].progression, 100, 'Progression clamped to 100');
            assert.strictEqual(m.latest.cropStageName, 'Flowering');
            assert.strictEqual(m.latest.rate, 'slow');
            assert.strictEqual(m.latest.daysInStage, 1);
            assert.strictEqual(m.latest.harvestWindowStartDate, '2026-08-01T00:00:00Z');

            // Series-level fraction scaling: only when EVERY value is <= 1
            const frac = buildCropStageProgressionModel([
                { date: '2026-03-01T00:00:00Z', cropStageName: 'A', seasonProgression: 0.1 },
                { date: '2026-03-02T00:00:00Z', cropStageName: 'A', seasonProgression: 0.5 }
            ]);
            assert.deepStrictEqual(frac.points.map(p => p.progression), [10, 50]);
            const pct = buildCropStageProgressionModel([
                { date: '2026-03-01T00:00:00Z', cropStageName: 'A', seasonProgression: 0.5 },
                { date: '2026-03-02T00:00:00Z', cropStageName: 'A', seasonProgression: 20 }
            ]);
            assert.strictEqual(pct.points[0].progression, 0.5, 'A small early % must not be rescaled when the series is in %');

            // A stage that re-appears keeps its original color
            const back = buildCropStageProgressionModel([
                { date: '2026-03-01T00:00:00Z', cropStageName: 'A', seasonProgression: 1 },
                { date: '2026-03-02T00:00:00Z', cropStageName: 'B', seasonProgression: 2 },
                { date: '2026-03-03T00:00:00Z', cropStageName: 'A', seasonProgression: 3 }
            ]);
            assert.strictEqual(back.stages.length, 3);
            assert.strictEqual(back.stages[2].color, back.stages[0].color);

            assert.strictEqual(buildCropStageProgressionModel(null).points.length, 0);
            assert.strictEqual(buildCropStageProgressionModel([{ date: 'bad', cropStageName: 'A' }]).latest, null);

            assert.strictEqual(classifyGrowthRate('Slow Growth'), 'slow');
            assert.strictEqual(classifyGrowthRate('FAST growth'), 'fast');
            assert.strictEqual(classifyGrowthRate('Normal Growth'), 'normal');
            assert.strictEqual(classifyGrowthRate('-'), 'unknown', 'Missing interpretation is NOT counted as Normal on this card');
            assert.strictEqual(classifyGrowthRate(null), 'unknown');
        }
    },
    {
        name: 'aggregate_yield_all_plots_fallback_when_no_plot_has_prediction',
        fn: () => {
            const fs = require('fs');
            const vm = require('vm');
            const path = require('path');

            const makeEl = () => ({
                addEventListener: () => {}, appendChild: () => {}, style: {},
                classList: { add: () => {}, remove: () => {}, contains: () => false, toggle: () => false },
                setAttribute: () => {}, getAttribute: () => null, querySelector: () => null,
                innerHTML: '', textContent: '', value: undefined, checked: false
            });
            const els = {};
            const dom = {
                addEventListener: () => {},
                getElementById: (id) => (els[id] = els[id] || makeEl()),
                querySelector: () => makeEl(),
                querySelectorAll: () => [],
                createElement: () => makeEl()
            };
            const contextObj = {
                console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
                document: dom,
                location: { href: '', search: '', pathname: '' },
                sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
                localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
                setTimeout: () => {}, clearTimeout: () => {}, setInterval: () => {}, clearInterval: () => {},
                navigator: { userAgent: 'node' },
                Chart: function() { this.destroy = () => {}; },
                XLSX: {},
                api: { getEnvironments: () => Promise.resolve([]), getDb: () => Promise.resolve({}) }
            };
            contextObj.window = contextObj;
            contextObj.global = contextObj;
            const context = vm.createContext(contextObj);
            vm.runInContext(fs.readFileSync(path.join(__dirname, '../components/export_manager.js'), 'utf8'), context);
            vm.runInContext(fs.readFileSync(path.join(__dirname, '../aggregate_script_backup.js'), 'utf8'), context);

            // Pure scope helper
            const scope = context.resolveAggregatePlotScope;
            assert.deepStrictEqual({ ...scope(0, false) }, { useAllPlots: true, isFallback: true });
            assert.deepStrictEqual({ ...scope(2, false) }, { useAllPlots: false, isFallback: false });
            assert.deepStrictEqual({ ...scope(2, true) }, { useAllPlots: true, isFallback: false });

            const plot = (name, area, exp, re, records) => ({
                'Plot Name': name, caId: name, 'Audited Area': area,
                'Expected Harvest': exp, 'Re-estimated Harvest': re,
                'Expected YIELD': exp / area, 'Re-estimated Yield': re / area,
                plotHarvestUnit: 'MT', plotAreaUnit: 'ha', yieldRawRecords: records
            });
            const tasumi = [{ modelType: 'TASUMI', predictionDate: '2026-08-14',
                parameters: { yieldMin: 4, yieldMax: 6, productionMin: 8, productionMax: 12 } }];
            const text = (id) => els[id] && els[id].textContent;

            // 1. No plot has a prediction -> Expected / Re-estimated aggregate over ALL plots
            context.processData([plot('P1', 2, 10, 12, []), plot('P2', 3, 20, 18, [])]);
            assert.strictEqual(text('agg-total-area'), '5.00 Ha');
            assert.strictEqual(text('agg-exp-harvest'), '30');
            assert.strictEqual(text('agg-re-harvest'), '30');
            assert.strictEqual(text('agg-exp-yield'), '6');
            assert.strictEqual(text('agg-re-yield'), '6');
            assert.ok(String(text('agg-plots-count')).startsWith('2'), 'All 2 plots must be counted in the fallback');
            assert.strictEqual(text('agg-ai-harvest-min'), '-', 'No predicted values in the fallback');
            assert.strictEqual(text('agg-ai-yield-min'), '-');
            assert.strictEqual(context.aggUsingAllPlotsFallback, true);

            // 2. Any plot has a prediction -> only predicted plots (unchanged behavior)
            context.processData([plot('P1', 2, 10, 12, tasumi), plot('P2', 3, 20, 18, [])]);
            assert.strictEqual(text('agg-total-area'), '2.00 Ha');
            assert.strictEqual(text('agg-exp-harvest'), '10');
            assert.strictEqual(text('agg-exp-yield'), '5');
            assert.strictEqual(text('agg-plots-count'), '1');
            assert.strictEqual(text('agg-ai-harvest-min'), '8');
            assert.strictEqual(context.aggUsingAllPlotsFallback, false);
        }
    },
    {
        name: 'formatCropMetricStatus (V2 verdict mapping)',
        fn: () => {
            const f = healthScript.formatCropMetricStatus;
            assert.strictEqual(f('optimal'), 'Optimal');
            assert.strictEqual(f('subOptimal'), 'Sub-Optimal', 'camelCase subOptimal maps to Sub-Optimal');
            assert.strictEqual(f('SUB_OPTIMAL'), 'Sub-Optimal', 'separator/case insensitive');
            assert.strictEqual(f('critical'), 'Critical');
            assert.strictEqual(f('Optimal'), 'Optimal');
            assert.strictEqual(f('-'), '-');
            assert.strictEqual(f(null), '-');
            assert.strictEqual(f(undefined), '-');
            assert.strictEqual(f('somethingElse'), '-', 'Unknown verdicts are not silently bucketed');
        }
    },
    {
        name: 'getOverallHealthStatus (roll-up precedence)',
        fn: () => {
            const g = healthScript.getOverallHealthStatus;
            assert.strictEqual(g(['optimal', 'optimal', 'optimal']), 'Normal');
            assert.strictEqual(g(['optimal', 'subOptimal', 'optimal']), 'Moderate Stress');
            assert.strictEqual(g(['subOptimal', 'critical', 'optimal']), 'High Stress', 'Any critical wins over sub-optimal');
            assert.strictEqual(g(['critical']), 'High Stress');
            assert.strictEqual(g(['-', '-', '-']), '-', 'No usable contributor -> No Data');
            assert.strictEqual(g([]), '-');
            assert.strictEqual(g(null), '-');
            assert.strictEqual(g(['optimal', '-']), 'Normal', 'Missing contributors are ignored, not treated as stress');
        }
    },
    {
        name: 'germinationToMetricStatus (germination mapped onto the V2 scale)',
        fn: () => {
            const m = healthScript.germinationToMetricStatus;
            assert.strictEqual(m('good'), 'Optimal');
            assert.strictEqual(m('moderate'), 'Sub-Optimal');
            assert.strictEqual(m('needsAttention'), 'Critical');
            assert.strictEqual(m('-'), '-');
            assert.strictEqual(healthScript.getOverallHealthStatus([m('needsAttention')]), 'High Stress');
            assert.strictEqual(healthScript.getOverallHealthStatus([m('moderate')]), 'Moderate Stress');
            assert.strictEqual(healthScript.getOverallHealthStatus([m('good')]), 'Normal');
        }
    },
    {
        name: 'resolveGerminationWindow (latest Planet record only)',
        fn: () => {
            const records = [
                { provider: 'sentinel2', date: '2026-11-28T00:00:00Z', analysisWindow: { window_start: '2026-11-28T00:00:00Z', window_end: '2026-12-08T00:00:00Z' } },
                { provider: 'planet', date: '2026-12-08T00:00:00Z', analysisWindow: { window_start: '2026-11-28T00:00:00Z', window_end: '2026-12-11T00:00:00Z' } },
                { provider: 'planet', date: '2026-12-01T00:00:00Z', analysisWindow: { window_start: '2026-11-20T00:00:00Z', window_end: '2026-12-02T00:00:00Z' } }
            ];
            const w = healthScript.resolveGerminationWindow(records);
            assert.strictEqual(w.end, '2026-12-11T00:00:00Z', 'Latest Planet record wins, Sentinel is ignored');
            assert.strictEqual(w.start, '2026-11-28T00:00:00Z');

            assert.strictEqual(healthScript.resolveGerminationWindow([]), null, 'No records -> no window');
            assert.strictEqual(healthScript.resolveGerminationWindow(null), null);
            assert.strictEqual(
                healthScript.resolveGerminationWindow([{ provider: 'sentinel2', date: '2026-12-08T00:00:00Z', analysisWindow: { window_end: '2026-12-11T00:00:00Z' } }]),
                null,
                'Sentinel-only germination data yields no window (Planet-only rule)'
            );
            assert.strictEqual(
                healthScript.resolveGerminationWindow([{ provider: 'planet', date: '2026-12-08T00:00:00Z' }]),
                null,
                'Planet record without analysisWindow yields no window'
            );
        }
    },
    {
        name: 'isGerminationWindowOpen (window_end is inclusive)',
        fn: () => {
            const w = { start: '2026-11-28T00:00:00Z', end: '2026-12-11T00:00:00Z' };
            // Reference days are built in LOCAL time so the assertions hold in any timezone.
            const localDay = (y, m, d, h) => new Date(y, m, d, h || 0, 0, 0);
            assert.strictEqual(healthScript.isGerminationWindowOpen(w, localDay(2026, 11, 1)), true, 'Before end -> open');
            assert.strictEqual(healthScript.isGerminationWindowOpen(w, localDay(2026, 11, 11)), true, 'On end day -> still open');
            assert.strictEqual(healthScript.isGerminationWindowOpen(w, localDay(2026, 11, 11, 23)), true, 'End day stays open all day');
            assert.strictEqual(healthScript.isGerminationWindowOpen(w, localDay(2026, 11, 12)), false, 'Day after end -> closed');
            assert.strictEqual(healthScript.isGerminationWindowOpen(null, localDay(2026, 11, 1)), false, 'No window -> treated as closed');
            assert.strictEqual(healthScript.isGerminationWindowOpen({ end: 'not-a-date' }, localDay(2026, 11, 1)), false);
            assert.strictEqual(healthScript.formatUtcDateToDMY('2026-12-11T00:00:00Z'), '11-12-2026', 'Window dates render as sent, not shifted by timezone');
        }
    },
    {
        name: 'resolveHealthDisplayMode / applyHealthDisplayMode (mode + legacy alias)',
        fn: () => {
            const r = healthScript.resolveHealthDisplayMode;
            assert.strictEqual(r(null, false), 'legacy', 'No V2 config, indicators enabled -> legacy');
            assert.strictEqual(r(null, true), 'rawIndex', 'No V2 config, indicators disabled -> rawIndex');
            assert.strictEqual(r({ enabled: true }, false), 'cropMetricsV2', 'V2 config wins');
            assert.strictEqual(r({ enabled: 'true' }, true), 'cropMetricsV2', 'String "true" counts');
            assert.strictEqual(r({ enabled: false }, true), 'rawIndex', 'V2 disabled falls back to the legacy flag');

            healthScript.applyHealthDisplayMode('cropMetricsV2');
            assert.strictEqual(global.window.healthDisplayMode, 'cropMetricsV2');
            assert.strictEqual(global.window.healthIndicatorsDisabled, false, 'V2 must not set the rawIndex alias');
            healthScript.applyHealthDisplayMode('rawIndex');
            assert.strictEqual(global.window.healthIndicatorsDisabled, true, 'rawIndex keeps the legacy alias true');
            healthScript.applyHealthDisplayMode('bogus');
            assert.strictEqual(global.window.healthDisplayMode, 'legacy', 'Unknown modes fall back to legacy');
            assert.strictEqual(global.window.healthIndicatorsDisabled, false);
        }
    },
    {
        name: 'getHealthCategories / getHealthCategoryLabel (per type and mode)',
        fn: () => {
            const c = healthScript.getHealthCategories;
            assert.deepStrictEqual(c('greenness', 'legacy'), ['Normal', 'Early Symptoms Noted', 'Plots Need Attention']);
            assert.deepStrictEqual(c('greenness', 'rawIndex'), ['Normal', 'Early Symptoms Noted', 'Plots Need Attention']);
            assert.deepStrictEqual(c('greenness', 'cropMetricsV2'), ['Optimal', 'Sub-Optimal', 'Critical']);
            assert.deepStrictEqual(c('water', 'cropMetricsV2'), ['Optimal', 'Sub-Optimal', 'Critical']);
            assert.deepStrictEqual(c('germination', 'cropMetricsV2'), ['Good', 'Moderate', 'Need Attention'], 'Germination keeps its own scale in every mode');
            assert.deepStrictEqual(c('overall', 'cropMetricsV2'), ['Normal', 'Moderate Stress', 'High Stress']);
            assert.strictEqual(healthScript.getHealthCategoryLabel('greenness', 'cropMetricsV2', 'Critical'), 'Critical');
            assert.strictEqual(healthScript.getHealthCategoryLabel('overall', 'cropMetricsV2', 'High Stress'), 'High Stress');
        }
    },
    {
        name: 'getHealthValueField (mode-specific field routing, water is Sentinel-only)',
        fn: () => {
            const f = healthScript.getHealthValueField;
            assert.strictEqual(f('greenness', 'legacy').p, 'planetGreenness');
            assert.strictEqual(f('greenness', 'rawIndex').p, 'planetNdvi');
            assert.strictEqual(f('greenness', 'cropMetricsV2').p, 'planetVigor');
            assert.strictEqual(f('nitrogen', 'cropMetricsV2').s, 'sentinelNutrition');
            assert.strictEqual(f('nitrogen', 'rawIndex').pl, 'plNdre');

            ['legacy', 'rawIndex', 'cropMetricsV2'].forEach(m => {
                assert.strictEqual(f('water', m).p, null, `Water has no Planet source in ${m} mode`);
            });
            assert.strictEqual(f('water', 'legacy').s, 'sentinelWaterStress');
            assert.strictEqual(f('water', 'rawIndex').s, 'sentinelLswi');
            assert.strictEqual(f('water', 'cropMetricsV2').s, 'sentinelWaterStatus');
            assert.strictEqual(f('germination', 'cropMetricsV2').pDate, 'planetGermDate', 'Germination keeps its own dates');
        }
    },
    {
        name: 'classifyHealthValue (per mode)',
        fn: () => {
            const c = healthScript.classifyHealthValue;
            healthScript.applyHealthDisplayMode('cropMetricsV2');
            assert.strictEqual(c('greenness', 'subOptimal', 'cropMetricsV2'), 'Sub-Optimal');
            assert.strictEqual(c('water', 'critical', 'cropMetricsV2'), 'Critical');
            assert.strictEqual(c('greenness', 0.8, 'cropMetricsV2'), '-', 'A raw number is not a V2 verdict');
            assert.strictEqual(c('overall', 'High Stress', 'cropMetricsV2'), 'High Stress');
            assert.strictEqual(c('overall', 'Critical', 'cropMetricsV2'), '-', 'Overall only accepts its own scale');
            assert.strictEqual(c('germination', 'needsAttention', 'cropMetricsV2'), 'Need Attention');

            healthScript.applyHealthDisplayMode('rawIndex');
            assert.strictEqual(c('greenness', 0.8, 'rawIndex'), 'Normal');
            assert.strictEqual(c('greenness', 0.5, 'rawIndex'), 'Early Symptoms Noted');
            assert.strictEqual(c('greenness', 0.1, 'rawIndex'), 'Plots Need Attention');
            assert.strictEqual(c('greenness', '-', 'rawIndex'), '-');

            healthScript.applyHealthDisplayMode('legacy');
            assert.strictEqual(c('greenness', 'normal', 'legacy'), 'Normal');
            assert.strictEqual(c('greenness', 'plots_need_attention', 'legacy'), 'Plots Need Attention');
            assert.strictEqual(c('greenness', '-', 'legacy'), '-');
        }
    },
    {
        name: 'resolveOverallHealthForPlot (germination window gating)',
        fn: () => {
            healthScript.applyHealthDisplayMode('cropMetricsV2');
            const V2 = 'cropMetricsV2';

            const basePlot = {
                plotName: 'P1',
                planetDate: '2026-12-17T00:00:00Z',
                sentinelDate: '2026-12-16T00:00:00Z',
                planetVigor: 'optimal',
                planetNutrition: 'optimal',
                sentinelVigor: 'optimal',
                sentinelNutrition: 'optimal',
                sentinelWaterStatus: 'optimal',
                planetGermDate: '2026-12-08T00:00:00Z',
                planetGermination: 'needsAttention',
                sentinelGermDate: '2026-12-08T00:00:00Z',
                sentinelGermination: 'needsAttention'
            };

            // Window closed -> judged on the 3 indicators, germination ignored
            const closed = Object.assign({}, basePlot, { inGerminationWindow: 'No' });
            let o = healthScript.resolveOverallHealthForPlot(closed, V2, true);
            assert.strictEqual(o.status, 'Normal', 'Closed window: a bad germination value must not drag Overall down');
            assert.strictEqual(o.source, 'Indicators');

            // Window open -> judged on germination alone
            const open = Object.assign({}, basePlot, { inGerminationWindow: 'Yes' });
            o = healthScript.resolveOverallHealthForPlot(open, V2, true);
            assert.strictEqual(o.status, 'High Stress', 'Open window: germination alone drives Overall');
            assert.strictEqual(o.source, 'Germination');

            // Window open but germination was not loaded -> fall back to the 3 indicators
            o = healthScript.resolveOverallHealthForPlot(open, V2, false);
            assert.strictEqual(o.status, 'Normal', 'Germination not loaded -> computed from 3 indicators');
            assert.strictEqual(o.source, 'Indicators');

            // A critical indicator outranks a sub-optimal one
            const stressed = Object.assign({}, basePlot, {
                inGerminationWindow: 'No',
                planetVigor: 'subOptimal',
                sentinelVigor: 'subOptimal',
                sentinelWaterStatus: 'critical'
            });
            assert.strictEqual(healthScript.resolveOverallHealthForPlot(stressed, V2, true).status, 'High Stress');

            // Not V2 -> no Overall at all
            assert.strictEqual(healthScript.resolveOverallHealthForPlot(closed, 'legacy', true).status, '-');
            assert.strictEqual(healthScript.resolveOverallHealthForPlot(closed, 'rawIndex', true).status, '-');

            // decorateOverallHealth stamps the results in place
            const rows = [Object.assign({}, open)];
            healthScript.decorateOverallHealth(rows, V2, true);
            assert.strictEqual(rows[0].overallHealth, 'High Stress');
            assert.strictEqual(rows[0].overallSource, 'Germination');

            healthScript.applyHealthDisplayMode('legacy');
        }
    },
    {
        name: 'V2 reads its own record selection (falls back past captures with no cropMetrics)',
        fn: () => {
            // The newest capture (16-12) carries statistics but no cropMetrics, so V2 must
            // report the newest capture that DOES have them (11-12), while legacy/rawIndex
            // keep using the overall latest capture.
            const res = {
                plotName: 'P1',
                planetDate: '-', sentinelDate: '2026-12-16T00:00:00Z',
                sentinelNdvi: 0.72, sentinelGreenness: 'normal', sentinelWaterStress: 'normal',
                planetV2Date: '-', sentinelV2Date: '2026-12-11T00:00:00Z',
                sentinelVigor: 'subOptimal', sentinelNutrition: 'optimal', sentinelWaterStatus: 'critical',
                plDate: '2026-12-01T00:00:00Z', plProvider: 'Sentinel',
                plV2Date: '2026-12-04T00:00:00Z', plV2Provider: 'Sentinel',
                plWaterStatusDate: '2026-12-04T00:00:00Z', plWaterStatus: 'optimal'
            };

            const v2 = healthScript.getHealthMetricForPlot(res, 'greenness', 'cropMetricsV2');
            assert.strictEqual(v2.status, 'Sub-Optimal', 'V2 must read the record that carries cropMetrics');
            assert.strictEqual(v2.date, '2026-12-11T00:00:00Z', 'V2 reports that record\'s own date, not the latest capture');

            const water = healthScript.getHealthMetricForPlot(res, 'water', 'cropMetricsV2');
            assert.strictEqual(water.status, 'Critical');
            assert.strictEqual(water.date, '2026-12-11T00:00:00Z');

            healthScript.applyHealthDisplayMode('rawIndex');
            const raw = healthScript.getHealthMetricForPlot(res, 'greenness', 'rawIndex');
            assert.strictEqual(raw.status, 'Normal', 'rawIndex is unaffected by the V2 selection');
            assert.strictEqual(raw.date, '2026-12-16T00:00:00Z', 'rawIndex still uses the overall latest capture');
            healthScript.applyHealthDisplayMode('legacy');

            // Field routing keeps the two selections separate
            assert.strictEqual(healthScript.getHealthValueField('greenness', 'cropMetricsV2').sDate, 'sentinelV2Date');
            assert.strictEqual(healthScript.getHealthValueField('greenness', 'legacy').sDate, 'sentinelDate');
            assert.strictEqual(healthScript.getHealthValueField('water', 'cropMetricsV2').plDate, 'plWaterStatusDate');
            assert.strictEqual(healthScript.getHealthValueField('water', 'legacy').plDate, 'plWaterDate');
        }
    },
    {
        name: 'extractSatelliteResult against the REAL QA2 payload (caId 6008401)',
        fn: () => {
            const r = healthScript.extractSatelliteResult(satelliteFixture.records, null, '6008401');

            assert.strictEqual(r.metricsShape, 'v2', 'This plot returns the new cropMetrics shape');

            // Latest Planet capture carrying cropMetrics is 17-Dec
            assert.strictEqual(r.planetV2.date, '2026-12-17T00:00:00Z');
            assert.strictEqual(r.planetV2.vigor, 'optimal');
            assert.strictEqual(r.planetV2.nutrition, 'optimal');
            assert.strictEqual(r.planetV2.waterStatus, '-', 'Planet carries no cropWaterStatus');
            assert.deepStrictEqual(r.planetV2.vigorPct, { lowVigor: 0.0, moderateVigor: 11.43, normalVigor: 88.57 });

            // Latest Sentinel capture carrying cropMetrics is 16-Dec (11-Dec is CMK and filtered out)
            assert.strictEqual(r.sentinelV2.date, '2026-12-16T00:00:00Z');
            assert.strictEqual(r.sentinelV2.waterStatus, 'optimal');
            assert.strictEqual(r.preGermination, 'No', 'Latest record is not pre-germination');

            // Rendered end-to-end, as the base table does
            const res = {
                planetV2Date: r.planetV2.date, planetVigor: r.planetV2.vigor, planetNutrition: r.planetV2.nutrition,
                sentinelV2Date: r.sentinelV2.date, sentinelVigor: r.sentinelV2.vigor,
                sentinelNutrition: r.sentinelV2.nutrition, sentinelWaterStatus: r.sentinelV2.waterStatus,
                inGerminationWindow: '-'
            };
            assert.strictEqual(healthScript.getHealthMetricForPlot(res, 'greenness', 'cropMetricsV2').status, 'Optimal');
            assert.strictEqual(healthScript.getHealthMetricForPlot(res, 'nitrogen', 'cropMetricsV2').status, 'Optimal');
            assert.strictEqual(healthScript.getHealthMetricForPlot(res, 'water', 'cropMetricsV2').status, 'Optimal');
            assert.strictEqual(healthScript.resolveOverallHealthForPlot(res, 'cropMetricsV2', false).status, 'Normal',
                'Matches the app plot-summary for this plot: stressStatus NORMAL');
        }
    },
    {
        name: 'extractSatelliteResult flags OLD-shape cropMetrics instead of silently showing "-"',
        fn: () => {
            const oldShape = [
                { capturedDateTime: '2026-12-17T00:00:00Z', provider: 'planet', isPreGermination: false,
                  metrics: { statistics: { ndvi: { mean: 0.59 }, ndre: { mean: 0.41 } },
                             cropMetrics: [{ plotDeviationNDVI: 'normal', plotDeviationNDRE: 'normal' }], errorCodes: {} } }
            ];
            const r = healthScript.extractSatelliteResult(oldShape, null, 'OLD');
            assert.strictEqual(r.metricsShape, 'legacy', 'Old-shape cropMetrics must be reported, not treated as V2');
            assert.strictEqual(r.planetV2, null, 'A legacy-shape record carries no V2 verdict, so it is not a V2 observation');
            assert.strictEqual(r.scoredObservations, 0, 'and it must not be counted as a scored observation');
            assert.strictEqual(r.planetData.greenness, 'normal', 'Legacy mode still reads this plot fine');

            const none = healthScript.extractSatelliteResult(
                [{ capturedDateTime: '2026-12-17T00:00:00Z', provider: 'planet',
                   metrics: { statistics: { ndvi: { mean: 0.59 } }, cropMetrics: [], errorCodes: {} } }], null, 'NONE');
            assert.strictEqual(none.metricsShape, 'none');

            // CMK records are filtered before any of this
            const cmk = healthScript.extractSatelliteResult(
                [{ capturedDateTime: '2026-12-17T00:00:00Z', provider: 'planet',
                   metrics: { statistics: {}, cropMetrics: [], errorCodes: { boundaryMetrics: 'cmk' } } }], null, 'CMK');
            assert.strictEqual(cmk.planetData, null, 'CMK records are discarded');
            assert.strictEqual(cmk.preGermination, '-');
        }
    },
    {
        name: 'extractSatelliteResult reads V2 verdicts from the separate v2 record set',
        fn: () => {
            // v1 feed: old cropMetrics shape only (what /plot-risk/satellite returns)
            const v1 = [{
                capturedDateTime: '2026-12-17T00:00:00Z', provider: 'planet', isPreGermination: false,
                metrics: { statistics: { ndvi: { mean: 0.59 }, ndre: { mean: 0.41 } },
                           cropMetrics: [{ plotDeviationNDVI: 'normal', plotDeviationNDRE: 'normal' }], errorCodes: {} }
            }];
            // v2 feed: the real payload from /plot-risk/v2/satellite
            const v2 = satelliteFixture.records;

            const r = healthScript.extractSatelliteResult(v1, null, 'MIX', v2);

            assert.strictEqual(r.metricsShape, 'v2', 'Shape is judged on the v2 feed, not v1');
            assert.strictEqual(r.planetV2.vigor, 'optimal', 'V2 verdicts come from the v2 feed');
            assert.strictEqual(r.sentinelV2.waterStatus, 'optimal');
            assert.strictEqual(r.planetData.greenness, 'normal', 'Legacy values still come from the v1 feed');
            assert.strictEqual(r.planetData.ndvi, 0.59, 'Raw index values still come from the v1 feed');

            // Without a v2 feed the same v1 records fall back to themselves and report 'legacy'
            const noV2 = healthScript.extractSatelliteResult(v1, null, 'MIX');
            assert.strictEqual(noV2.metricsShape, 'legacy');
            assert.strictEqual(noV2.planetV2, null, 'No v2 feed means no V2 observation to show');
        }
    },
    {
        name: 'getPreGerminationForMode (follows the feed the active mode reads)',
        fn: () => {
            const f = healthScript.getPreGerminationForMode;
            assert.strictEqual(f({ isPreGermination: 'No', isPreGerminationV2: 'Yes' }, 'cropMetricsV2'), 'Yes',
                'V2 mode uses the v2 feed flag');
            assert.strictEqual(f({ isPreGermination: 'No', isPreGerminationV2: 'Yes' }, 'legacy'), 'No',
                'Legacy mode keeps the v1 feed flag');
            assert.strictEqual(f({ isPreGermination: 'Yes', isPreGerminationV2: '-' }, 'cropMetricsV2'), 'Yes',
                'Falls back to v1 when v2 data was not loaded');
            assert.strictEqual(f(null, 'cropMetricsV2'), '-');

            // KPI filtering honours the mode-specific flag
            const rows = [
                { plotName: 'A', isHarvested: 'No', isPreGermination: 'No', isPreGerminationV2: 'Yes' },
                { plotName: 'B', isHarvested: 'No', isPreGermination: 'No', isPreGerminationV2: 'No' }
            ];
            assert.deepStrictEqual(
                healthScript.getHealthKpiResults(rows, false, 'cropMetricsV2').map(r => r.plotName), ['B'],
                'V2 mode drops the plot flagged pre-germination on the v2 feed');
            assert.deepStrictEqual(
                healthScript.getHealthKpiResults(rows, false, 'legacy').map(r => r.plotName), ['A', 'B'],
                'Legacy mode is unaffected');
        }
    },
    {
        name: 'mapAppStressStatus + compareHealthToApp (comparison layer)',
        fn: () => {
            const m = healthScript.mapAppStressStatus;
            assert.strictEqual(m('NORMAL'), 'Normal');
            assert.strictEqual(m('MODERATE'), 'Moderate Stress');
            assert.strictEqual(m('HIGH'), 'High Stress');
            assert.strictEqual(m('HIGH_STRESS'), 'High Stress', 'Separator-insensitive');
            assert.strictEqual(m(null), '-');
            assert.strictEqual(m('SOMETHING'), '-', 'Unknown values are not bucketed');

            const c = healthScript.compareHealthToApp;
            assert.strictEqual(c('Normal', 'Normal'), 'Match');
            assert.strictEqual(c('Normal', 'High Stress'), 'Mismatch');
            assert.strictEqual(c('-', 'Normal'), '-', 'Missing on our side is not a mismatch');
            assert.strictEqual(c('Normal', '-'), '-', 'Missing on the app side is not a mismatch');

            assert.strictEqual(healthScript.appMetricTypeFor('greenness'), 'VIGOR');
            assert.strictEqual(healthScript.appMetricTypeFor('water'), 'WATER_STATUS');

            const ci = healthScript.compareIndicatorToApp;
            assert.strictEqual(ci('Optimal', { status: 'optimal' }), 'Match');
            assert.strictEqual(ci('Optimal', { status: 'critical' }), 'Mismatch');
            assert.strictEqual(ci('Optimal', null), '-');
        }
    },
    {
        name: 'extractAppPlotSummary against the REAL plot-summary payload',
        fn: () => {
            const payload = {
                card: {
                    croppableAreaId: 6008401, captureDateTime: '2026-12-17T00:00:00Z',
                    cropHealthTierName: 'Normal', stressStatus: 'NORMAL',
                    areaSeverity: 2.75, trend: 'IMPROVING', criticalScore: 0,
                    metrics: [
                        { metricType: 'VIGOR', captureDateTime: '2026-12-17T00:00:00Z', provider: 'planet',
                          cloudPercentage: 0.0, metricStatus: 'optimal',
                          cropMetricsData: { moderateVigor: 11.43, lowVigor: 0.0, normalVigor: 88.57 },
                          normalizedSeverity: 5.72, fallback: null },
                        { metricType: 'NUTRITION', captureDateTime: '2026-12-17T00:00:00Z', provider: 'planet',
                          metricStatus: 'optimal', normalizedSeverity: 0.0, fallback: null },
                        { metricType: 'WATER_STATUS', captureDateTime: '2026-12-16T00:00:00Z', provider: 'sentinel2',
                          metricStatus: 'optimal', normalizedSeverity: 2.54, fallback: null },
                        { metricType: 'GERMINATION', captureDateTime: '2026-12-16T00:00:00Z', provider: 'sentinel2',
                          metricStatus: 'subOptimal', normalizedSeverity: null, fallback: true }
                    ]
                },
                previousStressStatus: 'MODERATE', previousCaptureDateTime: '2026-12-16T00:00:00Z',
                cropStageName: 'Tuber Initiation',
                harvestWindowStartDate: '2027-01-17', harvestWindowEndDate: '2027-01-21'
            };
            const a = healthScript.extractAppPlotSummary(payload);
            assert.strictEqual(a.overall, 'Normal');
            assert.strictEqual(a.trend, 'IMPROVING');
            assert.strictEqual(a.criticalScore, 0);
            assert.strictEqual(a.previousStatus, 'Moderate Stress');
            assert.strictEqual(a.cropStageName, 'Tuber Initiation');
            assert.strictEqual(a.metrics.VIGOR.provider, 'planet');
            assert.strictEqual(a.metrics.WATER_STATUS.provider, 'sentinel2', 'Water comes from Sentinel');
            assert.strictEqual(a.metrics.GERMINATION.fallback, true, 'Carried-over metric is flagged');
            assert.strictEqual(a.metrics.VIGOR.fallback, false, 'null fallback is not true');

            // Our computed Overall for the same plot agrees with the app
            assert.strictEqual(healthScript.compareHealthToApp('Normal', a.overall), 'Match');

            assert.strictEqual(healthScript.extractAppPlotSummary(null), null);
            const empty = healthScript.extractAppPlotSummary({ card: null });
            assert.strictEqual(empty.overall, '-');
        }
    },
    {
        name: 'buildHealthHistory + computeHealthTrend (carry-forward across observations)',
        fn: () => {
            const rec = (date, provider, vigor, nutrition, water) => {
                const m = {};
                if (vigor) m.overallCropVigor = vigor;
                if (nutrition) m.overallCropNutrition = nutrition;
                if (water) m.overallCropWaterStatus = water;
                return { capturedDateTime: date, provider: provider, metrics: { cropMetrics: [m], errorCodes: {} } };
            };

            const records = [
                rec('2026-12-10T00:00:00Z', 'sentinel2', 'optimal', 'optimal', 'optimal'),
                rec('2026-12-14T00:00:00Z', 'planet', 'subOptimal', 'optimal', null),
                rec('2026-12-16T00:00:00Z', 'sentinel2', 'optimal', 'optimal', 'critical')
            ];
            const h = healthScript.buildHealthHistory(records, null, 6);

            assert.strictEqual(h.length, 3, 'One entry per capture day');
            assert.strictEqual(h[0].day, '2026-12-16', 'Newest first');
            assert.strictEqual(h[0].status, 'High Stress', 'Critical water -> High Stress');
            assert.strictEqual(h[0].criticalCount, 1);

            assert.strictEqual(h[1].day, '2026-12-14');
            assert.strictEqual(h[1].status, 'Moderate Stress', 'subOptimal vigor -> Moderate');
            assert.strictEqual(h[1].water, 'Optimal', 'Water carried forward from 10-Dec (Planet has none)');
            assert.deepStrictEqual(h[1].fallbacks, ['water']);

            assert.strictEqual(h[2].status, 'Normal');

            // Trend compares the two most recent observations
            // Trend is decided per indicator, not from the rolled-up status, so entries
            // carrying only `status` have nothing to compare and are NOT AVAILABLE.
            assert.strictEqual(healthScript.computeHealthTrend([{ status: 'Normal' }, { status: 'High Stress' }]), '-');
            assert.strictEqual(healthScript.computeHealthTrend([{ status: 'Normal' }]), '-',
                'One observation -> nothing to compare against');
            assert.strictEqual(healthScript.computeHealthTrend([]), '-');

            // CMK and metric-less records are skipped
            const noisy = records.concat([
                { capturedDateTime: '2026-12-17T00:00:00Z', provider: 'planet',
                  metrics: { cropMetrics: [], errorCodes: { boundaryMetrics: 'cmk' } } }
            ]);
            assert.strictEqual(healthScript.buildHealthHistory(noisy, null, 6).length, 3, 'CMK day is not an observation');
            assert.deepStrictEqual(healthScript.buildHealthHistory(null, null, 6), []);

            // The limit keeps only the most recent N observations
            assert.strictEqual(healthScript.buildHealthHistory(records, null, 2).length, 2);
        }
    },
    {
        name: 'Each indicator is compared against its OWN previous reading, never itself',
        fn: () => {
            // Crop Water Status comes only from Sentinel, which reports on a slower
            // cadence than Planet. Pairing capture day N with day N-1 for every
            // indicator alike hands water the SAME reading twice, so it contributes a
            // flat zero and can never move the trend. Reproduces QA2 caId 6020792.
            const rec = (date, provider, m) =>
                ({ capturedDateTime: date, provider: provider,
                   metrics: { cropMetrics: [m], errorCodes: {} } });
            const vig = (low, mod) => ({ overallCropVigor: low >= 30 ? 'critical' : 'subOptimal',
                                         cropVigorArea: { lowVigor: low, moderateVigor: mod, normalVigor: 100 - low - mod } });
            const wat = (sev, mild) => ({ overallCropWaterStatus: 'subOptimal',
                                          cropWaterStatusArea: { severeWaterDeficit: sev, mildWaterDeficit: mild,
                                                                 sufficientWater: 100 - sev - mild } });

            const records = [
                // Sentinel, water only — the previous water reading, 8 days back
                rec('2026-12-21T00:00:00Z', 'sentinel2', wat(18.06, 18.06)),      // severity 27.087
                // Sentinel, water only — the latest water reading
                rec('2026-12-28T00:00:00Z', 'sentinel2', wat(19.44, 19.44)),      // severity 29.163
                // Planet, vigor only, on the same day and the next
                rec('2026-12-28T00:00:00Z', 'planet', vig(19.0, 17.74)),          // severity 27.87
                rec('2026-12-29T00:00:00Z', 'planet', vig(20.0, 16.81))           // severity 28.405
            ];

            const h = healthScript.buildHealthHistory(records, null, 20);
            assert.strictEqual(h[0].day, '2026-12-29');
            assert.strictEqual(h[1].day, '2026-12-28');
            assert.strictEqual(h[2].day, '2026-12-21');

            // The newest entry's water is carried forward, so it is tagged with the day
            // it was really captured on, not the entry's own day.
            assert.deepStrictEqual(h[0].fallbacks, ['water']);
            assert.strictEqual(h[0].readingDayByType.greenness, '2026-12-29', 'Vigor is native to 29-Dec');
            assert.strictEqual(h[0].readingDayByType.water, '2026-12-28', 'Water really came from 28-Dec');
            assert.strictEqual(h[1].readingDayByType.water, '2026-12-28', 'Same reading on the previous day');

            // Statuses never change, so the trend falls to stage 3. Water's previous
            // reading is 21-Dec, NOT the identical 28-Dec value sitting on h[1].
            //   vigor  27.870 -> 28.405  = +0.535
            //   water  27.087 -> 29.163  = +2.076
            //   mean                      = +1.306   -> Deteriorating
            assert.strictEqual(healthScript.computeHealthTrend(h), 'Deteriorating',
                'Water moved; comparing 28-Dec against itself would have hidden it');

            // Had water been paired with the previous capture DAY, its change would be
            // zero and vigor alone (+0.535) would still deteriorate -- so prove the
            // distinction with a case where the two answers genuinely differ: water
            // falling faster than vigor rises.
            const falling = [
                rec('2026-12-21T00:00:00Z', 'sentinel2', wat(40, 20)),            // severity 50
                rec('2026-12-28T00:00:00Z', 'sentinel2', wat(10, 20)),            // severity 20
                rec('2026-12-28T00:00:00Z', 'planet', vig(19.0, 17.74)),
                rec('2026-12-29T00:00:00Z', 'planet', vig(20.0, 16.81))
            ];
            const hf = healthScript.buildHealthHistory(falling, null, 20);
            assert.strictEqual(healthScript.computeHealthTrend(hf), 'Improving',
                'Water fell 30 points against its own previous reading, outweighing vigor');

            // An indicator with only ONE reading ever is not compared at all.
            const once = [
                rec('2026-12-28T00:00:00Z', 'sentinel2', wat(19.44, 19.44)),
                rec('2026-12-28T00:00:00Z', 'planet', vig(19.0, 17.74)),
                rec('2026-12-29T00:00:00Z', 'planet', vig(20.0, 16.81))
            ];
            const ho = healthScript.buildHealthHistory(once, null, 20);
            assert.strictEqual(healthScript.computeHealthTrend(ho), 'Deteriorating',
                'Vigor alone decides; water has no earlier reading to compare against');

            // A single water reading and nothing else is NOT AVAILABLE, not Stable.
            const waterOnly = healthScript.buildHealthHistory(
                [rec('2026-12-28T00:00:00Z', 'sentinel2', wat(19.44, 19.44))], null, 20);
            assert.strictEqual(healthScript.computeHealthTrend(waterOnly), '-');
        }
    },
    {
        name: 'getSeverityBreakdown / getDrivingIndicator / getCriticalIndicators',
        fn: () => {
            healthScript.applyHealthDisplayMode('cropMetricsV2');
            const V2 = 'cropMetricsV2';
            // Dated relative to today: a hard-coded capture date eventually ages past
            // the 15-day analysis window and every row silently becomes '-'.
            const ago = (n) => { const d = new Date(); d.setHours(0,0,0,0); d.setDate(d.getDate() - n); return d.toISOString(); };
            const plot = (name, vigor, nutrition, water) => ({
                plotName: name, inGerminationWindow: 'No',
                planetV2Date: '-', sentinelV2Date: ago(2),
                sentinelVigor: vigor, sentinelNutrition: nutrition, sentinelWaterStatus: water
            });

            const rows = [
                plot('allCritical', 'critical', 'critical', 'critical'),
                plot('twoCritical', 'critical', 'critical', 'optimal'),
                plot('waterCritical', 'optimal', 'optimal', 'critical'),
                plot('moderate', 'subOptimal', 'optimal', 'optimal'),
                plot('normal', 'optimal', 'optimal', 'optimal')
            ];
            healthScript.decorateOverallHealth(rows, V2, false);

            assert.deepStrictEqual(rows.map(r => r.overallHealth),
                ['High Stress', 'High Stress', 'High Stress', 'Moderate Stress', 'Normal']);

            const sev = healthScript.getSeverityBreakdown(rows, V2);
            assert.strictEqual(sev.three, 1, 'One plot with 3 critical indicators');
            assert.strictEqual(sev.two, 1);
            assert.strictEqual(sev.one, 1);
            assert.strictEqual(sev.total, 3, 'Only High Stress plots are broken down');

            assert.deepStrictEqual(healthScript.getCriticalIndicators(rows[2], V2), ['water']);
            assert.deepStrictEqual(healthScript.getSubOptimalIndicators(rows[3], V2), ['greenness']);
            assert.deepStrictEqual(healthScript.getCriticalIndicators(rows[4], V2), []);

            // greenness/nitrogen/water are critical on 2/2/2 High Stress plots -> first wins the tie
            const driver = healthScript.getDrivingIndicator(rows, V2);
            assert.ok(['greenness', 'nitrogen', 'water'].indexOf(driver.type) !== -1);
            assert.strictEqual(driver.plots, 2);
            assert.strictEqual(driver.pct, 67, '2 of 3 High Stress plots');

            // With no High Stress plots it falls back to Sub-Optimal on Moderate plots
            const mild = [plot('m1', 'optimal', 'optimal', 'subOptimal')];
            healthScript.decorateOverallHealth(mild, V2, false);
            const mildDriver = healthScript.getDrivingIndicator(mild, V2);
            assert.strictEqual(mildDriver.type, 'water');
            assert.strictEqual(mildDriver.pct, 100);

            // Nothing stressed -> no driver
            const calm = [plot('c1', 'optimal', 'optimal', 'optimal')];
            healthScript.decorateOverallHealth(calm, V2, false);
            assert.strictEqual(healthScript.getDrivingIndicator(calm, V2).type, null);
            assert.strictEqual(healthScript.getDrivingIndicator(rows, 'legacy').type, null, 'Non-V2 modes have no driver');

            const trendSummary = healthScript.summarizeHealthTrend([
                { healthTrend: 'Improving' }, { healthTrend: 'Deteriorating' },
                { healthTrend: 'Stable' }, { healthTrend: '-' }
            ]);
            assert.deepStrictEqual(trendSummary, { improving: 1, deteriorating: 1, stable: 1, unknown: 1 });

            healthScript.applyHealthDisplayMode('legacy');
        }
    },
    {
        name: 'summarizeAppComparison (match tally ignores plots with no card)',
        fn: () => {
            const rows = [
                { overallHealth: 'Normal', appSummary: { overall: 'Normal' } },
                { overallHealth: 'Normal', appSummary: { overall: 'High Stress' } },
                { overallHealth: '-', appSummary: { overall: 'Normal' } },
                { overallHealth: 'Normal', appSummary: null }
            ];
            const c = healthScript.summarizeAppComparison(rows, 'cropMetricsV2');
            assert.strictEqual(c.total, 3, 'Plots with no app card are not counted at all');
            assert.strictEqual(c.match, 1);
            assert.strictEqual(c.mismatch, 1);
            assert.strictEqual(c.notComparable, 1);
        }
    },
    {
        name: 'hasV2Verdicts rejects an EMPTY cropMetrics object (the live QA2 shape)',
        fn: () => {
            const f = healthScript.hasV2Verdicts;
            const mk = (cm) => ({ metrics: { cropMetrics: cm } });
            // The API returns `cropMetrics: [{}]` for captures that have not been scored.
            // `{}` is truthy, so a bare cropMetrics[0] check wrongly admits it.
            assert.strictEqual(f(mk([{}])), false, 'An empty cropMetrics object is NOT a verdict');
            assert.strictEqual(f(mk([])), false);
            assert.strictEqual(f(mk(undefined)), false);
            assert.strictEqual(f(null), false);
            assert.strictEqual(f(mk([{ plotDeviationNDVI: 'normal' }])), false, 'Legacy keys are not V2 verdicts');
            assert.strictEqual(f(mk([{ overallCropVigor: 'optimal' }])), true);
            assert.strictEqual(f(mk([{ overallCropWaterStatus: 'critical' }])), true, 'Any one verdict is enough');
            assert.strictEqual(f(mk([{ overallCropVigor: null }])), false, 'A null verdict is no verdict');

            assert.strictEqual(healthScript.hasLegacyDeviations(mk([{ plotDeviationLSWI: 'low' }])), true);
            assert.strictEqual(healthScript.hasLegacyDeviations(mk([{}])), false);
        }
    },
    {
        name: 'Captures with empty cropMetrics are not counted as observations (caId 5993051 symptom)',
        fn: () => {
            // Reproduces the live QA2 plot: many captures, only ONE of them scored.
            const records = [
                { capturedDateTime: '2026-11-11T00:00:00Z', provider: 'sentinel2', isPreGermination: false,
                  metrics: { statistics: {}, cropMetrics: [{}], errorCodes: {} } },
                { capturedDateTime: '2026-11-21T00:00:00Z', provider: 'sentinel2', isPreGermination: false,
                  metrics: { statistics: {}, cropMetrics: [{}], errorCodes: {} } },
                { capturedDateTime: '2026-12-01T00:00:00Z', provider: 'sentinel2', isPreGermination: false,
                  metrics: { statistics: {}, errorCodes: {},
                             cropMetrics: [{ overallCropVigor: 'optimal', overallCropNutrition: 'optimal',
                                             overallCropWaterStatus: 'optimal' }] } }
            ];
            const r = healthScript.extractSatelliteResult([], null, '5993051', records);
            assert.strictEqual(r.metricsShape, 'v2');
            assert.strictEqual(r.scoredObservations, 1, 'Only the scored capture counts');
            assert.strictEqual(r.sentinelV2.date, '2026-12-01T00:00:00Z',
                'Selection must skip the empty captures, not latch onto the latest record');
            assert.strictEqual(r.sentinelV2.vigor, 'optimal');

            // Empty-only plot reports the 'empty' shape so the status line can explain itself
            const emptyOnly = healthScript.extractSatelliteResult([], null, 'EMPTY', [records[0], records[1]]);
            assert.strictEqual(emptyOnly.metricsShape, 'empty');
            assert.strictEqual(emptyOnly.scoredObservations, 0);
            assert.strictEqual(emptyOnly.sentinelV2, null);

            // History counts scored days only -> one observation -> no trend (not a bogus one)
            const hist = healthScript.buildHealthHistory(records, null, 6);
            assert.strictEqual(hist.length, 1, 'Unscored captures must not inflate the observation count');
            assert.strictEqual(hist[0].status, 'Normal');
            assert.strictEqual(healthScript.computeHealthTrend(hist), '-',
                'One scored observation has no previous reading to compare against');
        }
    },
    {
        name: 'computeHealthTrend follows the spec precedence: critical, then sub-optimal, then severity',
        fn: () => {
            const f = healthScript.computeHealthTrend;
            // A capture: per-indicator statuses and area severities
            const cap = (statuses, severities) => ({
                statusByType: Object.assign({ greenness: '-', nitrogen: '-', water: '-', germination: '-' }, statuses),
                severities: Object.assign({ greenness: null, nitrogen: null, water: null, germination: null }, severities)
            });
            const flat = { greenness: 10, nitrogen: 10, water: 10 };

            // Stage 1 - Critical count change wins over everything else
            assert.strictEqual(f([
                cap({ greenness: 'Critical', nitrogen: 'Optimal', water: 'Optimal' }, flat),
                cap({ greenness: 'Optimal', nitrogen: 'Optimal', water: 'Optimal' }, flat)
            ]), 'Deteriorating', 'One more Critical than before');
            assert.strictEqual(f([
                cap({ greenness: 'Optimal', nitrogen: 'Optimal', water: 'Optimal' }, flat),
                cap({ greenness: 'Critical', nitrogen: 'Optimal', water: 'Optimal' }, flat)
            ]), 'Improving', 'One fewer Critical than before');
            // Critical beats a contrary sub-optimal signal
            assert.strictEqual(f([
                cap({ greenness: 'Optimal', nitrogen: 'Sub-Optimal', water: 'Sub-Optimal' }, flat),
                cap({ greenness: 'Critical', nitrogen: 'Optimal', water: 'Optimal' }, flat)
            ]), 'Improving', 'Critical change is checked before sub-optimal change');

            // Stage 2 - Sub-Optimal count change, when Critical count is unchanged
            assert.strictEqual(f([
                cap({ greenness: 'Sub-Optimal', nitrogen: 'Optimal', water: 'Optimal' }, flat),
                cap({ greenness: 'Optimal', nitrogen: 'Optimal', water: 'Optimal' }, flat)
            ]), 'Deteriorating');
            assert.strictEqual(f([
                cap({ greenness: 'Optimal', nitrogen: 'Optimal', water: 'Optimal' }, flat),
                cap({ greenness: 'Sub-Optimal', nitrogen: 'Optimal', water: 'Optimal' }, flat)
            ]), 'Improving');

            // Stage 3 - area severity, only when both counts are unchanged
            const same = { greenness: 'Optimal', nitrogen: 'Optimal', water: 'Optimal' };
            assert.strictEqual(f([
                cap(same, { greenness: 20, nitrogen: 20, water: 20 }),
                cap(same, { greenness: 10, nitrogen: 10, water: 10 })
            ]), 'Deteriorating', 'Mean severity rose by 10');
            assert.strictEqual(f([
                cap(same, { greenness: 10, nitrogen: 10, water: 10 }),
                cap(same, { greenness: 20, nitrogen: 20, water: 20 })
            ]), 'Improving');

            // No tolerance band: the SIGN of the change decides, however small it is.
            // The constant HEALTH_TREND_TOLERANCE was ours, never the spec's, and the
            // application applies none.
            assert.strictEqual(healthScript.HEALTH_TREND_TOLERANCE, undefined,
                'The tolerance constant is gone, not merely set to 0');
            assert.strictEqual(f([
                cap(same, { greenness: 11, nitrogen: 10, water: 10 }),
                cap(same, { greenness: 10, nitrogen: 10, water: 10 })
            ]), 'Deteriorating', 'Mean change of +0.33 is a rise');
            assert.strictEqual(f([
                cap(same, { greenness: 10, nitrogen: 10, water: 10 }),
                cap(same, { greenness: 11, nitrogen: 10, water: 10 })
            ]), 'Improving', 'Mean change of -0.33 is a fall');
            assert.strictEqual(f([
                cap(same, { greenness: 10.01, nitrogen: 10, water: 10 }),
                cap(same, { greenness: 10, nitrogen: 10, water: 10 })
            ]), 'Deteriorating', 'Even a hundredth of a point is a rise');
            assert.strictEqual(f([
                cap(same, { greenness: 10, nitrogen: 10, water: 10 }),
                cap(same, { greenness: 10, nitrogen: 10, water: 10 })
            ]), 'Stable', 'Stable requires an exact tie');

            // NOT AVAILABLE when no indicator has both readings
            assert.strictEqual(f([]), '-');
            assert.strictEqual(f(null), '-');
            assert.strictEqual(f([cap(same, flat)]), '-', 'One capture only');
            assert.strictEqual(f([cap(same, flat), cap({}, {})]), '-',
                'Previous capture has no readings at all');

            // An indicator present in only one capture is not compared: a reading that
            // disappears must not look like a recovery
            assert.strictEqual(f([
                cap({ greenness: 'Optimal', nitrogen: 'Optimal', water: '-' }, { greenness: 10, nitrogen: 10 }),
                cap({ greenness: 'Optimal', nitrogen: 'Optimal', water: 'Critical' }, { greenness: 10, nitrogen: 10, water: 90 })
            ]), 'Stable', 'Water vanished; that is not an improvement');
        }
    },
    {
        name: 'computeHealthTrend works once a second scored observation exists',
        fn: () => {
            const records = [
                { capturedDateTime: '2026-11-21T00:00:00Z', provider: 'sentinel2', isPreGermination: false,
                  metrics: { statistics: {}, errorCodes: {},
                             cropMetrics: [{ overallCropVigor: 'critical', overallCropNutrition: 'optimal',
                                             overallCropWaterStatus: 'optimal' }] } },
                { capturedDateTime: '2026-11-26T00:00:00Z', provider: 'sentinel2', isPreGermination: false,
                  metrics: { statistics: {}, cropMetrics: [{}], errorCodes: {} } },
                { capturedDateTime: '2026-12-01T00:00:00Z', provider: 'sentinel2', isPreGermination: false,
                  metrics: { statistics: {}, errorCodes: {},
                             cropMetrics: [{ overallCropVigor: 'optimal', overallCropNutrition: 'optimal',
                                             overallCropWaterStatus: 'optimal' }] } }
            ];
            const hist = healthScript.buildHealthHistory(records, null, 6);
            assert.strictEqual(hist.length, 2, 'The unscored day in between is skipped');
            assert.strictEqual(hist[0].status, 'Normal', 'Newest first');
            assert.strictEqual(hist[1].status, 'High Stress');
            assert.strictEqual(healthScript.computeHealthTrend(hist), 'Improving');
        }
    },
    {
        name: 'mapAppTrend normalises the app card trend for highlighting',
        fn: () => {
            const f = healthScript.mapAppTrend;
            assert.strictEqual(f('IMPROVING'), 'Improving');
            assert.strictEqual(f('deteriorating'), 'Deteriorating');
            assert.strictEqual(f('STABLE'), 'Stable');
            assert.strictEqual(f(null), '-');
            assert.strictEqual(f(''), '-');
            assert.strictEqual(f('WHATEVER'), '-');
            // Each mapped trend must resolve to a real colour/icon so the chip renders
            ['Improving', 'Deteriorating', 'Stable', '-'].forEach(t => {
                assert.ok(healthScript.getHealthTrendColor(t), `colour for ${t}`);
                assert.ok(typeof healthScript.getHealthTrendIcon(t) === 'string', `icon for ${t}`);
            });
        }
    },
    {
        name: 'Plot status phase rules 1-4 (pre-germination / window / after window)',
        fn: () => {
            const V = 'cropMetricsV2';
            const f = healthScript.resolveOverallHealthForPlot;
            const base = {
                isPreGermination: 'No', isPreGerminationV2: 'No', planetV2Date: '-',
                sentinelV2Date: '2026-12-01T00:00:00Z',
                sentinelVigor: 'optimal', sentinelNutrition: 'optimal', sentinelWaterStatus: 'optimal',
                planetGermination: 'Need Attention', planetGermDate: '2026-11-20T00:00:00Z',
                sentinelGermination: '-', plGermination: '-'
            };
            const with_ = (o) => Object.assign({}, base, o);

            // RULE 1 - pre-germination: nothing considered, even when the capture IS scored
            const pg = with_({ isPreGermination: 'Yes', isPreGerminationV2: 'Yes', inGerminationWindow: '-',
                               sentinelVigor: 'critical', sentinelNutrition: 'critical', sentinelWaterStatus: 'critical' });
            assert.strictEqual(f(pg, V, true).status, '-', 'Pre-germination plot must have no status');
            assert.strictEqual(f(pg, V, true).source, 'Pre-Germination');
            assert.strictEqual(healthScript.getHealthKpiResults([pg], false, V).length, 0,
                'and must be dropped from aggregation');
            assert.strictEqual(f(with_({ isPreGerminationV2: 'Yes', inGerminationWindow: 'Yes' }), V, true).source,
                'Pre-Germination', 'Pre-germination is the earlier phase and takes precedence over the window');

            // RULE 2 - inside the germination window: germination only, indicators ignored
            const inWin = f(with_({ inGerminationWindow: 'Yes' }), V, true);
            assert.strictEqual(inWin.status, 'High Stress', 'Germination Need Attention drives the status');
            assert.strictEqual(inWin.source, 'Germination');
            assert.strictEqual(inWin.date, '2026-11-20T00:00:00Z', 'and the germination date is shown');
            assert.strictEqual(f(with_({ inGerminationWindow: 'Yes', planetGermination: 'Good' }), V, true).status, 'Normal',
                'All-optimal indicators cannot rescue or worsen it - germination alone decides');
            assert.strictEqual(f(with_({ inGerminationWindow: 'Yes', planetGermination: '-', planetGermDate: '-' }), V, true).status, '-',
                'In-window with no germination value is No Data, it does NOT fall back to indicators');

            // RULE 3 - past pre-germination, no germination data loaded: use health indicators
            const noGerm = f(with_({ inGerminationWindow: '-' }), V, false);
            assert.strictEqual(noGerm.status, 'Normal');
            assert.strictEqual(noGerm.source, 'Indicators');
            assert.strictEqual(noGerm.date, new Date('2026-12-01T00:00:00Z').toISOString(),
                'Indicator date is the latest of the three');
            assert.strictEqual(f(with_({ inGerminationWindow: '-' }), V, true).source, 'Indicators',
                'Germination loaded but no window/record for this plot: still indicators');

            // RULE 4 - window closed: health indicators only, germination ignored
            const after = f(with_({ inGerminationWindow: 'No' }), V, true);
            assert.strictEqual(after.status, 'Normal',
                'Germination Need Attention must NOT leak in after the window closes');
            assert.strictEqual(after.source, 'Indicators');

            // Window closed with NO health data -> keep showing the germination verdict
            const noHealth = with_({ inGerminationWindow: 'No', sentinelVigor: '-', sentinelNutrition: '-',
                                     sentinelWaterStatus: '-', sentinelV2Date: '-' });
            const fb = f(noHealth, V, true);
            assert.strictEqual(fb.status, 'High Stress', 'Germination carries the plot until health data arrives');
            assert.strictEqual(fb.source, healthScript.OVERALL_SOURCE_GERM_FALLBACK);
            assert.strictEqual(fb.date, '2026-11-20T00:00:00Z', 'and it shows the germination date');

            // With germination not loaded there is nothing to fall back to
            assert.strictEqual(f(noHealth, V, false).status, '-', 'No germination loaded -> No Data');
            // Nor when germination itself has no verdict
            assert.strictEqual(f(Object.assign({}, noHealth, { planetGermination: '-' }), V, true).status, '-',
                'Still No Data, never a default Normal');
        }
    },
    {
        name: 'Pre-germination captures never enter the observation history',
        fn: () => {
            const mk = (d, pg, v) => ({
                capturedDateTime: d, provider: 'sentinel2', isPreGermination: pg,
                metrics: { statistics: {}, errorCodes: {},
                           cropMetrics: [{ overallCropVigor: v, overallCropNutrition: v, overallCropWaterStatus: v }] }
            });
            assert.strictEqual(healthScript.buildHealthHistory([mk('2026-12-01T00:00:00Z', true, 'critical')], null, 6).length, 0,
                'A scored pre-germination capture is still not an observation');
            assert.strictEqual(healthScript.buildHealthHistory([mk('2026-12-01T00:00:00Z', 'Yes', 'critical')], null, 6).length, 0,
                'Both the boolean and the string form of the flag are honoured');

            const hist = healthScript.buildHealthHistory([
                mk('2026-11-10T00:00:00Z', true, 'critical'),
                mk('2026-11-20T00:00:00Z', false, 'subOptimal'),
                mk('2026-12-01T00:00:00Z', false, 'optimal')
            ], null, 6);
            assert.strictEqual(hist.length, 2, 'The pre-germination day is dropped');
            assert.deepStrictEqual(hist.map(x => x.status), ['Normal', 'Moderate Stress']);
            assert.strictEqual(healthScript.computeHealthTrend(hist), 'Improving',
                'and the trend is not polluted by the pre-germination day');
        }
    },
    {
        name: 'The germination window never outlives the record it came from',
        fn: () => {
            // The window is an attribute OF a germination record, so a window can never
            // exist without a verdict to judge. Resolving it from the raw record set while
            // the verdict came from the harvest-filtered set broke that invariant: a plot
            // harvested before its window closed reported inGerminationWindow 'Yes' with no
            // germination value, and resolveOverallHealthForPlot returned a silent '-'.
            const rec = {
                provider: 'planet', date: '2026-12-10T00:00:00Z',
                data: { cropGermination: 'Good', cropGerminationPerc: 88, das: 20 },
                analysisWindow: { window_start: '2026-12-05T00:00:00Z', window_end: '2026-12-30T00:00:00Z' }
            };
            const w = healthScript.resolveGerminationWindow([rec]);
            assert.ok(w && w.end === '2026-12-30T00:00:00Z', 'A kept record still yields its window');

            // Once the record is filtered out there is no window either, so the plot falls
            // through to the indicator rules instead of stalling on No Data.
            assert.strictEqual(healthScript.resolveGerminationWindow([]), null,
                'No surviving germination record means no window');

            // Sentinel records and Planet records without a window never provide one
            assert.strictEqual(healthScript.resolveGerminationWindow([
                { provider: 'sentinel2', date: '2026-12-10T00:00:00Z',
                  analysisWindow: { window_end: '2026-12-30T00:00:00Z' } }
            ]), null, 'The window is Planet-only');
            assert.strictEqual(healthScript.resolveGerminationWindow([
                { provider: 'planet', date: '2026-12-10T00:00:00Z', data: { cropGermination: 'Good' } }
            ]), null, 'A Planet record without analysisWindow provides no window');
        }
    },
    {
        name: 'Health data outranks germination once the window has closed',
        fn: () => {
            const V = 'cropMetricsV2';
            const f = healthScript.resolveOverallHealthForPlot;
            // Germination says Need Attention, health data says all-optimal.
            // After the window, health wins outright - germination must NOT be mixed in.
            const row = {
                isPreGermination: 'No', isPreGerminationV2: 'No', inGerminationWindow: 'No', planetV2Date: '-',
                sentinelV2Date: '2026-12-01T00:00:00Z',
                sentinelVigor: 'optimal', sentinelNutrition: 'optimal', sentinelWaterStatus: 'optimal',
                planetGermination: 'Need Attention', planetGermDate: '2026-11-20T00:00:00Z',
                sentinelGermination: '-', plGermination: '-'
            };
            const r = f(row, V, true);
            assert.strictEqual(r.status, 'Normal', 'Health data alone decides; germination is not combined');
            assert.strictEqual(r.source, 'Indicators');

            // Only a PARTIAL loss of health data still counts as health data
            const partial = f(Object.assign({}, row, { sentinelWaterStatus: '-' }), V, true);
            assert.strictEqual(partial.source, 'Indicators',
                'One missing indicator does not trigger the germination fallback');
            assert.strictEqual(partial.status, 'Normal');

            // Losing ALL health data hands the plot back to germination
            const none = f(Object.assign({}, row, { sentinelVigor: '-', sentinelNutrition: '-',
                                                    sentinelWaterStatus: '-' }), V, true);
            assert.strictEqual(none.source, healthScript.OVERALL_SOURCE_GERM_FALLBACK);
            assert.strictEqual(none.status, 'High Stress');
        }
    },
    {
        name: 'Overall window is the largest INDICATOR window; germination is excluded',
        fn: () => {
            const f = healthScript.effectiveWindowDays;
            const g = healthScript.getOverallWindowDays;

            // Non-overall cards always use their own window, untouched
            assert.strictEqual(f('greenness', { overallSource: 'Germination' }, 15), 15);
            assert.strictEqual(f('germination', {}, 30), 30);
            assert.strictEqual(f('water', null, 7), 7);

            // Germination and health are never combined for a plot, so germination's
            // longer window says nothing about the health aggregation period.
            assert.strictEqual(g({ greenness: 15, nitrogen: 15, water: 15, germination: 30 }), 15,
                'Germination 30 must NOT stretch the Overall window');
            assert.strictEqual(g({ greenness: 15, nitrogen: 15, water: 15, germination: 90 }), 15,
                'however long germination is configured');
            assert.strictEqual(g({ greenness: 45, nitrogen: 15, water: 15, germination: 30 }), 45,
                'but the largest INDICATOR window does set it');
            assert.strictEqual(g({ greenness: 10, nitrogen: 10, water: 10, germination: 10 }), 10);

            // Overall ignores the passed window and is source-independent
            const derived = g();
            assert.strictEqual(derived, 15, 'defaults: max(15, 15, 15)');
            ['Indicators', 'Germination', 'Pre-Germination', healthScript.OVERALL_SOURCE_GERM_FALLBACK]
                .forEach(src => assert.strictEqual(f('overall', { overallSource: src }, 99), derived,
                    `Overall window is source-independent (${src})`));
            assert.strictEqual(f('overall', null, 99), derived);

            // WHY the Overall card applies no window filter of its own: a rule-3
            // germination-sourced verdict is legitimately older than the indicator
            // window, so re-checking it here would exclude a plot that must aggregate.
            const ago = (n) => {
                const d = new Date();
                d.setHours(0, 0, 0, 0);
                d.setDate(d.getDate() - n);
                return d.toISOString();
            };
            assert.strictEqual(healthScript.isWithinAnalysisWindow(ago(25), derived), false,
                'A 25-day-old germination verdict fails the 15-day indicator window...');
            assert.strictEqual(healthScript.isWithinAnalysisWindow(ago(25), 30), true,
                '...but is inside its own 30-day germination window, which is what governs it');
        }
    },
    {
        name: 'Each Overall contributor is filtered by its OWN configured window',
        fn: () => {
            const V = 'cropMetricsV2';
            const f = healthScript.resolveOverallHealthForPlot;
            const daysAgo = (n) => {
                const d = new Date();
                d.setHours(0, 0, 0, 0);
                d.setDate(d.getDate() - n);
                return d.toISOString();
            };
            // Tenant config: indicators 15 days, germination 30 days
            const W = { greenness: 15, nitrogen: 15, water: 15, germination: 30 };

            // Vigor is stale (20d) but Nutrition and Water are fresh (5d).
            // The stale Critical must NOT drag the roll-up to High Stress.
            const mixed = {
                isPreGermination: 'No', isPreGerminationV2: 'No', inGerminationWindow: 'No',
                planetV2Date: daysAgo(20), planetVigor: 'critical',
                sentinelV2Date: daysAgo(5), sentinelNutrition: 'optimal', sentinelWaterStatus: 'optimal',
                sentinelVigor: '-',
                planetGermination: '-', planetGermDate: '-', sentinelGermination: '-', plGermination: '-'
            };
            assert.strictEqual(f(mixed, V, true, W).status, 'Normal',
                'An out-of-window indicator is dropped, not counted as stress');
            assert.strictEqual(f(mixed, V, true, null).status, 'High Stress',
                'Without a window map nothing is filtered (back-compatible)');

            // A harvested plot keeps its last values regardless of age
            assert.strictEqual(f(Object.assign({}, mixed, { isHarvested: 'Yes' }), V, true, W).status,
                'High Stress', 'Harvested plots bypass the window, as the cards do');

            // Germination gets its own, longer window: a 25-day-old verdict still counts
            // for the no-health-data fallback even though the indicator window is 15.
            const germOnly = {
                isPreGermination: 'No', isPreGerminationV2: 'No', inGerminationWindow: 'No',
                planetV2Date: '-', sentinelV2Date: '-',
                sentinelVigor: '-', sentinelNutrition: '-', sentinelWaterStatus: '-',
                planetGermination: 'Need Attention', planetGermDate: daysAgo(25),
                sentinelGermination: '-', plGermination: '-'
            };
            const fb = f(germOnly, V, true, W);
            assert.strictEqual(fb.status, 'High Stress', '25 days is inside the 30-day germination window');
            assert.strictEqual(fb.source, healthScript.OVERALL_SOURCE_GERM_FALLBACK);

            // Past the germination window it drops out too
            assert.strictEqual(
                f(Object.assign({}, germOnly, { planetGermDate: daysAgo(40) }), V, true, W).status, '-',
                '40 days is outside the 30-day germination window');

            // In-window germination (rule 2) is filtered by the same germination window
            const inWin = Object.assign({}, germOnly, { inGerminationWindow: 'Yes' });
            assert.strictEqual(f(inWin, V, true, W).status, 'High Stress');
            assert.strictEqual(f(Object.assign({}, inWin, { planetGermDate: daysAgo(40) }), V, true, W).status, '-');
        }
    },
    {
        name: 'isV1OnlyPlot identifies plots the V2 revamp has not reached',
        fn: () => {
            const f = healthScript.isV1OnlyPlot;
            const card = { overall: 'Normal' };

            // Has its own scored V2 data -> never V1-only, card or not
            assert.strictEqual(f({ metricsShape: 'v2' }, true), false);
            assert.strictEqual(f({ metricsShape: 'v2', appSummary: null }, true), false,
                'Own V2 data is enough even with no app card');

            // No V2 data and no card -> the "No card" rows in the screenshot
            assert.strictEqual(f({ metricsShape: 'legacy', appSummary: null }, true), true);
            assert.strictEqual(f({ metricsShape: 'empty' }, true), true);
            assert.strictEqual(f({ metricsShape: 'none' }, true), true);

            // No V2 data of our own but the app HAS a card -> still worth showing,
            // that disagreement is exactly what the comparison column is for
            assert.strictEqual(f({ metricsShape: 'none', appSummary: card }, true), false);
            assert.strictEqual(f({ metricsShape: 'none', appSummary: { overall: '-' } }, true), true,
                'An empty card does not count as a card');

            // When the comparison feed was NOT loaded the card must be ignored,
            // otherwise every plot looks cardless and the filter hides the whole table
            assert.strictEqual(f({ metricsShape: 'v2', appSummary: null }, false), false,
                'V2 plots stay visible when the app feed is off');
            assert.strictEqual(f({ metricsShape: 'none', appSummary: card }, false), true,
                'With the feed off the decision rests on our own V2 data alone');

            assert.strictEqual(f(null, true), false, 'A missing row is not hidden');
        }
    },
    {
        name: 'Base-table plot search matches name or CA ID',
        fn: () => {
            const m = healthScript.matchesPlotSearch;
            const row = { plotName: 'RS Dashboard Add A 1|CA-1', caId: '5993051' };

            // Empty query shows everything
            ['', '   ', null, undefined].forEach(q =>
                assert.strictEqual(m(row, q), true, `empty query (${JSON.stringify(q)}) matches all`));

            // Name, case-insensitive and partial
            assert.strictEqual(m(row, 'zoom'), false);
            assert.strictEqual(m(row, 'add a'), true);
            assert.strictEqual(m(row, 'ADD A'), true);
            assert.strictEqual(m(row, 'dashboard'), true);

            // CA ID, whole or partial
            assert.strictEqual(m(row, '5993051'), true);
            assert.strictEqual(m(row, '59930'), true);
            assert.strictEqual(m(row, '6008401'), false);

            // A plain query is ONE phrase: spaces must not be OR'd, or single letters
            // like the "A" in "Zoom A 2" would match every row
            assert.strictEqual(m(row, 'Add A 1'), true);
            assert.strictEqual(m({ plotName: 'RS Dashboard Zoom A 2|CA-1', caId: '1' }, 'Zoom A 2'), true);
            assert.strictEqual(m(row, 'Zoom A 2'), false, 'The phrase must not match an unrelated plot');
            assert.strictEqual(m(row, 'dashboard zzz'), false);

            // Commas (or newlines) OR the terms, which is what a pasted list looks like
            assert.strictEqual(m(row, 'zoom, add'), true);
            assert.strictEqual(m(row, '6008401, 5993051'), true);
            assert.strictEqual(m(row, 'zoom,foo'), false);
            assert.strictEqual(m(row, '6008401\n5993051'), true);

            assert.strictEqual(m(null, 'add'), false, 'A missing row never matches a real query');
            assert.strictEqual(m({ plotName: null, caId: null }, 'add'), false);

            // List filter
            const rows = [row, { plotName: 'RS Dashboard Zoom A 2|CA-1', caId: '5994659' }];
            assert.deepStrictEqual(
                healthScript.filterResultsByPlotSearch(rows, 'zoom').map(r => r.caId), ['5994659']);
            assert.strictEqual(healthScript.filterResultsByPlotSearch(rows, '').length, 2);
            assert.deepStrictEqual(
                healthScript.filterResultsByPlotSearch(rows, '5993051, 5994659').map(r => r.caId),
                ['5993051', '5994659'], 'A pasted CA ID list shows exactly those plots');
            assert.deepStrictEqual(
                healthScript.filterResultsByPlotSearch(rows, 'Zoom A 2').map(r => r.caId), ['5994659'],
                'and a multi-word name finds just that plot');
            assert.deepStrictEqual(healthScript.filterResultsByPlotSearch(null, 'x'), []);
        }
    },
    {
        name: 'Base-table status filters AND together across columns',
        fn: () => {
            const V = 'cropMetricsV2';
            const m = healthScript.matchesStatusFilters;
            const row = {
                overallHealth: 'High Stress', inGerminationWindow: 'No',
                isPreGermination: 'No', isPreGerminationV2: 'No', planetV2Date: '-',
                sentinelV2Date: '2026-12-20T00:00:00Z',
                sentinelVigor: 'critical', sentinelNutrition: 'optimal', sentinelWaterStatus: '-'
            };

            // No filter set -> everything passes
            assert.strictEqual(m(row, {}, V), true);
            assert.strictEqual(m(row, { overall: '', greenness: '' }, V), true, 'Blank means All');
            assert.strictEqual(m(row, null, V), true);

            // Single column
            assert.strictEqual(m(row, { overall: 'High Stress' }, V), true);
            assert.strictEqual(m(row, { overall: 'Normal' }, V), false);
            assert.strictEqual(m(row, { greenness: 'Critical' }, V), true);

            // Columns AND, so a tester can isolate a driving combination
            assert.strictEqual(m(row, { overall: 'High Stress', greenness: 'Critical' }, V), true);
            assert.strictEqual(m(row, { overall: 'High Stress', greenness: 'Optimal' }, V), false,
                'One failing column rejects the row');

            // Every empty form of a status collapses to the single No Data bucket
            const n = healthScript.normalizeFilterStatus;
            [undefined, null, '', '-'].forEach(v =>
                assert.strictEqual(n(v), healthScript.HEALTH_NO_DATA_FILTER, `${JSON.stringify(v)} -> No Data`));
            assert.strictEqual(n('Critical'), 'Critical');
            assert.strictEqual(healthScript.getRowStatusForFilter(row, 'water', V), 'No Data',
                'A missing Crop Water Status reads as No Data, not as a blank that matches nothing');
            assert.strictEqual(m(row, { water: 'No Data' }, V), true);
            assert.strictEqual(m(row, { water: 'Optimal' }, V), false);

            // Counting drives the "Clear N" button
            const c = healthScript.countActiveStatusFilters;
            assert.strictEqual(c({ overall: '', greenness: '' }), 0);
            assert.strictEqual(c({ overall: 'Normal', greenness: '' }), 1);
            assert.strictEqual(c({ overall: 'Normal', greenness: 'Critical', water: 'Optimal' }), 3);
            assert.strictEqual(c(null), 0);

            // List filter
            const rows = [row, Object.assign({}, row, { overallHealth: 'Normal' })];
            assert.strictEqual(healthScript.filterResultsByStatus(rows, { overall: 'Normal' }, V).length, 1);
            assert.strictEqual(healthScript.filterResultsByStatus(rows, {}, V).length, 2);
            assert.deepStrictEqual(healthScript.filterResultsByStatus(null, {}, V), []);
        }
    },
    {
        name: 'Status filter columns follow the display mode',
        fn: () => {
            const g = healthScript.getStatusFilterTypes;
            // Overall only exists in V2 mode; Pre-Germination is always offered, and the
            // germination window filter only when germination data is on screen.
            // affectedCount rides with the V2-only Affected Indicators column
            assert.deepStrictEqual(g('cropMetricsV2', false),
                ['overall', 'greenness', 'nitrogen', 'water', 'affectedCount', 'preGermination']);
            assert.deepStrictEqual(g('cropMetricsV2', true),
                ['overall', 'greenness', 'nitrogen', 'water', 'germination', 'germWindow',
                 'affectedCount', 'preGermination']);
            assert.deepStrictEqual(g('legacy', false), ['greenness', 'nitrogen', 'water', 'preGermination']);
            assert.deepStrictEqual(g('rawIndex', true),
                ['greenness', 'nitrogen', 'water', 'germination', 'germWindow', 'preGermination']);

            // The options offered per column are the mode's own categories
            assert.deepStrictEqual(healthScript.getHealthCategories('greenness', 'cropMetricsV2'),
                ['Optimal', 'Sub-Optimal', 'Critical']);
            assert.deepStrictEqual(healthScript.getHealthCategories('greenness', 'legacy'),
                ['Normal', 'Early Symptoms Noted', 'Plots Need Attention']);
            assert.deepStrictEqual(healthScript.getHealthCategories('overall', 'cropMetricsV2'),
                ['Normal', 'Moderate Stress', 'High Stress']);
            assert.deepStrictEqual(healthScript.getHealthCategories('germination', 'cropMetricsV2'),
                ['Good', 'Moderate', 'Need Attention']);
        }
    },
    {
        name: 'Severity breakdown covers all three Overall buckets',
        fn: () => {
            const V = 'cropMetricsV2';
            const mk = (n, v, nu, w) => ({
                plotName: 'P' + n, isHarvested: 'No', isPreGermination: 'No', isPreGerminationV2: 'No',
                inGerminationWindow: 'No', planetV2Date: '-', sentinelV2Date: '2026-12-27T00:00:00Z',
                sentinelVigor: v, sentinelNutrition: nu, sentinelWaterStatus: w,
                planetGermination: '-', planetGermDate: '-', sentinelGermination: '-', plGermination: '-'
            });
            const rows = [
                mk(1, 'critical', 'critical', 'critical'),
                mk(2, 'critical', 'critical', 'optimal'),
                mk(3, 'critical', 'optimal', 'optimal'),
                mk(4, 'subOptimal', 'subOptimal', 'optimal'),
                mk(5, 'subOptimal', 'optimal', 'optimal'),
                mk(6, 'optimal', 'optimal', 'optimal'),
                mk(7, 'optimal', 'optimal', 'optimal')
            ];
            healthScript.decorateOverallHealth(rows, V, false, null);

            // Each bucket counts indicators at ITS OWN driving status
            assert.deepStrictEqual(healthScript.OVERALL_DRIVING_STATUS, {
                'High Stress': 'Critical', 'Moderate Stress': 'Sub-Optimal', 'Normal': 'Optimal'
            });

            const all = healthScript.getAllSeverityBreakdowns(rows, V);
            assert.deepStrictEqual(all.map(b => b.status), ['High Stress', 'Moderate Stress', 'Normal'],
                'Most severe first: the panel leads with what needs attention');

            const by = (st) => all.find(b => b.status === st);
            assert.deepStrictEqual(
                { t: by('High Stress').total, three: by('High Stress').three, two: by('High Stress').two, one: by('High Stress').one },
                { t: 3, three: 1, two: 1, one: 1 });
            assert.deepStrictEqual(
                { t: by('Moderate Stress').total, three: by('Moderate Stress').three, two: by('Moderate Stress').two, one: by('Moderate Stress').one },
                { t: 2, three: 0, two: 1, one: 1 });
            assert.deepStrictEqual(
                { t: by('Normal').total, three: by('Normal').three, two: by('Normal').two, one: by('Normal').one },
                { t: 2, three: 2, two: 0, one: 0 }, 'Normal plots have all three indicators Optimal');

            // Backwards compatible: no bucket argument still means High Stress
            assert.strictEqual(healthScript.getSeverityBreakdown(rows, V).status, 'High Stress');
            assert.deepStrictEqual(healthScript.getSeverityBreakdown(null, V, 'Normal').total, 0);
        }
    },
    {
        name: 'Every panel number equals the rows its drill-down opens',
        fn: () => {
            const V = 'cropMetricsV2';
            const mk = (n, v, nu, w) => ({
                plotName: 'P' + n, isHarvested: 'No', isPreGermination: 'No', isPreGerminationV2: 'No',
                inGerminationWindow: 'No', planetV2Date: '-', sentinelV2Date: '2026-12-27T00:00:00Z',
                sentinelVigor: v, sentinelNutrition: nu, sentinelWaterStatus: w,
                planetGermination: '-', planetGermDate: '-', sentinelGermination: '-', plGermination: '-'
            });
            const rows = [
                mk(1, 'critical', 'critical', 'critical'), mk(2, 'critical', 'critical', 'optimal'),
                mk(3, 'critical', 'optimal', 'optimal'), mk(4, 'subOptimal', 'subOptimal', 'optimal'),
                mk(5, 'subOptimal', 'optimal', 'optimal'), mk(6, 'optimal', 'optimal', 'optimal')
            ];
            healthScript.decorateOverallHealth(rows, V, false, null);

            // A cell's count and the table it opens must never disagree
            healthScript.getAllSeverityBreakdowns(rows, V).forEach(b => {
                [[3, b.three], [2, b.two], [1, b.one]].forEach(([n, count]) => {
                    const opened = rows.filter(r =>
                        healthScript.matchesPanelFilter(r, { kind: 'severity', overallStatus: b.status, count: n }, V));
                    assert.strictEqual(opened.length, count,
                        `${b.status} / ${n} indicator(s) ${b.driving}: panel says ${count}, drill-down opens ${opened.length}`);
                });
            });

            // The driving-indicator count is "indicator at status WITHIN one bucket",
            // so the drill-down has to narrow on both or it overshoots
            const dr = healthScript.getDrivingIndicator(rows, V);
            const opened = rows.filter(r => healthScript.matchesPanelFilter(r,
                { kind: 'indicatorStatus', type: dr.type, status: dr.indicatorStatus, overallStatus: dr.overallStatus }, V));
            assert.strictEqual(opened.length, dr.plots);
            assert.strictEqual(dr.overallStatus, 'High Stress');
            assert.strictEqual(dr.indicatorStatus, 'Critical');

            // Trend cells
            const trendRows = [{ healthTrend: 'Improving' }, { healthTrend: 'Improving' },
                               { healthTrend: 'Deteriorating' }, { healthTrend: 'Stable' }, { healthTrend: '-' }];
            const t = healthScript.summarizeHealthTrend(trendRows);
            [['Improving', t.improving], ['Deteriorating', t.deteriorating], ['Stable', t.stable]].forEach(([lbl, c]) => {
                const o = trendRows.filter(r => healthScript.matchesPanelFilter(r, { kind: 'trend', trend: lbl }, V));
                assert.strictEqual(o.length, c, `Trend ${lbl}: panel ${c}, drill-down ${o.length}`);
            });

            // No panel filter set -> nothing is narrowed
            assert.strictEqual(healthScript.matchesPanelFilter(rows[0], null, V), true);
            assert.strictEqual(healthScript.matchesPanelFilter(rows[0], { type: 'greenness', status: 'Critical' }, V), true,
                'A legacy card filter has no kind and is handled elsewhere');

            // Banner text
            const d = healthScript.describePanelFilter;
            assert.strictEqual(d({ kind: 'severity', overallStatus: 'High Stress', count: 2 }, V),
                'High Stress — 2 indicators Critical');
            assert.strictEqual(d({ kind: 'severity', overallStatus: 'Normal', count: 1 }, V),
                'Normal — 1 indicator Optimal');
            assert.strictEqual(d({ kind: 'trend', trend: 'Improving' }, V), 'Trend: Improving');
            assert.strictEqual(d({ kind: 'indicatorStatus', type: 'greenness', status: 'Critical', overallStatus: 'High Stress' }, V),
                'Crop Vigor: Critical on High Stress plots');
            assert.strictEqual(d(null, V), '');
        }
    },
    {
        name: 'A Normal plot can rest on fewer than three indicators',
        fn: () => {
            const V = 'cropMetricsV2';
            // getOverallHealthStatus ignores missing contributors rather than treating
            // them as stress, so Normal does NOT imply three Optimal indicators.
            assert.strictEqual(healthScript.getOverallHealthStatus(['Optimal', 'Optimal', 'Optimal']), 'Normal');
            assert.strictEqual(healthScript.getOverallHealthStatus(['Optimal', 'Optimal', '-']), 'Normal',
                'Two Optimal and one No Data is still Normal');
            assert.strictEqual(healthScript.getOverallHealthStatus(['Optimal', '-', '-']), 'Normal');
            assert.strictEqual(healthScript.getOverallHealthStatus(['-', '-', '-']), '-',
                'but nothing known at all is No Data, not Normal');

            // The common cause: Crop Water Status is Sentinel-only, so a Planet-only
            // plot has no water verdict at all.
            const planetOnly = {
                isHarvested: 'No', isPreGermination: 'No', isPreGerminationV2: 'No', inGerminationWindow: 'No',
                planetV2Date: '2026-12-27T00:00:00Z', planetVigor: 'optimal', planetNutrition: 'optimal',
                sentinelV2Date: '-', sentinelVigor: '-', sentinelNutrition: '-', sentinelWaterStatus: '-',
                planetGermination: '-', planetGermDate: '-', sentinelGermination: '-', plGermination: '-'
            };
            healthScript.decorateOverallHealth([planetOnly], V, false, null);
            assert.strictEqual(planetOnly.overallHealth, 'Normal');
            assert.strictEqual(healthScript.getRowStatusForFilter(planetOnly, 'water', V),
                healthScript.HEALTH_NO_DATA_FILTER, 'No Sentinel capture means no Crop Water Status');
            assert.strictEqual(healthScript.getKnownIndicatorCount(planetOnly, V), 2);
            assert.strictEqual(healthScript.isPartialCoverage(planetOnly, V), true);

            // Full and empty coverage are both "not partial"
            const full = Object.assign({}, planetOnly, {
                sentinelV2Date: '2026-12-27T00:00:00Z', sentinelWaterStatus: 'optimal' });
            healthScript.decorateOverallHealth([full], V, false, null);
            assert.strictEqual(healthScript.getKnownIndicatorCount(full, V), 3);
            assert.strictEqual(healthScript.isPartialCoverage(full, V), false);
            const empty = Object.assign({}, planetOnly, { planetVigor: '-', planetNutrition: '-' });
            // Contributors are stamped by decorateOverallHealth, so a row whose values
            // changed must be re-decorated before they are read back.
            healthScript.decorateOverallHealth([empty], V, false, null);
            assert.strictEqual(healthScript.getKnownIndicatorCount(empty, V), 0);
            assert.strictEqual(healthScript.isPartialCoverage(empty, V), false,
                'Nothing known is No Data, not partial coverage');

            assert.strictEqual(healthScript.countPartialCoverage([planetOnly, full], V, 'Normal'), 1);
            assert.strictEqual(healthScript.countPartialCoverage([planetOnly, full], V, 'High Stress'), 0);
            assert.strictEqual(healthScript.countPartialCoverage(null, V), 0);
        }
    },
    {
        name: 'Panel leads with High Stress; Normal shows trend, scoped to its own plots',
        fn: () => {
            const V = 'cropMetricsV2';
            const mk = (n, v, nu, w) => ({
                plotName: 'P' + n, isHarvested: 'No', isPreGermination: 'No', isPreGerminationV2: 'No',
                inGerminationWindow: 'No', planetV2Date: '2026-12-27T00:00:00Z',
                planetVigor: v, planetNutrition: nu,
                sentinelV2Date: w === '-' ? '-' : '2026-12-27T00:00:00Z',
                sentinelVigor: '-', sentinelNutrition: '-', sentinelWaterStatus: w,
                planetGermination: '-', planetGermDate: '-', sentinelGermination: '-', plGermination: '-'
            });
            const rows = [mk(1, 'critical', 'critical', 'critical'), mk(2, 'subOptimal', 'optimal', 'optimal'),
                          mk(3, 'optimal', 'optimal', 'optimal'), mk(4, 'optimal', 'optimal', '-')];
            healthScript.decorateOverallHealth(rows, V, false, null);
            rows[0].healthTrend = 'Deteriorating';
            rows[2].healthTrend = 'Improving';
            rows[3].healthTrend = 'Stable';

            assert.deepStrictEqual(healthScript.getAllSeverityBreakdowns(rows, V).map(b => b.status),
                ['High Stress', 'Moderate Stress', 'Normal'], 'Most severe first');

            // The Normal block's trend counts only Normal plots
            const t = healthScript.summarizeHealthTrend(rows, 'Normal');
            assert.deepStrictEqual({ i: t.improving, d: t.deteriorating, s: t.stable }, { i: 1, d: 0, s: 1 },
                'The Deteriorating High Stress plot must not be counted here');
            const all = healthScript.summarizeHealthTrend(rows);
            assert.strictEqual(all.deteriorating, 1, 'The unscoped summary still sees every plot');

            // Scoped trend cells open exactly their own rows
            [['Improving', t.improving], ['Stable', t.stable], ['Deteriorating', t.deteriorating]].forEach(([lbl, c]) => {
                const opened = rows.filter(r =>
                    healthScript.matchesPanelFilter(r, { kind: 'trend', trend: lbl, overallStatus: 'Normal' }, V));
                assert.strictEqual(opened.length, c, `Normal / ${lbl}`);
            });
            // Without a bucket the trend filter is global, as the panel's own section needs
            assert.strictEqual(
                rows.filter(r => healthScript.matchesPanelFilter(r, { kind: 'trend', trend: 'Deteriorating' }, V)).length, 1);

            // Coverage drill-down
            const cov = rows.filter(r => healthScript.matchesPanelFilter(r, { kind: 'coverage', overallStatus: 'Normal' }, V));
            assert.deepStrictEqual(cov.map(r => r.plotName), ['P4']);
            assert.strictEqual(healthScript.describePanelFilter({ kind: 'coverage', overallStatus: 'Normal' }, V),
                'Normal judged on fewer than 3 indicators');
            assert.strictEqual(healthScript.describePanelFilter({ kind: 'trend', trend: 'Stable', overallStatus: 'Normal' }, V),
                'Normal — Trend: Stable');
        }
    },
    {
        name: 'The overall Trend counts only plots with a current verdict',
        fn: () => {
            const V = 'cropMetricsV2';
            const ago = (n) => {
                const d = new Date();
                d.setHours(0, 0, 0, 0);
                d.setDate(d.getDate() - n);
                return d.toISOString();
            };
            const W = { greenness: 15, nitrogen: 15, water: 15, germination: 30 };
            // Two captures with per-indicator readings, so a real trend is computed
            const capt = (st, sev) => ({
                statusByType: { greenness: st, nitrogen: 'Optimal', water: 'Optimal', germination: '-' },
                severities: { greenness: sev, nitrogen: 10, water: 10, germination: null }
            });
            const hist = [capt('Optimal', 10), capt('Critical', 90)];
            const mk = (n, days, v) => ({
                plotName: 'P' + n, isHarvested: 'No', isPreGermination: 'No', isPreGerminationV2: 'No',
                inGerminationWindow: 'No', planetV2Date: '-', sentinelV2Date: ago(days),
                sentinelVigor: v, sentinelNutrition: v, sentinelWaterStatus: v,
                planetGermination: '-', planetGermDate: '-', sentinelGermination: '-', plGermination: '-',
                healthHistory: hist
            });
            // P3's last capture is 40 days old: its indicators fall outside their 15-day
            // windows so it has no Overall verdict, yet buildHealthHistory applies no
            // window, so it still carries a trend from stale history.
            const rows = [mk(1, 5, 'optimal'), mk(2, 5, 'critical'), mk(3, 40, 'optimal')];
            healthScript.decorateOverallHealth(rows, V, false, W);
            assert.strictEqual(rows[2].overallHealth, '-', 'Out-of-window plot has no verdict');
            assert.strictEqual(rows[2].healthTrend, 'Improving', 'but still carries a trend');

            const pool = healthScript.getTrendEligibleResults(rows);
            assert.deepStrictEqual(pool.map(r => r.plotName), ['P1', 'P2'],
                'The verdict-less plot is excluded from the Trend pool');

            // Totals must reconcile: Trend can never count more plots than have a verdict
            const statusTotal = healthScript.getAllSeverityBreakdowns(rows, V)
                .reduce((a, b) => a + b.total, 0);
            const t = healthScript.summarizeHealthTrend(pool);
            assert.strictEqual(t.improving + t.deteriorating + t.stable, statusTotal,
                'Trend totals must not exceed Plots Analyzed');

            // The drill-down must exclude the same plots, or it opens more rows than promised
            const strict = rows.filter(r =>
                healthScript.matchesPanelFilter(r, { kind: 'trend', trend: 'Improving', requireVerdict: true }, V));
            assert.strictEqual(strict.length, t.improving);
            assert.deepStrictEqual(strict.map(r => r.plotName), ['P1', 'P2']);
            const loose = rows.filter(r =>
                healthScript.matchesPanelFilter(r, { kind: 'trend', trend: 'Improving' }, V));
            assert.strictEqual(loose.length, 3, 'Without requireVerdict the filter overshoots');

            assert.deepStrictEqual(healthScript.getTrendEligibleResults(null), []);
            assert.deepStrictEqual(healthScript.getTrendEligibleResults([null, { overallHealth: '-' }]), []);
        }
    },
    {
        name: 'Area severity matches the spec formula on the real QA2 payload',
        fn: () => {
            const f = healthScript.computeAreaSeverity;
            // Vigor = (low + 0.5 x moderate) / (low + moderate + normal) x 100
            const vigor = { cropVigorArea: { lowVigor: 0, moderateVigor: 0.05, normalVigor: 0.389 } };
            assert.ok(Math.abs(f(vigor, 'greenness') - ((0 + 0.5 * 0.05) / (0 + 0.05 + 0.389) * 100)) < 1e-9);
            assert.ok(Math.abs(f(vigor, 'greenness') - 5.6948) < 0.001);

            // Nutrition = (severe + 0.5 x mild) / (severe + mild + sufficient) x 100
            const nut = { cropNutritionArea: { severeDeficiency: 0.1, mildDeficiency: 0.2, sufficientNutrition: 0.7 } };
            assert.ok(Math.abs(f(nut, 'nitrogen') - 20) < 1e-9, '(0.1 + 0.1) / 1.0 = 20%');

            // Water = (severe + 0.5 x mild) / (severe + mild + sufficient) x 100
            const wat = { cropWaterStatusArea: { severeWaterDeficit: 0, mildWaterDeficit: 0.022, sufficientWater: 0.416 } };
            assert.ok(Math.abs(f(wat, 'water') - 2.5114) < 0.001);

            // The AREA object is preferred, but the percentage object is a valid fallback
            // and gives the same answer, the formula being a ratio
            const pctOnly = { cropVigor: { lowVigor: 0, moderateVigor: 11.43, normalVigor: 88.57 } };
            assert.ok(Math.abs(f(pctOnly, 'greenness') - 5.715) < 0.001);
            const both = { cropVigorArea: { lowVigor: 1, moderateVigor: 0, normalVigor: 0 },
                           cropVigor: { lowVigor: 0, moderateVigor: 0, normalVigor: 100 } };
            assert.strictEqual(f(both, 'greenness'), 100, 'Area wins when both are present');

            // No data at all
            assert.strictEqual(f(null, 'greenness'), null);
            assert.strictEqual(f({}, 'water'), null);
            assert.strictEqual(f({ cropVigorArea: { lowVigor: 0, moderateVigor: 0, normalVigor: 0 } }, 'greenness'), null,
                'A zero total is no reading, not a severity of 0');
            assert.strictEqual(f(vigor, 'notAnIndicator'), null);

            // Germination = yetToConfirm / (germinated + yetToConfirm) x 100
            const g = healthScript.computeGerminationSeverity;
            assert.strictEqual(g({ data: { germinated: 75, yetToConfirm: 25 } }), 25);
            assert.strictEqual(g({ data: { germinated: 0, yetToConfirm: 10 } }), 100);
            // Falls back to the germinated percentage, which is the same quantity
            assert.strictEqual(g({ data: { cropGerminationPerc: 88 } }), 12);
            assert.strictEqual(g({ data: {} }), null);
            assert.strictEqual(g(null), null);
        }
    },
    {
        name: 'Severity decides the trend when the statuses never change',
        fn: () => {
            // The case the counts alone cannot see: the plot reads Normal on both days,
            // so Critical and Sub-Optimal counts are identical, but the affected AREA
            // shrank. Verified against the real QA2 payload for caId 6008401.
            const hist = healthScript.buildHealthHistory(satelliteFixture.records, null, 6);
            assert.ok(hist.length >= 2, 'The fixture carries at least two scored days');
            assert.strictEqual(hist[0].status, 'Normal');
            assert.strictEqual(hist[1].status, 'Normal', 'Same rolled-up status on both days');
            assert.strictEqual(hist[0].criticalCount, hist[1].criticalCount, 'and the same Critical count');
            assert.strictEqual(hist[0].subOptimalCount, hist[1].subOptimalCount, 'and the same Sub-Optimal count');

            // Only the area severity distinguishes them
            assert.ok(hist[0].severities.greenness < hist[1].severities.greenness,
                'Vigor severity fell between the two captures');
            assert.strictEqual(healthScript.computeHealthTrend(hist), 'Improving',
                'Status-rank logic would have said Stable here');
        }
    },
    {
        name: 'During the germination stage only Germination feeds the trend',
        fn: () => {
            const mkSat = (d, v) => ({
                capturedDateTime: d, provider: 'sentinel2', isPreGermination: false,
                metrics: { statistics: {}, errorCodes: {}, cropMetrics: [{
                    overallCropVigor: v, overallCropNutrition: v, overallCropWaterStatus: v,
                    cropVigorArea: { lowVigor: v === 'critical' ? 1 : 0, moderateVigor: 0, normalVigor: v === 'critical' ? 0 : 1 }
                }] }
            });
            const germ = (d, verdict, perc) => ({ provider: 'planet', date: d,
                data: { cropGermination: verdict, cropGerminationPerc: perc } });

            const sat = [mkSat('2026-12-01T00:00:00Z', 'critical'), mkSat('2026-12-06T00:00:00Z', 'critical')];
            const opts = {
                germWindow: { start: '2026-11-01T00:00:00Z', end: '2026-12-31T00:00:00Z' },
                germRecords: [germ('2026-11-30T00:00:00Z', 'Need Attention', 40),
                              germ('2026-12-05T00:00:00Z', 'Good', 95)]
            };
            const hist = healthScript.buildHealthHistory(sat, null, 6, opts);
            assert.strictEqual(hist.length, 2);
            assert.strictEqual(hist[0].germinationStage, true, 'Both captures are inside the window');
            assert.strictEqual(hist[1].germinationStage, true);

            // The rolled-up status uses germination alone, ignoring the critical indicators
            assert.strictEqual(hist[0].status, 'Normal', 'Latest germination is Good');
            assert.strictEqual(hist[1].status, 'High Stress', 'Earlier germination was Need Attention');
            assert.deepStrictEqual(healthScript.trendIndicatorsFor(hist[0]), ['germination']);

            // Trend follows germination: Critical -> Optimal is an improvement, even
            // though vigor/nutrition/water are Critical throughout
            assert.strictEqual(healthScript.computeHealthTrend(hist), 'Improving');

            // Outside the window the three indicators are used and germination ignored
            const after = healthScript.buildHealthHistory(sat, null, 6,
                { germWindow: { start: '2026-10-01T00:00:00Z', end: '2026-10-31T00:00:00Z' }, germRecords: opts.germRecords });
            assert.strictEqual(after[0].germinationStage, false);
            assert.deepStrictEqual(healthScript.trendIndicatorsFor(after[0]), ['greenness', 'nitrogen', 'water']);
            assert.strictEqual(after[0].status, 'High Stress', 'Back to the satellite indicators');

            // No germination data at all: never in the germination stage
            const none = healthScript.buildHealthHistory(sat, null, 6);
            assert.strictEqual(none[0].germinationStage, false);
        }
    },
    {
        name: 'Out-of-window readings are not counted as affected indicators',
        fn: () => {
            const V = 'cropMetricsV2';
            const ago = (n) => {
                const d = new Date();
                d.setHours(0, 0, 0, 0);
                d.setDate(d.getDate() - n);
                return d.toISOString();
            };
            // Reproduces RS NHP Cotton A 3|CA-1: Vigor and Nutrition Critical from
            // yesterday, Crop Water Status Critical from 5 days ago while the water
            // window is only 3 days. The stale water reading does not count towards
            // Overall, so it must not count as an affected indicator either.
            const row = {
                plotName: 'RS NHP Cotton A 3|CA-1', isHarvested: 'No',
                isPreGermination: 'No', isPreGerminationV2: 'No', inGerminationWindow: 'No',
                planetV2Date: ago(1), planetVigor: 'critical', planetNutrition: 'critical',
                sentinelV2Date: ago(5), sentinelVigor: '-', sentinelNutrition: '-',
                sentinelWaterStatus: 'critical',
                planetGermination: '-', planetGermDate: '-', sentinelGermination: '-', plGermination: '-'
            };
            const W = { greenness: 15, nitrogen: 15, water: 3, germination: 30 };

            // Without a window map nothing is filtered, which is how the bug looked
            assert.deepStrictEqual(healthScript.getCriticalIndicators(row, V),
                ['greenness', 'nitrogen', 'water'], 'Unfiltered: all three');

            // With the windows applied, the stale water reading drops out
            assert.deepStrictEqual(healthScript.getCriticalIndicators(row, V, W), ['greenness', 'nitrogen']);
            healthScript.decorateOverallHealth([row], V, false, W);
            assert.strictEqual(row.overallHealth, 'High Stress',
                'Overall is unchanged: vigor and nutrition are still Critical in window');

            // The severity bucket follows: 2 indicators Critical, not 3
            const bd = healthScript.getAllSeverityBreakdowns([row], V, W).find(b => b.status === 'High Stress');
            assert.deepStrictEqual({ three: bd.three, two: bd.two, one: bd.one }, { three: 0, two: 1, one: 0 });
            assert.strictEqual(healthScript.matchesSeverityCell(row, V, 'High Stress', 3, W), false);
            assert.strictEqual(healthScript.matchesSeverityCell(row, V, 'High Stress', 2, W), true);

            // The breakdown and the Overall roll-up must agree on which readings count:
            // every indicator the breakdown names must be one Overall also used
            const counted = healthScript.getCriticalIndicators(row, V, W);
            counted.forEach(t => {
                const m = healthScript.getHealthMetricForPlot(row, t, V);
                assert.strictEqual(healthScript.indicatorWithinOwnWindow(row, t, m.date, W), true,
                    `${t} is counted, so it must be inside its own window`);
            });

            // Coverage counts the same way
            assert.strictEqual(healthScript.getKnownIndicatorCount(row, V, W), 2,
                'The stale water reading is not a known indicator either');
            assert.strictEqual(healthScript.isPartialCoverage(row, V, W), true);

            // A harvested plot keeps its last reading whatever its age
            const harvested = Object.assign({}, row, { isHarvested: 'Yes' });
            healthScript.decorateOverallHealth([harvested], V, false, W);
            assert.deepStrictEqual(healthScript.getCriticalIndicators(harvested, V, W),
                ['greenness', 'nitrogen', 'water'], 'Harvested plots bypass the window');

            // The driving indicator uses the filtered set too
            const dr = healthScript.getDrivingIndicator([row], V, W);
            assert.notStrictEqual(dr.type, 'water', 'A stale reading cannot be the driving indicator');
        }
    },
    {
        name: 'buildHealthTrendSummary is the one calculator behind every trend row',
        fn: () => {
            const V = 'cropMetricsV2';
            const f = healthScript.buildHealthTrendSummary;
            const mk = (n, ov, tr) => ({ plotName: 'P' + n, overallHealth: ov, healthTrend: tr });
            const rows = [
                mk(1, 'High Stress', 'Deteriorating'), mk(2, 'High Stress', 'Stable'), mk(3, 'High Stress', 'Improving'),
                mk(4, 'Moderate Stress', 'Deteriorating'), mk(5, 'Moderate Stress', 'Stable'),
                mk(6, 'Normal', 'Improving'), mk(7, 'Normal', 'Stable'), mk(8, 'Normal', 'Stable'),
                mk(9, '-', 'Improving')     // no verdict
            ];

            // Per-bucket scoping
            const high = f(rows, { overallStatus: 'High Stress' });
            assert.deepStrictEqual({ i: high.improving, d: high.deteriorating, s: high.stable, t: high.total },
                { i: 1, d: 1, s: 1, t: 3 });
            const mod = f(rows, { overallStatus: 'Moderate Stress' });
            assert.deepStrictEqual({ i: mod.improving, d: mod.deteriorating, s: mod.stable, t: mod.total },
                { i: 0, d: 1, s: 1, t: 2 });
            const norm = f(rows, { overallStatus: 'Normal' });
            assert.deepStrictEqual({ i: norm.improving, d: norm.deteriorating, s: norm.stable, t: norm.total },
                { i: 1, d: 0, s: 2, t: 3 });

            // All-plots row drops the verdict-less plot and says so
            const all = f(rows, { requireVerdict: true });
            assert.strictEqual(all.total, 8);
            assert.strictEqual(all.excluded, 1, 'P9 has no verdict');
            assert.strictEqual(all.counted, 8);

            // The four rows must reconcile: the buckets partition the all-plots row
            assert.strictEqual(high.improving + mod.improving + norm.improving, all.improving);
            assert.strictEqual(high.deteriorating + mod.deteriorating + norm.deteriorating, all.deteriorating);
            assert.strictEqual(high.stable + mod.stable + norm.stable, all.stable);

            // Every cell opens exactly the rows it counted
            [['High Stress', high], ['Moderate Stress', mod], ['Normal', norm]].forEach(([st, sum]) => {
                [['Improving', sum.improving], ['Deteriorating', sum.deteriorating], ['Stable', sum.stable]].forEach(([lbl, c]) => {
                    const opened = rows.filter(r =>
                        healthScript.matchesPanelFilter(r, { kind: 'trend', trend: lbl, overallStatus: st }, V));
                    assert.strictEqual(opened.length, c, `${st} / ${lbl}`);
                });
            });
            [['Improving', all.improving], ['Deteriorating', all.deteriorating], ['Stable', all.stable]].forEach(([lbl, c]) => {
                const opened = rows.filter(r =>
                    healthScript.matchesPanelFilter(r, { kind: 'trend', trend: lbl, requireVerdict: true }, V));
                assert.strictEqual(opened.length, c, `all plots / ${lbl}`);
            });

            // Plots with no trend yet are reported, never silently folded into Stable
            const noTrend = f([mk(1, 'Normal', '-'), mk(2, 'Normal', 'Stable')], { overallStatus: 'Normal' });
            assert.strictEqual(noTrend.unknown, 1);
            assert.strictEqual(noTrend.stable, 1);
            assert.strictEqual(noTrend.counted, 1, 'counted excludes the unknown');
            assert.strictEqual(noTrend.total, 2, 'total is every plot in scope');

            // Degenerate inputs
            const empty = f(null, {});
            assert.deepStrictEqual({ i: empty.improving, t: empty.total, e: empty.excluded }, { i: 0, t: 0, e: 0 });
            assert.strictEqual(f(rows).total, 9, 'No options: every plot, no verdict requirement');
            assert.strictEqual(f(rows, { overallStatus: 'Nonexistent' }).total, 0);
        }
    },
    {
        name: 'Plots Analyzed (Covered) opens exactly the plots the card counted',
        fn: () => {
            const V = 'cropMetricsV2';
            const mk = (n, over) => Object.assign({
                plotName: 'P' + n, isHarvested: 'No', isPreGermination: 'No', isPreGerminationV2: 'No',
                inGerminationWindow: 'No', planetV2Date: '-', sentinelV2Date: '2026-12-27T00:00:00Z',
                planetGermination: '-', planetGermDate: '-', sentinelGermination: '-', plGermination: '-'
            }, over || {});

            // The card's own count, derived exactly as renderHealthCategoryKPI derives it.
            const cardTotal = (rows, type, days) => rows.filter(r =>
                healthScript.getHealthCategories(type, V)
                    .indexOf(healthScript.getHealthKpiBucket(r, type, V, days)) !== -1).length;

            const rows = [
                mk(1, { sentinelVigor: 'critical', sentinelNutrition: 'critical', sentinelWaterStatus: 'critical' }),
                mk(2, { sentinelVigor: 'subOptimal', sentinelNutrition: 'optimal', sentinelWaterStatus: 'optimal' }),
                mk(3, { sentinelVigor: 'optimal', sentinelNutrition: 'optimal', sentinelWaterStatus: 'optimal' }),
                // No scored capture at all: No Data, so never analyzed
                mk(4, { sentinelVigor: '-', sentinelNutrition: '-', sentinelWaterStatus: '-', sentinelV2Date: '-' })
            ];
            healthScript.decorateOverallHealth(rows, V, false, null);

            const map = { greenness: 3650, nitrogen: 3650, water: 3650, germination: 3650 };
            ['overall', 'greenness', 'nitrogen', 'water'].forEach(type => {
                const total = cardTotal(rows, type, map[type]);
                const opened = rows.filter(r => healthScript.matchesPanelFilter(
                    r, { kind: 'analyzed', type: type, includeHarvested: false }, V, map));
                assert.strictEqual(opened.length, total,
                    `${type}: card says ${total}, drill-down opens ${opened.length}`);
                assert.ok(total > 0, `${type} should count something`);
                // The unscored plot is No Data, not analyzed
                assert.ok(opened.every(r => r.plotName !== 'P4'), `${type} must not count the unscored plot`);
            });

            // A harvested plot is counted only when the card is counting harvested plots,
            // so the snapshotted flag must gate the drill-down the same way.
            const harvested = mk(5, {
                isHarvested: 'Yes', sentinelVigor: 'optimal',
                sentinelNutrition: 'optimal', sentinelWaterStatus: 'optimal'
            });
            healthScript.decorateOverallHealth([harvested], V, false, null);
            assert.strictEqual(healthScript.matchesPanelFilter(
                harvested, { kind: 'analyzed', type: 'overall', includeHarvested: false }, V, map), false,
                'Harvested plot must not open when the card excluded it');
            assert.strictEqual(healthScript.matchesPanelFilter(
                harvested, { kind: 'analyzed', type: 'overall', includeHarvested: true }, V, map), true,
                'Harvested plot must open when the card counted it');

            // Pre-germination plots are outside the card's pool entirely
            const preGerm = mk(6, {
                isPreGerminationV2: 'Yes', sentinelVigor: 'optimal',
                sentinelNutrition: 'optimal', sentinelWaterStatus: 'optimal'
            });
            healthScript.decorateOverallHealth([preGerm], V, false, null);
            assert.strictEqual(healthScript.matchesPanelFilter(
                preGerm, { kind: 'analyzed', type: 'overall', includeHarvested: true }, V, map), false,
                'A pre-germination plot is never one of the analyzed plots');

            // An out-of-window indicator reading is Excluded, not analyzed
            const stale = mk(7, {
                sentinelV2Date: '2020-01-01T00:00:00Z', sentinelVigor: 'optimal',
                sentinelNutrition: 'optimal', sentinelWaterStatus: 'optimal'
            });
            assert.strictEqual(
                healthScript.isAnalyzedForCard(stale, 'greenness', V, 15), false,
                'A reading older than the window is Excluded, so not analyzed');
            assert.strictEqual(
                healthScript.getHealthKpiBucket(stale, 'greenness', V, 15), 'Excluded (Optimal)');

            // The germination-window exclusion is not an analyzed bucket either
            const inWindow = mk(8, {
                inGerminationWindow: 'Yes', sentinelVigor: 'optimal',
                sentinelNutrition: 'optimal', sentinelWaterStatus: 'optimal'
            });
            assert.strictEqual(healthScript.getHealthKpiBucket(inWindow, 'greenness', V, 3650),
                'Excluded (In Germination Window)');
            assert.strictEqual(healthScript.isAnalyzedForCard(inWindow, 'greenness', V, 3650), false);

            // The banner names the card it came from
            assert.ok(healthScript.describePanelFilter({ kind: 'analyzed', type: 'overall' }, V)
                .indexOf('Overall Health') !== -1);
        }
    },
    {
        name: 'Status filters are multi-select and cover the germination lifecycle',
        fn: () => {
            const V = 'cropMetricsV2';
            const mk = (n, over) => Object.assign({
                plotName: 'P' + n, isHarvested: 'No', isPreGermination: 'No', isPreGerminationV2: 'No',
                inGerminationWindow: 'No', planetV2Date: '-', sentinelV2Date: '2026-12-27T00:00:00Z',
                sentinelVigor: 'optimal', sentinelNutrition: 'optimal', sentinelWaterStatus: 'optimal',
                planetGermination: '-', planetGermDate: '-', sentinelGermination: '-', plGermination: '-'
            }, over || {});

            const A = healthScript.toStatusFilterArray;
            assert.deepStrictEqual(A([]), []);
            assert.deepStrictEqual(A(''), [], 'All means no narrowing');
            assert.deepStrictEqual(A(null), []);
            assert.deepStrictEqual(A('Normal'), ['Normal'], 'A legacy single value still works');
            assert.deepStrictEqual(A(['a', '', 'b']), ['a', 'b'], 'Empty entries never narrow');

            // --- OR within a column
            const rows = [
                mk(1, { sentinelVigor: 'critical' }),
                mk(2, { sentinelVigor: 'subOptimal' }),
                mk(3, { sentinelVigor: 'optimal' })
            ];
            healthScript.decorateOverallHealth(rows, V, false, null);
            const f = (filters) => healthScript.filterResultsByStatus(rows, filters, V).map(r => r.plotName);
            assert.deepStrictEqual(f({ greenness: ['Critical', 'Sub-Optimal'] }), ['P1', 'P2'],
                'Two values in one column OR together');
            assert.deepStrictEqual(f({ greenness: ['Critical'] }), ['P1']);
            assert.deepStrictEqual(f({ greenness: [] }), ['P1', 'P2', 'P3'], 'Empty column is All');

            // --- AND across columns
            assert.deepStrictEqual(
                f({ greenness: ['Critical', 'Sub-Optimal'], overall: ['High Stress'] }), ['P1'],
                'Columns AND even when each offers several values');

            // --- germination window lifecycle
            const S = (res, type) => healthScript.getRowStatusForFilter(res, type, V);
            assert.strictEqual(S(mk(4, { inGerminationWindow: 'Yes' }), 'germWindow'), 'Open');
            assert.strictEqual(S(mk(5, { inGerminationWindow: 'No' }), 'germWindow'), 'Closed');
            assert.strictEqual(S(mk(6, { inGerminationWindow: '-' }), 'germWindow'), 'No Window',
                'A window cannot exist without germination data, so this is not "closed"');

            const lifeRows = [
                mk(7, { inGerminationWindow: 'Yes' }),
                mk(8, { inGerminationWindow: 'No' }),
                mk(9, { inGerminationWindow: '-' })
            ];
            const lf = (filters) => healthScript.filterResultsByStatus(lifeRows, filters, V).map(r => r.plotName);
            assert.deepStrictEqual(lf({ germWindow: ['Open'] }), ['P7']);
            assert.deepStrictEqual(lf({ germWindow: ['Closed'] }), ['P8']);
            assert.deepStrictEqual(lf({ germWindow: ['No Window'] }), ['P9']);
            assert.deepStrictEqual(lf({ germWindow: ['Open', 'Closed'] }), ['P7', 'P8']);

            // --- pre-germination reads the active mode's own flag
            assert.strictEqual(S(mk(10, { isPreGerminationV2: 'Yes', isPreGermination: 'No' }), 'preGermination'), 'Yes');
            assert.strictEqual(S(mk(11, { isPreGerminationV2: '-', isPreGermination: 'Yes' }), 'preGermination'), 'Yes',
                'Falls back to the v1 flag when v2 did not load');
            assert.strictEqual(S(mk(12, { isPreGerminationV2: '-', isPreGermination: '-' }), 'preGermination'), 'No Data');

            // --- counting drives the "Clear N" button: columns, not values
            const c = healthScript.countActiveStatusFilters;
            assert.strictEqual(c({ greenness: ['Critical', 'Sub-Optimal'] }), 1,
                'Two values in one column is still one narrowed column');
            assert.strictEqual(c({ greenness: ['Critical'], germWindow: ['Open'] }), 2);
            assert.strictEqual(c({ greenness: [], germWindow: [] }), 0);
            assert.strictEqual(c({ greenness: 'Critical' }), 1, 'A legacy single value still counts');

            // --- option lists and labels
            assert.deepStrictEqual(healthScript.getStatusFilterOptions('germWindow', V),
                ['Open', 'Closed', 'No Window']);
            assert.deepStrictEqual(healthScript.getStatusFilterOptions('preGermination', V), ['Yes', 'No']);
            assert.deepStrictEqual(healthScript.getStatusFilterOptions('greenness', V),
                ['Optimal', 'Sub-Optimal', 'Critical', 'No Data'],
                'A status column still offers No Data');
            assert.strictEqual(healthScript.getStatusFilterLabel('germWindow', V), 'Germination Window');
            assert.strictEqual(healthScript.getStatusFilterLabel('preGermination', V), 'Pre-Germination');
            assert.strictEqual(healthScript.getStatusFilterLabel('greenness', V), 'Crop Vigor');
            assert.strictEqual(healthScript.getStatusFilterOptionLabel('germWindow', V, 'Open'), 'Window open');
            assert.strictEqual(healthScript.getStatusFilterOptionLabel('germWindow', V, 'No Window'), 'No window');
        }
    },
    {
        name: 'Germination is the 4th indicator and the only one while its window is open',
        fn: () => {
            const V = 'cropMetricsV2';
            const W = { greenness: 15, nitrogen: 15, water: 15, germination: 30 };
            const ago = (n) => { const d = new Date(); d.setHours(0,0,0,0); d.setDate(d.getDate() - n); return d.toISOString(); };
            const mk = (n, o) => Object.assign({
                plotName: 'P' + n, isHarvested: 'No', isPreGermination: 'No', isPreGerminationV2: 'No',
                inGerminationWindow: 'No', planetV2Date: '-', sentinelV2Date: ago(1),
                sentinelVigor: 'optimal', sentinelNutrition: 'optimal', sentinelWaterStatus: 'optimal',
                planetGermination: '-', planetGermDate: '-', sentinelGermination: '-', plGermination: '-'
            }, o || {});

            // Reproduces caId 6006502: window open 26-12 -> 05-01, germination
            // needsAttention, and health readings present that must NOT be counted.
            const inWindow = mk(1, {
                inGerminationWindow: 'Yes',
                sentinelVigor: 'critical', sentinelNutrition: 'subOptimal', sentinelWaterStatus: 'subOptimal',
                planetGermination: 'needsAttention', planetGermDate: ago(1), plGermination: 'needsAttention'
            });
            healthScript.decorateOverallHealth([inWindow], V, true, W);
            assert.strictEqual(inWindow.overallHealth, 'High Stress');
            assert.strictEqual(inWindow.overallSource, 'Germination');
            assert.deepStrictEqual(inWindow.overallContributors, ['germination'],
                'Inside the window germination is the only live indicator');
            assert.deepStrictEqual(healthScript.getCriticalIndicators(inWindow, V, W), ['germination'],
                'The Affected Indicators chips must name germination, not the health readings');
            assert.deepStrictEqual(healthScript.getSubOptimalIndicators(inWindow, V, W), [],
                'Health readings are ignored entirely while the window is open');
            assert.strictEqual(healthScript.getKnownIndicatorCount(inWindow, V, W), 1);
            assert.strictEqual(healthScript.matchesSeverityCell(inWindow, V, 'High Stress', 1, W), true,
                'A germination-driven plot falls in the 1-indicator cell');
            assert.strictEqual(healthScript.isPartialCoverage(inWindow, V, W), false,
                'Judged on germination by the rules, not for want of data');

            // Rule 3: window closed, no health in window, germination still within 30 days
            const carried = mk(2, {
                inGerminationWindow: 'No', sentinelV2Date: ago(40),
                sentinelVigor: 'critical', sentinelNutrition: 'critical', sentinelWaterStatus: 'critical',
                planetGermination: 'needsAttention', planetGermDate: ago(10), plGermination: 'needsAttention'
            });
            healthScript.decorateOverallHealth([carried], V, true, W);
            assert.deepStrictEqual(carried.overallContributors, ['germination'],
                'The carried-forward germination verdict is the contributor');
            assert.deepStrictEqual(healthScript.getCriticalIndicators(carried, V, W), ['germination']);

            // Rule 4: health available, germination ignored even when worse
            const health = mk(3, {
                sentinelVigor: 'critical', sentinelNutrition: 'critical',
                planetGermination: 'needsAttention', planetGermDate: ago(1), plGermination: 'needsAttention'
            });
            healthScript.decorateOverallHealth([health], V, true, W);
            assert.deepStrictEqual(health.overallContributors, ['greenness', 'nitrogen', 'water']);
            assert.deepStrictEqual(healthScript.getCriticalIndicators(health, V, W), ['greenness', 'nitrogen'],
                'Germination is not an affected indicator once health is in play');

            // Rule 1: pre-germination contributes nothing at all
            const pre = mk(4, { isPreGerminationV2: 'Yes', sentinelVigor: 'critical' });
            healthScript.decorateOverallHealth([pre], V, true, W);
            assert.deepStrictEqual(pre.overallContributors, []);
            assert.deepStrictEqual(healthScript.getCriticalIndicators(pre, V, W), []);
            assert.strictEqual(healthScript.isPartialCoverage(pre, V, W), false);

            // The severity cells must leave no gap against the bucket total
            const rows = [inWindow, carried, health, mk(5, { sentinelVigor: 'subOptimal' })];
            healthScript.decorateOverallHealth(rows, V, true, W);
            healthScript.getAllSeverityBreakdowns(rows, V, W).forEach(b => {
                assert.strictEqual(b.one + b.two + b.three, b.total,
                    `${b.status}: cells ${b.one}/${b.two}/${b.three} must sum to ${b.total}`);
                [[1, b.one], [2, b.two], [3, b.three]].forEach(([n, c]) => {
                    const opened = rows.filter(r => healthScript.matchesSeverityCell(r, V, b.status, n, W)).length;
                    assert.strictEqual(opened, c, `${b.status} / ${n}: cell ${c}, drill-down ${opened}`);
                });
            });

            // Germination can be the driving indicator
            const germDriven = [inWindow, carried];
            healthScript.decorateOverallHealth(germDriven, V, true, W);
            assert.strictEqual(healthScript.getDrivingIndicator(germDriven, V, W).type, 'germination');

            // Contributors are a STAMP: a row whose values change must be re-decorated
            const copy = Object.assign({}, health, { sentinelNutrition: '-' });
            healthScript.decorateOverallHealth([copy], V, true, W);
            assert.deepStrictEqual(copy.overallContributors, ['greenness', 'water']);
        }
    },
    {
        name: 'Affected Indicators lists only what is causing the plot status',
        fn: () => {
            const V = 'cropMetricsV2';
            const W = { greenness: 15, nitrogen: 15, water: 15, germination: 30 };
            const ago = (n) => { const d = new Date(); d.setHours(0,0,0,0); d.setDate(d.getDate() - n); return d.toISOString(); };
            const mk = (n, o) => Object.assign({
                plotName: 'P' + n, isHarvested: 'No', isPreGermination: 'No', isPreGerminationV2: 'No',
                inGerminationWindow: 'No', planetV2Date: '-', sentinelV2Date: ago(1),
                sentinelVigor: 'optimal', sentinelNutrition: 'optimal', sentinelWaterStatus: 'optimal',
                planetGermination: '-', planetGermDate: '-', sentinelGermination: '-', plGermination: '-'
            }, o || {});
            const aff = (r) => healthScript.getAffectedIndicators(r, V, W);

            // Reproduces RS Germination Sort A 12|CA-1: Critical water alongside
            // Sub-Optimal vigor and nutrition. Only the Critical one causes High Stress.
            const high = mk(1, { sentinelVigor: 'subOptimal', sentinelNutrition: 'subOptimal', sentinelWaterStatus: 'critical' });
            healthScript.decorateOverallHealth([high], V, false, W);
            assert.strictEqual(high.overallHealth, 'High Stress');
            assert.deepStrictEqual(aff(high).types, ['water'],
                'Sub-Optimal readings are not what made the plot High Stress');
            assert.strictEqual(aff(high).status, 'Critical');

            // Moderate Stress lists its Sub-Optimal indicators
            const mod = mk(2, { sentinelVigor: 'subOptimal', sentinelNutrition: 'subOptimal' });
            healthScript.decorateOverallHealth([mod], V, false, W);
            assert.strictEqual(mod.overallHealth, 'Moderate Stress');
            assert.deepStrictEqual(aff(mod).types, ['greenness', 'nitrogen']);
            assert.strictEqual(aff(mod).status, 'Sub-Optimal');

            // A Normal plot has nothing affected - Optimal is not an affliction
            const normal = mk(3);
            healthScript.decorateOverallHealth([normal], V, false, W);
            assert.strictEqual(normal.overallHealth, 'Normal');
            assert.deepStrictEqual(aff(normal).types, []);
            assert.strictEqual(aff(normal).status, '-');

            // No verdict at all -> nothing to blame
            const pre = mk(4, { isPreGerminationV2: 'Yes', sentinelVigor: 'critical' });
            healthScript.decorateOverallHealth([pre], V, false, W);
            assert.deepStrictEqual(aff(pre).types, []);

            // Germination-driven plots name germination, and only when it drives
            const germ = mk(5, {
                inGerminationWindow: 'Yes', sentinelVigor: 'critical',
                planetGermination: 'needsAttention', planetGermDate: ago(1), plGermination: 'needsAttention'
            });
            healthScript.decorateOverallHealth([germ], V, true, W);
            assert.deepStrictEqual(aff(germ).types, ['germination']);

            // The column and the severity breakdown must never name different counts
            const rows = [high, mod, normal, germ];
            healthScript.decorateOverallHealth(rows, V, true, W);
            healthScript.getAllSeverityBreakdowns(rows, V, W).forEach(b => {
                if (b.driving === 'Optimal') return;
                const fromColumn = rows
                    .filter(r => r.overallHealth === b.status)
                    .reduce((sum, r) => sum + (aff(r).types.length > 0 ? 1 : 0), 0);
                assert.strictEqual(b.one + b.two + b.three, fromColumn,
                    `${b.status}: breakdown counts ${b.one + b.two + b.three} plots, column shows chips on ${fromColumn}`);
            });
        }
    },
    {
        name: 'Indicator filters follow the health logic, not the raw reading',
        fn: () => {
            const V = 'cropMetricsV2';
            const W = { greenness: 15, nitrogen: 15, water: 15, germination: 30 };
            const ago = (n) => { const d = new Date(); d.setHours(0,0,0,0); d.setDate(d.getDate() - n); return d.toISOString(); };
            const mk = (n, o) => Object.assign({
                plotName: 'P' + n, isHarvested: 'No', isPreGermination: 'No', isPreGerminationV2: 'No',
                inGerminationWindow: 'No', planetV2Date: '-', sentinelV2Date: ago(1),
                sentinelVigor: 'optimal', sentinelNutrition: 'optimal', sentinelWaterStatus: 'optimal',
                planetGermination: '-', planetGermDate: '-', sentinelGermination: '-', plGermination: '-'
            }, o || {});

            // caId 6006502: Crop Vigor reads Critical but the germination window is
            // open, so that reading was never used and must not answer the filter.
            const suppressed = mk(1, {
                inGerminationWindow: 'Yes', sentinelVigor: 'critical',
                planetGermination: 'needsAttention', planetGermDate: ago(1), plGermination: 'needsAttention'
            });
            // Genuinely Critical, window closed
            const real = mk(2, { sentinelVigor: 'critical' });
            // Critical but stale against its own 15-day window
            const stale = mk(3, { sentinelVigor: 'critical', sentinelV2Date: ago(40) });
            const rows = [suppressed, real, stale];
            healthScript.decorateOverallHealth(rows, V, true, W);

            assert.deepStrictEqual(
                healthScript.filterResultsByStatus(rows, { greenness: ['Critical'] }, V).map(r => r.plotName),
                ['P2'], 'Only the plot whose Crop Vigor was actually used');

            assert.strictEqual(healthScript.getRowStatusForFilter(suppressed, 'greenness', V),
                healthScript.HEALTH_NO_DATA_FILTER, 'Suppressed by the open germination window');
            assert.strictEqual(healthScript.getRowStatusForFilter(stale, 'greenness', V),
                healthScript.HEALTH_NO_DATA_FILTER, 'Stale against its own analysis window');
            assert.strictEqual(healthScript.getRowStatusForFilter(real, 'greenness', V), 'Critical');

            // The filter and the Affected Indicators column must agree on what counted
            rows.forEach(r => {
                const affected = healthScript.getAffectedIndicators(r, V, W).types;
                ['greenness', 'nitrogen', 'water'].forEach(t => {
                    const viaFilter = healthScript.getRowStatusForFilter(r, t, V);
                    if (affected.indexOf(t) !== -1) {
                        assert.notStrictEqual(viaFilter, healthScript.HEALTH_NO_DATA_FILTER,
                            `${r.plotName}: ${t} is an affected indicator but the filter calls it No Data`);
                    }
                });
            });

            // The KPI card still separates WHY a reading was dropped, so the pie slice
            // can open those plots even though the dropdown calls them No Data.
            assert.strictEqual(healthScript.getHealthKpiBucket(suppressed, 'greenness', V, 15),
                'Excluded (In Germination Window)');
            assert.strictEqual(healthScript.getHealthKpiBucket(stale, 'greenness', V, 15), 'Excluded (Critical)');
            assert.strictEqual(healthScript.getHealthKpiBucket(real, 'greenness', V, 15), 'Critical');

            // Legacy and raw modes keep reading the raw value: contributors are V2-only
            const legacyRow = { plotName: 'L1', isHarvested: 'No', isPreGermination: 'No',
                inGerminationWindow: 'Yes', planetDate: ago(1), planetGreenness: 'high',
                sentinelDate: '-', sentinelGreenness: '-' };
            assert.notStrictEqual(healthScript.getRowStatusForFilter(legacyRow, 'greenness', 'legacy'),
                undefined, 'Legacy mode still answers from the raw reading');
        }
    },
    {
        name: 'Affected indicator COUNT filter matches the column and the severity cells',
        fn: () => {
            const V = 'cropMetricsV2';
            const W = { greenness: 15, nitrogen: 15, water: 15, germination: 30 };
            const ago = (n) => { const d = new Date(); d.setHours(0,0,0,0); d.setDate(d.getDate() - n); return d.toISOString(); };
            const mk = (n, o) => Object.assign({
                plotName: 'P' + n, isHarvested: 'No', isPreGermination: 'No', isPreGerminationV2: 'No',
                inGerminationWindow: 'No', planetV2Date: '-', sentinelV2Date: ago(1),
                sentinelVigor: 'optimal', sentinelNutrition: 'optimal', sentinelWaterStatus: 'optimal',
                planetGermination: '-', planetGermDate: '-', sentinelGermination: '-', plGermination: '-'
            }, o || {});
            const rows = [
                mk(1, { sentinelVigor: 'critical', sentinelNutrition: 'critical', sentinelWaterStatus: 'critical' }),
                mk(2, { sentinelVigor: 'critical', sentinelNutrition: 'critical' }),
                mk(3, { sentinelVigor: 'critical', sentinelNutrition: 'subOptimal' }),
                mk(4, { sentinelVigor: 'subOptimal', sentinelNutrition: 'subOptimal' }),
                mk(5),
                mk(6, { inGerminationWindow: 'Yes', sentinelVigor: 'critical',
                        planetGermination: 'needsAttention', planetGermDate: ago(1), plGermination: 'needsAttention' })
            ];
            healthScript.decorateOverallHealth(rows, V, true, W);
            const f = (vals) => healthScript.filterResultsByStatus(rows, { affectedCount: vals }, V).map(r => r.plotName);

            assert.deepStrictEqual(f(['0']), ['P5'], 'A Normal plot has nothing affected');
            assert.deepStrictEqual(f(['1']), ['P3', 'P6'],
                'One Critical beside a Sub-Optimal is 1; a germination-driven plot is also 1');
            assert.deepStrictEqual(f(['2']), ['P2', 'P4'], 'Counts across buckets, not just High Stress');
            assert.deepStrictEqual(f(['3']), ['P1']);
            assert.deepStrictEqual(f(['2', '3']), ['P1', 'P2', 'P4'], 'Multi-select ORs the counts');
            assert.deepStrictEqual(f([]), rows.map(r => r.plotName), 'Empty is All');

            // ANDs with the other columns like every filter
            assert.deepStrictEqual(
                healthScript.filterResultsByStatus(rows, { affectedCount: ['1'], overall: ['High Stress'] }, V)
                    .map(r => r.plotName), ['P3', 'P6']);

            // The count IS the number of chips, for every row
            rows.forEach(r => {
                assert.strictEqual(
                    healthScript.getRowStatusForFilter(r, 'affectedCount', V),
                    String(healthScript.getAffectedIndicators(r, V, W).types.length),
                    `${r.plotName}: filter value must equal the chip count`);
            });

            // ...and it agrees with the severity breakdown cell the plot sits in
            healthScript.getAllSeverityBreakdowns(rows, V, W).forEach(b => {
                if (b.driving === 'Optimal') return;
                [[1, b.one], [2, b.two], [3, b.three]].forEach(([n, count]) => {
                    const viaFilter = rows.filter(r =>
                        r.overallHealth === b.status &&
                        healthScript.getRowStatusForFilter(r, 'affectedCount', V) === String(n)).length;
                    assert.strictEqual(viaFilter, count,
                        `${b.status} / ${n}: panel ${count}, count filter ${viaFilter}`);
                });
            });

            // Options and labels
            assert.deepStrictEqual(healthScript.getStatusFilterOptions('affectedCount', V), ['0', '1', '2', '3']);
            assert.strictEqual(healthScript.getStatusFilterLabel('affectedCount', V), 'Affected Indicators');
            assert.strictEqual(healthScript.getStatusFilterOptionLabel('affectedCount', V, '0'), 'None (0)');
            assert.strictEqual(healthScript.getStatusFilterOptionLabel('affectedCount', V, '1'), '1 indicator');
            assert.strictEqual(healthScript.getStatusFilterOptionLabel('affectedCount', V, '2'), '2 indicators');

            // Not offered outside V2, where there is no Affected Indicators column
            assert.strictEqual(healthScript.getStatusFilterTypes('legacy', true).indexOf('affectedCount'), -1);
            assert.strictEqual(healthScript.getStatusFilterTypes('rawIndex', true).indexOf('affectedCount'), -1);
        }
    },
];

function runSuite() {
    console.log('--- Running Health Script Regression Test Cases ---');
    global.window = { healthIndicatorsDisabled: false };

    let passed = 0;
    let failed = 0;

    tests.forEach((t, index) => {
        console.log(`[Test ${index + 1}] Testing ${t.name}...`);
        try {
            t.fn();
            console.log(`✓ ${t.name} passed.`);
            passed++;
        } catch (e) {
            console.error(`❌ ${t.name} failed!`);
            throw e;
        }
    });

    const total = tests.length;
    const existingCount = Math.min(total, baselineCount);
    const newCount = Math.max(0, total - baselineCount);

    console.log('\n=============================================');
    console.log(`Regression Test Suite Result:`);
    console.log(`- Existing Test Cases: ${existingCount}`);
    console.log(`- New Test Cases: ${newCount}`);
    console.log(`- Total Executed: ${total}`);
    console.log(`- Passed: ${passed} / ${total}`);
    console.log('=============================================\n');
}

module.exports = { runSuite, tests, baselineCount };
