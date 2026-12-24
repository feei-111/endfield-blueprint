import * as E from './engine.mjs';
import {registry as r,definition,itemName,rect} from './planning.mjs';
import {decode,verifyAll} from './verify.mjs';

const add=(p,v,k=1)=>({x:p.x+k*v.x,y:p.y+k*v.y});
const delta=(a,b)=>({x:b.x-a.x,y:b.y-a.y});
const same=(a,b)=>a.x===b.x && a.y===b.y;
const opposite=v=>({x:-v.x,y:-v.y});
const key=p=>p.x+','+p.y;
function facing(e,dir) {
  return E.getPlannerPorts(r,e,definition(e),dir).map(p=>delta(p.cell,p.outside));
}
function select(position,kinds,input,output) {
  for(const definitionId of kinds) for(const rotation of [0,90,180,270]) {
    const e={position,definitionId,rotation,config:{},tags:[],id:'branch-'+key(position)};
    if(facing(e,'input').some(v=>same(v,input)) && facing(e,'output').some(v=>same(v,output))) return e;
  }
}

// 将同一设备同侧 2:1 的优先级输出改成三路等分、两路合流。每个格位均由端口几何确定。
function split(b,source,large,small,size) {
  const ports=E.getPlannerPorts(r,source,definition(source),'output');
  const match=wire=>ports.find(p=>p.groupIndex===wire.source.groupIndex && p.portIndex===wire.source.portIndex);
  const a=match(large),z=match(small);
  if(!a || !z || a.edge!==z.edge) return;
  const front=delta(a.cell,a.outside),back=opposite(front);
  const d=delta(a.outside,z.outside),span=Math.abs(d.x)+Math.abs(d.y);
  if(!span || d.x*front.x+d.y*front.y!==0) return;
  const side={x:d.x/span,y:d.y/span},away=opposite(side);
  const start=a.outside,join=add(start,front),end=z.outside;
  const cells=new Map();
  for(const e of Object.values(b.entities)) {
    const box=rect(e);
    for(let i=0;i<box.width;i++) for(let j=0;j<box.height;j++) {
      const k=key({x:box.x+i,y:box.y+j});
      cells.set(k,cells.has(k)?null:e);
    }
  }
  if(![start,join,end].every(p=>{
    const e=cells.get(key(p));
    return e?.definitionId==='belt_straight_1x1' && facing(e,'output').some(v=>same(v,front));
  })) return;
  const turn=['belt_turn_cw_1x1','belt_turn_ccw_1x1'];
  const patch=[
    select(start,['log_splitter'],back,front),select(join,['log_converger'],back,front),
    select(end,turn,away,front),select(add(start,away),turn,side,front),select(add(join,away),turn,back,side)
  ];
  for(let i=1;i<span;i++) patch.push(select(add(start,side,i),['belt_straight_1x1'],away,side));
  if(patch.some((e,i)=>!e || (i>=3 && cells.has(key(e.position))) ||
      e.position.x<0 || e.position.y<0 || e.position.x>=size[0] || e.position.y>=size[1])) return;
  for(const e of patch) {
    const old=cells.get(key(e.position));
    if(old) e.id=old.id;
    else b.entityOrder.push(e.id);
    b.entities[e.id]=e;
  }
  delete source.config['portGroups['+z.groupIndex+'].ports['+z.portIndex+'].priorityGroup'];
  return {source:source.id,item:itemName(large.itemIds[0]),splitter:start,merger:join,ratio:[2,1]};
}

export async function balanceBranches(result,p) {
  const {context,game,wires}=result;
  if(!game.summary.geometry || game.summary.simulated || game.summary.supplement?.passed) return result;
  const b=structuredClone(result.b),changes=[];
  for(const e of Object.values(b.entities)) {
    const branches=wires.filter(w=>w.source.entityId===e.id && w.source.kind==='belt');
    if(branches.length!==2) continue;
    const [large,small]=branches.sort((a,b)=>b.perMinute-a.perMinute);
    if(large.itemIds.length!==1 || small.itemIds.length!==1 || large.itemIds[0]!==small.itemIds[0]
      || Math.abs(large.perMinute-2*small.perMinute)>1e-6 || large.perMinute+small.perMinute>E.transportCapacity('belt')) continue;
    const priority=w=>e.config['portGroups['+w.source.groupIndex+'].ports['+w.source.portIndex+'].priorityGroup'];
    if(priority(large)===priority(small)) continue;
    const change=split(b,e,large,small,context.size);
    if(change) changes.push(change);
  }
  if(!changes.length) return result;
  try {
    const saved=E.serializeBlueprintDocumentForTransfer(b);
    const decoded=decode(saved);
    const {stats,game:repaired}=await verifyAll(decoded,p,context);
    if(repaired.summary.simulated||repaired.summary.supplement?.passed)
      return {...result,b:decoded,saved,game:repaired,stats,changes};
  } catch(e) {
    if(e instanceof TypeError || e instanceof ReferenceError) throw e;
    if(process.env.END_FIELD_DEBUG) console.error('支路复测未通过',e.message);
  }
  return result;
}
