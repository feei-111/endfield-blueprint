import test from 'node:test';
import assert from 'node:assert/strict';
import {prepare} from './planning.mjs';
import {assemble} from './modules.mjs';
import {simulate,decode,exchange} from './verify.mjs';

async function verified(spec) {
  const p=prepare({...spec,observe:300}),candidate=assemble(p);
  assert.equal(candidate?.method,'paired-trees');
  const b=decode(candidate.saved),context=candidate.context;
  const result=await simulate(b,p,context);
  const game=await exchange(b,p,context);
  assert.equal(game.summary.simulated,true);
  assert.deepEqual(game.summary.targets,result.targets);
  assert.deepEqual(result.inputs.map(f=>f.itemId).sort(),p.net.map(f=>f.itemId).sort());
  return {...result,modules:candidate.moduleInfo};
}

test('重复的两路汇入子树复用摆位与布线，按配方分清物料',async()=>{
  const s=await verified({targets:{蓝铁瓶:60,紫晶质瓶:30},onlyInputs:['蓝铁矿','紫晶矿'],
    exactCounts:{精炼炉:6,塑形机:3,仓库取货口:6},maxSize:[18,11]});
  assert.deepEqual(s.targets.map(t=>t.actual),[60,30]);
  assert.equal(s.modules.roots,3);
  assert.equal(s.modules.shapes,2);
  assert.equal(s.modules.reused,7);
  assert.ok(s.modules.reusedRoutes>=6);
});

test('长短分支汇入末级加工，复用同形但不同配方的子树',async()=>{
  const s=await verified({targets:{低容谷地电池:6},maxSize:[9,14],onlyInputs:['源矿','紫晶矿']});
  assert.equal(s.modules.depth,3);
  assert.equal(s.modules.reused,2);
  assert.equal(s.targets[0].actual,6);
});

test('外供料按传送带容量拆开，五路汇入封装机',async()=>{
  const s=await verified({targets:{高容谷地电池:6},external:['钢制零件','致密源石粉末'],
    exactCounts:{仓库取货口:5,封装机:1},maxSize:[15,8]});
  assert.deepEqual(s.inputs.map(f=>f.actual).sort(),[60,90]);
  assert.equal(s.targets[0].actual,6);
});

test('横向布置两支进料，武陵存取线与多级折返链均可运行',async()=>{
  const a=await verified({targets:{瓶装霞莓饮:6},base:'武陵',maxSize:[12,8]});
  assert.match(a.bus,/下侧/);
  assert.equal(a.targets[0].actual,6);
  const b=await verified({targets:{钢制零件:15},external:['砂叶粉末'],maxSize:[13,9]});
  assert.equal(b.modules.depth,5);
  assert.equal(b.targets[0].actual,15);
});

test('外接、供电桩禁用、空间不符、液体与循环链留给通用求解器',()=>{
  const common={targets:{蓝铁瓶:30}};
  for(const spec of [{...common,options:{solidSupply:'external'}},{...common,options:{solidOutput:'warehouse'}},
    {...common,options:{warehousePortPlacement:'full-side'}},{...common,exactCounts:{供电桩:0}},
    {...common,maxSize:[5,14]},{targets:{赤铜零件:30}},{targets:{高容谷地电池:6}}]){
    assert.equal(assemble(prepare(spec)),undefined);
  }
});
