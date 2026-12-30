const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');

const source = readFileSync(require.resolve('../mocaviz/static/spectral_typing.js'), 'utf8');

function viewer(rows) {
  const entries = rows.map((row, i) => ({
    grid: 'field', moca_specid: i + 1, spectral_type_number: 10 + i, ...row,
  }));
  const context = {
    URL, entries,
    document: {addEventListener() {}, currentScript: {src: 'http://localhost/static/spectral_typing.js'}},
  };
  runInNewContext(source + '\nsptState.comparePayload = {entries};', context);
  return context;
}

test('a single overlap exclusion cannot win or create a low point on the log plot', () => {
  const v = viewer([
    {reduced_chi2: null, chi2_eligible: false},
    {reduced_chi2: 2.3, chi2_eligible: true},
    {reduced_chi2: 4.1, chi2_eligible: true},
  ]);
  assert.equal(v.bestGlobalStandardEntry(), v.entries[1]);
  assert.equal(v.bestIndexForGrid('field'), 1);
  assert.deepEqual(Array.from(v.globalChi2Ranking(), r => r.localIndex), [1, 2]);
  assert.deepEqual(Array.from(v.adjustedChiEntries(v.entries), e => e.reduced_chi2), [2.3, 4.1]);
  assert.equal(v.entries[0].reduced_chi2, null);

  // An explicit URL selection may still display the excluded spectrum for inspection.
  runInNewContext("sptState.initialGridParam = 'field'; sptState.initialGridIndexParam = 0;", v);
  v.chooseGridAndIndexAfterCompute();
  assert.equal(v.currentSpectralEntry(), v.entries[0]);
});

test('no best standard or plot points when every score is missing or excluded', () => {
  const v = viewer([
    {reduced_chi2: null}, {reduced_chi2: ' '}, {}, {reduced_chi2: NaN},
    {reduced_chi2: 0.1, chi2_eligible: false}, {reduced_chi2: false}, {reduced_chi2: -1},
  ]);
  assert.equal(v.bestGlobalStandardEntry(), null);
  assert.equal(v.globalChi2Ranking().length, 0);
  assert.equal(v.adjustedChiEntries(v.entries).length, 0);
});

test('a measured zero can win and has a display floor without changing the raw score', () => {
  const v = viewer([{reduced_chi2: null}, {reduced_chi2: 0}, {reduced_chi2: 3}]);
  assert.equal(v.bestGlobalStandardEntry(), v.entries[1]);
  const point = v.adjustedChiEntries(v.entries)[0];
  assert.equal(point.reduced_chi2, 0.3);
  assert.equal(point.rawChi2, 0);
  assert.equal(v.entries[1].reduced_chi2, 0);
});

test('positive scores retain their exact values even when separated by several decades', () => {
  const v = viewer([{reduced_chi2: 0.002}, {reduced_chi2: 4}]);
  assert.equal(v.adjustedChiEntries(v.entries)[0].reduced_chi2, 0.002);
});

test('a wide range of scores has readable log ticks on initial display and zoom', () => {
  const v = viewer([]);
  const ticks = v.logTickSpecForRange([-11.86, 2.42]);
  assert.deepEqual(Array.from(ticks.tickvals), [-10, -8, -6, -4, -2, 0, 2].map(e => 10 ** e));
  assert.equal(ticks.ticktext[0], '10<sup>−10</sup>');
  assert.equal(ticks.ticktext[5], '1');
  assert.ok(v.logTickSpecForRange([0, 1]).tickvals.includes(3));
});

test('low overlap has a marked diagnostic score but cannot win or enter a grid curve', () => {
  const v = viewer([
    {reduced_chi2: null, diagnostic_reduced_chi2: 0.25, chi2_eligible: false,
      chi2_exclusion_reason: 'insufficient_log_wavelength_overlap',
      log_wavelength_overlap_percent: 22, chi2_n_bins: 14, chi2_dof: 12},
    {reduced_chi2: 2, chi2_eligible: true},
  ]);
  assert.equal(v.bestGlobalStandardEntry(), v.entries[1]);
  assert.equal(v.globalChi2Ranking().length, 1);
  assert.equal(v.lowOverlapChi2(v.entries[0]), 0.25);
  runInNewContext(`
    sptEl['spt-deredden'] = sptEl['spt-cloud'] = {checked: false};
    sptEl['spt-chi2-plot'] = {on() {}};
    window = {mocaSpectralViewport: {bind() {}}};
    Plotly = {react(el, traces) { globalThis.traces = traces; }};
    plotConfig = () => ({});
    sptState.comparePayload.meta = {specids: [5], min_log_wavelength_overlap_percent: 30};
    renderChi2Plot(sptState.comparePayload, entries[0]);
  `, v);
  const diagnostic = v.traces.find(t => t.marker?.symbol === 'x');
  assert.equal(diagnostic.y[0], 0.25);
  assert.equal(diagnostic.customdata[0][1], 0);
  assert.deepEqual(Array.from(v.traces.find(t => t.mode === 'lines').x), [11]);
  const label = v.metricAnnotation(v.entries[0]).text;
  assert.match(label, /0\.25/);
  assert.match(label, /unranked/);
  const exported = v.spectralTypingExportRows().find(row => row.standard_specid === 1);
  assert.equal(exported.reduced_chi2, '');
  assert.equal(exported.diagnostic_reduced_chi2, 0.25);
  assert.equal(exported.chi2_eligible, false);
  assert.equal(exported.chi2_dof, 12);
});

test('local slider indices count excluded standards in their original grids', () => {
  const v = viewer([
    {grid: 'field', reduced_chi2: 3},
    {grid: 'very low gravity', reduced_chi2: null},
    {grid: 'field', reduced_chi2: '2.5'},
    {grid: 'very low gravity', reduced_chi2: 2},
  ]);
  v.chooseGridAndIndexAfterCompute();
  assert.equal(v.currentSpectralEntry(), v.entries[3]);
  assert.equal(v.bestIndexForGrid('field'), 1);
  assert.equal(v.bestIndexForGrid('very low gravity'), 1);
});
