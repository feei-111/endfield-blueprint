import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setSource,read} from './design-state.mjs';
import {registry as r,prepare,itemId} from './planning.mjs';
import {scan} from './design-graph.mjs';
import {Router} from './routing.mjs';
import {simplify,simplifyJunctions} from './simplify.mjs';
import {budget,buildCost} from './cost.mjs';
import {trim} from './trim.mjs';
import {network} from './native-network.mjs';
import {sourcePoses} from './native-route.mjs';
import {verifyPlacement} from './native.mjs';
import * as E from './engine.mjs';

import {fixtureRoot} from './fixtures.mjs';
const example=join(fixtureRoot,'examples/紫晶零件');
const temp=()=>join(mkdtempSync(join(tmpdir(),'trim-')),'out');
function mockup(){
 const b={...read(join(example,'blueprint.json')),baseId:'wuling_protocol_core',entities:{},entityOrder:[],slotLinks:[]};
 const add=(id,definitionId,x,y,rotation=0)=>{
   b.entityOrder.push(id);
   return b.entities[id]={id,definitionId,position:{x,y},rotation,tags:[],config:{}};
 };
 const g=new Router([18,12],[]);
 for(const y of [1,6]){
   const e=add('water'+y,'udpipe_unloader_1',1,y,0);
   setSource(b,e,'清水');
   add('sink'+y,'liquid_cleaner_1',10,y);
   for(let i=4;i<10;i++)g.pipe[g.at(i,y+1)]={d:1,z:1};
 }
 add('p','power_diffuser_1',13,4);
 for(const e of g.logistics()){b.entities[e.id]=e;b.entityOrder.push(e.id)}
 return {b,add};
}
test('two high-demand water networks require independent outputs, both physically connected',()=>{
 const {b}=mockup(),c=simplify(b,[18,12],{},{rates:{water1:90,water6:90}});
 assert.equal(c.changes.find(v=>v.item).op,'share-dual');
 assert.equal(budget(b).devices-budget(c.b).devices,1);
 assert.equal(buildCost(c.b).doubles,1);
 const l=scan(c.b).lines;assert.equal(l.length,2);
 assert.equal(new Set(l.map(t=>t.out)).size,2);
 assert.equal(c.b.slotLinks.length,1);
 const n=network({b:c.b});verifyPlacement({b:c.b},n,sourcePoses(n));
 // Meter actual transfers at both downstream devices using the simulator.
 const doc={...E.createWorldDocument({baseId:b.baseId}),entities:c.b.entities,entityOrder:c.b.entityOrder,slotLinks:c.b.slotLinks};
 const top=E.compileSimulationTopology({document:doc,registry:r,poweredEntityIds:E.collectPoweredEntityIds(Object.values(doc.entities),r.entityDefinitions),standardTickRate:2,activeActivityIds:[]});
 const engine=E.createFactorioDenseBlueprintEngine(r,{topology:top,powerMode:'infinite',
   initialSlots:[{entityId:'device:warehouse:'+b.baseId,storageGroupId:'warehouse',slotId:itemId('清水'),itemType:itemId('清水'),count:600,ignoreStock:false}]});
 const sinks=new Set();
 for(let i=0;i<180;i++){
    engine.advance();engine.visitTransfers(v=>{
      const e=top.transferEdges[v.edgeId],id=top.devices[top.ports[e.targetPortId].deviceId].sourceEntityId;
      if(id?.startsWith('sink')&&v.amount>0)sinks.add(id);
    });
 }
 engine.dispose();assert.deepEqual([...sinks].sort(),['sink1','sink6']);
});
test('a single tap can feed both low-load branches, never mix fluids, respect count and user locks',()=>{
 const {b}=mockup(),steps={rates:{water1:30,water6:30},outlets:'single'};
 const v=simplify(b,[18,12],{},steps);
 assert.equal(v.changes.find(t=>t.item).op,'share-single');
 assert.equal(buildCost(v.b).singles,1);
 for(const c of [{lock:['water6']},{exactCounts:{单口暗管:2}}])
   assert.equal(buildCost(simplify(b,[18,12],c,steps).b).singles,2);
 setSource(b,b.entities.water6,'惰气');
 assert.equal(buildCost(simplify(b,[18,12],{},steps).b).singles,2);
});
test('one-in/one-out junctions simplify but filtered or locked ones do not',()=>{
 const {b}=mockup();
 const a=Object.values(b.entities).find(e=>e.position.x===6&&e.position.y===2);
 a.definitionId='pipe_splitter';a.rotation=270;
 assert.equal(simplifyJunctions(b,{lock:[a.id]}).removed.length,0);
 const result=simplifyJunctions(b);
 assert.equal(result.removed.length,1);
 assert.equal(scan(result.b).lines.length,2);
 assert.equal(budget(result.b).devices,budget(b).devices);
 a.config['portGroups[1].ports[0].priorityGroup']=3;
 assert.equal(simplifyJunctions(b).removed.length,0);
});
test('a one-input belt merger can become an ordinary belt with the same endpoints',()=>{
 const b=read(join(example,'blueprint.json'));
 const l=scan(b).lines.find(l=>l.cells.length);
 const e=b.entities[l.cells[0]];
 const d=E.getPlannerPorts(r,e,r.queries.findEntityDefinition(e.definitionId),'output')[0].edge;
 e.definitionId='log_converger';e.rotation=['SOUTH','WEST','NORTH','EAST'].indexOf(d)*90;
 const z=simplifyJunctions(b);
 assert.deepEqual(z.removed,[e.id]);assert.equal(scan(z.b).orphans.length,0);
});
test('budget includes reserves and rejects over-budget exports',async()=>{
 const {b}=mockup(),base=budget(b);
 assert.throws(()=>budget(b,{reservedDevices:base.cap-base.devices+1}),/超出 1/);
 assert.throws(()=>prepare({targets:{紫晶零件:30},maxDevices:-1}),/maxDevices/);
 const out=temp(),bad=await trim(example,out,{maxDevices:0,iterations:0});
 assert(!bad.pass&&!existsSync(join(out,'blueprint.json')));
 const ok=await trim(example,temp(),{objective:'build',iterations:0});
 assert(ok.pass);
});

test('source city: simplification removes the seven redundant branches and keeps power after sharing',()=>{
 const path=join(fixtureRoot,'武陵主城-1.7-开发/高容联合/12炉/');
 const b=read(join(path,'blueprint.json')),cfg=read(join(path,'constraints.json'));
 const simple=simplify(b,[80,80],{...cfg,lock:['core']},{storage:true,supply:false});
 assert.equal(simple.changes[0].ids.length,7);
 assert(simple.changes.some(e=>e.op==='share-power'));
 assert(simple.changes.some(e=>e.op==='share-storage'));
 assert(budget(simple.b).devices<432);
 assert.equal(budget(b).devices,432);
 assert.deepEqual(simple.b.entities.core,b.entities.core);
 const n=network({b:simple.b},cfg);verifyPlacement({b:simple.b},n,sourcePoses(n));
 assert(!scan(simple.b).orphans.length);
});
test('native polishing shortens a nonessential detour without swapping locked positions',async()=>{
 const {polish}=await import('./polish.mjs');
 const {b}=mockup();
 const before=buildCost(b);
 const remove=Object.values(b.entities).filter(e=>e.position.y===2&&e.definitionId.startsWith('pipe_'));
 for(const e of remove)delete b.entities[e.id];
 b.entityOrder=b.entityOrder.filter(k=>b.entities[k]);
 const g=new Router([18,12],[]);
 for(const [x,y,d,z]of [[4,2,1,2],[4,3,2,2],[4,4,2,1],[5,4,1,1],[6,4,1,1],[7,4,1,1],[8,4,1,0],[8,3,0,0],[8,2,0,1],[9,2,1,1]])g.pipe[g.at(x,y)]={d,z};
 for(const e of g.logistics()){b.entities[e.id]=e;b.entityOrder.push(e.id)}
 assert(buildCost(b).detour>0);
 const {b:result}=await polish(b,{board:[18,12],lock:['sink6']},{iterations:120,seed:3,objective:'build'});
 assert.deepEqual(result.entities.sink6,b.entities.sink6);
 assert.equal(buildCost(result).detour,before.detour);
 assert(buildCost(result).effort<buildCost(b).effort);
});

test('trim on a live city rejects an impossible budget even when all lines are complete',async()=>{
 const out=temp();
 const prior=join(fixtureRoot,'武陵主城-1.7-开发/高容联合/12炉/short.json');
 const result=await trim(prior,out,{iterations:0,maxDevices:5,storage:true,lock:['core']});
 assert.equal(result.pass,false);assert(!existsSync(join(out,'blueprint.json')));
 assert(read(join(out,'trim.json')).runs.every(x=>x.cost.over>0));
});
