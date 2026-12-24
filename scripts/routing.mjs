// 模块内部的有向网格布线。普通物流与管道分层，桥只能正交直穿。
import * as E from './engine.mjs';
import {registry as r,definition,rect} from './planning.mjs';

const edges=['NORTH','EAST','SOUTH','WEST'];
const ports=(e,dir)=>E.getPlannerPorts(r,e,definition(e),dir);
const poses=new Map();
function pose(kind,incoming,outgoing) {
  const key=kind+incoming+outgoing;
  if(!poses.has(key)) {
    for(const shape of ['straight','turn-cw','turn-ccw']){
      const definitionId=r.queries.resolveLogisticsDefinitionId(kind,shape);
      for(const rotation of [0,90,180,270]){
        const e={definitionId,rotation,position:{x:0,y:0}};
        if(ports(e,'input')[0].edge===edges[incoming^2] && ports(e,'output')[0].edge===edges[outgoing])
          poses.set(key,{definitionId,rotation});
      }
    }
  }
  return poses.get(key);
}

export class Router {
  constructor(size,machines) {
    const [w,h]=size;
    this.stride=w+2;
    this.delta=[-this.stride,1,this.stride,-1];
    const n=this.stride*(h+2);
    this.free=new Uint8Array(n);
    for(let y=0;y<h;y++)this.free.fill(1,this.at(0,y),this.at(0,y)+w);
    this.ports=new Map();
    for(const e of machines) {
      const t=rect(e);
      for(let x=t.x;x<t.x+t.width;x++)for(let y=t.y;y<t.y+t.height;y++){
        if(x<0||x>=w||y<0||y>=h||!this.free[this.at(x,y)])throw Error('设备重叠或越界');
        this.free[this.at(x,y)]=0;
      }
      for(const dir of ['input','output'])for(const p of ports(e,dir)){
        const id=e.id+dir+p.kind;
        if(!this.ports.has(id))this.ports.set(id,[]);
        this.ports.get(id).push({cell:this.at(p.outside.x,p.outside.y),dir:edges.indexOf(p.edge)^(dir==='input'?2:0)});
      }
    }
    this.belt=new Array(n);
    this.pipe=new Array(n);
    this.paths=new Map();
    this.reusedRoutes=0;
    this.queue=new Int32Array(n*4);
    this.prev=new Int32Array(n*4);
    this.goal=new Int8Array(n);
  }
  at(x,y){return (y+1)*this.stride+x+1;}
  get(id,dir,kind){return this.ports.get(id+dir+kind)??[];}

  // 每个状态含进入方向。按设备的全部可用输出口一次入队，避免逐端口重复找路。
  wire(from,to,reverse=false,reuse=false) {
    return this.routePorts(this.get(from,'output','belt'),this.get(to,'input','belt'),{reverse,reuse});
  }

  // 拆线重排时允许调用者固定原始端口，并选择独立的物料层和阻塞掩码。
  routePorts(outs,ins,{reverse=false,reuse=false,kind='belt',free=this.free}={}) {
    const {prev,queue,goal,delta}=this,layer=this[kind];
    let key,origin;
    if(reuse&&outs.length&&ins.length){
      // 按相对端口位置识别同形连接。只复制无桥且路径仍空闲的路线，冲突时正常寻路。
      origin=outs[0].cell;
      const signature=ports=>ports.map(p=>4*(p.cell-origin)+p.dir).join(',');
      key=kind+'/'+signature(outs)+'/'+signature(ins);
      const path=this.paths.get(key);
      if(path&&path.every(({offset})=>free[origin+offset]&&!layer[origin+offset])){
        for(const {offset,d,z} of path)layer[origin+offset]={d,z};
        this.reusedRoutes++;
        return true;
      }
    }
    prev.fill(-2);goal.fill(-1);
    let head=0,tail=0;
    for(const p of ins)goal[p.cell]=p.dir;
    for(let i=0;i<outs.length;i++){
      const {cell,dir}=outs[reverse?outs.length-1-i:i];
      if(!free[cell])continue;
      const u=cell*4+dir;
      prev[u]=-1;queue[tail++]=u;
    }
    while(head<tail) {
      const u=queue[head++],q=u>>2,d=u&3,old=layer[q];
      if(old&&(old.bridge||old.d!==old.z||!((d^old.d)&1)))continue;
      let z=goal[q];
      if(z>=0 && z!==(d^2) && (!old||d===z)){
        let path=key?[]:null;
        for(let i=u;i!==-1;i=prev[i]){
          const k=i>>2;
          if(layer[k])path=null;
          path?.push({offset:k-origin,d:i&3,z});
          layer[k]=layer[k]?{bridge:true}:{d:i&3,z};
          z=i&3;
        }
        if(path)this.paths.set(key,path);
        return true;
      }
      for(let i=0;i<(old?1:3);i++){
        const dir=(d+[0,1,3][i])&3,next=q+delta[dir],v=next*4+dir;
        if(free[next]&&prev[v]===-2){prev[v]=u;queue[tail++]=v;}
      }
    }
    return false;
  }

  // 从用水口反向找最近的可接主管。分流、桥接位置不能压住传送带或互相重叠。
  connect(sink,source,group,reserved,order) {
    const {prev,queue,belt,pipe,free,delta}=this;
    const {cell:start,dir:end}=sink;
    if(!free[start]||!free[source.cell]||(pipe[start]&&(belt[start]||pipe[start].bridge)))return false;
    prev.fill(-2);prev[start]=-1;queue[0]=start;
    let head=0,tail=1;
    while(head<tail){
      const q=queue[head++],old=pipe[q],z=q===start?end:delta.indexOf(prev[q]-q);
      const join=old && old.group===group && !belt[q] && !(old.mask&(1<<z));
      if((q===source.cell&&!old&&z!==(source.dir^2))||join) {
        let d=source.dir;
        for(let k=q;k!==-1;k=prev[k]){
          const out=k===start?end:delta.indexOf(prev[k]-k);
          if(k===q && join){old.split=true;old.mask|=1<<out;}
          else pipe[k]=pipe[k]?{bridge:true}:{d,z:out,group,mask:(1<<(d^2))|(1<<out)};
          d=out;
        }
        return true;
      }
      if(old&&(old.bridge||belt[q]||old.mask!==((z&1)?5:10)))continue;
      for(let i=0;i<4;i++){
        const d=(order+i)%4,next=q+delta[d],neighbor=pipe[next];
        if(d===z || (old&&d!==(z^2)) || !free[next] || prev[next]!==-2)continue;
        if(reserved.includes(next) && next!==source.cell)continue;
        if(neighbor&&(neighbor.bridge||belt[next]||(neighbor.mask&(1<<(d^2)))))continue;
        prev[next]=q;queue[tail++]=next;
      }
    }
    return false;
  }

  logistics() {
    const result=[];
    for(const kind of ['belt','pipe']){
      this[kind].forEach((piece,k)=>{
        if(!piece)return;
        const {d,z,bridge,split,valve}=piece;
        let transform;
        if(bridge)transform={definitionId:kind==='belt'?'log_connector':'pipe_connector',rotation:0};
        else if(split||valve)transform={definitionId:split?'pipe_splitter':'pipe_admission',rotation:(d^2)*90};
        else transform=pose(kind,d,z);
        if(!transform)throw Error('无效物流转弯');
        const position={x:k%this.stride-1,y:Math.floor(k/this.stride)-1};
        const config=valve?{'portGroups[0].ports[0].admissionRule':valve}:{};
        result.push({id:kind+k,...transform,position,config,tags:[]});
      });
    }
    return result;
  }
}
