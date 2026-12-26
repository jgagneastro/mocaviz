import test from 'node:test';
import assert from 'node:assert/strict';
import { isRelease, connectRelease, prepareRelease } from '../mocaviz/scenes/release.js';

test('only the opted-in release frames change their initial settings', () => {
  for (const search of ['', 'embed=1', 'release=1', 'embed=0&release=1']) {
    const params = new URLSearchParams(search);
    const camera = { spinRate: 0 };
    assert.equal(isRelease(params), false);
    assert.equal(prepareRelease(params, camera), false);
    assert.equal(camera.spinRate, 0);
  }
  assert.equal(isRelease(new URLSearchParams('embed=1&lang=fr&release=1')), true);
});

test('only a MOCAdb parent may switch the current view or sample', () => {
  for (const origin of ['https://mocadb.ca', 'https://www.mocadb.ca']) {
    const actions = [];
    const notices = [];
    const parent = { postMessage: (...args) => notices.push(args) };
    let receive;
    const host = {
      parent, location: { ancestorOrigins: [origin] },
      addEventListener(type, callback) {
        assert.equal(type, 'message');
        receive = callback;
      },
    };
    connectRelease(host, x => actions.push(['space', x]), x => actions.push(['class', x]));
    assert.deepEqual(notices, [['mocadb:release-ready', origin]]);
    const data = { type: 'mocadb:release-view', setting: 'space', value: 'uvw' };
    const send = overrides => receive({ origin, source: parent, data, ...overrides });
    send({ origin: 'https://mocadb.ca.example.org' });
    send({ origin: 'http://mocadb.ca' });
    send({ source: {} });
    for (const invalid of [null, 'uvw', { ...data, type: 'other' },
      { ...data, value: 'all' }, { ...data, setting: 'confidence' }, { ...data, setting: 'url' }]) {
      send({ data: invalid });
    }
    assert.deepEqual(actions, []);
    send();
    send({ data: { ...data, value: 'xyz' } });
    for (const value of ['high', 'strong', 'all']) send({ data: { ...data, setting: 'confidence', value } });
    assert.deepEqual(actions, [['space', 'uvw'], ['space', 'xyz'], ['class', 'high'], ['class', 'strong'], ['class', 'all']]);
  }
});
