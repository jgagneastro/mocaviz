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

import {projectCensus} from '../mocaviz/scenes/candidates.js';

function censusPacket() {
  const meta={version:2,model:32,hosts:['A','B'],census:'2026-12-20',record:'1',sample:'new'};
  const head=new TextEncoder().encode(JSON.stringify(meta));
  const size=(head.length+3)&~3;
  const bytes=new ArrayBuffer(4+size+48*4);
  new DataView(bytes).setUint32(0,size,true);
  const words=new Uint32Array(bytes,4+size);
  const text=new Uint8Array(bytes,4,size);
  text.fill(32);text.set(head);
  const stars=new Float32Array(bytes,4+size);
  for(const [i,flags] of [7,4,3,1].entries()){
    const j=i*12;
    words[j]=i+1;
    words[j+1]=(i%2)|(flags<<16)|((i%3)<<24);
    stars.set([1,0,0, 0,.25,-.125, flags&2?-16:NaN, flags&4?400:NaN, 100,104],j+2);
  }
  return decode(bytes);
}

test('membership distance rescales only transverse velocity and positions',()=>{
  const packet=censusPacket();
  const best=projectCensus(packet,'all','best');
  assert.deepEqual(Array.from(best.f.subarray(2,8)),[100,0,0,-16,25,-12.5]);
  const draw=projectCensus(packet,'all','draw');
  assert.deepEqual(Array.from(draw.f.subarray(2,8)),[104,0,0,-16,26,-13]);
  assert.deepEqual(Array.from(draw.f.subarray(10,16)),[104,0,0,0,26,-13]);
  const catalog=projectCensus(packet,'all','catalog');
  assert.deepEqual(Array.from(catalog.f.subarray(2,8)),[400,0,0,-16,100,-50]);
  assert.deepEqual(Array.from(catalog.f.subarray(18,24)),[100,0,0,-16,25,-12.5]);
  assert.deepEqual(draw.stats,best.stats);
  assert.deepEqual(draw.stats,catalog.stats);
  assert.deepEqual(draw.stats,[[0,2,0,2,1],[1,1,0,0,1]]);
  assert.deepEqual(projectCensus(packet,'all','draw').u,draw.u);
});
test('confidence classes partition both layers without changing radial draws',()=>{
  const p=censusPacket();
  for(const [k,ids] of Object.entries({high:[1,4],candidate:[2],review:[3],strong:[1,2,4],all:[1,2,3,4]})){
    const sample=projectCensus(p,k,'draw');
    assert.deepEqual([...sample.u.filter((_,i)=>i%8===0)],ids);
    for(let j=0;j<sample.u.length;j+=8)assert.equal(sample.f[j+2],104);
  }
  assert.throws(()=>projectCensus(p,'unknown','draw'));
});
test('pending labels stay out of all three published classes',()=>{
  const p=censusPacket();
  p.raw[1]=(p.raw[1]&0xffffff)|(3<<24);
  assert.throws(()=>decode(p.raw.buffer),/class/);
  for(const [k,ids] of Object.entries({high:[4],candidate:[2],review:[3],pending:[1],all:[1,2,3,4]})){
    const sample=projectCensus(p,k,'best');
    assert.deepEqual([...sample.u.filter((_,i)=>i%8===0)],ids);
  }
});
