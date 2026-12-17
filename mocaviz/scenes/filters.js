import { normalize } from './map.js?grid=2';

// Filter the complete association, regardless of which marginal is being drawn.
export const fields = [
  ['age', 'Age', 'Myr', (g) => g.age],
  ['distance', 'Distance', 'pc', (g) => g.distance],
  ['members', 'Defining members', '', (g) => g.n_defining_members],
  ['xyzShort', 'Shortest XYZ axis', 'pc', (g) => g.axes[0]],
  ['xyzLong', 'Longest XYZ axis', 'pc', (g) => g.axes[2]],
  ['uvwShort', 'Shortest UVW axis', 'km/s', (g) => g.kinematic.axes[0]],
  ['uvwLong', 'Longest UVW axis', 'km/s', (g) => g.kinematic.axes[2]],
];

function parseBound(s) {
  return s && Number.isFinite(Number(s)) && Number(s) >= 0 ? Number(s) : null;
}

export function readRanges(params) {
  const ranges = new Map();
  for (const [key] of fields) {
    const pair = params.get(key)?.split('..');
    if (pair?.length !== 2) continue;
    const bounds = pair.map(parseBound);
    if (bounds.some((v) => v !== null)) ranges.set(key, bounds);
  }
  return ranges;
}

const modes = ['include', 'exclude'];

function parseNames(text) {
  const terms = new Map();
  for (const value of text.split(/[,;\n]/)) {
    const key = normalize(value);
    if (key && !terms.has(key)) terms.set(key, value.trim());
  }
  return terms;
}

export function readNames(params) {
  return Object.fromEntries(modes.map((key) => [key, parseNames(params.getAll(key).join(','))]));
}

// Values are literal MOCAdb classifications. In particular, '?' is a
// recorded uncertainty, not a fallback for a missing association.
const flagOptions = [
  ['highly_contaminated=1', 'Highly contaminated'],
  ['suboptimal_grouping=1', 'Suboptimal grouping'],
  ['problematic_structure=1', 'Problematic structure'],
  ['uncertain_age=1', 'Uncertain age'],
  ['is_real=?', 'Uncertain (?)', 'Is real'],
  ['is_real=0', 'No (0)', 'Is real'],
  ['coeval=?', 'Uncertain (?)', 'Coeval'],
  ['coeval=0', 'No (0)', 'Coeval'],
];

export function readFlags(params) {
  const omit = new Set(params.getAll('omit').flatMap((s) => s.split(',')));
  return new Set(flagOptions.map(([key]) => key).filter((key) => omit.has(key)));
}

export function filterModels(models, ranges, names, flags) {
  const include = [...(names?.include.keys() ?? [])];
  const exclude = [...(names?.exclude.keys() ?? [])];
  if (!ranges.size && !include.length && !exclude.length && !flags?.size) return models;
  const matches = (g, terms) => {
    const id = g.key ?? normalize(g.id ?? '');
    const alias = g.alias ?? normalize(g.name ?? '');
    return terms.some((term) => id.startsWith(term) || alias.startsWith(term));
  };
  const active = fields
    .filter(([key]) => ranges.has(key))
    .map(([key, , , value]) => {
      const [lo, hi] = ranges.get(key);
      return [value, lo ?? -Infinity, hi ?? Infinity];
    });
  return models.filter(
    (g) =>
      (!flags?.size || !g.flags?.some((key) => flags.has(key))) &&
      (!include.length || matches(g, include)) &&
      (!exclude.length || !matches(g, exclude)) &&
      active.every(([value, lo, hi]) => {
        // Time changes the view. Membership of a fit-based selection stays fixed.
        const v = value(g.present ?? g);
        // A blank bound is open. Missing metadata never passes an active range.
        if (!Number.isFinite(v) || lo > hi) return false;
        // Roundoff in the smallest eigenvalue of elongated models can put a
        // 4 pc principal axis a few 1e-11 pc below its exact lower bound.
        const tolerance = Math.abs(v) * 1e-9;
        return v >= lo - tolerance && v <= hi + tolerance;
      }),
  );
}

const bins = 56;
const clamp = (x) => Math.min(1, Math.max(0, x));
const compact = (v) => Number(v.toPrecision(4));

// A log scale leaves room for nearby groups and small dispersions even in
// releases with extreme outliers. Numeric entries stay in the displayed units.
export function distribution(values) {
  const known = values.filter(Number.isFinite);
  const low = known.length ? Math.min(...known) : 0;
  const high = known.length ? Math.max(...known) : 0;
  const base = low > 0 ? low : 1;
  const offset = low > 0 ? 0 : 1;
  const span = Math.log((high + offset) / base);
  const fraction = (v) => (span ? clamp(Math.log((Math.max(v, low) + offset) / base) / span) : 0.5);
  const value = (t) => base * Math.exp(span * clamp(t)) - offset;
  const counts = Array(bins).fill(0);
  for (const v of known) counts[Math.min(bins - 1, Math.floor(fraction(v) * bins))]++;
  return { low, high, counts, fraction, value, missing: values.length - known.length };
}

export function filterPanel(params, onChange) {
  const ranges = readRanges(params);
  const names = readNames(params);
  const flags = readFlags(params);
  const count = () => flags.size + ranges.size + modes.filter((key) => names[key].size).length;
  const list = (key) => [...names[key].values()].join(', ');
  const rows = [];
  const panel = document.getElementById('filterRows');
  const badge = document.getElementById('filterBadge');
  const reset = document.getElementById('clearFilters');
  let timer;
  function commit() {
    clearTimeout(timer);
    const url = new URL(location.href);
    for (const [key] of fields) {
      const bounds = ranges.get(key);
      if (bounds) url.searchParams.set(key, bounds.join('..'));
      else url.searchParams.delete(key);
    }
    for (const key of modes) {
      if (names[key].size) url.searchParams.set(key, [...names[key].values()].join(','));
      else url.searchParams.delete(key);
    }
    if (flags.size) url.searchParams.set('omit', [...flags].join(','));
    else url.searchParams.delete('omit');
    if (url.href !== location.href) history.replaceState(null, '', url);
  }
  function changed(dragging = false) {
    const size = count();
    badge.hidden = !size;
    badge.textContent = size;
    reset.disabled = !size;
    document.getElementById('filters').classList.toggle('filtered', !!size);
    onChange(ranges, names, flags);
    if (dragging) {
      clearTimeout(timer);
      timer = setTimeout(commit, 180);
    } else commit();
  }
  const choices = document.getElementById('flagChoices');
  const selectFlags = document.getElementById('selectFlags');
  const clearFlags = document.getElementById('clearFlags');
  const checks = flagOptions.map(([key, text, field]) => {
    if (field && key.endsWith('=?')) {
      const heading = document.createElement('span');
      heading.textContent = field;
      choices.append(heading);
    }
    const label = document.createElement('label');
    if (!field) label.className = 'singleFlag';
    label.title = 'Exclude ' + key;
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('aria-label', 'Exclude ' + (field ? field + ' · ' : '') + text);
    const total = document.createElement('small');
    label.append(input, text, total);
    choices.append(label);
    input.onchange = () => {
      if (input.checked) flags.add(key);
      else flags.delete(key);
      reflectFlags();
      changed();
    };
    return { key, input, total };
  });
  function reflectFlags() {
    for (const { key, input } of checks) input.checked = flags.has(key);
    selectFlags.disabled = flags.size === checks.length;
    clearFlags.disabled = !flags.size;
  }
  selectFlags.onclick = () => {
    for (const { key } of checks) flags.add(key);
    reflectFlags();
    changed();
  };
  clearFlags.onclick = () => {
    flags.clear();
    reflectFlags();
    changed();
  };
  const controls = [];
  function reflectNames() {
    for (const { key, input, clear, buttons } of controls) {
      if (document.activeElement !== input) input.value = list(key);
      clear.disabled = !names[key].size;
      for (const button of buttons) {
        button.setAttribute('aria-pressed', String(names[key].has(normalize(button.textContent))));
      }
    }
  }
  for (const key of modes) {
    const input = document.getElementById(key);
    const row = input.closest('.nameRow');
    const clear = row.querySelector('button');
    const label = row.querySelector('label').textContent;
    const buttons = ['HURE', 'PRIS', 'CRIUS', 'THEIA'].map((value) => {
      const button = document.createElement('button');
      button.textContent = value;
      button.setAttribute('aria-label', label + ' ' + value);
      button.onclick = () => {
        const term = normalize(value);
        if (!names[key].delete(term)) {
          names[key === 'include' ? 'exclude' : 'include'].delete(term);
          names[key].set(term, value);
        }
        reflectNames();
        changed();
      };
      return button;
    });
    row.querySelector('.families').append(...buttons);
    input.oninput = () => {
      names[key] = parseNames(input.value);
      reflectNames();
      changed(true);
    };
    input.onblur = () => {
      input.value = list(key);
      commit();
    };
    input.onkeydown = (e) => {
      if (e.key === 'Enter') input.blur();
    };
    clear.onclick = () => {
      names[key].clear();
      reflectNames();
      changed();
    };
    controls.push({ key, input, clear, buttons });
  }
  reflectNames();
  for (const [key, title, unit, metric] of fields) {
    const el = document.getElementById('filterRow').content.firstElementChild.cloneNode(true);
    const rail = el.querySelector('.rail');
    const inputs = [...el.querySelectorAll('input')];
    const label = el.querySelector('strong');
    label.textContent = title;
    el.querySelector('small').textContent = unit;
    const clear = el.querySelector('button');
    clear.setAttribute('aria-label', 'Clear ' + title);
    let dist;
    function reflect(writeInputs = false) {
      const [lo, hi] = ranges.get(key) || [null, null];
      const error = lo !== null && hi !== null && lo > hi;
      el.classList.toggle('invalid', error);
      clear.disabled = !ranges.has(key);
      el.classList.toggle('bounded', !clear.disabled);
      const start = lo === null ? 0 : dist.fraction(lo);
      const end = hi === null ? 1 : dist.fraction(hi);
      rail.style.setProperty('--lo', 100 * start + '%');
      rail.style.setProperty('--hi', 100 * end + '%');
      Array.from(rail.querySelector('.bars').children).forEach((bar, i) => {
        bar.classList.toggle('outside', (i + 1) / bins < start || i / bins > end);
      });
      for (const [i, v] of [lo, hi].entries()) {
        if (writeInputs) inputs[i].value = v ?? '';
        inputs[i].setAttribute('aria-invalid', String(error));
      }
    }
    function update(pair, write, dragging = false) {
      if (pair.some((v) => v !== null)) ranges.set(key, pair);
      else ranges.delete(key);
      reflect(write);
      changed(dragging);
    }
    for (const [idx, input] of inputs.entries()) {
      const side = idx ? 'max' : 'min';
      input.id = key + '-' + side;
      input.setAttribute(
        'aria-label',
        title + ' ' + (idx ? 'maximum' : 'minimum') + (unit ? ' in ' + unit : ''),
      );
      if (key === 'members') {
        input.step = '1';
        input.inputMode = 'numeric';
      }
      input.addEventListener('input', () => {
        if (inputs.some((i) => i.validity.badInput)) return;
        const pair = inputs.map((i) => parseBound(i.value));
        update(pair, false);
      });
      input.addEventListener('change', () => reflect(true));
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') input.blur();
      });
    }
    let handle;
    function move(e) {
      const rect = rail.getBoundingClientRect();
      const t = clamp((e.clientX - rect.left) / rect.width);
      const pair = (ranges.get(key) || [null, null]).slice();
      if (e.type === 'pointerdown') {
        const left = pair[0] === null ? 0 : dist.fraction(pair[0]);
        const right = pair[1] === null ? 1 : dist.fraction(pair[1]);
        handle = t <= (left + right) / 2 ? 0 : 1;
        rail.setPointerCapture(e.pointerId);
      }
      const val = key === 'members' ? Math.round(dist.value(t)) : compact(dist.value(t));
      if (handle === 0) pair[0] = t <= 0.003 ? null : Math.min(val, pair[1] ?? Infinity);
      else pair[1] = t >= 0.997 ? null : Math.max(val, pair[0] ?? 0);
      update(pair, true, true);
    }
    rail.onpointerdown = (e) => {
      if (e.button === 0 && dist && dist.high > dist.low) move(e);
    };
    rail.onpointermove = (e) => {
      if (rail.hasPointerCapture(e.pointerId)) move(e);
    };
    rail.onlostpointercapture = commit;
    clear.onclick = () => update([null, null], true);
    panel.append(el);
    rows.push({
      reflect,
      bind(models) {
        dist = distribution(models.map(metric));
        inputs[0].placeholder = String(compact(dist.low));
        inputs[1].placeholder = String(compact(dist.high));
        label.title = dist.missing
          ? dist.missing.toLocaleString('en-US') + ' groups without this value'
          : '';
        const max = Math.max(1, ...dist.counts);
        rail.classList.toggle('constant', dist.high === dist.low);
        const bars = dist.counts.map((n) => {
          const bar = document.createElement('i');
          bar.style.height = n ? Math.max(2, Math.sqrt(n / max) * 100) + '%' : '0';
          return bar;
        });
        rail.querySelector('.bars').replaceChildren(...bars);
        reflect(true);
      },
    });
  }
  function clear() {
    ranges.clear();
    flags.clear();
    reflectFlags();
    for (const key of modes) names[key].clear();
    reflectNames();
    rows.forEach((row) => row.reflect(true));
    changed();
  }
  reset.onclick = clear;
  document.getElementById('clearEmpty').onclick = clear;
  return {
    get count() {
      return count();
    },
    bind(models, available = true) {
      document.getElementById('flagFilters').disabled = !available;
      document.getElementById('flagsUnavailable').hidden = available;
      if (!available) flags.clear();
      const counts = new Map();
      for (const g of models)
        for (const key of g.flags ?? []) counts.set(key, (counts.get(key) ?? 0) + 1);
      for (const { key, total } of checks)
        total.textContent = available ? (counts.get(key) ?? 0).toLocaleString('en-US') : '–';
      reflectFlags();
      rows.forEach((row) => row.bind(models));
      changed();
    },
  };
}
