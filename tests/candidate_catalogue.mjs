import test from 'node:test';
import assert from 'node:assert/strict';
import {decode} from '../mocaviz/scenes/candidates.js';

function packet(rows) {
  const head = new TextEncoder().encode(JSON.stringify({version:1,model:32,hosts:['A','B']}));
  const size = (head.length+3)&~3;
  const data = new ArrayBuffer(4+size+32*rows.length);
  new DataView(data).setUint32(0,size,true);
  const text = new Uint8Array(data,4,size);
  text.fill(32);
  text.set(head);
  for (const [i,[oid,host,flags]] of rows.entries()) {
    const offset=4+size+32*i;
    new Uint32Array(data,offset,2).set([oid,host | (flags<<16)]);
    new Float32Array(data,offset+8,6).set([oid,1,2,3,4,5]);
  }
  return data;
}

test('older snapshots omit held pilots from either population without shifting XYZ or RV flags',()=>{
  const valid = [[111,1,7],[222,0,4]];
  const current = packet(valid);
  const expected = decode(current);
  assert.equal(expected.u.buffer,current);
  assert.deepEqual(expected.indices,[[8],[0]]);
  assert.deepEqual(expected.stats,[[1,0,0,0,0],[0,1,0,1,0]]);
  const heldA=[6388426,0,5], heldB=[6388432,1,6];
  for (const records of [[heldA,...valid,heldB],[valid[0],heldB,heldA,valid[1]], [heldA,...valid]]) {
    const old=packet(records);
    const actual=decode(old);
    assert.deepEqual(actual,expected);
    assert.deepEqual(decode(old),expected);
  }
  assert.deepEqual(decode(packet([heldA,heldB])),decode(packet([])));
});
