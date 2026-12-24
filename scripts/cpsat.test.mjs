import test from 'node:test';
import assert from 'node:assert/strict';
import {prepare} from './planning.mjs';
import {assemble} from './modules.mjs';
import {decode,verifyAll} from './verify.mjs';
import {cpsat} from './cpsat.mjs';

// 无 Python 或未装可选依赖时，降级逻辑仍须通过；只有真正调用求解器的测试才跳过。
function installed(t,run){
  if(run.solver.status!=='unavailable')return true;
  t.skip('当前环境未安装 Python/OR-Tools');
  return false;
}

test('CP-SAT 按已有蓝图面积和摆位提示压缩，保留全部产量和原图',async t=>{
  const p=prepare({targets:{紫晶零件:30},onlyInputs:['紫晶矿'],exactCounts:{供电桩:1,精炼炉:1},maxPower:30});
  const candidate=assemble(p),b=decode(candidate.saved);
  const previous={b,context:candidate.context,area:48};
  const original=structuredClone(previous);
  const run=await cpsat(p,previous);
  if(!installed(t,run))return;
  assert.deepEqual(previous,original);
  assert.equal(run.method,'cp-sat');
  assert.equal(run.solver.status,'OPTIMAL');
  assert.equal(run.solver.area,42);
  const {stats,game}=await verifyAll(decode(run.saved),p,run.context);
  assert.equal(stats.targets[0].actual,30);
  assert.equal(stats.powerKW,30);
  assert.equal(game.summary.simulated,true);
});

test('冷启动可在 6×10 内布通双进料蓝铁瓶，多路输入均实测',async t=>{
  const p=prepare({targets:{蓝铁瓶:30},maxSize:[6,10],onlyInputs:['蓝铁矿'],exactCounts:{精炼炉:2,塑形机:1}});
  const run=await cpsat(p);
  if(!installed(t,run))return;
  assert.deepEqual(run.context.size,[6,10]);
  const {stats,game}=await verifyAll(decode(run.saved),p,run.context);
  assert.equal(stats.inputs[0].actual,60);
  assert.equal(stats.targets[0].actual,30);
  assert.equal(game.summary.simulated,true);
});

test('CP-SAT 联合布置双层物流，保留暗管入水和废水出口及交换补料语义',async t=>{
  const p=prepare({targets:{赤铜零件:30},base:'武陵',maxSize:[12,10],onlyInputs:['赤铜矿','清水'],
    exactCounts:{精炼炉:1,暗管出口:1,暗管入口:1,供电桩:1}});
  const run=await cpsat(p);
  if(!installed(t,run))return;
  const {stats,game}=await verifyAll(decode(run.saved),p,run.context);
  assert.equal(stats.targets[0].actual,30);
  assert.equal(stats.streams[0].perMinute,30);
  assert.equal(stats.ports.find(v=>v.role==='byproduct').actual,30);
  assert.equal(game.summary.supplement.passed,true);
});

test('CP-SAT 报告局部模型无解，不篡改约束或输出无效候选',async t=>{
  const p=prepare({targets:{紫晶零件:30},maxSize:[3,13]});
  const run=await cpsat(p);
  if(!installed(t,run))return;
  assert.equal(run.solver.status,'INFEASIBLE');
  assert.equal(run.saved,undefined);
});

test('外供碳块和惰气的单炉产线必须完整覆盖洪炉并限制供气流量',async t=>{
  const p=prepare({targets:{息壤:30},external:['碳块','惰气'],onlyInputs:['清水','碳块','惰气'],
    exactCounts:{天有洪炉:1,气体散布机:1,单口暗管:2,双口暗管:0}});
  const run=await cpsat(p);
  if(!installed(t,run))return;
  const {stats,game}=await verifyAll(decode(run.saved),p,run.context);
  assert.equal(stats.targets[0].actual,30);
  assert.equal(stats.streams.find(f=>f.name==='惰气').perMinute,6);
  assert.equal(stats.streams.find(f=>f.name==='清水').perMinute,30);
  assert.equal(game.summary.supplement.passed,true);
});

test('CP-SAT 无 Python、过期或不适用时允许主规划器继续',async()=>{
  const p=prepare({targets:{紫晶零件:30}});
  assert.equal((await cpsat(p,null,{python:'/nonexistent/ef-ortools/python3'})).solver.status,'unavailable');
  assert.equal((await cpsat(p,null,{deadline:Date.now()-1})).solver.status,'timeout');
  assert.equal((await cpsat(prepare({targets:{息壤:120}}))).solver.status,'unsupported');
  assert.equal((await cpsat(prepare({targets:{紫晶零件:30},exactCounts:{供电桩:0}}))).solver.status,'unsupported');
});

test('混产时洪炉按自己的成品目标验收',async t=>{
  const p=prepare({targets:{紫晶零件:30,重息壤:6},base:'武陵',
    recipes:{重息壤:'xiranite_oven_xiranite_enr_powder_1'},external:['息壤','壤晶废液','惰气','紫晶纤维']});
  const result=await cpsat(p);
  if(!installed(t,result))return;
  const {stats,game}=await verifyAll(decode(result.saved),p,result.context);
  assert.deepEqual(stats.targets.map(x=>x.actual),[30,6]);
  assert.equal(game.summary.supplement.passed,true);
});
