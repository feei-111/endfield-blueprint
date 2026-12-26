import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {network,loadSource} from './native-network.mjs';
import {invoke,feasibility,verifyPlacement} from './native.mjs';
import {solveRoutes,sourcePoses,routeCommand,recheckRoutes} from './native-route.mjs';
import {fixtureRoot as root} from './fixtures.mjs';
const city=join(root,'武陵主城-1.7-开发');
const tmp=()=>mkdtempSync(join(tmpdir(),'bp-wire-'));
const get=file=>JSON.parse(readFileSync(file,'utf8'));
const make=(x,y,w,h,pipeFree=false)=>({box:[x,y,w,h],pipeFree,beltFree:false});
const edge=(id,a,b,d,z,kind='belt')=>({id,fromCell:a,toCell:b,kind,d,z,crossings:[]});
const fixture=(edges,devices=[make(0,0,1,1)],params={})=>invoke({
  version:1,board:[7,7],edges,devices,formations:[],routing:params
});
test('bottleneck detected before path search with all individual pairs still reachable',async()=>{
  const jobs=[edge('A',[1,1],[5,1],1,1),edge('B',[1,4],[5,4],1,1)];
  const walls=[make(3,0,1,3,true),make(3,4,1,3,true)];
  const result=await fixture(jobs,walls);
  assert.equal(result.routing,undefined);
  const cut=result.capacity.cuts[0];
  assert.deepEqual([cut.axis,cut.required,cut.available,cut.missing],['x',2,1,1]);
  assert.deepEqual(cut.edges,['A','B']);
  assert.deepEqual(cut.slots,[3]);
  jobs[1].kind='pipe';
  const mixed=await fixture(jobs,walls);
  assert.equal(mixed.capacity.feasible,true);
  assert.equal(mixed.routing.routed,2);
});
test('perpendicular routes use one bridge, pipe bridges cannot overlap a belt',async()=>{
  const jobs=[edge('H',[0,3],[6,3],1,1),edge('V',[3,0],[3,6],2,2)];
  const result=await fixture(jobs);
  assert.equal(result.routing.bridges,1);
  assert.deepEqual(result.routing.pending,[]);
  const walls=[make(0,0,3,3),make(4,0,3,3),make(0,4,3,3),make(4,4,3,3)];
  const mixed=await fixture([...jobs.map(l=>({...l,kind:'pipe'})),edge('belt',[0,3],[6,3],1,1)],walls,{rounds:5});
  assert.equal(mixed.routing.routed,2);
  assert.equal(mixed.routing.pending.length,1);
});
test('formation foldback contributes two traversals and rejects a one-slot return',async()=>{
  const f=edge('fold',[1,2],[1,4],1,3);
  f.crossings=[{lane:[[5,3]],incoming:1,outgoing:2}];
  const {capacity}=await fixture([f],[make(3,0,1,3),make(3,4,1,3)],{inspectWidth:true});
  assert.equal(capacity.feasible,false);
  assert.deepEqual(capacity.cuts[0].edges,['fold','fold']);
});
for(const [name,count] of [['紫晶零件',3],['赤铜零件',5],['四核息壤',26],['高容谷地电池',52],['live',286]]){
  test('empty-grid route and exact port round trip '+name,async()=>{
    const source=loadSource(name==='live'?join(city,'live.json'):join(root,'examples',name)),n=network(source);
    const {geometry:g}=verifyPlacement(source,n,sourcePoses(n));
    const result=await solveRoutes(n,g,{reuse:false,rounds:100,seed:3});
    assert.equal(result.pass,true,JSON.stringify(result.pending));
    assert.equal(result.stats.reused,0);
    assert.equal(result.check.verifiedEdges,count);
    assert.equal(result.check.orphanCount,0);
    if(name==='live'){
      assert.equal(g.formations.length,4);
      assert.equal(g.pending.filter(l=>l.crossings.length).length,20);
      assert(result.stats.reroutes>0);
    }
  });
}
test('output reread detects missing track and locked segment moves',async()=>{
  const folder=tmp(),out=join(folder,'route');
  const path=join(root,'examples/紫晶零件');
  const k=network(loadSource(path)).tracks[0].id;
  await feasibility(path,folder,{attempts:6,lock:[k]});
  const result=await routeCommand('route',folder,out,{reuse:false});
  assert(result.pass,result.reason);
  assert(recheckRoutes(out).rechecked);
  const file=join(out,'blueprint.json'),b=get(file);
  const v=b.entities??b.blueprint.entities;
  assert(v[k]);delete v[k];writeFileSync(file,JSON.stringify(b));
  assert.throws(()=>recheckRoutes(out));
});
test('city preserves original spec, rejects the narrow placement, never exports an incomplete blueprint',async()=>{
  const geom=join(city,'原生布局/final'),out=tmp();
  const report=await routeCommand('route',geom,out,{fallback:false});
  assert.equal(report.pass,false);
  assert.equal(report.attempts[0].width.worstDeficit,28);
  assert.equal(report.attempts[0].stats,undefined);
  assert(!existsSync(join(out,'blueprint.json')));
  const proof=tmp();
  const partial=await routeCommand('route',geom,proof,{partial:true,rounds:2});
  assert(partial.verified>100);
  assert.equal(partial.pass,false);
  assert.equal(recheckRoutes(proof).verified,partial.verified);
  assert(!existsSync(join(proof,'blueprint.json')));
  assert.equal(get(join(proof,'pending.json')).length,328-partial.verified);
});

test('feasibility preserves an existing valid layout when compact candidates fail the cut check',async()=>{
  const dir=tmp();
  const f=await feasibility(join(root,'examples/四核息壤'),dir,{attempts:20});
  assert.equal(f.widthPass,true);
  assert.equal(f.solver.referencePlacement,true);
  assert.equal(f.pass,true);
  const route=await routeCommand('route',dir,join(dir,'fresh'),{reuse:false,seed:3});
  assert.equal(route.pass,true);
  assert.equal(route.stats.reused,0);
  assert.equal(route.mode,'source');
  assert.equal(route.productionVerified,false);
});
test('narrow layouts are rejected before routing even if a purely geometric check is green',async()=>{
  const f=await feasibility(join(city,'原生布局/spec.json'),tmp());
  assert.equal(f.geometryPass,true);
  assert.equal(f.widthPass,false);
  assert.equal(f.pass,false);
  assert(f.solver.widthRejected>=1);
  assert.equal(f.solver.capacity.worstDeficit,28);
});
