import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,readFileSync,existsSync} from 'node:fs';
import {invoke,feasibility,verifyPlacement} from './native.mjs';
import {loadSource,network} from './native-network.mjs';
import {sourcePoses,routeCommand,recheckRoutes} from './native-route.mjs';
import {jointCommand} from './joint.mjs';
import {fixtureRoot as root} from './fixtures.mjs';
const city=join(root,'武陵主城-1.7-开发');
const tmp=()=>mkdtempSync(join(tmpdir(),'wuling-joint-'));
const get=p=>JSON.parse(readFileSync(p,'utf8'));
test('offset, corner and staircase bus segments connect through shared edges, never diagonals',()=>{
 const {b}=loadSource(join(city,'v1.json'));
 const pieces=['root6','bus6-0','bus6-1','bus6-2','bus6-3','ore0-s6'];
 const poses=[[24,1,0],[21,5,0],[13,12,90],[9,15,0],[2,23,90],[14,11,180]];
 const entities=Object.fromEntries(pieces.map((id,i)=>[id,{...b.entities[id],position:{x:poses[i][0],y:poses[i][1]},rotation:poses[i][2]}]));
 const src={b:{...b,entities,entityOrder:pieces,slotLinks:b.slotLinks.filter(l=>l.source.entityId==='ore0-s6')}};
 const n=network(src),p=sourcePoses(n);
 // End of the vertical run touches the source through just one tile.
 assert.equal(verifyPlacement(src,n,p).checks.placementErrors,0);
 p['bus6-3'].x=1;
 assert.throws(()=>verifyPlacement(src,n,p),/连接|源桩|放置/);
});
test('native joint can shift an obstruction while retaining a locked source and sink',async()=>{
 const d=(id,x,y,w,h,fixed=false)=>({id,box:[x,y,w,h],angle:0,fixed,pipeFree:false,beltFree:false});
 const job={version:1,board:[9,5],formations:[],devices:[d('a',0,2,1,1,true),d('b',8,2,1,1,true),d('top',4,0,1,2,true),d('bottom',4,3,1,2,true),d('obstacle',4,2,1,1)],
   edges:[{id:'gap',from:'a',to:'b',kind:'belt',fromCell:[1,2],toCell:[7,2],d:1,z:1,crossings:[]}],
   joint:{iterations:5000},routing:{partial:true,ms:1000,seed:3}};
 const {routing:t}=await invoke(job);
 assert.equal(t.initialMissing,1);assert.equal(t.missing,0);
 assert.equal(t.poses.a.x,0);assert.equal(t.poses.b.x,8);assert.equal(t.paths.gap.length,7);
 job.devices.at(-1).fixed=true;assert.equal((await invoke(job)).routing.missing,1);
});
test('joint restarts from checked partial output, keeps the core, never publishes a pending draft',async()=>{
 const dir=tmp(),prior=join(city,'原生布线/回归/联合生产候选/route');
 const result=await jointCommand(prior,dir,{iterations:2500,workers:2,flexBus:false,seed:38});
 assert.ok(result.verified>=305);assert.equal(result.movedBus,0);
 assert.equal(recheckRoutes(dir).verified,result.verified);
 assert.equal(existsSync(join(dir,'blueprint.json')),result.pass);
 assert.deepEqual(get(join(dir,'poses.json')).core,get(join(prior,'poses.json')).core);
});
test('complete layouts survive a joint round trip',async()=>{
 const dir=tmp(),g=join(dir,'g'),a=join(dir,'a'),b=join(dir,'b');
 await feasibility(join(root,'examples/紫晶零件'),g,{attempts:2});
 await routeCommand('route',g,a,{});
 assert.equal((await jointCommand(a,b,{iterations:200})).pass,true);
 assert.equal(recheckRoutes(b).verified,3);
});
test('replay must honour emergency duration, the measured generator and all outdoor loads',async()=>{
 const energy=get(join(city,'高容联合/交易联测/energy.json'));
 const result=await invoke(energy);
 assert.equal(result.grid.pass,true);
 const p=energy.energy.phases[0];
 assert.equal(result.grid.phases[0].loadKW,p.cityKW+p.fieldKW);
 p.emergencyTicks=0;
 assert.equal((await invoke(energy)).grid.pass,false);
 p.emergencyTicks=3600;p.fieldKW=3200;
 assert.equal((await invoke(energy)).grid.pass,false);
});
test('oversize sources cannot be promoted by a successful production and power probe',async()=>{
 const report=get(join(city,'高容联合/交易联测/report.json'));
 assert.equal(report.powerPass,true);assert.equal(report.productionPass,true);
 assert.equal(report.pass,false);assert.ok(report.outside>0);
 assert.deepEqual(report.maintenance,[7200,7200]);
 assert.equal(report.consumed,1800);assert.equal(report.produced,1800);
 assert.equal(report.station,'高容武陵电池');
 const t=get(join(city,'高容联合/交易联测/三站逐时核算.json'));
 assert.equal(t.rows.length,20);assert.equal(t.perHour,102960);
 for(const row of t.rows)assert.ok(Object.values(row.afterReservingGear).every(v=>v>=0));
});

import {choices,rebind} from './flex-ports.mjs';
import {gridCheck} from './grid-check.mjs';
import {writeFileSync} from 'node:fs';
const combined=join(city,'高容联合/12炉');
test('only interchangeable ports may be rebound, never a lock, direct link or reactor output',()=>{
 const src=loadSource(join(combined,'blueprint.json'));
 const n=network(src,{lock:['core']}),list=choices(n,src.b);
 const from=id=>n.edges.find(e=>e.from===id);
 const link=from('M-bal7'),pin=list(link)[0][1].key;
 assert.notEqual(pin,link.out);
 const change={[link.id]:[pin,link.in]};
 assert.equal(rebind(n,src.b,change).edges.find(e=>e.id===link.id).out,pin);
 assert.throws(()=>rebind(network(src,{lock:['M-bal7']}),src.b,change),/锁定/);
 const reactor=from('R-R-reaction');
 src.b.entities[reactor.from].config={channelRecipes:src.b.entities[reactor.from].config.channelRecipes};
 assert.equal(choices(n,src.b)(reactor)[0].length,1);
 const direct=n.edges.find(e=>!e.cells.length);
 assert.throws(()=>rebind(n,src.b,{[direct.id]:[direct.out,direct.in]}),/不可替换/);
 assert.equal(list(from('core'))[0].length,1);
});
test('dynamic pins survive native screening and separate route-check',async()=>{
 const dir=tmp(),prior=join(city,'高容联合/joint-ports');
 const result=await jointCommand(prior,dir,{iterations:2500,workers:2,flexPorts:true,seed:7});
 assert.ok(result.verified>=321);
 assert.equal(result.screened+result.geometryChecks,2);
 assert.ok(result.routeChecks<=result.geometryChecks);
 assert.equal(recheckRoutes(dir).verified,result.verified);
});
test('a live switch keeps the burning cell and primed arrays during staged startup',async()=>{
 const dir=tmp(),g=get(join(combined,'short.json'));
 for(const k of ['source','constraints'])g[k]=join(combined,g[k]);
 g.startup.seconds=300;g.warmup=480;g.observe=120;g.emergencySeconds=300;
 const cfg=join(dir,'input.json');writeFileSync(cfg,JSON.stringify(g));
 const result=await gridCheck(cfg,dir);
 assert.deepEqual(result.maintenance,[12,12]);
 assert.equal(result.powerPass,true);
 assert.equal(result.produced,3);
 assert.equal(result.emergencyJ,result.firstIgnition*result.loadKW*1000);
 assert.equal(result.rates['辉铜能量块'],60);
});
test('the delivered single city and the 20-hour ledger retain all targets',()=>{
 const routes=recheckRoutes(join(combined,'routing'));
 assert.equal(routes.verified,346);assert.equal(routes.pass,true);
 const f=join(combined,'交易联测'),q=get(join(f,'report.json')),s=get(join(f,'三站逐时核算.json'));
 assert.equal(q.pass,true);assert.equal(q.produced,1800);assert.equal(q.consumed,1800);
 assert.deepEqual(q.maintenance,[7200,7200]);
 assert.equal(s.rows.length,20);
 for(const row of s.rows)assert.ok(Object.values(row.afterReservingGear).every(v=>v>=0));
});
