const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');
const source = readFileSync(require.resolve('../mocaviz/static/spectra.js'), 'utf8');
const origin = 'https://dataviz.mocadb.ca';
const publicData = {moca_specid: 7, rows: [{lam: 1.1, sp: 3}]};
const empty = id => ({moca_specid: id, metadata: {moca_specid: id}, rows: []});

function viewer(reply, site = origin) {
  const requests = [];
  const context = {
    URL, location: {origin:site}, document: {addEventListener() {}},
    window: {location: new URL(site + '/spectra')},
    fetch: async (url, opts) => {
      requests.push({url, opts});
      return {ok: true, json: () => reply};
    },
  };
  runInNewContext(source, context);
  const load = (spectra, opts = {}) => context.resolveReportSpectra(
    {spectra, source: 'MOCAdb', cache: {hit:true}, ...opts},
    new URLSearchParams({hide_ignored:'1', other:'not-for-forwarding'}), 0);
  return {requests, load};
}

test('public spectra load without a report request or permission prompt', async () => {
  const {load, requests} = viewer();
  const result = await load([publicData]);
  assert.equal(requests.length, 0);
  assert.equal(result.spectra[0], publicData);
  assert.equal(result.missing.length, 0);
  assert.equal(result.cache.hit, true);
});

test('missing IDs keep the public comparison and offer one login without empty downloads', async () => {
  const {load, requests} = viewer({access: 'sign-in'});
  const result = await load([empty(11), publicData, empty(14)]);
  assert.equal(requests.length, 1);
  assert.equal(result.spectra.length, 1);
  assert.equal(result.spectra[0], publicData);
  assert.equal(result.missing.length, 2);
  assert.ok(result.missing.every(item => item.reason === 'sign-in'));
  assert.equal(result.meta.specid_count, 1);
});

test('only the identical ID can fill a gap, with no shared cache or connection parameters', async () => {
  const privateData = {moca_specid: 11, rows:[{lam:1.3, sp:1.9}]};
  const {load, requests} = viewer({access:'report', spectrum:privateData});
  const result = await load([empty(11),publicData,empty(14)], {meta:{bins_per_micron:150}});
  assert.equal(requests[0].url.href, 'https://mocadb.ca/api/reports/spectra/11?hide_ignored=1&bins=150');
  assert.equal(requests[0].opts.cache, 'no-store');
  assert.equal(requests[0].opts.credentials, 'include');
  assert.equal(requests[0].opts.referrerPolicy, 'no-referrer');
  assert.equal(requests[0].opts.redirect, 'error');
  assert.equal(result.spectra[0], privateData);
  assert.equal(result.spectra[1], publicData);
  assert.equal(result.meta.row_count, 2);
  assert.equal(result.cache.hit, false);
  assert.equal(result.missing[0].id, 14);
});

test('filters, mock runs and local pages do not request private data', async () => {
  const local=viewer(null,'http://127.0.0.1:8050');
  await local.load([empty(11)]);
  assert.equal(local.requests.length, 0);
  const {load,requests} = viewer();
  await load([empty(11)], {source:'mock'});
  const filtered=await load([{...empty(11),metadata:{moca_oid:15}}]);
  assert.equal(filtered.missing[0].reason, 'filter');
  assert.equal(requests.length, 0);
});
