import {network} from './native-network.mjs';
import {invoke,verifyPlacement} from './native.mjs';
import {choices} from './flex-ports.mjs';
import {sourcePoses,routingInput,materialize,inspectRoutes} from './native-route.mjs';
import {requireThat as assert} from './planning.mjs';
import {same} from './design-graph.mjs';

const angle=p=>['NORTH','EAST','SOUTH','WEST'].indexOf(p.edge)^(p.direction==='input'?2:0);
export async function polish(b,options,{iterations=18000,seed=1,ms=6000,simple=false,swapDocks=true,objective}={}){
 const src={b},n=network(src,options),poses=sourcePoses(n);
 const {geometry:g}=verifyPlacement(src,n,poses);
 const input=routingInput(n,g,{ms,seed,partial:true});
 const alternatives=choices(n,b),fixed=new Set(n.devices.filter(d=>d.locked).map(d=>d.id));
 const [w,h]=n.board;
 const valid=p=>p.outside.x>=0&&p.outside.y>=0&&p.outside.x<w&&p.outside.y<h;
 const encode=p=>[p.outside.x,p.outside.y,angle(p),p.key];
 for(const [i,e] of input.edges.entries()){
   const l=g.pending[i],source=b.entities[l.from];
   const [outs,ins]=alternatives(l);
   e.outs=outs.filter(valid).map(encode);e.ins=ins.filter(valid).map(encode);
   e.sink=l.to;
   e.fixed=fixed.has(l.from)||fixed.has(l.to);
   if(l.crossings.length===1){
     const t=e.crossings[0];
     e.laneGroup=[t.id,t.lane.length].join('/');
   }
   if(source.definitionId==='unloader_1'&&l.itemId&&e.outs.length===1)
     e.sourceGroup=JSON.stringify([swapDocks?'movable':[l.from],source.definitionId]);
   assert(e.original,'缺少路径 '+l.id);
 }
 if(!input.edges.length)return {b};
 input.polish={iterations,simple,shorter:objective==='build'};
 const {routing:{edits,...stats}}=await invoke(input);
 assert(edits,'原生程序版本过旧，请重新构建');
 const byId=new Map(n.edges.map(l=>[l.id,l])),row=new Map(input.edges.map(e=>[e.id,e]));
 const originalPoses={...poses};
 const paths={},ids=new Set(),channels=new Set();
 const edges=n.edges.map(l=>{
    if(!l.cells.length)return l;
    const t=edits[l.id],a=row.get(l.id),s=row.get(t.source),c=row.get(t.lane);
    assert(!ids.has(t.source)&&!channels.has(t.lane),'重复来源或穿阵通道');
    ids.add(t.source);channels.add(t.lane);
    assert(s===a||(!a.fixed&&!s.fixed&&a.sourceGroup&&a.sourceGroup===s.sourceGroup),'供料来源改变');
    assert(c===a||(!a.fixed&&!c.fixed&&a.laneGroup&&a.laneGroup===c.laneGroup),'穿阵关系改变');
    assert(s.outs.some(p=>p[3]===t.out)&&a.ins.some(p=>p[3]===t.in),'非法端口');
    if(a.fixed)assert(same(t.path,a.original)&&t.out===l.out&&t.in===l.in,'固定线路改变');
    paths[l.id]=t.path;
    const corridor=t.path.map(([x,y])=>[x,y]);
    const crossings=byId.get(t.lane).crossings.map(c=>{
      const lane=t.reverse?c.lane.slice().reverse():c.lane;
      const [x,y]=lane[0],first=corridor.findIndex(([u,v])=>x===u&&y===v);
      assert(first>=0&&same(corridor.slice(first,first+c.steps),lane),'穿阵路径发生变化');
      return {...c,first,lane};
    });
    if(s!==a)poses[l.from]=originalPoses[byId.get(t.source).from];
    return {...l,out:t.out,in:t.in,corridor,crossings};
 });
 const m={...n,edges};
 const {geometry}=verifyPlacement(src,m,poses);
 const next=materialize(m,geometry,paths);
 inspectRoutes(m,geometry,next,paths);
 return {b:next,stats};
}
