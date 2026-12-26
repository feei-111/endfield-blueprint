import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatch,capacity} from './scheduler.mjs';
import {prepare} from './planning.mjs';
import {search} from './search.mjs';
import {assemble} from './modules.mjs';
import {decode,simulate,inspect} from './verify.mjs';

test('有空线程即补任务，长回放占用并发额度，使用已验收候选',async()=>{
  let i=0,slowDone=false,refilled=false,active=0,peak=0;
  // Exercise normal refilling independently of runner memory pressure and timer jitter.
  const {promise:secondSlotUsed,resolve:releaseFirst}=Promise.withResolvers();
  const stats={},completed=[],verified=[];
  const run=async(slot,index)=>{
    active++;
    peak=Math.max(peak,active);
    if(index===0){await secondSlotUsed;slowDone=true;}
    if(index===2){refilled=!slowDone;releaseFirst();}
    active--;
    if(index===2)return {saved:'a',context:{run:{observationSeconds:600}}};
    return {evaluations:7};
  };
  await dispatch({initial:2,limit:2,deadline:Date.now()+3000,stats,run,freeMemory:()=>2**30,
    next:()=>i<5?i++:null,collect:(r,id)=>completed.push(id),
    verify:async(r,cost)=>{assert.equal(cost,2);assert.equal(active,0);verified.push(r.saved);},
    compare:()=>0,improves:()=>true});
  assert.equal(refilled,true);
  assert.equal(peak,2);
  assert.equal(stats.peak,2);
  assert.ok(stats.refills>0);
  assert.deepEqual(completed.sort(),[0,1,2,3,4]);
  assert.deepEqual(verified,['a']);
  assert.deepEqual(capacity({workers:1},8,50000),{limit:1,initial:1});
});

test('低内存时收缩并发，剩余任务继续完成',async()=>{
  let i=0;
  const stats={};
  await dispatch({initial:2,limit:2,deadline:Date.now()+3000,stats,freeMemory:()=>0,
    next:()=>i<4?i++:null,run:async()=>({evaluations:1}),collect:()=>{}});
  assert.equal(stats.changes[0].target,1);
  assert.equal(stats.completed,4);
  assert.equal(stats.refills,0);
});

test('已到时间上限不再派发任务，拒绝无效优化开关',async()=>{
  const stats={};
  await dispatch({initial:2,limit:2,deadline:Date.now()-1,stats,next:()=>assert.fail()});
  assert.equal(stats.completed,0);
  for(const opts of [{cpSat:'required'},{lns:true},{cycleSkip:0}])
    assert.throws(()=>prepare({targets:{紫晶零件:30},...opts}));
});

test('单线程短预算先走通用搜索，带额外通道的转化机跳过 CP-SAT',async()=>{
  const p=prepare({targets:{灼铜块:30,赫铜块:30},base:'武陵',external:['气态灼铜','气态赫铜'],
    workers:1,attempts:1,seconds:3,mode:'compact',gpu:'off',library:false});
  const result=await search(p);
  assert.equal(result.search.attempts,1);
  assert.equal(result.search.cpSat.status,'unsupported');
  assert.equal(result.search.cpu.peak,1);
  assert.deepEqual(result.stats.targets.map(t=>t.actual),[30,30]);
});

test('局部重排能压缩无种子模块，关闭后保留原图',async()=>{
  const s={targets:{低容谷地电池:6},cpSat:'off',gpu:'off',workers:2,attempts:2,evaluations:1};
  const base=await search(prepare({...s,lns:'off'}));
  assert.equal(base.seed,undefined);
  const previous={method:'previous',context:base.context,saved:base.saved,count:base.count};
  const opt=await search(prepare({...s,mode:'compact'}),previous);
  assert.equal(opt.method,'lns');
  assert.ok(opt.area<base.area);
  assert.equal(opt.stats.targets[0].actual,6);
  assert.equal(opt.game.summary.simulated,true);
  assert.ok(opt.search.lns.selected.kept>0);
  assert.ok(opt.search.cpu.peak<=2);
  assert.equal(opt.search.attempts,2);
});

test('周期快进保留四段暗管流量、分炉产量和库存启动记录',async()=>{
  const spec={targets:{息壤:120},external:['惰气'],observe:623};
  const plan=prepare(spec);
  const {saved,context}=assemble(plan),b=decode(saved);
  const full=prepare({...spec,options:{warehousePortPlacement:'full-side'}});
  assert.throws(()=>inspect(b,full,context),/没有仓库存取口/);
  const {cycleSkip,...fast}=await simulate(b,plan,context);
  const {cycleSkip:disabled,...slow}=await simulate(b,prepare({...spec,cycleSkip:false}),context);
  assert.ok(cycleSkip.skippedTicks>0);
  assert.ok(cycleSkip.checks>0);
  assert.equal(disabled,undefined);
  assert.deepEqual(fast,slow);
});
