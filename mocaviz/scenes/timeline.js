import { blockAt, localEpoch, width, limitMyr, StarBlocks, orbitArc } from './paths.js';
import { MODEL_STRIDE } from './orbits.js';
import { beginMotion, endMotion, sampleModels, sampleStars } from './evolve.js';

const $ = (id) => document.getElementById(id);
const input = (g) => ({
  id: g.id,
  kernels: g.kernels,
  cross: g.cross,
  kinematic: { kernels: g.kinematic.kernels },
});

// Fitted ages are in Myr before the present. A longer single-group
// traceback can cover old populations beyond the full catalogue's horizon.
export function birthTarget(group, set, href) {
  if (!Number.isFinite(group?.age) || group.age <= 0) return null;
  const time = -group.age;
  if (group.age <= limitMyr) return { time };
  const url = new URL(href);
  url.pathname = '/traceback'; url.searchParams.delete('embed');
  url.search = new URLSearchParams({
    set,
    stage: group.id,
    space: group.space,
    time,
    past: Math.ceil(group.age + 5),
    follow: 1,
  });
  return { time, link: url.href };
}

// Include an exact landing or a step past the target, but never a departure.
export function crossesEpoch(from, to, epoch = 0) {
  return (
    Number.isFinite(from) &&
    Number.isFinite(to) &&
    ((from < epoch && to >= epoch) || (from > epoch && to <= epoch))
  );
}

export function crossesBirth(from, to, age) {
  return Number.isFinite(age) && age > 0 && crossesEpoch(from, to, -age);
}

function timedNotice(element) {
  let timer;
  function clear() {
    clearTimeout(timer);
    element.textContent = '';
  }
  function show(text) {
    clearTimeout(timer);
    // Reversing across the same date extends the notice without blinking.
    for (const fade of element.getAnimations()) fade.currentTime = 180;
    element.textContent = text;
    timer = setTimeout(clear, 2200);
  }
  return { clear, show };
}

export function currentEpochNotice(element) {
  const notice = timedNotice(element);
  return {
    clear: notice.clear,
    check(from, to) {
      if (crossesEpoch(from, to)) notice.show('Current epoch · 0 Myr');
    },
  };
}

export function birthPosition(age, span) {
  if (!Number.isFinite(age) || age <= 0 || age > span) return null;
  return 50 * (1 - age / span);
}

// Keep the full catalogue and individual member integrations independent.
// A long catalogue seek must not delay a request for the selected stars.
export function timeline({ state, loadMembers, showStars, schedule, refresh, bookmark }) {
  const button = $('time'),
    panel = $('timeline'),
    play = $('playTime'),
    birth = $('timeBirth'),
    guide = $('birthGuide'),
    mark = $('birthMark'),
    birthNotice = timedNotice($('birthNotice')),
    present = currentEpochNotice($('presentNotice')),
    older = $('birthTraceback'),
    scrub = $('epoch'),
    range = $('timeWindow'),
    note = $('timeNote');
  const blocks = new Map(),
    jobs = new Map(),
    requested = new Set();
  let arc = null,
    arcId = 0;
  let worker,
    members,
    set,
    target = null,
    progress = 0,
    playing = false,
    enabled = false,
    direction = 1;
  // t is the requested instant. Keep the last complete frame on screen
  // while a worker is preparing a distant block.
  let t = 0,
    shown = 0,
    at = localEpoch(0),
    last = null,
    drawn = null,
    priorSelection = null;
  const active = () => !!state.all[0]?.present;
  function sync() {
    const edge = direction * t >= limitMyr;
    const text = playing ? 'Pause time' : edge ? 'Play in reverse' : 'Play time';
    button.setAttribute('aria-pressed', String(playing));
    button.title = text + ' (Enter)';
    play.title = text + ' (Enter)';
    play.setAttribute('aria-label', text);
    play.querySelector('use').setAttribute('href', playing ? '#pauseIcon' : '#playIcon');
    $('timeDirection').classList.toggle('past', direction < 0);
    $('timeDirection').title =
      direction > 0 ? 'Forward · switch to the past' : 'Backward · switch to the future';
    $('timeDirection').setAttribute('aria-label', $('timeDirection').title);
    $('timeDirection').setAttribute('aria-pressed', String(direction < 0));
    panel.hidden = !enabled;
    $('map').classList.toggle('timing', enabled);
    $('fitAge').textContent = active() ? 'Fit age' : 'Age';
    $('filterEpoch').hidden = !active();
    last = null;
    schedule();
  }

  function setRange(value) {
    range.value = String(value);
    scrub.min = String(-value);
    scrub.max = String(value);
  }
  let crossingFrom = null,
    birthFrom = null;
  function change(value, travel = false) {
    // Loading a bookmark, pressing Now or resizing the range is not playback.
    birthFrom = crossingFrom = travel ? shown : null;
    if (!travel) {
      birthNotice.clear();
      present.clear();
    }
    t = Math.max(-limitMyr, Math.min(limitMyr, value));
    if (Math.abs(t) > Number(range.value)) setRange(limitMyr);
    const text = (t < -0.005 ? '−' : t > 0.005 ? '+' : '') + Math.abs(t).toFixed(2) + ' Myr';
    $('timeValue').textContent = text;
    scrub.value = String(t);
    scrub.setAttribute('aria-valuetext', text);
    scrub.style.setProperty('--time', 50 + (50 * t) / Number(range.value) + '%');
  }

  function update(value) {
    const tracks = blocks.get(blockAt(value));
    if (!tracks || (drawn === value && priorSelection === state.selected)) return;
    if (!active()) {
      beginMotion(state.all);
      $('fitAge').textContent = 'Fit age';
      $('filterEpoch').hidden = false;
    }
    shown = drawn = value;
    at = localEpoch(shown);
    sampleModels(state.groups, state.selected, tracks, at);
    if (value === t) {
      present.check(crossingFrom, shown);
      const group = state.selected;
      if (priorSelection === group && crossesBirth(birthFrom, shown, group?.age))
        birthNotice.show(group.id + ' · Birth at −' + Number(group.age.toFixed(2)) + ' Myr');
      birthFrom = crossingFrom = null;
    }
    priorSelection = state.selected;
    refresh();
  }

  function bind() {
    if (!enabled) return;
    drawn = null;
    update(blocks.has(blockAt(t)) ? t : shown);
    sync();
  }

  function request(index) {
    if (target === index) return;
    target = index;
    progress = 0;
    const message = { kind: 'catalogue', index };
    if (!worker) {
      const instance = (worker = new Worker('/scene-assets/paths.js', { type: 'module' }));
      instance.onerror = () => {
        if (worker === instance) fail('Check the local cache.');
      };
      instance.onmessage = ({ data }) => {
        if (instance !== worker) return;
        if (data.kind === 'arc') {
          // A selection change or a long seek can overtake a worker reply.
          if (arc?.id !== data.id || !arc.models.has(data.index)) return;
          if (data.error) {
            console.warn('Orbit segment unavailable', data.error);
            return;
          }
          arc.models.set(data.index, data.tracks);
          arc.time = null;
          schedule();
          return;
        }
        if (data.error) return fail(data.error);
        if (data.target === target) progress = Math.abs(data.index) * width;
        if (data.tracks) {
          blocks.set(data.index, data.tracks);
          // Retain the present, the visible frame and one adjacent block.
          for (const key of blocks.keys()) {
            if (blocks.size <= 3) break;
            if (key !== 0 && key !== blockAt(shown) && key !== data.index) blocks.delete(key);
          }
          if (data.index === target) target = null;
        }
        if (enabled) schedule();
      };
      message.rows = state.rows.map(input);
    }
    worker.postMessage(message);
  }

  // Reuse the catalogue block at the epoch actually on screen. Keep
  // small slices for the selection only, independent of stellar visibility.
  function orbit(span) {
    const g = state.selected;
    if (!enabled || !g?.present || !span) return (arc = null);
    if (arc?.row !== g) arc = { row: g, id: ++arcId, models: new Map() };
    if (arc.time === shown && arc.span === span) return arc;
    const first = blockAt(shown + span),
      last = blockAt(shown - span);
    for (const key of arc.models.keys()) if (key < first || key > last) arc.models.delete(key);
    for (let index = first; index <= last; index++) {
      if (arc.models.get(index)) continue;
      const tracks = blocks.get(index);
      if (tracks) {
        arc.models.set(index, tracks.slice(g.index, g.index + g.kernels.length * MODEL_STRIDE));
      } else if (!arc.models.has(index)) {
        arc.models.set(index, null);
        worker.postMessage({
          kind: 'arc',
          id: arc.id,
          index,
          first: g.index / MODEL_STRIDE,
          count: g.kernels.length,
        });
      }
    }
    arc.time = shown;
    arc.span = span;
    arc.past = orbitArc(arc, shown, g.space, span, -1);
    arc.future = orbitArc(arc, shown, g.space, span, 1);
    return arc;
  }

  function restore() {
    arc = null;
    enabled = playing = false;
    request(null);
    stopOtherJobs();
    if (active()) endMotion(state.all);
    change(0);
    shown = 0;
    direction = 1;
    drawn = null;
    priorSelection = null;
    bookmark('time', null);
    sync();
    refresh(true);
  }

  function dispose() {
    worker?.terminate();
    members?.terminate();
    worker = members = target = null;
    jobs.clear();
    requested.clear();
    blocks.clear();
  }
  function fail(message) {
    restore();
    dispose();
    $('status').hidden = false;
    $('status').textContent = 'Could not integrate orbits. ' + message;
    setTimeout(() => {
      if ($('status').textContent.startsWith('Could not integrate')) $('status').hidden = true;
    }, 5500);
  }

  // A brief hover at a distant epoch should not leave a gigayear of
  // background work queued after the pointer moves away.
  function stopOtherJobs(visible = false) {
    for (const job of requested) {
      if (
        visible &&
        (job.id === state.selected?.id || job.id === state.hover?.id || job.id === state.auto?.id)
      )
        continue;
      requested.delete(job);
      if (job.sent) members.postMessage({ kind: 'suspend', id: job.id });
      job.target = null;
    }
  }
  function send(job) {
    if (job.target == null || !job.stars || job.error) return;
    if (!members) {
      const instance = (members = new Worker('/scene-assets/paths.js', { type: 'module' }));
      instance.onerror = () => {
        if (members === instance) fail('Could not start the stellar integrator.');
      };
      instance.onmessage = ({ data }) => {
        if (instance !== members) return;
        const item = jobs.get(data.id);
        if (data.error) item.error = data.error;
        else item.tracks.set(data.index, data.tracks);
        schedule();
      };
    }
    const message = { kind: 'stars', id: job.id, index: job.target };
    if (!job.sent) {
      // Only the initial positions go to the integrator, never measured UVW.
      Object.assign(message, { key: set + '/' + job.id, row: input(job.row), entries: job.entries });
      job.sent = true;
      job.entries = null;
    }
    members.postMessage(message);
  }
  function jobFor(g, index) {
    let job = jobs.get(g.id);
    if (!job) {
      const row = state.rows.find((r) => r.id === g.id);
      job = {
        id: g.id,
        row,
        tracks: new StarBlocks((error) => {
          if (error) job.error = error;
          schedule();
        }),
      };
      jobs.set(g.id, job);
      loadMembers(row)
        .then((rows) => {
          if (jobs.get(g.id) !== job) return;
          if (rows.length !== row.n) throw Error('Member count mismatch');
          job.entries = rows.map(([name, x, y, z]) => [name, x, y, z]);
          job.stars = rows.map(([name]) => ({ name, pos: [0, 0, 0] }));
          send(job);
        })
        .catch((error) => {
          job.error = error.message;
          schedule();
        });
    }
    if (job.target !== index) {
      requested.add(job);
      job.target = index;
      send(job);
    }
    return job;
  }

  function start(playNow, value = 0) {
    if (button.hidden || button.disabled) return;
    enabled = true;
    playing = playNow;
    change(value);
    sync();
    try {
      if (!blocks.has(blockAt(t))) request(blockAt(t));
      bind();
    } catch (error) {
      fail(error.message);
    }
  }

  function recordTime() {
    bookmark('time', String(Number(t.toFixed(4))));
  }
  function pause(save = true) {
    playing = false;
    if (save) recordTime();
    sync();
  }
  function toggle() {
    if (!enabled) return start(true);
    if (playing) return pause();
    if (direction * t >= limitMyr) direction *= -1;
    playing = true;
    sync();
  }

  let birthGroup, birthSpan;
  function updateBirth() {
    const group = state.selected;
    const span = Number(range.value);
    if (birthGroup === group && birthSpan === span) return;
    if (birthGroup !== group) birthNotice.clear();
    birthGroup = group;
    birthSpan = span;
    const target = birthTarget(group, $('sets').value, location.href);
    const position = birthPosition(group?.age, span);
    guide.hidden = position === null;
    if (!guide.hidden) {
      guide.style.setProperty('--birth', position + '%');
      $('birthEpoch').textContent = '−' + Number(group.age.toFixed(2)) + ' Myr';
      mark.title = group.id + ' · Birth ' + group.age + ' Myr ago';
      mark.setAttribute('aria-label', mark.title);
    }
    birth.hidden = !group || !!target?.link;
    birth.disabled = !target;
    birth.title = target
      ? 'Pause at ' + group.id + ' formation · ' + group.age + ' Myr ago'
      : 'Age unknown';
    older.hidden = !target?.link;
    if (target?.link) {
      older.href = target.link;
      older.title = group.id + ' formed ' + group.age + ' Myr ago. Open its longer orbit in Traceback.';
    } else older.removeAttribute('href');
  }

  function tick(now) {
    if (!enabled) return;
    const selected = showStars() && state.selected?.nXYZ ? state.selected : null;
    stopOtherJobs(showStars());
    const index = blockAt(t);
    const ready = blocks.has(index);
    const ahead =
      playing && ready
        ? blockAt(Math.max(-limitMyr, Math.min(limitMyr, t + (direction * width) / 2)))
        : index;
    request(!ready ? index : blocks.has(ahead) ? null : ahead);
    const job = selected && jobFor(selected, ahead);
    const pending = job && !job.error && !job.tracks.get(index);
    if (job && !pending && ahead !== index) job.tracks.get(ahead);
    if (!ready || pending) last = null;
    else if (playing) {
      if (last !== null)
        change(t + (direction * Number($('timeSpeed').value) * Math.min(150, now - last)) / 1000, true);
      last = now;
      if (direction * t >= limitMyr) pause();
      else schedule();
    }
    updateBirth();
    const available = blocks.has(blockAt(t));
    update(available ? t : shown);
    const status = !available
      ? progress
        ? 'Integrating · ' + progress + ' Myr'
        : 'Integrating orbits…'
      : pending
        ? 'Stellar orbits…'
        : state.selected
          ? 'Following ' + state.selected.id
          : 'Sun frame';
    if (note.textContent !== status) note.textContent = status;
    note.classList.toggle('pending', !available || !!pending);
  }

  function action(element, fn) {
    element.onclick = () => {
      fn();
      $('view').focus({ preventScroll: true });
    };
  }
  action(button, toggle);
  action(play, toggle);
  action($('timeDirection'), () => {
    direction *= -1;
    sync();
  });
  function seekBirth() {
    const target = birthTarget(state.selected, $('sets').value, location.href);
    if (!target || target.link) return;
    change(target.time);
    // A direct jump announces Birth only, even from a future date.
    birthFrom = shown;
    pause();
  }
  action(birth, seekBirth);
  action(mark, seekBirth);
  older.onclick = () => pause();
  action($('timeNow'), () => {
    change(0);
    pause();
  });
  action($('exitTime'), restore);
  scrub.oninput = () => {
    change(Number(scrub.value), true);
    pause(false);
  };
  scrub.onpointerdown = () => {
    if (playing) pause();
  };
  scrub.onchange = () => {
    recordTime();
    scrub.blur();
  };
  range.onchange = () => {
    const span = Number(range.value);
    setRange(span);
    change(Math.max(-span, Math.min(span, t)));
    pause();
    range.blur();
  };
  $('timeSpeed').onchange = () => $('timeSpeed').blur();

  return {
    active,
    toggle,
    orbit,
    tick,
    bind,
    get moving() {
      return enabled && playing;
    },
    get epoch() {
      return shown;
    },
    stars(g, visible = true) {
      const index = blockAt(shown);
      // Rendering the preceding frame must not cancel a seek or prefetch.
      const job = !visible || g === state.selected || shown !== t ? jobs.get(g.id) : jobFor(g, index);
      const tracks = job?.tracks.get(index);
      return tracks ? sampleStars(job.stars, tracks, at, g.space === 'uvw') : null;
    },
    memberStatus(g) {
      const job = jobs.get(g.id);
      if (job?.error) return 'Orbit data unavailable';
      if (!job?.tracks.get(blockAt(shown))) return 'Computing stellar orbits…';
      return '';
    },
    suspend() {
      last = null;
    },
    invalidate() {
      drawn = null;
    },
    attach(key, initialTime) {
      if (enabled) restore();
      dispose();
      set = key;
      button.hidden = !state.rows.every((g) => g.cross?.length === g.kernels.length);
      button.disabled = false;
      $('timeHelp').hidden = button.hidden;
      $('trail').closest('label').hidden = button.hidden;
      if (initialTime != null && Number.isFinite(Number(initialTime)))
        start(false, Number(initialTime));
    },
  };
}
