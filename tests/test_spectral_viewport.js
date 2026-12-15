const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const viewport = require('../mocaviz/static/spectral_viewport.js');

test('wavelength bounds include isolated endpoints, but exclude breaks, hidden traces and selection overlays', () => {
  const x = [0.83, null, ...Array.from({ length: 2000 }, (_, i) => 1 + i / 2000), 2.49, 3];
  const y = x.map(v => v === 3 ? NaN : 1);
  assert.deepEqual(viewport.wavelengthRange([
    { x, y }, { x: [0.5], y: [0], visible: 'legendonly' },
    { x: [10], y: [1], mode: 'markers', marker: { opacity: 0 } },
  ]), [0.83, 2.49]);
  assert.equal(viewport.wavelengthRange([{ x: [1, 2], y: [null, NaN] }]), null);
  const single = viewport.wavelengthRange([{ x: [2], y: [0] }]);
  assert.ok(single[0] < 2 && single[1] > 2);
});

test('off-centre zoom out keeps expanding to both endpoints without overshoot or drift', () => {
  const expand = viewport.expandWavelengthRange;
  assert.deepEqual(expand([1, 2], [1, 5], 1, 2), [1, 3]);
  assert.deepEqual(expand([4, 5], [1, 5], 0, 2), [3, 5]);
  assert.deepEqual(expand([2, 3], [1, 5], 0.25, 2), [1.75, 3.75]);
  for (const fraction of [0, 0.08, 0.5, 0.92, 1]) {
    for (const bounds of [[0.83, 2.49], [0.99, 2.48].map(Math.log10)]) {
      let range = bounds.map(v => v * 0.05 + (bounds[0] + bounds[1]) * 0.475);
      for (let step = 0; step < 40; step++) {
        const next = expand(range, bounds, fraction, Math.exp(0.1));
        assert.ok(next[0] <= range[0] + 1e-14 && next[1] >= range[1] - 1e-14);
        assert.ok(next[0] >= bounds[0] && next[1] <= bounds[1]);
        range = next;
      }
      assert.deepEqual(range, bounds);
    }
  }
});

test('the explorer batches wheel events and updates its limits when a comparison is hidden', () => {
  const frames = [];
  const updates = [];
  const axis = { type: 'linear', range: [1, 1.5], minallowed: 1, maxallowed: 3 };
  const plot = {
    _fullLayout: { xaxis: axis, yaxis: {} },
    _fullData: [{ x: [1, 3], y: [-500, 500] }, { x: [1.1, 2.9], y: [1, 2] }],
  };
  const context = {
    plot, URL, document: { addEventListener() {} },
    window: { mocaSpectralViewport: viewport, location: new URL('https://example.test/spectra') },
    requestAnimationFrame: callback => frames.push(callback),
    Plotly: { relayout: (_, patch) => updates.push(patch) },
  };
  const source = readFileSync(require.resolve('../mocaviz/static/spectra.js'), 'utf8');
  runInNewContext(source + '\nspeEl["spe-plot"] = plot; speEl["spe-full-y"] = { checked: false };', context);
  const event = {
    clientX: 100, deltaY: 120, deltaMode: 0, preventDefault() {}, stopImmediatePropagation() {},
    target: { closest: () => true, getBoundingClientRect: () => ({ left: 0, width: 100 }) },
  };
  for (let i = 0; i < 20; i++) context.zoomOutSpectra(event);
  assert.equal(frames.length, 1);
  frames.shift()();
  axis.range = updates[0]['xaxis.range'];
  assert.deepEqual(axis.range, [1, 3]);
  context.zoomOutSpectra(event);
  assert.equal(frames.length, 0);
  plot._fullData[0].visible = 'legendonly';
  context.refreshSpectraWavelengthBounds();
  assert.deepEqual(Array.from(updates[1]['xaxis.range']), [1.1, 2.9]);
  assert.equal(updates[1]['xaxis.minallowed'], 1.1);
  assert.equal(updates[1]['xaxis.maxallowed'], 2.9);
});

test('automatic flux limits resist noisy intervals without removing measurements', () => {
  const x = Array.from({ length: 1000 }, (_, i) => i + 1);
  const y = x.map(i => i <= 30 ? -3000 : i > 970 ? 4000 : i / 500);
  const trace = { x, y, legendgroup: 'dense' };
  const all = { range: [1, 1000] };
  const robust = { robust: true };
  const [low, high] = viewport.visibleYRange([trace], all, {}, robust);
  assert.ok(low < 0 && low > -1 && high > 2 && high < 3);
  const full = viewport.visibleYRange([trace], all, {});
  assert.ok(full[0] < -3000 && full[1] > 4000);
  const zoom = viewport.visibleYRange([trace], { range: [967, 971] }, {}, robust);
  assert.ok(zoom[0] < 1.94 && zoom[1] > 4000);
  const sparse = { x: [1, 2], y: [10, 15], legendgroup: 'sparse' };
  const comparison = viewport.visibleYRange([trace, sparse], all, {}, robust);
  assert.ok(comparison[1] > 15 && comparison[1] < 16);
  assert.equal(y[0], -3000);
  assert.equal(y[999], 4000);
});

test('clean spectra keep their peaks, and logarithmic fitting excludes nonpositive flux', () => {
  const x = Array.from({ length: 100 }, (_, i) => i + 1);
  const y = x.map(i => i === 80 ? 1.8 : i / 100);
  const all = { range: [1, 100] };
  const robust = { robust: true };
  assert.ok(viewport.visibleYRange([{ x, y }], all, {}, robust)[1] > 1.8);
  y[79] = 1e20;
  y[13] = -1e20;
  const range = viewport.visibleYRange([{ x, y }], all, { type: 'log' }, robust);
  assert.ok(range[0] < -2 && range[0] > -3 && range[1] > 0 && range[1] < 1);
  assert.equal(viewport.visibleYRange([{ x, y: x.map(() => 0) }], all, { type: 'log' }, robust), null);
});

test('only finite visible flux inside the wavelength window determines the range', () => {
  const traces = [
    { x: [0, 1, 2, 3, 4], y: [1000, 1, 3, null, NaN] },
    { x: [1], y: [9000], visible: 'legendonly' },
    { x: [1], y: [-9000], visible: false },
    { x: [1], y: [-9000], opacity: 0 },
    { x: [1], y: [-9000], yaxis: 'y2' },
  ];
  assert.deepEqual(viewport.visibleYRange(traces, { range: [1, 4] }, {}), [0.84, 3.16]);
  assert.deepEqual(viewport.visibleYRange(traces, { range: [4, 1] }, {}), [0.84, 3.16]);
});

test('logarithmic axes use data wavelengths and produce padded log flux bounds', () => {
  const trace = { x: [0.1, 1, 2, 3, 10, 100], y: [1e10, 10, 0, -5, 100, 1e10] };
  assert.deepEqual(viewport.visibleYRange([trace], { type: 'log', range: [0, 1] }, { type: 'log' }), [0.92, 2.08]);
});

test('visible error bars contribute, but hidden errors do not', () => {
  const trace = { x: [1], y: [10], error_y: { type: 'data', visible: true, array: [2], arrayminus: [1], symmetric: false } };
  assert.deepEqual(viewport.visibleYRange([trace], { range: [0, 2] }, {}), [8.76, 12.24]);
  trace.error_y.visible = false;
  assert.deepEqual(viewport.visibleYRange([trace], { range: [0, 2] }, {}), [9.2, 10.8]);
});

test('gaps have no inferred range; flat tiny fluxes receive proportional padding', () => {
  const trace = { x: [1, 2, 3], y: [1e-20, 1e-20, null] };
  assert.equal(viewport.visibleYRange([trace], { range: [2.1, 4] }, {}), null);
  const range = viewport.visibleYRange([trace], { range: [1, 2] }, {});
  assert.ok(range[0] > 0 && range[0] < 1e-20);
  assert.ok(range[1] > 1e-20 && range[1] < 2e-20);
});

test('page-specific robust range calculation receives only the displayed window', () => {
  const result = viewport.visibleYRange([{ x: [0, 1, 2], y: [1000, 1, 3] }], { range: [1, 2] }, {}, {
    rangeForValues(values, log) {
      assert.deepEqual(values, [1, 3]);
      assert.equal(log, false);
      return [0.5, 3.5];
    },
  });
  assert.deepEqual(result, [0.5, 3.5]);
});

test('binding is idempotent, follows zoom and trace visibility, and settles without a relayout loop', async () => {
  const frames = [];
  const originalFrame = global.requestAnimationFrame;
  global.requestAnimationFrame = callback => { frames.push(callback); return frames.length; };
  try {
    const plot = new EventEmitter();
    plot._fullLayout = { xaxis: { range: [0, 3] }, yaxis: { range: [0, 100] } };
    plot._fullData = [
      { x: [0, 1, 2], y: [100, 1, 3] },
      { x: [1], y: [20] },
    ];
    const updates = [];
    const Plotly = { relayout: async (_plot, update) => {
      updates.push(update);
      plot._fullLayout.yaxis.range = update['yaxis.range'];
      plot.emit('plotly_afterplot');
    } };
    const flush = async () => {
      for (let step = 0; frames.length && step < 10; step += 1) {
        frames.shift()();
        await new Promise(resolve => setImmediate(resolve));
      }
      assert.equal(frames.length, 0, 'range updates must settle');
    };
    viewport.bind(plot, Plotly);
    viewport.bind(plot, Plotly);
    assert.equal(plot.listenerCount('plotly_afterplot'), 1);
    await flush();
    assert.ok(plot._fullLayout.yaxis.range[1] > 100);
    plot._fullLayout.xaxis.range = [1, 2];
    plot.emit('plotly_relayout', { 'xaxis.range': [1, 2] });
    await flush();
    assert.ok(plot._fullLayout.yaxis.range[1] < 22);
    plot._fullData[1].visible = 'legendonly';
    plot.emit('plotly_restyle');
    await flush();
    assert.deepEqual(plot._fullLayout.yaxis.range, [0.84, 3.16]);
    assert.equal(updates.length, 3);
    assert.ok(updates.every(update => !Object.keys(update).some(key => key.startsWith('xaxis'))));
  } finally {
    global.requestAnimationFrame = originalFrame;
  }
});
