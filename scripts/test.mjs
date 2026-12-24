import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from './engine.mjs';
import {registry,lookup,prepare,checkCounts} from './planning.mjs';
import {capture,decode,simulate,exchange,inspect} from './verify.mjs';
import {assemble} from './modules.mjs';
import {search} from './search.mjs';

test('完整物品名优先，保留模糊查询',()=>{
  assert.equal(lookup('蓝铁瓶').length,1);
  assert.equal(lookup('item_iron_bottle')[0].name,'蓝铁瓶');
  assert.ok(lookup('零件').length>1);
});
test('显式外供只规划末级加工',()=>{
  const p=prepare({base:'四号谷地',targets:{高容谷地电池:6},external:['钢制零件','致密源石粉末']});
  assert.equal(p.steps.length,1);
  assert.deepEqual(p.net.map(x=>x.perMinute).sort((a,b)=>a-b),[60,90]);
});
test('不允许输入成品、未知物品、非法基地或越界方案',()=>{
  for(const spec of [{targets:{紫晶零件:30},external:['紫晶零件']},{targets:{紫晶零件:30},maxSize:[2,2]},
    {targets:{紫晶零件:-1}},{targets:{未注册物品:5}},{targets:{赤铜零件:30},base:'四号谷地'}])
    assert.throws(()=>prepare(spec));
});
test('文件回读能复测成品和识别损坏的传送带',async()=>{
  const plan=prepare({targets:{紫晶零件:30}});
  const candidate=await E.createPlannerCandidate(registry,plan.request,2,()=>{},()=>{},
    {maxEvaluations:5000,outline:{width:7,height:8}});
  const {saved,context}=capture(plan,candidate);
  const b=decode(saved);
  const stats=await simulate(b,plan,context);
  assert.equal(stats.targets[0].actual,30);
  assert.equal(stats.inputs[0].name,'紫晶矿');
  assert.equal((await exchange(b,plan,context)).summary.simulated,true);
  const id=b.entityOrder.find(id=>b.entities[id].definitionId.startsWith('belt_'));
  assert.ok(id);
  delete b.entities[id]; b.entityOrder=b.entityOrder.filter(x=>x!==id);
  await assert.rejects(simulate(decode(JSON.stringify(b)),plan,context),/仿真未通过/);
});


const four={
  base:'武陵',targets:{息壤:120},onlyInputs:['清水','惰气'],external:['惰气'],
  exactCounts:{天有洪炉:4,种植机:2,双口暗管:1,单口暗管:1,单口暗管入口:0,双口暗管入口:0},
  maxSize:[28,15],observe:240
};

test('数量、功耗和暗管吞吐冲突会被拒绝',()=>{
  assert.throws(()=>prepare({...four,exactCounts:{天有洪炉:3}}),/数量约束/);
  assert.throws(()=>prepare({...four,exactCounts:{单口暗管:1,双口暗管:0}}),/暗管出口数量不足/);
  assert.throws(()=>prepare({...four,exactCounts:{天有洪炉:4},maxPower:199}),/最低用电/);
  assert.throws(()=>prepare({...four,exactCounts:{种植机:1,planter_1_liquid:2}}),/变体数量/);
  assert.throws(()=>prepare({...four,exactCounts:{双口暗管:1,多口暗管出口:1}}),/重复/);
  assert.throws(()=>prepare({...four,workers:0}),/workers/);
  assert.throws(()=>prepare({...four,mode:'other'}),/mode/);
  assert.throws(()=>checkCounts({udpipe_unloader_1:1},[]),/实际 0/);
});

test('四核重建布线，验证每台洪炉、两条水路和暗管数量',async()=>{
  const p=prepare(four);
  const result=await search(p);
  const {b,context,stats}=result;
  assert.equal(result.method,'paired-ovens');
  assert.equal(result.search.attempts,0);
  assert.deepEqual(stats.size,[28,15]);
  assert.equal(stats.powerKW,280);
  assert.deepEqual(stats.probes.filter(x=>x.id.startsWith('oven:')).map(x=>x.perMinute),[30,30,30,30]);
  assert.deepEqual(stats.streams.map(x=>x.perMinute).sort((a,b)=>a-b),[6,90,90]);
  assert.deepEqual(stats.startup.map(x=>x.name),['锦草','锦草']);
  assert.equal(stats.targets[0].actual,120);
  const game=await exchange(b,p,context);
  assert.equal(game.summary.geometry,true);
  assert.equal(game.summary.supplement.passed,true);
  const fake={...b.entities.gas0,id:'extra'};
  const edited={...b,entities:{...b.entities,extra:fake},entityOrder:[...b.entityOrder,'extra']};
  assert.throws(()=>inspect(edited,p,context),/udpipe_unloader_1 数量应为 1，实际 2/);
  assert.equal(assemble(prepare({...four,maxSize:[27,15]})),undefined);
  assert.equal(assemble(prepare({...four,options:{fluidSupply:'external'}})),undefined);
  assert.equal(assemble(prepare({...four,options:{plantStartup:'warehouse'}})),undefined);
  assert.equal(assemble(prepare({...four,options:{solidOutput:'warehouse'}})),undefined);
});

test('限宽场地旋转并按芽针配方重配采种循环',async()=>{
  const p=prepare({...four,maxSize:[15,28],recipes:{碳块:'r_furnace_carbon_mtl_from_grass_2_basic'}});
  const a=assemble(p);
  const s=await simulate(decode(a.saved),p,a.context);
  assert.deepEqual(s.size,[15,28]);
  assert.equal(s.targets[0].actual,120);
  assert.deepEqual(s.startup.map(x=>x.name),['芽针','芽针']);
});

test('按需求拼接两组四核，供料与成品测点分别计数',async()=>{
  const p=prepare({...four,targets:{息壤:240},maxSize:[28,30],exactCounts:{天有洪炉:8,单口暗管:2,双口暗管:2}});
  const a=assemble(p);
  const s=await simulate(decode(a.saved),p,a.context);
  assert.equal(s.targets[0].actual,240);
  assert.equal(s.streams.length,6);
  assert.deepEqual(s.inputs.map(x=>x.actual),[12,360]);
});

test('双产物用共用供电桩，按各自成品测点验收',async()=>{
  const p=prepare({targets:{紫晶零件:30,蓝铁瓶:15},maxSize:[14,12],exactCounts:{供电桩:1}});
  const {stats,b,context}=await search(p);
  assert.deepEqual(stats.targets.map(x=>x.actual),[30,15]);
  assert.deepEqual(stats.size,[12,8]);
  assert.equal((await exchange(b,p,context)).summary.simulated,true);
});

test('多线程候选经复验后续搜，失败时保留已验证结果',async()=>{
  const spec={base:'武陵',targets:{赤铜零件:30},maxSize:[12,10],attempts:2,workers:2,observe:180,
    exactCounts:{精炼炉:1,暗管入口:1,暗管出口:1}};
  const first=await search(prepare(spec));
  assert.equal(first.search.workers,2);
  assert.equal(first.stats.targets[0].actual,30);
  assert.ok(first.seed);
  const previous=JSON.parse(JSON.stringify({method:'previous',seed:first.seed,context:first.context,
    saved:first.saved,count:first.count,outline:first.outline}));
  const second=await search(prepare({...spec,mode:'compact',start:2,workers:1}),previous);
  assert.ok(second.area<=first.area);
  assert.equal(second.search.refinements,1);
  assert.equal(second.stats.targets[0].actual,30);
});
