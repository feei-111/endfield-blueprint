import {budget} from './cost.mjs';
// The logistics kernel supplies actual fuel completion ticks. The native power
// replay tests that very schedule against city + off-map load without guessing
// generator uptime, resetting storage between stages or crediting future fuel.
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {simulateRegion} from './region.mjs';
import {decode} from './verify.mjs';
import {network} from './native-network.mjs';
import {invoke} from './native.mjs';
import {registry as r,requireThat as assert,itemName,rect} from './planning.mjs';
import {read} from './design-state.mjs';
export async function gridCheck(file,out){
 assert(file&&out,'grid-check 规格.json 新目录');
 const cfg=read(file),dir=dirname(resolve(file)),target=resolve(out);
 assert(!existsSync(join(target,'report.json')),'请指定新目录');
 const {source,constraints,field,diagnostic=false,emergencySeconds=0,observe=72000,warmup=0,startup,ticks=2}=cfg;
 const limits=read(resolve(dir,constraints));
 const b=decode(readFileSync(resolve(dir,source),'utf8'));
 const n=network({b},limits),cityKW=n.kw,stations=n.devices.filter(v=>v.type==='power_sta_1');
 const cost=budget(b,limits);
 const [w,h]=n.board;
 const outside=Object.values(b.entities).filter(e=>{const p=rect(e);return p.x<0||p.y<0||p.x+p.width>w||p.y+p.height>h}).length;
 assert(stations.length===1,'当前全网核算支持一座热能池');
 const recipe=r.queries.findRecipeDefinition(stations[0].config.channelRecipes?.default);
 assert(recipe?.machineId==='power_sta_1'&&recipe.powerOutput>0,'热能池需要明确燃料配方');
 const fuel=recipe.inputs[0].itemId,cell=itemName(fuel);
 const durations=recipe.durationSeconds*ticks,boot=(startup?.seconds??0)*ticks;
 const from=boot+warmup*ticks,endTick=from+observe*ticks;
 assert(Number.isSafeInteger(warmup)&&warmup>=0&&Number.isSafeInteger(observe)&&observe>0&&[2,4].includes(ticks)&&Number.isSafeInteger(endTick)&&endTick<=100000000,'观测窗口或步频无效');
 assert(typeof diagnostic==='boolean'&&Number.isInteger(emergencySeconds)&&emergencySeconds>=0&&emergencySeconds<=1800&&emergencySeconds*ticks<=from,'应急电源限启动阶段且不超过 30 分钟');
 assert(!startup||Array.isArray(startup.items)&&startup.items.every(k=>k!==cell&&k!==fuel),'禁止从先启仓库带入电池');
 assert(field&&Object.keys(field).length,'请填写野外设备数量');
 let fieldKW=0;
 for(let [id,count] of Object.entries(field)){
   const d=r.queries.findEntityDefinition(id);
   assert(d&&/^(miner_[234]|water_pump_1|gas_pump_1)$/.test(id)&&Number.isInteger(count)&&count>=0,'未知采集设备或数量错误 '+id);
   fieldKW+=d.powerDemand*count;
 }
 const targets={},netTargets={};
 for(const [name,rate]of Object.entries(limits.targets)){
   assert(typeof rate==='number'&&Number.isFinite(rate)&&rate>0,'目标须为正数 '+name);
   const toDepot=cfg.rebuild.includes(name);
   (toDepot?targets:netTargets)[name]=rate;
 }
 const made=[],burns=[],stock={},assembler=new Map();
 for(const v of r.recipeDefinitions)if(v.outputs.some(o=>o.itemId===fuel))assembler.set(v.id,v.outputs.find(o=>o.itemId===fuel).amount);
 const probe={diagnostic,invalid:[],lookahead:durations,
  complete(t,d,k){if(k===recipe.id)burns.push(t);if(t<=endTick&&assembler.has(k))made.push([t,assembler.get(k)])},
  sample(label,slots){stock[label]=Object.fromEntries(slots.filter(s=>s.slotId.includes('warehouse:')&&s.itemType&&!s.ignoreStock&&s.count).map(s=>[itemName(s.itemType),s.count]))}
 };
 const result=simulateRegion({bases:[{base:limits.base,maxSize:n.board}],targets,resources:limits.maxResources,ticks,observe,warmup,startup,sink:'rebuilding'},[b],probe);
 const phase={name:'city+field',cityKW,fieldKW,endTick,emergencyTicks:emergencySeconds*ticks,
   stations:[{id:stations[0].id,kW:recipe.powerOutput,durationTicks:durations,completed:burns}]};
 const energy={ticks,baseKW:0,capacityJ:100000000,initialJ:0,phases:[phase]};
 const {grid}=await invoke({version:1,energy});
 const consumed=burns.filter(t=>t>from&&t<=endTick).length;
 const produced=made.reduce((s,[t,v])=>s+(t>from?v:0),0);
 const firstIgnition=burns.length?(burns[0]-durations)/ticks:null;
 const net=Object.fromEntries(Object.keys(netTargets).map(k=>[k,((stock.end[k]??0)-(stock.start[k]??0))*60/observe]));
 const short=Object.keys(net).filter(k=>net[k]+1e-6<netTargets[k]);
 const powerPass=grid.pass&&consumed>0&&produced>=consumed&&burns[0]-durations<=from&&grid.phases[0].peakKW>=cityKW+fieldKW;
 // Check that the declared field fleet can actually deliver measured inflows.
 const pulled=n=>result.pulls[n]??0;
 const fleet={
   miner_2:Math.ceil(pulled('源矿')/20),miner_3:Math.ceil(pulled('蓝铁矿')/20),
   miner_4:Math.ceil(pulled('赤铜矿')/20),
   water_pump_1:Math.ceil((pulled('清水')+pulled('赤铜矿'))/60)+Math.ceil(pulled('沉积酸')/60),
   gas_pump_1:Math.ceil(pulled('惰气')/20)+Math.ceil(pulled('息壤气')/20)
 };
 const fieldShort=Object.keys(fleet).filter(id=>(field[id]??0)<fleet[id]);
 const productionPass=!short.length&&!fieldShort.length&&result.issues.every(x=>x.code==='invalid-layout');
 const summary={cost,fieldShort,pass:powerPass&&productionPass&&result.pass&&!outside,powerPass,productionPass,outside,
   station:cell,produced,consumed,firstIgnition,cityKW,fieldKW,...grid.phases[0],rates:result.rates,net,
   maintenance:[result.deliveries.passed,result.deliveries.scheduled],short,issues:result.issues.slice(0,4)};
 mkdirSync(target,{recursive:true});
 const write=(f,d)=>writeFileSync(join(target,f),JSON.stringify(d)+'\n');
 write('energy.json',{version:1,energy});write('production.json',result);
 write('report.json',{...summary,source,field,fleet,emergencySeconds,observe,warmup,stock,bootStock:result.ahead});
 return summary;
}
