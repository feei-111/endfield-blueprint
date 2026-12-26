import assert from 'node:assert/strict'

const arrow=['↑','→','↓','←']
const direction=(a,b)=>a[0]<b[0]?1:a[0]>b[0]?3:a[1]<b[1]?2:0
const key=(layer,p)=>layer+'/'+p[0]+'/'+p[1]
const loc=t=>key(t.layer,t.box)
const xy=t=>t.box??t.path[0]
const sortXY=(a,b)=>a.zone.localeCompare(b.zone,'zh')||xy(a)[1]-xy(b)[1]||xy(a)[0]-xy(b)[0]
const index=(list,field)=>Object.fromEntries(list.map(v=>[v[field],v]))

export function shape(path){
 const pivot=[0],turns=[],self=[],seen=new Set()
 for(let i=1;i<path.length;i++){
   const [x,y]=path[i], [u,v]=path[i-1]
   assert.equal(Math.abs(x-u)+Math.abs(y-v),1,'路径格不相邻')
   if(i===path.length-1)break
   if(seen.has(path[i].join()))self.push(path[i])
   seen.add(path[i].join())
   if(path[i+1][0]!==u&&path[i+1][1]!==v)pivot.push(i)
 }
 pivot.push(path.length-1)
 for(let k=1;k<pivot.length;k++){
   const i=pivot[k-1],j=pivot[k]
   turns.push([i,j,['向上','向右','向下','向左'][direction(path[i],path[j])]+' '+(j-i)+' 格'])
 }
 return {path,turns,self}
}

// Join the incident edges into one physical run through each overlay. The straight
// arm takes precedence. If there is no straight outlet, follow a real elbow.
export function schedule(devices,lines){
 const d=index(devices,'id'),by=index(lines,'id')
 const chain=new Map(),tail=new Set()
 const fittings=devices.filter(t=>t.layer!=='device')
 for(const t of [...fittings].sort((a,b)=>Number(a.type.endsWith('converger'))-Number(b.type.endsWith('converger')))){
   const ins=lines.filter(l=>l.to===t.id),outs=lines.filter(l=>l.from===t.id)
   assert(ins.length&&outs.length,'悬空附件 '+t.id)
   const pairs=ins.flatMap(a=>outs.map(b=>({a,b,inDir:direction(a.path.at(-2),a.path.at(-1)),outDir:direction(b.path[0],b.path[1])})))
   // Two arms may reach the same merger. Continue the incoming trunk on
   // the arm already chosen by the splitter, so neither waits for the other.
   const {a,b,inDir,outDir}=pairs.find(p=>tail.has(p.a.id))??pairs.find(p=>p.inDir===p.outDir)??pairs[0]
   chain.set(a.id,b.id);tail.add(b.id)
   t.baseFlow=arrow[inDir]+(inDir!==outDir?arrow[outDir]:'')
   t.kind=t.type.endsWith('admission')?'准入口':'分汇流'
 }
 const trunks=[]
 for(const first of lines.filter(l=>!tail.has(l.id))){
   const path=[...first.path],members=[first.id],via=[]
   let last=first
   while(chain.has(last.id)){
     const id=last.to
     via.push({id,i:path.length-1})
     d[id].base=first.id
     last=by[chain.get(last.id)]
     assert(!members.includes(last.id),'循环主线')
     assert.deepEqual(path.at(-1),last.path[0])
     path.push(...last.path.slice(1))
     members.push(last.id)
   }
   const kind=path.length===2?'直连':first.layer==='pipe'?'管道':'传送带'
   trunks.push({...first,...shape(path),to:last.to,dst:last.dst,kind,members,via})
 }
 assert.equal(trunks.flatMap(l=>l.members).length,lines.length,'主线必须覆盖所有原始边')
 const stage=t=>t.id==='core'?0:t.type.startsWith('log_hongs_bus')?1:2
 const tasks=devices.filter(t=>t.layer==='device').sort((a,b)=>stage(a)-stage(b)||
   (stage(a)===1?a.box[1]-b.box[1]||b.box[0]-a.box[0]:sortXY(a,b)))
 const installed=new Set(tasks.map(t=>t.id))
 const gates=[]
 for(const layer of ['belt','pipe']){
   const pending=trunks.filter(l=>l.layer===layer).sort(sortXY)
   while(pending.length){
     // Finish branch lines near the current split before jumping to another region.
     let j=pending.findIndex(l=>installed.has(l.from)&&installed.has(l.to)&&
       [l.from,l.to].some(id=>d[id].kind==='分汇流'))
     if(j<0)j=pending.findIndex(l=>installed.has(l.from)&&installed.has(l.to))
     assert(j>=0,'分汇流器存在未处理的主干依赖 '+pending.map(t=>t.from+'>'+t.to).join(' '))
     const [line]=pending.splice(j,1)
     tasks.push(line)
     for(const {id} of line.via){
       const t=d[id]
       if(t.kind==='准入口')gates.push(t)
       else {tasks.push(t);installed.add(id)}
     }
   }
 }
 tasks.push(...gates.sort(sortXY))
 assert.equal(tasks.length,devices.length+trunks.length)
 return tasks
}

// Build a physical, direction-aware description. A bridge owns two independent
// lanes. A self-crossing visits the same cell twice, with different directions.
function physical(v){
 const tracks=new Map(),devices=new Map(),bases=new Map()
 for(const d of v.devices){
   assert(!devices.has(loc(d)))
   devices.set(loc(d),d)
 }
 for(const l of v.lines){
   const path=l.path
   for(let i=1;i<path.length-1;i++){
     const k=key(l.layer,path[i]),a=direction(path[i-1],path[i]),b=direction(path[i],path[i+1])
     const tile=tracks.get(k)??[]
     const lane={id:l.id,i,a,b,flow:arrow[a]+(a===b?'':arrow[b])}
     assert(!tile.some(s=>s.a===a),'重复通道')
     tile.push(lane);tracks.set(k,tile)
   }
 }
 for(const [x,y,layer] of v.bridges){
   const pair=tracks.get(key(layer,[x,y]))
   assert(pair?.length===2&&pair.every(s=>s.a===s.b)&&pair[0].a%2!==pair[1].a%2)
 }
 assert.equal([...tracks.values()].filter(s=>s.length===2).length,v.bridges.length)
 assert.equal(tracks.size,v.count)
 for(const t of v.tasks)if(t.path)for(const {i} of t.via??[]){
   const p=t.path[i]
   bases.set(key(t.layer,p),{a:direction(t.path[i-1],p),b:direction(p,t.path[i+1])})
 }
 return {devices,tracks,bases}
}
const laneMatch=(a,b)=>a.a===b.a&&a.b===b.b
const sameBody=(a,b)=>a.type===b.type&&a.r===b.r&&a.box.join()===b.box.join()
const peerLayer=z=>z==='belt'?'pipe':'belt'
function diffTasks(v,other,remove){
 const here=physical(v),there=physical(other)
 const owners=new Map()
 const target=k=>there.tracks.get(k)??(remove&&there.bases.has(k)?[there.bases.get(k)]:[])
 const queue=remove?[...v.lines.slice().sort(sortXY),...v.devices.filter(d=>d.layer!=='device').sort(sortXY),
                      ...v.devices.filter(d=>d.layer==='device').sort(sortXY)]:v.tasks
 const delta=[],config=new Set()
 for(const t of queue){
   if(t.box){
     const otherDevice=there.devices.get(loc(t))
     if(otherDevice&&sameBody(t,otherDevice)){
       if(t.setting===otherDevice.setting)continue
       t.edit={op:'configure',other:otherDevice.tip,otherId:otherDevice.id}
       config.add(t.id)
     }else{
       const mate=other.devices.find(m=>m.id===t.id)
       t.edit={op:remove?'remove':'place',mate:mate?.box}
       if(t.layer!=='device'){
         const under=there.tracks.get(loc(t))??[]
         t.edit.under=under.map(s=>s.flow)
       }
     }
     delta.push(t.id);continue
   }
   const runs=[],notes=[],active=[],via=new Map(t.via?.map(z=>[z.i,z.id]))
   for(let i=1;i<t.path.length-1;i++){
     const p=t.path[i],k=key(t.layer,p),u=direction(t.path[i-1],p),w=direction(p,t.path[i+1])
     const current=here.tracks.get(k)??[],opposite=target(k)
     const lane=current.find(s=>s.a===u&&s.b===w)
     const prevDevice=there.devices.get(k)
     // A fitting (even on a zero-length connection) needs a real base tile first.
     if(via.has(i)){
       const attachment=here.devices.get(k)
       assert(attachment?.id===via.get(i))
       if(prevDevice&&sameBody(prevDevice,attachment))continue
       const already=opposite.some(s=>s.a===u&&s.b===w)
       active.push(i)
       notes.push({i,base:via.get(i),already,flow:attachment.baseFlow})
       continue
     }
     assert(lane,'未定位到物理线路 '+t.id+' '+k)
     const keep=opposite.some(s=>laneMatch(lane,s))
     const cross=current.length===2||opposite.length===2
     if(keep)continue
     const peer=peerLayer(t.layer)
     const also=here.tracks.has(key(peer,p))||here.devices.has(key(peer,p))
     const retained=current.filter(s=>opposite.some(l=>laneMatch(s,l)))
     const self=current.length===2&&(current[0].id===current[1].id||t.self.some(q=>q.join()===p.join()))
     const note={i,flow:lane.flow}
     // When dismantling a bridge that disappears entirely, claim the tile once.
     if(cross){
       note.cross=true;note.self=self
       note.here=current.map(l=>l.flow)
       note.keep=retained.map(l=>l.flow)
       if(!remove&&current.length===2&&!retained.length)note.first=!owners.has(k)
     }
     if(also)note.also=peer
     if(prevDevice)note.fitting=prevDevice.name
     if(remove&&owners.has(k)){
       note.owner=owners.get(k);notes.push(note);continue
     }
     if(cross||also||prevDevice)notes.push(note)
     active.push(i)
     owners.set(k,t.id)
   }
   if(!active.length)continue
   // Record the successive ranges separately so the UI never suggests
   // dragging through a retained bend or background segment.
   const confirm=notes.filter(n=>n.base&&n.already).map(n=>n.i)
   const bridgeIndex=notes.filter(n=>n.cross).map(n=>n.i)
   for(const i of active){
     const r=runs.at(-1)
     if(r&&r[1]+1===i&&![i,i-1].some(j=>confirm.includes(j)||bridgeIndex.includes(j)))r[1]=i
     else runs.push([i,i])
   }
   t.edit={op:remove?'remove':'place',runs,notes}
   delta.push(t.id)
 }
 // Every disappearing physical location must have exactly one dismantle owner.
 for(const [k,lanes]of here.tracks){
   if(lanes.some(l=>!target(k).some(q=>laneMatch(l,q))))assert(owners.has(k),'遗漏线路 '+k)
 }
 // Stop the affected feeds before dismantling the machinery they supply.
 if(remove)delta.sort((a,b)=>Number(config.has(b))-Number(config.has(a)))
 return delta
}
export function compare(old,next){
 // Dismantling uses the old logical lines, assembly uses the joined construction runs.
 old.tasks=[...old.devices,...old.lines]
 for(const e of old.lines)e.members=[e.id]
 old.delta=diffTasks(old,next,true)
 next.delta=diffTasks(next,old,false)
 return {remove:old.delta.length,place:next.delta.length}
}
