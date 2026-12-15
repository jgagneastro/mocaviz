(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.mocaSpectralViewport = api;
})(typeof globalThis === 'undefined' ? this : globalThis, function () {
  'use strict';

  const finite = value => value !== null && value !== '' && Number.isFinite(Number(value));
  const bindings = new WeakMap();

  function visibleTrace(trace) {
    return trace.visible !== false && trace.visible !== 'legendonly' && trace.opacity !== 0
      && !(trace.mode === 'markers' && trace.marker?.opacity === 0)
      && (!trace.xaxis || trace.xaxis === 'x') && (!trace.yaxis || trace.yaxis === 'y');
  }

  // Never trim or pad wavelengths. A real gap between orders stays in the trace.
  function wavelengthRange(traces) {
    let low = Infinity;
    let high = -Infinity;
    for (const trace of traces) {
      if (!visibleTrace(trace)) continue;
      const n = Math.min(trace.x?.length || 0, trace.y?.length || 0);
      for (let i = 0; i < n; i++) {
        const x = Number(trace.x[i]);
        if (!(x > 0) || !Number.isFinite(x) || !finite(trace.y[i])) continue;
        low = Math.min(low, x);
        high = Math.max(high, x);
      }
    }
    if (low > high) return null;
    // Plotly needs two distinct bounds even for a single measurement.
    return low === high ? [low * (1 - 1e-6), high * (1 + 1e-6)] : [low, high];
  }

  // Work in axis coordinates for both linear and log wavelengths. When one
  // edge hits the data limit, spend the rest of the zoom on the other edge.
  function expandWavelengthRange(range, bounds, fraction, factor) {
    const [min, max] = bounds;
    const width = (range[1] - range[0]) * factor;
    if (width >= max - min) return [min, max];
    const left = range[0] - (width - (range[1] - range[0])) * fraction;
    if (left <= min) return [min, min + width];
    if (left + width >= max) return [max - width, max];
    return [left, left + width];
  }

  function fluxRange(values, log, options) {
    const custom = options.rangeForValues?.(values, log);
    if (custom) return custom;
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < values.length; i++) {
      const scaled = log ? Math.log10(values[i]) : values[i];
      values[i] = scaled;
      min = Math.min(min, scaled);
      max = Math.max(max, scaled);
    }
    // Noisy intervals can occupy many pixels. Limit only extreme tails,
    // in displayed units, and retain the extrema of small zoom windows.
    if (options.robust && values.length >= 20) {
      values.sort((a, b) => a - b);
      const trim = Math.floor(values.length * 0.05);
      const lo = values[trim];
      const hi = values[values.length - 1 - trim];
      const width = hi - lo;
      if (min < lo - 1.5 * width) min = lo - 0.12 * width;
      if (max > hi + 1.5 * width) max = hi + 0.12 * width;
    }
    const fraction = options.padFraction ?? 0.08;
    const pad = log
      ? Math.max(0.015, (max - min) * fraction)
      : Math.max((max - min) * fraction, Math.abs(max || min || 1) * (max === min ? fraction : 1e-6));
    return [min - pad, max + pad];
  }

  // Axis ranges use log10 coordinates in Plotly; trace samples remain in data units.
  function visibleYRange(traces, xaxis, yaxis, options = {}) {
    if (!xaxis?.range?.every(finite)) return null;
    const xRange = xaxis.range.map(value => xaxis.type === 'log' ? 10 ** value : Number(value));
    let low = Math.min(...xRange);
    let high = Math.max(...xRange);
    // Include the endpoints even when a log round-trip changes their last bit.
    if (xaxis.type === 'log') {
      low *= 1 - 4 * Number.EPSILON;
      high *= 1 + 4 * Number.EPSILON;
    }
    const log = yaxis?.type === 'log';
    const groups = new Map();
    for (const trace of traces || []) {
      if (!visibleTrace(trace)) continue;
      // Fit each spectrum independently so a dense trace cannot obscure a sparse one.
      const key = options.robust ? trace.legendgroup || trace : null;
      if (!groups.has(key)) groups.set(key, []);
      const values = groups.get(key);
      const add = value => {
        if (finite(value) && (!log || Number(value) > 0)) values.push(Number(value));
      };
      const error = trace.error_y;
      for (let index = 0; index < Math.min(trace.x?.length || 0, trace.y?.length || 0); index += 1) {
        const x = trace.x[index];
        const y = trace.y[index];
        if (!finite(x) || !finite(y) || x < low || x > high) continue;
        add(y);
        if (error?.visible && error.type === 'data') {
          const plus = error.array?.[index] ?? error.value;
          const minus = error.symmetric === false ? (error.arrayminus?.[index] ?? error.valueminus) : plus;
          if (finite(plus) && plus >= 0) add(Number(y) + Number(plus));
          if (finite(minus) && minus >= 0) add(Number(y) - Number(minus));
        }
      }
    }
    let min = Infinity;
    let max = -Infinity;
    for (const values of groups.values()) {
      if (!values.length) continue;
      const [bottom, top] = fluxRange(values, log, options);
      min = Math.min(min, bottom);
      max = Math.max(max, top);
    }
    // In an empty wavelength gap retain the last valid range, never invent flux.
    return min <= max ? [min, max] : null;
  }

  function sameRange(left, right) {
    if (!left || !right) return false;
    const tolerance = Math.max(...right.map(Math.abs), Math.abs(right[1] - right[0]), 1e-300) * 1e-10;
    return left.length === 2 && left.every((value, index) => Math.abs(value - right[index]) <= tolerance);
  }

  function bind(plot, Plotly, options = {}) {
    if (!plot || typeof plot.on !== 'function') return;
    const existing = bindings.get(plot);
    if (existing) {
      existing.options = options;
      existing.schedule();
      return;
    }
    const state = { options, frame: null, updating: false };
    const schedule = () => {
      if (state.frame !== null) return;
      state.frame = requestAnimationFrame(() => {
        state.frame = null;
        if (state.updating) return;
        const layout = plot._fullLayout;
        if (!layout) return;
        const range = visibleYRange(plot._fullData || plot.data, layout.xaxis, layout.yaxis, state.options);
        if (!range || sameRange(layout.yaxis?.range, range)) return;
        state.updating = true;
        Promise.resolve().then(() => Plotly.relayout(plot, {
          'yaxis.autorange': false,
          'yaxis.range': range,
          ...(state.options.yTicks?.(range) || {}),
        })).then(() => {
          state.updating = false;
          // Catch a newer zoom/render that arrived while relayout was running.
          schedule();
        }).catch(error => {
          state.updating = false;
          console.warn('Unable to fit the visible spectral flux range', error);
        });
      });
    };
    state.schedule = schedule;
    bindings.set(plot, state);
    plot.on('plotly_afterplot', schedule);
    plot.on('plotly_relayout', schedule);
    plot.on('plotly_restyle', schedule);
    schedule();
  }

  return Object.freeze({ bind, visibleYRange, wavelengthRange, expandWavelengthRange });
});
