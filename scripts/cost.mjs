import * as E from './engine.mjs';
import {registry as r,requireThat as assert} from './planning.mjs';
import {scan} from './design-graph.mjs';

export function budgetOptions(o){
 for(const k of ['maxDevices','reservedDevices'])if(o[k]!==undefined)
   assert(Number.isSafeInteger(o[k])&&o[k]>=0,k+' 须为非负整数');
 if(o.objective!==undefined)assert(['area','devices','build'].includes(o.objective),'objective 可选 area、devices、build');
}

// Use the simulator's per-map totals, including built-ins and zero-weight pipes.
export function budget(b,o={},strict=true,usage){
 budgetOptions(o);
 const limits=usage??E.collectBaseFacilityUsage({registry:r,document:{...E.createWorldDocument({baseId:b.baseId}),
   entities:b.entities,entityOrder:b.entityOrder,slotLinks:b.slotLinks},relatedDocuments:[]});
 const reserved=o.reservedDevices??0;
 const map=limits.maps.find(m=>m.deviceCountContributingBaseIds.includes(b.baseId))??limits.maps[0];
 assert(map,'无地图设备计数 '+b.baseId);
 const cap=map.deviceCountLimit??null;
 if(strict&&map.pressureLimit!=null)assert(map.pressure<=map.pressureLimit,'地图压力超限 '+map.pressure+'/'+map.pressureLimit);
 const available=Math.min(o.maxDevices??Infinity,cap==null?Infinity:cap-reserved);
 const count=map.deviceCount;
 const over=Math.max(0,count-available);
 if(strict)assert(!over,'设备名额不足 '+count+' / '+available+'，超出 '+over+'，地图预留 '+reserved);
 return {devices:count,pressure:map.pressure,cap,reserved,available:Number.isFinite(available)?available:null,over};
}

export function buildCost(b,lines=scan(b).lines){
 const es=Object.values(b.entities),count=t=>es.filter(e=>e.definitionId===t).length;
 const beltBridges=count('log_connector'),pipeBridges=count('pipe_connector');
 let tiles=0,bends=0,selfCrossings=0,adjacentBridges=0,longestRun=0,detour=0,strokes=0;
 for(const line of lines){
   const cells=line.cells;
   if(!cells.length)continue;
   tiles+=cells.length;strokes++;
   const seen=new Set();let run=0;
   for(const id of cells){
     const e=b.entities[id];
     if(seen.has(id))selfCrossings++;
     seen.add(id);
     if(/_turn_/.test(e.definitionId)){bends++;strokes++;}
     if(/^(log|pipe)_connector$/.test(e.definitionId)){
       if(run)adjacentBridges++;
       longestRun=Math.max(++run,longestRun);
     }else run=0;
   }
   const a=b.entities[cells[0]].position,z=b.entities[cells.at(-1)].position;
   detour+=cells.length-1-Math.abs(a.x-z.x)-Math.abs(a.y-z.y);
 }
 // Relative effort, not seconds. Count bridge locations once, including self-crossings.
 const placements=es.filter(e=>!r.queries.isBelt(e.definitionId)&&!r.queries.isPipe(e.definitionId)).length;
 const effort=placements*4+strokes*5+tiles+detour+8*(beltBridges+pipeBridges)+14*adjacentBridges+95*selfCrossings;
 return {effort,placements,beltBridges,pipeBridges,adjacentBridges,longestRun,selfCrossings,bends,strokes,tiles,detour,
   singles:count('udpipe_unloader_1'),doubles:count('udpipe_unloader_2'),poles:count('power_diffuser_1'),boxes:count('storager_1')};
}
