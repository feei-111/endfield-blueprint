import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {prepare,revision} from './planning.mjs';
import {search} from './search.mjs';
import {libraryFor} from './library.mjs';
import {assemble} from './modules.mjs';
import {decode,inspect} from './verify.mjs';

test('索引复用完整布局并重新验收，跳过过期文件、不同观测期和不兼容的约束',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'endfield-modules-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const spec={targets:{紫晶零件:30},attempts:1,evaluations:1};
  const plan=prepare(spec);
  const first=await search(plan);
  const input=join(dir,'first'),out=join(dir,'next');
  const index=libraryFor(plan,input);
  mkdirSync(input);
  writeFileSync(join(input,'blueprint.json'),first.saved);
  const replay=join(input,'replay.json');
  writeFileSync(replay,JSON.stringify({revision,moduleKey:index.key,context:first.context,nextStart:14}));
  index.record(first.variant,first.stats.size,first.count);
  const next=changes=>{
    const p=prepare({...spec,...changes});
    return search(p,undefined,libraryFor(p,out));
  };
  const hit=await next({name:'新的名称'});
  assert.equal(hit.method,'library');
  assert.equal(hit.b.name,'新的名称');
  assert.equal(hit.search.simulations,1);
  assert.equal(hit.search.nextStart,14);
  assert.equal(hit.stats.targets[0].actual,30);
  assert.notEqual((await next({observe:350})).method,'library');
  assert.notEqual((await next({library:false})).method,'library');
  await assert.rejects(next({onlyInputs:['源矿']}),/未允许/);
  await assert.rejects(next({maxPower:1}),/用电/);
  await assert.rejects(next({exactCounts:{供电桩:0}}),/数量/);
  writeFileSync(replay,'{}');
  assert.equal((await next({})).method,'paired-chains');
});

test('原生取货口、链接和回放物品必须一致',()=>{
  const p=prepare({targets:{蓝铁瓶:60,紫晶质瓶:30}});
  const {saved,context}=assemble(p);
  const b=decode(saved);
  const port=context.boundaries.find(f=>f.role==='supply' && f.itemId==='item_quartz_sand');
  const config=b.entities[port.entityId].config;
  const key='storageSlotGroups[0].slots[0].lock';
  config[key]='item_iron_ore';
  assert.throws(()=>decode(JSON.stringify(b)),/取货口物料/);
  delete config[key];
  assert.throws(()=>decode(JSON.stringify(b)),/取货口物料/);
  context.run.scene.initialSlots.find(s=>s.entityId===port.entityId).itemType='item_iron_ore';
  assert.throws(()=>inspect(decode(saved),p,context),/回放供料/);
});

test('GPU 关闭时仍能多线程布线，模块直出时不初始化显卡',async()=>{
  const s={targets:{赤铜零件:30},base:'武陵',maxSize:[12,10],attempts:2,workers:2};
  for(const opts of [{gpu:true},{gpu:'other'},{library:5},{library:''}])assert.throws(()=>prepare({...s,...opts}));
  const r=await search(prepare({...s,gpu:'off'}));
  assert.equal(r.stats.targets[0].actual,30);
  assert.equal(r.search.gpu.evaluations,0);
  assert.equal(r.search.gpu.adapter,undefined);
  const c=await search(prepare({targets:{紫晶零件:30},gpu:'on'}));
  assert.equal(c.search.gpu.adapter,undefined);
  assert.equal(c.search.attempts,0);
});
