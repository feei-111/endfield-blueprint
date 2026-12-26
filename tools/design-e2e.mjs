// Replays actual JSON actions via fresh Node processes so session and export bugs surface.
import {mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {resolve,join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';

const root=fileURLToPath(new URL('../',import.meta.url)),cli=join(root,'scripts/blueprint.mjs');
const target=resolve(process.argv[2]??'output/design-e2e');
const corpus=process.argv[3]&&resolve(process.argv[3]);
mkdirSync(target,{recursive:true});
const save=(path,v)=>writeFileSync(join(target,path),JSON.stringify(v,null,2)+'\n');
const read=path=>JSON.parse(readFileSync(join(target,path),'utf8'));
const actions=[];
function run(...args){
  const result=execFileSync(process.execPath,[cli,...args,'--full'],{cwd:target,encoding:'utf8',maxBuffer:32*1024*1024});
  return JSON.parse(result);
}
function session(name){
  return (...ops)=>{
    const result=run('edit',name+'.json',JSON.stringify(ops));
    assert.ok(result.ok);
    actions.push({session:name,ops,revision:result.revision});
    return result.results.at(-1).value;
  };
}
const a=session('01-compact'),b=session('02-repair'),c=session('03-bottles');
const start={op:'open',source:'base/blueprint.json',spec:{targets:{紫晶零件:30},onlyInputs:['紫晶矿'],maxSize:[8,15],
  exactCounts:{精炼炉:1,供电桩:1},maxPower:30}};
save('parts-spec.json',{...start.spec,mode:'first',library:false});
run('make','parts-spec.json','base');
const baseline=a(start,{op:'simulate'});
assert.equal(baseline.space.area,48);
save('01-before-space.json',a({op:'space',grid:true}));
a({op:'lock',id:'in0'},{op:'save',path:'01-before.json'});
const pose={op:'place',poses:[{id:'b0',x:0,y:6,rotation:0},{id:'box0',x:0,y:11,rotation:0},{id:'power',x:1,y:9}]};
save('01-preview.json',a({op:'preview',pose}));
const move=a(pose);
assert.equal(move.pending.length,2);
a({op:'reroute'},{op:'validate'});
const compact=a({op:'simulate'},{op:'export',dir:'01-result'});
assert.equal(compact.space.area,42);
assert.deepEqual(read('base/blueprint.json').entities.in0,read('01-result/blueprint.json').entities.in0);
const compareA=a({op:'compare',sources:['01-before.json'],detail:true});
save('01-compare.json',compareA);

// Introduce a real closed input, persist it as a separate native blueprint,
// then start from that file without previous context, replay or fault metadata.
const fault=session('02-build-fault');
const raw=fault(start,{op:'configure',id:'a0',config:{'portGroups[0].ports[1].acceptRule':{base:{kind:'none'},exclude:[]}}},
  {op:'read',full:true}).b;
save('02-fault.json',raw);
const problem=b({...start,source:'02-fault.json'},{op:'simulate'},{op:'diagnose'});
save('02-diagnosis.json',problem);
assert.equal(problem.targets[0].actual,0);
assert.ok(problem.issues.some(t=>t.code==='port-conflict'&&t.port==='0.1'));
const repair=b({op:'lock',ids:['in0','a0']},{op:'optimize',rounds:1});
assert.equal(repair.result.attempts[0].method,'repair-port');
save('02-repair-step.json',repair);
const fixed=b({op:'export',dir:'02-result'});
assert.equal(fixed.targets[0].actual,30);
const compareB=b({op:'compare',sources:[{source:'02-fault.json',spec:start.spec}],detail:true});
save('02-compare.json',compareB);

const bottle=JSON.parse(readFileSync(join(root,'references/bottle-design.json'),'utf8'));
const initial=c(...bottle);
assert.equal(initial.space.area,90);
c({op:'save',path:'03-before.json'});
const first=c({op:'optimize',method:'lns',rounds:1});
c({op:'save',path:'03-intermediate.json'});
const second=c({op:'optimize',method:'cp-sat',rounds:2});
save('03-search.json',[first,second]);
const final=c({op:'export',dir:'03-result'});
assert.equal(final.targets[0].actual,30);
assert.equal(final.inputs.item_iron_ore,60);
assert.equal(final.space.area,60,'This verification requires the optional OR-Tools solver');
const compareC=c({op:'compare',sources:['03-before.json','03-intermediate.json'],detail:true});
save('03-compare.json',compareC);
for(const name of ['01-result','02-result','03-result']){
  const check=run('check',name);
  assert.equal(check.targets[0].actual,30);
  assert.ok(check.exchange.geometry&&check.exchange.simulated);
  const audit=run('share',name,name+'/game.akeblueprint.json');
  assert.equal(audit.clientVerified,false);
  assert.ok(audit.readback.geometry&&audit.readback.connections);
  save(name+'/share.json',audit);
}
const extract=m=>({size:[m.space.width,m.space.height],area:m.space.area,utilization:m.space.utilization,
  powerKW:m.powerKW,actual:m.targets[0].actual,inputs:m.inputs,lines:m.logistics.length,
  windows:m.targets[0].windows,efficiency:m.efficiency,pass:m.pass});
const summary={settings:compareC.settings,parts:[1,0].map(i=>extract(compareA.plans[i].metrics)),
  repair:[1,0].map(i=>extract(compareB.plans[i].metrics)),bottles:[1,2,0].map(i=>extract(compareC.plans[i].metrics)),
  share:{verifiedInClient:false,issued:false,akeGeometry:true,akeSimulation:true}};
if(corpus){
  const d=session('04-import');
  const source=join(corpus,'v1.4-4-core-xiranite.json');
  assert.ok(existsSync(source));
  const spec={targets:{息壤:120},onlyInputs:['清水','惰气'],external:['惰气'],exactCounts:{天有洪炉:4,单口暗管:1,双口暗管:1}};
  const imported=d({op:'open',source:relative(target,source),spec},{op:'simulate'});
  assert.equal(imported.targets[0].actual,120);
  summary.external=extract(imported);
  const lookup=d({op:'share',catalog:relative(target,corpus)});
  const mismatch=c({op:'share',catalog:relative(target,corpus)});
  assert.equal(lookup.catalog.references.length,1);
  assert.equal(mismatch.catalog.references.length,0);
  summary.share.catalog={checked:lookup.catalog.checked,unchangedMatches:1,newDesignMatches:0};
  save('04-external-check.json',{...imported,catalog:summary.share.catalog});
}
save('actions.json',actions);
save('summary.json',summary);
console.log(JSON.stringify(summary,null,2));
