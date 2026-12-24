import test from 'node:test';
import assert from 'node:assert/strict';
import {prepare} from './planning.mjs';
import {assemble} from './modules.mjs';
import {decode,exchange,simulate,verifyAll} from './verify.mjs';

function fixture(spec) {
  const plan=prepare(spec);
  const {saved,context}=assemble(plan);
  return {b:decode(saved),plan,context};
}

// 只观察真实线程启动与退出，避免用不稳定的墙钟耗时判定并行。
async function measure(run) {
  let active=0,peak=0;
  const track=worker=>{
    peak=Math.max(peak,++active);
    worker.once('exit',()=>{active--;});
  };
  process.on('worker',track);
  try {
    const result=await run();
    return {result,peak};
  } finally {
    process.off('worker',track);
    assert.equal(active,0);
  }
}

test('三路仿真按并发额度调度，补料和直接回读结果独立且与串行一致',async()=>{
  const {b,plan,context}=fixture({
    base:'武陵',targets:{息壤:120},external:['惰气'],onlyInputs:['清水','惰气'],observe:600,workers:1
  });
  const initial=structuredClone(context.run.scene.initialSlots);
  const expected={stats:await simulate(b,plan,context),game:await exchange(b,plan,context)};
  assert.equal(expected.stats.targets[0].actual,120);
  assert.equal(expected.game.summary.simulated,false);
  assert.equal(expected.game.summary.supplement.passed,true);
  for(const workers of [1,2,3]){
    const p={...plan,spec:{...plan.spec,workers}};
    const {result,peak}=await measure(()=>verifyAll(b,p,context));
    assert.equal(peak,workers-1);
    assert.deepEqual(result,expected);
    assert.deepEqual(context.run.scene.initialSlots,initial);
  }
});

test('短回放不派线程，无补料只派一路。无法传输给线程时仍做回读仿真',async()=>{
  const {b,plan,context}=fixture({targets:{紫晶零件:30},observe:300,workers:3});
  const short=await measure(()=>verifyAll(b,plan,context));
  assert.equal(short.peak,0);
  assert.equal(short.result.game.summary.simulated,true);
  context.run.observationSeconds=600;
  const long=await measure(()=>verifyAll(b,plan,context));
  assert.equal(long.peak,1);
  const fallback=await verifyAll(b,{...plan,nonCloneable:()=>{}},context);
  assert.deepEqual(fallback,long.result);
});

test('原生图断带时原样抛出仿真错误，并回收所有复测线程',async()=>{
  const {b,plan,context}=fixture({targets:{紫晶零件:30},observe:600,workers:3});
  const belt=b.entityOrder.find(id=>b.entities[id].definitionId.startsWith('belt_'));
  assert.ok(belt);
  delete b.entities[belt];
  b.entityOrder=b.entityOrder.filter(id=>id!==belt);
  await assert.rejects(measure(()=>verifyAll(b,plan,context)),/仿真未通过/);
});
