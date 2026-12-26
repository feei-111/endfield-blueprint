import test from 'node:test';
import assert from 'node:assert/strict';
import {network,loadSource} from './native-network.mjs';
import {feasibility,checkGeometry,invoke,verifyPlacement,accessibility} from './native.mjs';
import {region,values,space} from './design-graph.mjs';
import {prepare} from './planning.mjs';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fixtureRoot as root} from './fixtures.mjs';
const at=p=>root+p;


test('native phase 1 reads stable network and layers', async()=>{
  const source=loadSource(at('examples/四核息壤'));
  const n=network(source);
  assert.equal(n.devices.length,22);
  assert.equal(n.formations.length,0);
  const r=await invoke({...n,inspectOnly:true});
  assert.equal(r.input.outside.length,0);
  assert.equal(r.input.sameLayerOverlap.length,0);
  assert.equal(r.input.occupied,395);
});
test('native phase 2 keeps the four-oven geometry legal', async()=>{
  const source=loadSource(at('examples/四核息壤'));
  const n=network(source);
  const r=await invoke({...n,attempts:4,seconds:4});
  assert.equal(r.solution.found,true);
  const checked=verifyPlacement(source,n,r.solution.poses);
  assert.equal(checked.checks.placementErrors,0);
  assert.equal(checked.checks.gas,4);
  assert.equal(checked.checks.verifiedRoundTrip,true);
  assert.equal(accessibility(n,checked.geometry).length,0);
});
test('native phase 2 detects the 1.7 source overflow', async()=>{
  const source=loadSource(at('武陵主城-1.7-开发/v1.json'));
  const n=network(source);
  const r=await invoke({...n,inspectOnly:true});
  assert.equal(r.input.outside.length,332);
  assert.equal(r.input.occupied,5851);
});

const city=at('武陵主城-1.7-开发/v1.json');
const purple=at('examples/紫晶零件');
const load=p=>JSON.parse(readFileSync(p,'utf8'));

test('baseline counts agree with JS on sample blueprints',async()=>{
  for(const path of [purple,at('examples/赤铜零件'),at('examples/高容谷地电池'),at('武陵主城-1.7-开发/live.json')]){
    const src=loadSource(path),n=network(src);
    const {input,solution}=await invoke({...n,attempts:24});
    assert.equal(input.occupied,space(src,{},true).occupied);
    assert.equal(input.entities,values(src.b).length);
    assert.equal(input.edges,n.edges.length);
    assert.equal(solution.found,true,path+' '+solution.reason);
    const {checks}=verifyPlacement(src,n,solution.poses);
    assert.equal(checks.direct+checks.pending,n.edges.length);
    assert.equal(checks.unpowered,0);
  }
});

test('80-cell Wuling bounds are not inherited by Valley IV',()=>{
  assert.equal(region([79,79,1,1],'wuling_protocol_core').area,1);
  assert.throws(()=>region([79,79,1,1],'valley4_protocol_core'));
  assert.throws(()=>region([80,79,1,1],'wuling_protocol_core'));
  assert.deepEqual(prepare({base:'武陵',targets:{赤铜零件:30},maxSize:[80,80]}).size,[80,80]);
  assert.throws(()=>prepare({base:'四号谷地',targets:{紫晶零件:30},maxSize:[80,80]}));
});

test('reject locked outliers, invalid recipe counts and board overrides',async()=>{
  const s=loadSource(city);
  assert.throws(()=>network(s,{required:{magic_balancer_1_xiranite_enr:4}}));
  assert.throws(()=>network(s,{board:[80,80],allWithin:[79,80]}));
  assert.throws(()=>network(s,{equipment:{recipe:'winder_equip_script_4_3',limit:29}}),/准入/);
  assert.throws(()=>network(s,{lock:['not-an-id']}));
  const n=network(s,{lock:['火-A']});
  const raw=await invoke({...n,attempts:2});
  assert.equal(raw.solution.found,false);
  assert.match(raw.solution.reason,/locked/);
});

test('small board returns diagnostics, no fabricated pose',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'geometry-bad-'));
  const result=await feasibility(purple,dir,{board:[2,2],attempts:1});
  assert.equal(result.pass,false);
  assert.throws(()=>checkGeometry(dir));
});

test('locked belts are retained and cannot be displaced',async()=>{
  const s=loadSource(purple),k=network(s).tracks[0].id;
  const n=network(s,{lock:[k]});
  const raw=await invoke({...n,attempts:4});
  assert.equal(raw.solution.found,true);
  const p=raw.solution.poses;
  const {geometry}=verifyPlacement(s,n,p);
  assert.deepEqual(geometry.draft.entities[k],s.b.entities[k]);
  p[k].x++;assert.throws(()=>verifyPlacement(s,n,p),/锁定/);
});

test('full 1.7 board is checked on disk with all channels, port demand and original locks',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'geometry-city-'));
  const result=await feasibility(at('武陵主城-1.7-开发/原生布局/spec.json'),dir);
  assert.equal(result.geometryPass,true,result.reason);
  const {checks:c}=checkGeometry(dir);
  assert.deepEqual([c.powered,c.gas,c.formations,c.crossings,c.direct,c.pending,c.slotLinks],[140,13,6,30,37,291,100]);
  assert.equal(result.productionVerified,false);
  assert.equal(result.solver.disconnected,c.disconnected);
  assert.equal(c.disconnected,0);
  assert.equal(c.outside,0);
  const file=join(dir,'geometry.json'),doc=load(file);
  assert.deepEqual(doc.draft.entities.core,load(city).entities.core);
  assert.equal(doc.draft.entityOrder.length,387);
  doc.pending[0].toCell[0]++;
  writeFileSync(file,JSON.stringify(doc));
  assert.throws(()=>checkGeometry(dir),/待布线/);
  doc.pending[0].toCell[0]--;
  doc.draft.entities.core.position.x++;
  writeFileSync(file,JSON.stringify(doc));
  assert.throws(()=>checkGeometry(dir),/修改/);
});
