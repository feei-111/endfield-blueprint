import test from 'node:test';
import assert from 'node:assert/strict';
import {prepare} from './planning.mjs';
import {assemble} from './modules.mjs';
import {decode,verifyAll} from './verify.mjs';
import {extractNetwork,lns,reroute} from './lns.mjs';

function fixture(spec){
  const p=prepare({...spec,observe:300});
  const {saved,context}=assemble(p);
  return {p,best:{b:decode(saved),context}};
}

test('无种子的多级线重放局部，保留其余线路并重新仿真两种文件',async()=>{
  const {p,best}=fixture({targets:{中容谷地电池:6},maxSize:[15,15]});
  const original=structuredClone(best);
  const result=lns(p,best);
  assert.equal(result.method,'lns');
  assert.deepEqual(best.context.size,[15,15]);
  assert.deepEqual(result.context.size,[15,14]);
  assert.equal(result.localInfo.savedCells,15);
  assert.ok(result.localInfo.kept>0&&result.localInfo.rewired>0&&result.localInfo.loose>0);
  const b=decode(result.saved);
  const base=extractNetwork(best.b),modified=extractNetwork(b);
  const pairs=network=>network.routes.map(w=>[w.kind,w.from,w.to].join('/')).sort();
  assert.deepEqual(pairs(modified),pairs(base));
  for(const e of base.machines)assert.deepEqual(b.entities[e.id].config,e.config);
  const {stats,game}=await verifyAll(b,p,result.context);
  assert.equal(stats.targets[0].actual,6);
  assert.equal(game.summary.simulated,true);
  assert.equal(game.summary.targets[0].actual,6);
  assert.deepEqual(best,original);
});

test('跨越切口的直带直接缩短，时间上限和尺寸约束生效',async()=>{
  const {p,best}=fixture({targets:{低容谷地电池:6}});
  const result=lns(p,best);
  assert.equal(result.localInfo.shortened,3);
  assert.equal(result.localInfo.kept,5);
  assert.deepEqual(result.context.size,[9,13]);
  assert.equal(lns(p,best,{deadline:0}),undefined);
  assert.equal(lns(p,best,{limit:0}),undefined);
  assert.equal(lns({...p,size:[1,1]},best),undefined);
  assert.equal(lns({...p,expected:{unloader_1:0}},best),undefined);
  const {stats}=await verifyAll(decode(result.saved),p,result.context);
  assert.equal(stats.targets[0].actual,6);
});

test('双层物流从实体还原桥接、阀门和直连端口，保留全部供料与启动信息',async()=>{
  const {p,best}=fixture({targets:{息壤:120},base:'武陵',external:['惰气'],onlyInputs:['清水','惰气'],
    exactCounts:{天有洪炉:4,双口暗管:1,单口暗管:1}});
  const {b,context}=best;
  const network=extractNetwork(b);
  assert.ok(network.routes.some(r=>r.kind==='pipe'&&!r.path.length));
  const result=reroute(p,best,{},{size:context.size});
  assert.equal(result.localInfo.rewired,0);
  assert.deepEqual(decode(result.saved).entities,b.entities);
  assert.deepEqual(result.context,context);
  const {stats,game}=await verifyAll(decode(result.saved),p,result.context);
  assert.equal(stats.targets[0].actual,120);
  assert.equal(game.summary.supplement.passed,true);
  assert.deepEqual(stats.streams.map(s=>s.perMinute).sort((a,b)=>a-b),[6,90,90]);
  const broken=structuredClone(b);
  const first=Object.values(broken.entities).find(e=>e.definitionId==='belt_straight_1x1');
  first.rotation=(first.rotation+180)%360;
  assert.equal(extractNetwork(broken),undefined);
});

test('已声明的外供接口不会在局部重排时被丢弃，重叠摆位不能通过',()=>{
  const {p,best}=fixture({targets:{低容谷地电池:6}});
  const [a,b]=extractNetwork(best.b).machines.filter(e=>e.definitionId!=='unloader_1');
  assert.equal(reroute(p,best,{[a.id]:b.position},{size:best.context.size}),undefined);
  best.context.connections.push({kind:'belt',edge:'NORTH',position:{x:2,y:0}});
  assert.equal(lns(p,best),undefined);
});
