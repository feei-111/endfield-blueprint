import * as E from './engine.mjs';
import {registry as r,definition,label,rect,itemName,round} from './planning.mjs';
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const directions={NORTH:'上',EAST:'右',SOUTH:'下',WEST:'左'};
const purpose={supply:'供料',product:'成品',byproduct:'副产物',power:'供电',production:'加工',environment:'环境',auxiliary:'辅助'};
const names=flows=>flows.map(f=>itemName(f.itemId)+' '+round(f.perMinute)).join(' + ');
const list=a=>a.length?a.map(s=>'<li>'+esc(s)+'</li>').join(''):'';
const text=(x,y,s,size=11,fill='#1d333b')=>'<text x="'+x+'" y="'+y+'" font-size="'+size+'" fill="'+fill+'" text-anchor="middle" dominant-baseline="central">'+esc(s)+'</text>';

export function drawEntity(e,n) {
  const d=definition(e),name=label(d),box=rect(e);
  const x=box.x*36,y=box.y*36,w=box.width*36,h=box.height*36;
  const small=box.width===1&&box.height===1;
  const pipe=r.queries.isPipeFamily(e.definitionId),belt=r.queries.isBeltFamily(e.definitionId);
  const kind=pipe?'pipe':belt?'belt':'device';
  const ports=['input','output'].flatMap(dir=>E.getPlannerPorts(r,e,d,dir)).filter(p=>
    e.config['portGroups['+p.groupIndex+'].ports['+p.portIndex+'].acceptRule']?.base?.kind!=='none');
  const valve=Object.values(e.config).find(v=>v?.perMinuteLimit && v.itemId);
  const desc=[name,'('+box.x+', '+box.y+')',e.rotation+'°',n?names(n.inputs)+' → '+names(n.outputs):'',
    valve?itemName(valve.itemId)+' 限流 '+valve.perMinuteLimit+'/min':''].filter(Boolean).join('  ');
  const bg=({supply:'#bbdfd2',product:'#c6dea1',byproduct:'#f3c9b8',environment:'#ddd4ee'})[n?.purpose]??
    (e.definitionId==='power_diffuser_1'?'#f4da79':'#d7e3ed');
  let s='<g class="'+kind+'" data-info="'+esc(desc)+'"><title>'+esc(desc)+'</title>';
  if(!small || kind==='device') {
    s+='<rect x="'+(x+2)+'" y="'+(y+2)+'" width="'+(w-4)+'" height="'+(h-4)+'" fill="'+bg+'" stroke="#73909b" rx="4"/>';
    const product=n?.outputs?.[0]??n?.inputs?.[0];
    const l=product?itemName(product.itemId):'';
    const compact=h<60;
    const title=compact&&l?l:name;
    s+=text(x+w/2,y+h/2-(compact?0:10),title,Math.min(14,(w-13)/title.length));
    if(!compact) s+=text(x+w/2,y+h/2+10,l||e.rotation+'°',Math.min(11,(w-12)/Math.max(l.length,1)),'#345768');
  }
  for(const p of ports) {
    const dx=p.outside.x-p.cell.x,dy=p.outside.y-p.cell.y;
    const cx=(p.cell.x+.5)*36,cy=(p.cell.y+.5)*36;
    const onLine=small&&kind!=='device',out=p.direction==='output';
    const color=p.kind==='pipe'?'#1282ab':'#b7680c';
    const a=onLine?0:10;
    const offset=onLine&&p.kind==='pipe'?3:0;
    s+='<g transform="translate('+(cx+offset)+' '+(cy+offset)+') rotate('+(Math.atan2(dy,dx)*180/Math.PI)+')">';
    if(onLine) s+='<path d="M-1 0 H19" stroke="'+color+'" stroke-width="5"/>';
    if(out || !onLine) s+='<path d="M'+(out?17:a)+' 0 L'+(out?a:17)+' -5 v10Z" fill="'+(onLine?color:out?'#16353e':'white')+'" stroke="'+(onLine?color:'#45606b')+'" stroke-width=".8"/>';
    s+='</g>';
  }
  if(small && (ports.length>2||!ports.length)) s+=text(x+18,y+18,name.replace('管道','').slice(0,1),12,'#243d48');
  return s+'</g>';
}

export function render(b,report,ctx) {
  const [cols,rows]=report.size,w=cols*36,h=rows*36;
  const nodes=new Map(ctx.nodes.map(n=>[n.entity.id,n]));
  const entities=Object.values(b.entities);
  const layer=e=>r.queries.isPipeFamily(e.definitionId)?2:r.queries.isBeltFamily(e.definitionId)?1:0;
  let grid='<defs><pattern id="grid" width="36" height="36" patternUnits="userSpaceOnUse"><path d="M0 36V0H36" fill="none" stroke="#c3d1d2"/></pattern></defs>';
  grid+='<rect width="'+w+'" height="'+h+'" fill="url(#grid)" stroke="#94a7a9"/>';
  for(let i=0;i<cols;i++) grid+=text(36*i+18,-14,i);
  for(let i=0;i<rows;i++) grid+=text(-15,36*i+18,i);
  grid+=entities.sort((a,b)=>layer(a)-layer(b)).map(e=>drawEntity(e,nodes.get(e.id))).join('');
  const steps=entities.filter(e=>nodes.has(e.id)||layer(e)===0).sort((a,b)=>a.position.y-b.position.y||a.position.x-b.position.x).map(e=>{
    const n=nodes.get(e.id),{x,y,width,height}=rect(e);
    const values=[x+', '+y,label(definition(e)),width+'×'+height,e.rotation+'°',n?purpose[n.purpose]??'物流':'供电',n?names(n.inputs):'',n?names(n.outputs):''];
    return '<tr>'+values.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>';
  }).join('');
  const t=report.exchange;
  const status=report.regional?'原生文件已通过区域联测。交换文件未做区域仿真，请按表复核供料和启动物料。':t.simulated?'交换文件在相同外部供料条件下通过回读仿真。':t.supplement?.passed?'交换文件需另补启动物料或外部暗管供料，补齐后回读仿真达标。':t.geometry?'交换文件仅通过布局回读，复测未达标。请使用原生文件。':'未生成可核对布局的交换文件。';
  const startup=report.startup.map(s=>(s.device??s.entityId)+' ('+s.x+', '+s.y+') · '+s.name+' × '+s.count);
  const links=report.connections.map(c=>(c.direction==='input'?'接入':'送出')+itemName(c.itemId)+' ('+c.position.x+', '+c.position.y+') '+directions[c.edge]+'侧');
  const waste=report.ports.filter(q=>q.role==='byproduct').map(q=>'处理'+q.name+' '+q.actual+'/min · ('+q.x+', '+q.y+')');
  const flows=report.regional?Object.entries(ctx.pulls).map(([k,v])=>k+' · '+v):report.inputs.map(q=>q.name+' · 计划 '+q.perMinute+' / 实测 '+q.actual);
  const sources=report.ports.filter(q=>q.role==='supply' && b.entities[q.entityId].definitionId.startsWith('udpipe_unloader_'));
  const pipes=sources.map(q=>{
    const rates=report.streams.filter(s=>s.entityId===q.entityId).map(s=>s.perMinute);
    return label(definition(b.entities[q.entityId]))+' ('+q.x+', '+q.y+') · '+q.name+' '+(rates.join(' + ')||q.actual)+'/min';
  });
  const valves=entities.flatMap(e=>Object.values(e.config).filter(v=>v?.perMinuteLimit && v.itemId)
    .map(v=>label(definition(e))+' ('+e.position.x+', '+e.position.y+') · '+itemName(v.itemId)+' 限流 '+v.perMinuteLimit+'/min'));
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(b.name)} · 施工图</title>
<style>
*{box-sizing:border-box}body{margin:auto;padding:28px 4vw 50px;max-width:1520px;background:#f1f4f3;color:#19363d;font:15px/1.6 system-ui,sans-serif}
header{border-top:5px solid #16615b;padding:18px 0}h1{font-size:clamp(23px,3vw,36px);line-height:1.3;margin:10px 0}h2{font-size:17px;margin:12px 0 6px}
b{font-weight:650}small{font-size:13px;color:#49646a}nav{display:flex;flex-wrap:wrap;gap:14px;align-items:center;margin-bottom:12px}
a{color:#145c56}button{background:#f4f7f6;color:inherit;border:1px solid #adbfbd;padding:6px 11px;border-radius:4px;cursor:pointer}
main{display:grid;grid-template-columns:minmax(0,1fr) minmax(270px,30%);gap:18px}
section,aside{background:white;border:1px solid #d5dfdd;padding:15px 20px;min-width:0}ul{margin:4px 0 16px;padding-left:18px}
#map{overflow:auto;max-height:75vh;background:#f8fbfb}svg{display:block;width:100%;margin:auto;max-width:${(w+48)*1.8}px}
svg.zoom{width:${(w+48)*1.5}px;max-width:none}g[data-info]:hover{filter:brightness(.87)}.noPipe .pipe,.noBelt .belt{display:none}
#info{min-height:36px;padding:8px 0;font-size:14px}table{border-collapse:collapse;white-space:nowrap;width:100%;font-size:14px}
th,td{text-align:left;padding:7px 12px;border-bottom:1px solid #e4ecea}th{background:#e8f0ee}tr:hover{background:#f1f6f5}
footer{padding-top:16px;color:#4f666b} .detail{overflow:auto;margin-top:18px}
@media(max-width:850px){main{grid-template-columns:1fr}body{padding:15px}section,aside{padding:12px}}
@media print{body{padding:0}nav,button{display:none}main{display:block}#map{max-height:none}svg.zoom{width:100%}}
</style>
<header><small>ARKNIGHTS  /  ENDFIELD　·　${esc(report.base)}　/　${cols} × ${rows} 格　/　${report.powerKW} kW</small>
<h1>${esc(b.name)}</h1>
<nav><a download href="blueprint.json">仿真器原生蓝图</a> ${t.geometry?'<a download href="game.akeblueprint.json">AKE 交换文件</a>':''}<a href="report.json">验收明细</a></nav></header>
<main><section><nav><b>施工网格</b><label style="color:#a65500"><input id="belt" type="checkbox" checked>传送带</label><label style="color:#006e97"><input id="pipe" type="checkbox" checked>管道</label><button id="zoom">放大 / 适应</button></nav>
<div id="map"><svg viewBox="-30 -30 ${w+48} ${h+48}" xmlns="http://www.w3.org/2000/svg">${grid}</svg></div>
<div id="info">选择设备查看坐标、旋转角度与物流方向。</div>
<small>左上格为 (0, 0)，向右为 X 正向，向下为 Y 正向。白色箭头为输入，深色箭头为输出。外部存取线不计入占地。</small></section>
<aside><h2>${report.regional?'区域合计':'实测产出'} · 每分钟</h2><ul>${list(report.targets.map(q=>q.name+' × '+q.actual+'　目标 '+q.perMinute))}</ul>
<h2>${report.regional?'本地取货与暗管':'输入'} · 每分钟</h2><ul>${list(flows)}</ul>
<h2>接线与启动</h2><ul>${list([report.bus,'接入外部电网',...pipes,...valves,...links,...waste,...startup].filter(Boolean))}</ul>
<small>${report.regional?'按区域供给和共享库存联测，假定电力充足，':'仿真假定外部持续供料、供电充足，'}检查了供电桩覆盖。预热 ${report.warmup} 秒，观测 ${report.observed} 秒。输入实测包含设备和物流缓存变化。</small>
<p>${esc(status)}</p><small>AKE 文件无法保留全部设置，详见验收明细。游戏内分享码需在游戏中创建。</small></aside></main>
<section class="detail"><h2>设备清单</h2><p>${esc(Object.entries(report.counts).map(([k,v])=>k+' × '+v).join('　'))}</p>
<table><thead><tr><th>左上格</th><th>设备</th><th>占地</th><th>旋转</th><th>用途</th><th>${report.regional?'实测':'计划'}输入 / 分</th><th>${report.regional?'实测':'计划'}输出 / 分</th></tr></thead><tbody>${steps}</tbody></table></section>
<footer>IndustrialPlanner · ${report.revision.slice(0,8)}　/　${esc(report.engine)} · ${report.ticksPerSecond} tick/s</footer>
<script>
const svg=document.querySelector('svg');
for(const id of ['pipe','belt'])document.getElementById(id).onchange=e=>svg.classList.toggle(id==='pipe'?'noPipe':'noBelt',!e.target.checked);
document.getElementById('zoom').onclick=()=>svg.classList.toggle('zoom');
function inspect(e){const a=e.target.closest('[data-info]');if(a)document.getElementById('info').textContent=a.dataset.info}
svg.onpointerover=inspect;svg.onclick=inspect;
</script></html>`;
}
