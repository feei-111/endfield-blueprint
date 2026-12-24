import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {assemble} from './modules.mjs';
import {exportGameBlueprint} from './engine.mjs';
import {registry} from './planning.mjs';
import {prepare} from './planning.mjs';
import {edit,refineDesign} from './design.mjs';
import {open,read} from './design-state.mjs';
import {measure,conditions} from './design-analysis.mjs';
import {share,audit} from './design-share.mjs';
import {values,space,refresh} from './design-graph.mjs';

const spec={targets:{紫晶零件:30},onlyInputs:['紫晶矿'],maxSize:[8,15],maxPower:30,exactCounts:{精炼炉:1,供电桩:1}};
function setup(t){
  const path=mkdtempSync(join(tmpdir(),'endfield-editor-'));
  t.after(()=>rmSync(path,{recursive:true,force:true}));
  const source=join(path,'blueprint.json'),file=join(path,'session.json');
  writeFileSync(source,assemble(prepare(spec)).saved);
  const use=async(...ops)=>(await edit(file,JSON.stringify(ops))).results.at(-1).value;
  const start={op:'open',source,spec};
  return {path,file,use,start,source};
}
const lock={op:'lock',id:'in0'};
const blocked={op:'configure',id:'a0',config:{'portGroups[0].ports[1].acceptRule':{base:{kind:'none'},exclude:[]}}};
const rearrange={op:'place',poses:[{id:'b0',x:0,y:6,rotation:0},{id:'box0',x:0,y:11,rotation:0},{id:'power',x:1,y:9}]};
const bottle=fileURLToPath(new URL('../references/bottle-design.json',import.meta.url));

test('raw import, local lookups, state invalidation, break and reroute, export and refine',async t=>{
  const {path,use,file,start}=setup(t);
  const m=await use(start,lock,{op:'simulate'});
  assert.equal(m.space.area,48);assert.equal(m.efficiency.work,1);
  assert.deepEqual(m.targets[0].windows,[38,37,38,37]);
  const devices=await use({op:'devices',region:[0,0,3,2]});
  assert.deepEqual(devices.map(x=>x.id),['in0']);
  const detail=await use({op:'devices',id:'a0'});
  assert.equal(detail[0].ports.find(p=>p.key==='0.1').flow[0].perMinute,30);
  assert.equal((await use({op:'dependencies',id:'a0'})).downstream.length,2);
  const initial=read(file);
  const before=await use({op:'preview',pose:rearrange});
  assert.ok(before.freed.length);assert.deepEqual(read(file),initial);
  await use(rearrange);
  assert.equal((await use({op:'read'})).hasSimulation,false);
  assert.equal(read(file).pending.length,2);
  await assert.rejects(use({op:'export',dir:join(path,'invalid')}),/待接/);
  const out=join(path,'final');
  const result=await use({op:'reroute'},{op:'export',dir:out});
  assert.equal(result.space.area,42);assert.equal(result.targets[0].actual,30);
  const old=initial.lines.map(x=>x.id).sort();
  assert.deepEqual(read(file).lines.map(x=>x.id).sort(),old);
  assert.equal(read(join(out,'game.akeblueprint.json')).share_code,'');
  const other=join(path,'refined');
  await refineDesign(out,other,1);
  assert.deepEqual(read(join(other,'blueprint.json')).entities.in0,initial.b.entities.in0);
  assert.deepEqual(read(join(other,'replay.json')).context.locks.in0,initial.b.entities.in0);
  assert.equal((await use({op:'compare',sources:[other,out]})).plans.length,3);
});

test('errors are transactional, locks survive a new process and failed batch',async t=>{
  const {file,use,start}=setup(t);
  await use(start,lock);
  const before=read(file);
  for(const op of ['delete','move','rotate','configure','supply','recipe'])
    await assert.rejects(use({op:'lock',id:'a0'},{op,id:'in0',x:2,rotation:180}),/锁定/);
  assert.deepEqual(read(file),before);
  const cmd=fileURLToPath(new URL('./blueprint.mjs',import.meta.url));
  const result=spawnSync(process.execPath,[cmd,'edit',file,'{"op":"delete","id":"in0"}'],{encoding:'utf8'});
  if(result.error?.code==='EPERM'){
    // Some Node sandboxes disable spawning. Still exercise the serialized file.
    t.diagnostic('Subprocess disabled by sandbox, checking persistence through the file API');
    await assert.rejects(edit(file,'{"op":"delete","id":"in0"}'),/锁定/);
  }else{
    assert.ifError(result.error);
    assert.equal(result.status,1);assert.equal(JSON.parse(result.stdout).committed,false);
  }
  await assert.rejects(use({op:'move',id:'power',x:0,y:0}),/重叠/);
  await assert.rejects(use({op:'move',id:'power',x:7,y:0}),/场地/);
  await use({op:'unlock',id:'in0'},{op:'delete',id:'in0'});
  assert.equal(read(file).b.slotLinks.length,0);
  assert.equal(read(file).lines.length,2);
});

test('invalid source, count, startup and power are rejected even when the target could run',async t=>{
  const {path,use,start}=setup(t);
  await use(start);
  await assert.rejects(use({op:'supply',id:'in0',item:'蓝铁矿'},{op:'validate'}),/外供/);
  await assert.rejects(use({op:'delete',id:'power'},{op:'validate'}),/数量/);
  await assert.rejects(use({op:'startup',id:'a0',item:'紫晶矿',count:10},{op:'validate'}),/预装/);
  const m=await use({op:'move',id:'power',x:0,y:13},{op:'simulate'});
  assert.equal(m.pass,false);assert.ok(m.issues.some(x=>x.code==='no-power'));
  await assert.rejects(use({op:'export',dir:join(path,'bad')}),/供电/);
  assert.equal(existsSync(join(path,'bad')),false);
});

test('measured filter conflict, targeted repair, preserved filter and stable wire',async t=>{
  const {use,start,file}=setup(t);
  const base=await use(start,blocked,{op:'diagnose'});
  assert.equal(base.targets[0].actual,0);
  assert.equal(base.issues.find(x=>x.code==='port-conflict').port,'0.1');
  const {result}=await use({op:'optimize',rounds:1});
  assert.equal(result.attempts[0].method,'repair-port');
  assert.equal(result.targets[0].actual,30);
  assert.equal(read(file).b.entities.a0.config['portGroups[0].ports[1].acceptRule'].base.kind,'none');
  assert.equal((await use({op:'lines',id:'wire-1'}))[0].in,'0.0');
  await use({op:'disconnect',id:'wire-1'});
  await use({op:'connect',id:'wire-1',from:'in0',to:'a0',in:'0.2'});
  assert.equal((await use({op:'simulate'})).targets[0].actual,30);
});

test('CP-SAT works on the original identifiers and honours fixed coordinates',async t=>{
  const {file,use,start}=setup(t);
  await use(start,lock);
  const before=read(file);
  const {result}=await use({op:'optimize',method:'cp-sat',rounds:1,region:[0,0,8,15]});
  if(result.attempts[0].reason?.includes('unavailable'))return t.skip('OR-Tools unavailable');
  assert.equal(result.area,42);
  assert.deepEqual(read(file).b.entities.in0,before.b.entities.in0);
  assert.equal(result.targets[0].actual,30);
});

test('empty design to two furnaces, local search, recipe edit, multi-plan verification, AKE import',async t=>{
  const {path,file,use}=setup(t);
  const initial=(await edit(file,bottle)).results.at(-1).value;
  assert.equal(initial.space.area,90);assert.equal(initial.targets[0].actual,30);
  assert.equal(initial.budget.item_iron_ore,60);
  const fork=join(path,'v1.json');
  await use({op:'save',path:fork});
  await assert.rejects(use({op:'recipe',id:'shape',recipe:'r_furnace_iron_nugget_from_iron_ore_basic'}),/不适用/);
  await use({op:'recipe',id:'shape',recipe:'r_shaper_iron_bottle_from_iron_nugget_basic'});
  const run=await use({op:'optimize',method:'lns',rounds:1});
  assert.ok(run.result.area<90);
  const c=await use({op:'compare',sources:[fork],observe:120,warmup:180,ticks:4});
  assert.ok(c.plans.every(x=>x.metrics.pass&&x.metrics.observed===120));
  const dir=join(path,'result');
  await use({op:'export',dir});
  const s=open({source:join(dir,'game.akeblueprint.json'),spec:read(file).spec});
  assert.equal((await measure(s)).targets[0].actual,30);
  const raw=read(join(dir,'blueprint.json')),a=share(raw);
  assert.equal(a.issued,false);assert.equal(a.clientVerified,false);
  assert.ok(a.roundtrip.geometry&&a.roundtrip.connections);
  raw.entities.shape.rotation=(raw.entities.shape.rotation+90)%360;
  assert.equal(audit(read(file).b,raw).geometry,false);
});

test('pipe layers and splitters, real per-port amounts, stability and config loss',async t=>{
  const {source}=setup(t);
  const spec=read(fileURLToPath(new URL('../references/four-ovens.json',import.meta.url)));
  writeFileSync(source,assemble(prepare(spec)).saved);
  const s=open({source,spec});
  const m=await measure(s,conditions([s],{observe:120}));
  assert.equal(m.targets[0].actual,120);
  assert.equal(m.inputs.item_liquid_water,180);
  assert.deepEqual(Object.values(m.devices.water0.ports).flat().map(f=>f.perMinute),[90,90]);
  assert.ok(m.issues.some(x=>x.code==='branch-ratio'));
  assert.equal(space(s).occupied,395);
  const report=share(s.b);
  assert.equal(report.roundtrip.slotLinks,false);
  assert.equal(report.roundtrip.identical,false);
  const gate=values(s.b).find(e=>e.definitionId==='pipe_admission');
  assert.ok(gate);
  delete s.b.entities[gate.id];s.b.entityOrder=s.b.entityOrder.filter(id=>id!==gate.id);
  refresh(s);
  assert.ok(s.orphans.length);
});

test('AKE with unconfigured dark pipes and missing seeds can be restored from explicit supplies',async t=>{
  const {file,source,use}=setup(t);
  const spec=read(fileURLToPath(new URL('../references/four-ovens.json',import.meta.url)));
  const native=JSON.parse(assemble(prepare(spec)).saved);
  writeFileSync(source,JSON.stringify(exportGameBlueprint(native,registry).blueprint));
  const m=await use({op:'open',source,spec},{op:'simulate',observe:120});
  assert.equal(m.pass,false);assert.equal(m.targets[0].actual,0);
  const actions=[];
  for(const e of values(read(file).b)){
    if(e.definitionId.startsWith('udpipe_unloader_'))
      actions.push({op:'supply',id:e.id,item:e.definitionId.endsWith('2')?'清水':'惰气'});
    if(e.definitionId==='seedcol_1')actions.push({op:'startup',id:e.id,item:'锦草',count:50});
  }
  const result=await use(...actions,{op:'simulate',observe:120});
  assert.equal(result.pass,true);
  assert.equal(result.targets[0].actual,120);
  assert.equal(result.inputs.item_gas_inert,6);
  assert.equal(read(file).baseline.budget.item_liquid_water,180);
});
