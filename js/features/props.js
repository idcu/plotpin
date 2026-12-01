/* props.js —— 属性面板：逐对象参数、场地属性、标注开关、节点编辑器与批量属性 */
/* -------------------- 属性面板 -------------------- */
/**
 * 节点编辑器：坐标精确输入；可编辑时逐节点插入(＋)/删除(×)/↑↓排序，或拖抓手排序。
 * 业务对象与矢量场地多边形共用同一套 DOM 与 data-node-* 事件契约：
 *   renderNodeEditor(o, { points, canEdit, min, nodeLabel, hint }) —— opts 省略时按对象自身能力推导。
 */
function renderNodeEditor(o, opts){
  opts=opts||{};
  const points=opts.points||(o&&o.points)||[];
  const canEdit=opts.canEdit===undefined?isPolylineEditable(o):!!opts.canEdit;
  const min=opts.min===undefined?(canEdit?lineMinNodes(o):0):opts.min;
  const nodeLabel=opts.nodeLabel||L('节点');
  const n=points.length;
  const rows=points.map((p,i)=>`
    <div class="node-row" data-node-row="${i}" ${canEdit?'':''}>
      ${canEdit?`<span class="node-grip" draggable="true" data-node-grip="${i}" title="${esc(L('拖拽调整节点顺序'))}">⠿</span>`:'<span class="node-idx">#</span>'}
      <span class="node-idx">${i+1}</span>
      <input type="number" step="0.1" title="${esc(L(nodeLabel)+' '+L('X（米，可为负）'))}" data-node-axis="x" data-node-index="${i}" value="${fmt(p[0])}">
      <input type="number" step="0.1" title="${esc(L(nodeLabel)+' '+L('Y（米，可为负）'))}" data-node-axis="y" data-node-index="${i}" value="${fmt(p[1])}">
      ${canEdit?`<button type="button" class="icon-btn" data-node-up="${i}" title="${esc(L('上移{n}',{n:L(nodeLabel)}))}" aria-label="${esc(L('上移{n}',{n:L(nodeLabel)}))}" ${i===0?'disabled':''}>↑</button>
      <button type="button" class="icon-btn" data-node-down="${i}" title="${esc(L('下移{n}',{n:L(nodeLabel)}))}" aria-label="${esc(L('下移{n}',{n:L(nodeLabel)}))}" ${i===n-1?'disabled':''}>↓</button>
      <button type="button" class="icon-btn" data-node-add="${i}" title="${esc(L('在此{n}后插入一个{n}',{n:L(nodeLabel)}))}" aria-label="${esc(L('在此{n}后插入一个{n}',{n:L(nodeLabel)}))}">＋</button>
      <button type="button" class="icon-btn danger" data-node-del="${i}" title="${esc(L('删除该{n}',{n:L(nodeLabel)}))}" aria-label="${esc(L('删除该{n}',{n:L(nodeLabel)}))}" ${n<=min?'disabled':''}>×</button>`:''}
    </div>`).join('');
  const shapeName=opts.shapeName||(o&&o.kind==='dimension'?L('测距链'):(o&&o.closed?L('闭合区域'):L('开放折线')));
  const hint=opts.hint
    ? `<div class="hint-text">${esc(L('共'))} ${n} ${esc(L(opts.hintUnit||L('点')))}（${esc(L(shapeName))} ${esc(L('至少'))} ${min} ${esc(L(opts.hintUnit||L('点')))}）；${esc(L(opts.hint))}</div>`
    : canEdit
      ? `<div class="hint-text">${esc(L('共'))} ${n} ${esc(L('点'))}（${esc(L(shapeName))} ${esc(L('至少'))} ${min} ${esc(L('点'))}）；${esc(L(TX_NODETIP))}</div>`
      : `<div class="hint-text">${esc(L('共'))} ${n} ${esc(L('点'))}；${esc(L('可在画布上拖节点手柄调整位置'))}</div>`;
  /* span2：节点列表需跨满 form-grid 两列，否则会被压进 78px 的标签列导致坐标输入框仅剩几十像素 */
  return `<div class="node-list span2">${rows}${hint}</div>`;
}
/** 图层下拉的 option 列表（对象属性面板与场地属性面板共用，避免两份图层来源） */
function layerOptionsHTML(currentId){
  return state.layers.map(l=>`<option value="${esc(l.id)}" ${l.id===currentId?'selected':''}>${esc(l.name)}</option>`).join('');
}
/**
 * 节点编辑器事件绑定（业务对象折线/区域与场地多边形共用）：
 * spec = { points(), min(), setCoord(i,axis,v), insert(i), remove(i), move(i,dir), changed(), focusNode(i|null) }
 */
function bindNodeEditorEvents(box, spec){
  const pts=()=>spec.points()||[];
  box.querySelectorAll('[data-node-axis]').forEach(el=>{
    el.addEventListener('input',()=>{
      if(!guardWrite(L('修改节点'))){ renderProps(); return; }
      if(spec.setCoord(Number(el.dataset.nodeIndex),el.dataset.axis,el.value)) spec.changed();
    });
    if(spec.focusNode){
      el.addEventListener('focus',()=>spec.focusNode(Number(el.dataset.nodeIndex)));
      el.addEventListener('blur',()=>spec.focusNode(null));
    }
  });
  box.querySelectorAll('[data-node-add]').forEach(b=>b.onclick=()=>{ if(!guardWrite()) return; spec.insert(Number(b.dataset.nodeAdd)); });
  box.querySelectorAll('[data-node-del]').forEach(b=>b.onclick=()=>{ if(!guardWrite()) return; spec.remove(Number(b.dataset.nodeDel)); });
  box.querySelectorAll('[data-node-up]').forEach(b=>b.onclick=()=>{ if(!guardWrite()) return; spec.move(Number(b.dataset.nodeUp),-1); });
  box.querySelectorAll('[data-node-down]').forEach(b=>b.onclick=()=>{ if(!guardWrite()) return; spec.move(Number(b.dataset.nodeDown),1); });
}
/**
 * 逐对象「图上标注」开关组（跨满两列）：点设备=编号/点坐标；区域=编号/基点/半径/边长/顶点/周长/面积；
 * 折线=编号/节点(闭合即顶点)/段长/周长/面积（开放折线去掉面积）。未显式设置的键按类型默认值；与全局总开关（段长度/图上面积）叠加生效。
 * 区域按形状过滤无意义的开关：矩形/平行四边形给「边长/顶点坐标」不给「半径」；圆/椭圆/扇形给「半径」不给「边长/顶点坐标」。
 */
function annotToggleKeys(o){
  const keys=annotKeys(o.kind);
  if(o.kind==='rect'){
    const tt=areaShapeType(o);
    /* 矩形/平行四边形：有边长/顶点/角度，无半径；圆/椭圆/扇形反之 */
    return (tt==='rect'||tt===PARA) ? keys.filter(k=>k!=='radius') : keys.filter(k=>k!=='edge'&&k!=='vertex'&&k!=='angle');
  }
  /* 开放折线无面积概念；样条曲线无直线段与折角，不提供段长/角度开关 */
  if(o.kind==='line'){
    let ks=keys;
    if(!o.closed) ks=ks.filter(k=>k!=='area');
    if(o.smooth) ks=ks.filter(k=>k!=='edge'&&k!=='angle');
    return ks;
  }
  return keys;
}
/**
 * 标注开关组（对象属性面板与场地属性面板共用）：items=[{key,label,checked,disabled?}]，
 * opts={attr:'data-annot'|'data-site-annot', heading:'图上标注'}；无条目时返回空串。
 */
function annotToggleGroupHTML(items, opts){
  items=items||[];
  if(!items.length) return '';
  const attr=(opts&&opts.attr)||'data-annot';
  const heading=(opts&&opts.heading)||L('图上标注');
  const chks=items.map(it=>{
    const label=L(it.label);
    return `<label class="annot-chk" title="${esc(L('在图上显示'))} ${esc(label)}"><input type="checkbox" ${attr}="${esc(it.key)}" ${it.checked?'checked':''} ${it.disabled?'disabled':''}> ${esc(label)}</label>`;
  }).join('');
  return `<label class="span2">${esc(L(heading))}</label><div class="annot-chks span2">${chks}</div>`;
}
/** 标注开关事件绑定（对象/场地共用）：attr 定位控件，apply(key,checked) 写回，changed() 触发重绘 */
function bindAnnotToggleInputs(box, spec){
  const attr=spec.attr||'data-annot';
  box.querySelectorAll('['+attr+']').forEach(el=>el.addEventListener('change',()=>{
    if(!guardWrite()){ el.checked=!el.checked; return; }
    if(spec.apply(el.getAttribute(attr),el.checked)) spec.changed();
  }));
}
function renderAnnotToggles(o){
  const keys=annotToggleKeys(o);
  if(!keys.length) return '';
  return annotToggleGroupHTML(keys.map(k=>({key:k,label:annotLabel(o,k),checked:annotOn(o,k)})));
}
/**
 * 场地标注开关组（数据仍写 state.settings 原键，不写对象 annot）：
 * 只列出该形状有意义的开关——矩形/平行四边形/多边形有节点与段长；
 * 矩形/平行四边形/圆/椭圆/扇形有基点；圆/椭圆/扇形有半径；面积/周长始终可用。
 * 场地锁定（含所属图层锁定）时禁用，与业务对象属性面板的锁定语义一致。
 */
function siteAnnotToggleKeys(site){
  const t=siteShapeOf(site).type;
  const hasPts=(t==='rect'||t===PARA||t==='polygon');
  const hasBase=(t==='rect'||t===PARA||t===CIR||t===ELL||t===SEC);
  const hasRadius=(t===CIR||t===ELL||t===SEC);
  return [
    ['siteNodes',L('节点坐标'),hasPts],
    ['siteSegLen',L('段长'),hasPts],
    ['siteAngles',L('角度'),hasPts],
    ['siteBase',L('基点坐标'),hasBase],
    ['siteRadius',L('半径'),hasRadius],
    ['siteArea',L('面积'),true],
    ['sitePerimeter',L('周长'),true]
  ].filter(x=>x[2]).map(x=>[x[0],x[1]]);
}
function renderSiteAnnotToggles(site){
  site=site===undefined?state.site:site;
  if(!site) return '';
  const locked=siteIsLocked(site);
  return annotToggleGroupHTML(siteAnnotToggleKeys(site).map(([key,label])=>({
    key,label,checked:siteAnnotSettingOn(key),disabled:locked
  })),{attr:'data-site-annot'});
}
/* -------------------- 场地属性 / 场地节点编辑 -------------------- */
/**
 * 场地/底图属性面板 HTML（纯函数，便于逻辑层自测）。
 * mode='default'：未选中任何对象时显示「场地属性」；mode='tool'：「场地节点」工具下显示并给出画布拖拽提示。
 * 矢量场地按形状提供可编辑坐标/参数（世界坐标米，可为负）；图片底图给出底图摘要与比例尺/仿射校准入口。
 */
function sitePropsHTML(site, mode){
  site=site===undefined?state.site:site;
  const tool=mode==='tool';
  const heading=tool?L('场地节点'):L('场地属性');
  if(!site) return `<div class="section"><h3>${esc(L(heading))}</h3><div class="prop-empty">${esc(L('尚未设置矢量场地，请点顶部「底图/场地」绘制矩形/圆形/椭圆/扇形/平行四边形/多边形场地。'))}</div></div>`;
  /* 兼容旧调用：显式传入旧图片底图对象时仍给出图片属性 */
  if(site.kind==='image') return imagePropsHTML(site, heading);
  const sh=siteShapeOf(site);
  const locked=siteIsLocked(site);
  const fv=(v,fb=0)=>{ const n=Number(v); return fmt(Number.isFinite(n)?n:fb); };
  const num=(field,val,step=.1)=>`<input type="number" step="${step}" data-site-field="${field}" value="${val}" ${locked?'disabled':''}>`;
  const row=(label,inner)=>`<label>${esc(L(label))}</label><div>${inner}</div>`;
  let params='';
  if(sh.type==='polygon'){
    const pts=sh.points||[];
    /* 与折线/闭合区域共用节点编辑器：同一套 data-node-* DOM 与增删/排序/坐标输入契约 */
    params=renderNodeEditor({kind:'site',closed:true,points:pts},{
      points:pts, canEdit:!locked, min:3, nodeLabel:L('顶点'), hintUnit:L('个顶点'),
      shapeName:L('场地多边形'), hint:L('画布上双击边插入顶点、双击顶点删除')
    });
  }else if(sh.type===CIR){
    params=`${row(L('圆心 X'),num('cx',fv(sh.cx)))}${row(L('圆心 Y'),num('cy',fv(sh.cy)))}${row(L('半径 (m)'),num('r',fv(sh.r,50)))}`;
  }else if(sh.type===ELL){
    params=`${row(L('中心 X'),num('cx',fv(sh.cx)))}${row(L('中心 Y'),num('cy',fv(sh.cy)))}
      ${row(L('半径X (m)'),num('rx',fv(sh.rx,50)))}${row(L('半径Y (m)'),num('ry',fv(sh.ry,35)))}
      ${row(L('旋转角'),num('angle',Math.round(Number(sh.angle)||0),1))}`;
  }else if(sh.type===SEC){
    params=`${row(L('圆心 X'),num('cx',fv(sh.cx)))}${row(L('圆心 Y'),num('cy',fv(sh.cy)))}${row(L('半径 (m)'),num('r',fv(sh.r,50)))}
      ${row(L('起始角'),num('a0',Math.round(Number(sh.a0)||0),1))}${row(L('张角 (0–360)'),num('sweep',Math.round(sectorSweep(sh)),1))}`;
  }else if(sh.type===PARA){
    params=`${row(L('基点 X'),num('x',fv(sh.x)))}${row(L('基点 Y'),num('y',fv(sh.y)))}
      ${row(L('宽度 (m)'),num('w',fv(sh.w,100)))}${row(L('高度 (m)'),num('h',fv(sh.h,70)))}
      ${row(L('倾角 (°)'),num('skew',Math.round(Number(sh.skew)||0),1))}`;
  }else{
    params=`${row(L('基点 X'),num('x',fv(sh.x)))}${row(L('基点 Y'),num('y',fv(sh.y)))}
      ${row(L('宽度 (m)'),num('w',fv(sh.w,100)))}${row(L('高度 (m)'),num('h',fv(sh.h,70)))}`;
  }
  const ap=siteAreaPerimeter(site);
  const siteMeta=`<div class="form-grid">
      <label>${esc(L('名称'))}</label><div><input type="text" data-site-meta="name" value="${esc(site.name||'场地')}"></div>
      <label>${esc(L('图层'))}</label><div><select data-site-meta="layerId">${layerOptionsHTML(site.layerId)}</select></div>
      <label>${esc(L('显示'))}</label><div><input type="checkbox" data-site-meta="visible" ${site.visible!==false?'checked':''}></div>
      <label>${esc(L('锁定'))}</label><div><input type="checkbox" data-site-meta="locked" ${site.locked?'checked':''}></div>
    </div>`;
  const hint=tool
    ?TX_SDRAG
    :TX_SEDIT;
  return `<div class="section"><h3>${esc(L(heading))} <span class="hint-text">${esc(L(siteKindName(site.kind||sh.type)))}</span></h3>
    ${siteMeta}
    <div class="form-grid">${params}</div>
    <div class="form-grid">
      <label>${esc(L('面积'))}</label><div><b id="siteAreaVal">${fmt(ap.area)}</b> ㎡</div>
      <label>${esc(L('周长'))}</label><div><b id="sitePerimVal">${fmt(ap.perimeter)}</b> m</div>
    </div>
    <div class="form-grid">${renderSiteAnnotToggles(site)}</div>
    <div class="hint-text">${esc(L(hint))}</div>
    ${tool?'':`<div class="hint-text">${esc(L(TX_PROPTIP))}</div>`}
  </div>`;
}
/** 图片底图属性摘要（含比例尺/仿射校准入口）；实测范围为其外接矩形 */
function imagePropsHTML(bg, heading){
  const d=siteDomainOf(bg);
  const cal=L(bg.calibrated?'已校准':'未校准');
  const rot=L(bg.transform?'已校正倾斜':'轴对齐');
  /* 校准入口与顶栏共用 calibPrecheck：图片未解码时先禁用，原因通过 aria-describedby 指向 #calibStatus */
  const calibPre=calibPrecheck('calibrate',{background:bg});
  const affPre=calibPrecheck('affine',{background:bg});
  const dis=(pre)=>pre.ok?'':'disabled aria-describedby="calibStatus"';
  return `<div class="section"><h3>${esc(L(heading))} <span class="hint-text">${esc(L('图片底图'))}</span></h3>
    <div class="form-grid">
      <label>${esc(L('名称'))}</label><div>${esc(bg.fileName||L('未命名'))}</div>
      <label>${esc(L('像素'))}</label><div>${bg.width}×${bg.height} px</div>
      <label>${esc(L('比例'))}</label><div>${fmt(bg.metersPerPixel)} m/px</div>
      <label>${esc(L('校准'))}</label><div>${cal} ｜ ${rot}</div>
      <label>${esc(L('实测范围'))}</label><div>${fmt(d.w)}×${fmt(d.h)} m${esc(L('（外接矩形）'))}</div>
    </div>
    <div class="form-grid">
      <button class="primary" id="siteOpenBtn" title="${esc(L('上传图片底图，或改画矢量场地'))}">${esc(L('底图/场地…'))}</button>
      <button id="siteCalibBtn" ${dis(calibPre)} title="${esc(calibPre.ok?L('仅图片底图需要：指定两点实际距离校准米/像素'):calibPre.reason)}">${esc(L('比例尺校准'))}</button>
      <button id="siteAffineBtn" ${dis(affPre)} title="${esc(affPre.ok?L(TX_AFFPRE):affPre.reason)}">${esc(L('仿射校准'))}</button>
    </div>
    <div class="hint-text">${esc(L(TX_IMGSCALE))}</div>
  </div>`;
}
/** 渲染「图片底图 + 场地」双槽属性面板：图片只读摘要 + 场地可编辑属性 */
function renderSiteProps(box, mode){
  const img=isImageBackground(state.background)?imagePropsHTML(state.background, L('图片底图')):'';
  box.innerHTML=img+sitePropsHTML(state.site, mode||'default');
  bindSiteNodeEvents(box);
  /* 锁定场地与锁定对象同语义：几何输入不可编辑，但名称/图层/显示/锁定本身仍可操作（便于解锁） */
  if(state.site&&siteIsLocked(state.site))
    box.querySelectorAll('[data-site-field],[data-node-axis]').forEach(el=>{ el.disabled=true; });
}

/* N-19：属性面板撤销入栈改为容器级委托，场地与对象共用同一实现。
   只在「字段获得焦点后的首次 input/change」压一次历史，单纯切换焦点不再入栈；
   捕获阶段先于字段自身的处理器执行，保证快照记录的是修改前状态。 */
let propHistoryField=null;
function bindPropHistory(box){
  if(!box||box.__propHistoryBound) return;
  box.__propHistoryBound=true;
  const isField=el=>!!(el&&el.closest&&el.closest('input,select,textarea'));
  box.addEventListener('focusin',e=>{ if(isField(e.target)) propHistoryField=null; });
  const once=e=>{
    const el=e.target;
    if(!isField(el)||el===propHistoryField||(el.matches&&el.matches('[data-photo-input]'))) return;
    if(readOnly){
      e.preventDefault(); e.stopPropagation();
      if(propHistoryField!==el){ propHistoryField=el; guardWrite(L('属性写入')); }
      return;
    }
    /* C1：X/Y 非法输入不写 state，也不该产生撤销帧（与 N-19「无聊输入不消耗历史」同口径） */
    if((el.dataset.field==='x'||el.dataset.field==='y')&&!isCoordInput(el)) return;
    propHistoryField=el;
    pushHistory();
  };
  box.addEventListener('input',once,true);
  box.addEventListener('change',once,true);
}
function updateSiteStats(box){
  const ap=siteAreaPerimeter(state.site);
  const a=box.querySelector('#siteAreaVal'), p=box.querySelector('#sitePerimVal');
  if(a) a.textContent=fmt(ap.area);
  if(p) p.textContent=fmt(ap.perimeter);
}
function bindSiteNodeEvents(box){
  /* 场地属性/顶点编辑走统一提交协议：touchFloor + 落盘 + 协作广播 + 撤销栈（bindPropHistory 在首次输入前压快照） */
  const changed=()=>{ clearCoverageResult(); syncFramePan(); updateSiteStats(box); commitObjectEdit(); };
  box.querySelectorAll('[data-site-field]').forEach(el=>el.addEventListener('input',()=>{
    if(applySiteField(el.dataset.siteField,el.value)){ state.site.updatedAt=nowISO(); changed(); }
  }));
  box.querySelectorAll('[data-site-meta]').forEach(el=>{
    const key=el.dataset.siteMeta;
    const evt=(el.type==='checkbox'||el.tagName==='SELECT')?'change':'input';
    el.addEventListener(evt,()=>{ if(!state.site) return;
      if(key==='visible') state.site.visible=!!el.checked;
      else if(key==='locked') state.site.locked=!!el.checked;
      else if(key==='layerId') state.site.layerId=el.value;
      else if(key==='name') state.site.name=String(el.value||'场地').slice(0,40);
      state.site.updatedAt=nowISO();
      changed();
      /* 锁定状态或所属图层变化会改变可编辑性：立即重绘，几何输入同步禁用/恢复 */
      if(key==='locked'||key==='layerId') renderProps();
    });
  });
  /* 场地标注开关写回 state.settings 原键（不发对象 annot）；与对象面板共用同一绑定实现 */
  bindAnnotToggleInputs(box,{attr:'data-site-annot',apply:(key,val)=>setSiteAnnotSetting(key,val),changed});
  /* 多边形顶点编辑与业务对象共用同一套 data-node-* 事件绑定；增删/排序仍走场地专用提交 */
  bindNodeEditorEvents(box,{
    points:()=>state.site?.shape?.points,
    setCoord:(i,axis,v)=>{
      if(siteIsLocked(state.site)) return false;
      const pts=state.site?.shape?.points, n=Number(v);
      if(!pts||i<0||i>=pts.length||!Number.isFinite(n)) return false;
      pts[i][axis==='y'?1:0]=n; state.site.updatedAt=nowISO(); return true;
    },
    insert:i=>siteInsertNode(i),
    remove:i=>siteRemoveNode(i),
    move:(i,dir)=>siteMoveNode(i,dir),
    changed
  });
  /* 场地顶点与折线节点共用抓手拖拽排序；锁定场地不绑定，锁定态也不会渲染抓手 */
  bindNodeRowDrag(box,{move:(from,to)=>siteMoveNodeTo(from,to)});
  /* 图片底图属性面板的入口按钮：复用顶部同名按钮的处理逻辑 */
  const openB=box.querySelector('#siteOpenBtn'); if(openB) openB.onclick=()=>openSitePicker();
  const calB=box.querySelector('#siteCalibBtn'); if(calB) calB.onclick=()=>$('calibBtn').click();
  const affB=box.querySelector('#siteAffineBtn'); if(affB) affB.onclick=()=>$('affineBtn').click();
}
function applySiteField(field,v){
  const sh=state.site?.shape; if(!sh||siteIsLocked(state.site)) return false;
  const n=Number(v); if(!Number.isFinite(n)) return false;
  if(field==='a0') sh.a0=normalizeAngle(n);
  else if(field==='angle') sh.angle=normalizeAngle(n);
  else if(field==='sweep') sh.a1=(Number(sh.a0)||0)+Math.min(360,Math.max(1,n));
  else if(field==='skew') sh.skew=clampSkewDeg(n);
  else if(['w','h','r','rx','ry'].includes(field)) sh[field]=Math.max(.05,n);
  else if(['x','y','cx','cy'].includes(field)) sh[field]=n;
  return true;
}
/* 场地多边形顶点增删排序（闭合环；操作后同步取景框并提交） */
function siteInsertNode(at){
  if(!guardWrite()) return;
  const pts=state.site?.shape?.points; if(!pts||siteIsLocked(state.site)) return;
  const a=pts[at], c=pts[(at+1)%pts.length];
  pushHistory();
  pts.splice(Math.min(at+1,pts.length),0,[(a[0]+c[0])/2,(a[1]+c[1])/2]);
  state.site.updatedAt=nowISO(); syncFramePan(); commitChange('已插入场地顶点');
}
function siteRemoveNode(i){
  if(!guardWrite()) return;
  const pts=state.site?.shape?.points; if(!pts||siteIsLocked(state.site)) return;
  if(pts.length<=3) return toast(TX_POLYMIN,'warn');
  pushHistory(); pts.splice(i,1); state.site.updatedAt=nowISO(); syncFramePan(); commitChange('已删除场地顶点');
}
/** 顶点移动到指定下标（抓手拖拽与 ↑↓ 共用；越界/未移动不产生历史） */
function siteMoveNodeTo(from,to){
  if(!guardWrite()) return;
  const pts=state.site?.shape?.points; if(!pts||siteIsLocked(state.site)) return;
  if(!(from>=0)||from>=pts.length||!(to>=0)||to>=pts.length||from===to) return;
  pushHistory();
  const p=pts.splice(from,1)[0]; pts.splice(to,0,p);
  state.site.updatedAt=nowISO(); syncFramePan(); commitChange('场地顶点顺序已调整');
}
function siteMoveNode(i,dir){ siteMoveNodeTo(i,i+(dir<0?-1:1)); }
function renderProps(){
  const box=$('propPanel');
  bindPropHistory(box);
  if(currentTool==='site-node'){ renderSiteProps(box,'tool'); return; }
  const objs=state.objects.filter(o=>selectedIds.has(o.id));
  if(!objs.length){ renderSiteProps(box,'default'); return; }
  if(objs.length>1){ renderMultiProps(box,objs); return; }
  const o=objs[0], t=getType(o.typeId);
  const row=(label,inner)=>`<label>${esc(L(label))}</label><div>${inner}</div>`;
  const num=(field,val,step=.1)=>`<input type="number" step="${step}" data-field="${field}" value="${val}">`;
  const txt=(field,val,attr='')=>`<input type="text" data-field="${field}" value="${esc(val||'')}"${attr}>`;
  const layerSel=`<select data-field="layerId">${layerOptionsHTML(o.layerId)}</select>`;
  let typeSel='';
  if(['point','rect','line'].includes(o.kind)){
    typeSel=`<select data-field="typeId">${typesOfKind(o.kind).map(x=>`<option value="${esc(x.id)}" ${x.id===o.typeId?'selected':''}>${esc(typeDisplayName(x))}</option>`).join('')}</select>`;
  }else typeSel=`<input value="${esc(L(kindName(o.kind)))}" disabled>`;
  let specific='';
  if(o.kind==='rect'){
    const stt=areaShapeType(o), sh=o.shape||{};
    const shapeSel=`<select data-field="shapeType">${AREA_SHAPE_TYPES.map(x=>`<option value="${x}" ${x===stt?'selected':''}>${esc(L(({rect:L('矩形'),circle:L('圆形'),ellipse:L('椭圆'),sector:L('扇形（饼形）'),parallelogram:L('平行四边形')})[x]))}</option>`).join('')}</select>`;
    /* 基点即渲染/命中/拖拽共用的锚点 (o.x,o.y)：矩形/平行四边形=基点(左下角，旋转中心)，圆/椭圆/扇形=圆心 */
    const baseName=({rect:L('基点'),circle:L('圆心'),ellipse:L('中心'),sector:L('圆心'),parallelogram:L('基点')})[stt];
    const baseRows=`${row(baseName+' X',num('x',fmt(o.x)))}${row(baseName+' Y',num('y',fmt(o.y)))}`;
    let params='';
    if(stt==='rect'||stt===PARA){
      params=`${baseRows}
        ${row(L('宽度'),num('width',fmt(o.width)))}${row(L('高度'),num('height',fmt(o.height)))}
        ${row(L('旋转角'),num('angle',Math.round(o.angle),1))}
        ${stt===PARA?row(L('倾角 (°)'),num('shapeSkew',Math.round(parallelogramSkew(sh)),1)):''}`;
    }else if(stt===CIR){
      params=`${baseRows}${row(L('半径 (m)'),num('shapeR',fmt(sh.r)))}`;
    }else if(stt===ELL){
      params=`${baseRows}${row(L('半径X (m)'),num('shapeRx',fmt(sh.rx)))}${row(L('半径Y (m)'),num('shapeRy',fmt(sh.ry)))}
        ${row(L('旋转角'),num('angle',Math.round(o.angle),1))}`;
    }else{
      params=`${baseRows}${row(L('半径 (m)'),num('shapeR',fmt(sh.r)))}
        ${row(L('起始角'),num('shapeA0',Math.round(Number(sh.a0)||0),1))}
        ${row(L('张角 (0–360)'),num('shapeSweep',Math.round(sectorSweep(sh)),1))}`;
    }
    specific=`
      ${row(L('形状'),shapeSel)}${params}
      ${row(L('面积'),`<b>${fmt(shapeArea(o))}</b> ㎡`)}${row(L('周长'),`<b>${fmt(shapePerimeter(o))}</b> m`)}
      ${row(L('填充色'),`<input type="color" data-style="color" value="${esc(o.style.color||t.color)}"> <label style="display:inline"><input type="checkbox" data-style="noFill" ${styleVal(o,'fillAlpha',.15)==0?'checked':''}>${esc(L('透明'))}</label>`)}
      ${row(L('透明度'),`<input type="range" min="0" max="1" step=".01" data-style="fillAlpha" value="${styleVal(o,'fillAlpha',.15)}">`)}
      ${row(L('线宽'),`<input type="number" step=".01" data-style="strokeWidth" value="${fmt(styleVal(o,'strokeWidth',.1))}">`)}
      ${renderAnnotToggles(o)}
      <div class="hint-text span2" style="grid-column:1/-1">${esc(L(stt==='rect'||stt===PARA?TX_PARA:TX_CENTERTIP))}${esc(L(TX_ACOORD))}</div>`;
  }else if(o.kind==='arc'){
    /* 描边圆弧：只有圆心/半径/起止角；没有宽高与旋转角，也没有面积与填充 */
    const sh=o.shape||{};
    specific=`
      ${row(L('圆心 X'),num('x',fmt(o.x)))}${row(L('圆心 Y'),num('y',fmt(o.y)))}
      ${row(L('半径 (m)'),num('shapeR',fmt(sh.r)))}
      ${row(L('起始角'),num('shapeA0',fmt(Number(sh.a0)||0),1))}
      ${row(L('张角 (0–360)'),num('shapeSweep',fmt(Math.round(arcSweep(sh)*10)/10),.1))}
      ${row(L('弧长'),`<b>${fmt(objectLength(o))}</b> m`)}
      ${row(L('颜色'),`<input type="color" data-style="color" value="${esc(o.style.color||t.color)}">`)}
      ${row(L('线宽'),`<input type="number" step=".01" data-style="strokeWidth" value="${fmt(styleVal(o,'strokeWidth',.1))}">`)}
      ${renderAnnotToggles(o)}
      <div class="hint-text span2" style="grid-column:1/-1">${esc(L('圆弧是描边几何：不参与面积与覆盖率，参与弧长统计与规则近似；张角上限 359.9°，整圆请用「矩形/区域」的圆形。'))}</div>`;
  }else if(o.kind==='line'||o.kind==='dimension'){
    specific=`
      ${o.kind==='line'?row(L('闭合'),`<input type="checkbox" data-field="closed" ${o.closed?'checked':''}>`):''}
      ${o.kind==='dimension'&&o.subtype==='leader'?row(L('文字'),`<input type="text" data-field="text" value="${esc(o.text||'')}">`):''}
      ${row(L('颜色'),`<input type="color" data-style="color" value="${esc(o.style.color||(o.kind==='dimension'?'#111827':t.color))}">`)}
      ${o.kind==='line'?row(L('线宽'),`<input type="number" step=".01" data-style="strokeWidth" value="${fmt(styleVal(o,'strokeWidth',.1))}">`):''}
      ${o.closed?row(L('面积'),`<b>${fmt(polygonArea(o.points))}</b> ㎡`):''}
      ${o.closed?row(L('周长'),`<b>${fmt(objectLength(o))}</b> m${esc(L('（含闭合边）'))}`):''}
      ${renderAnnotToggles(o)}
      <label class="span2">${esc(L('节点'))}</label>${renderNodeEditor(o)}`;
  }else if(o.kind==='point'){
    const psh=t.scaleShape||'none';
    const isSymbol=Array.isArray(t.symbol)&&t.symbol.length>0;
    const canScale=psh!=='none'||isSymbol;
    /* DORI 输入：仅扇形/圆（有水平张角语义）显示；缺省不影响旧工程 */
    const doriInputs=(psh===SEC||psh===CIR)
      ?row(L('水平像素'),`<input type="number" min="0" step="1" data-field="propCamResPx" value="${Number(o.props.camResPx)||''}">`)
        +row(L('水平张角 (°)'),`<input type="number" min="1" max="179" step="1" data-field="propCamFov" value="${Number(o.props.camFov)||''}" placeholder="${psh===SEC?String(t.fov||90):'90'}">`)
      :'';
    /* T-14 片2：目录命中时按焦距/传感器换算水平张角；无对象级 camFov 且目录无法换算时标「估算」 */
    const catFov=cameraCatalogFov(cameraCatalogItemOf(o));
    const fovHint=catFov?`<div class="hint-text span2" style="grid-column:1/-1">${esc(L('水平张角'))} ${catFov}°${camFovEstimated(o)?esc(L('（估算）')):''}</div>`:'';
    const physHint=isSymbol
      ? `<div class="hint-text span2" style="grid-column:1/-1">${esc(L('符号图元：填 0 为屏幕固定图标；填图元外接宽度（米）后按真实比例随底图缩放，朝向随朝向角旋转。'))}</div>`
      : canScale
        ? `<div class="hint-text span2" style="grid-column:1/-1">${esc(L('该类型按「'))}${esc(L(POINT_SCALE_SHAPES[psh]))}${esc(L('」渲染：填 0 为纯位置图标；填'))}${esc(L(psh==='bar'?'杆长':psh===SEC?'视场半径':'直径'))}${esc(L('（米）后随底图真实比例缩放'))}${psh===SEC?esc(L('，张角 '))+(''+(t.fov||90))+esc(L('°，朝向随朝向角')):''}</div>`
        : `<div class="hint-text span2" style="grid-column:1/-1">${esc(L(TX_PTYPE))}</div>`;
    const ci=currentCatalog?currentCatalog.items:[];
    const vendors=Array.from(new Set(ci.map(it=>it.vendor)));
    const catList=ci.length?`<datalist id="catModels">${ci.map(it=>`<option value="${esc(it.model)}">`).join('')}</datalist><datalist id="catVendors">${vendors.map(v=>`<option value="${esc(v)}">`).join('')}</datalist>`:'';
    const amb=ci.length&&!o.props.vendor&&o.props.model&&ci.filter(it=>it.model===o.props.model).length>1;
    specific=`${row(L('X 坐标'),num('x',fmt(o.x)))}${row(L('Y 坐标'),num('y',fmt(o.y)))}${row(L('朝向角'),num('angle',Math.round(o.angle),1))}
      ${row(L('厂商'),txt('propVendor',o.props.vendor,ci.length?' list="catVendors"':''))}${row(L('型号'),txt('propModel',o.props.model,ci.length?' list="catModels"':''))}${row(L('数量'),num('propQty',o.props.qty===undefined?1:o.props.qty,1))}${catList}
      ${amb?`<div class="hint-text span2" style="grid-column:1/-1">${esc(L('该型号在多厂商重名，请填写厂商后计价'))}</div>`:''}
      ${row(L('安装高度 (m)'),num('propMountHeight',o.props.mountHeight===undefined?'':o.props.mountHeight))}
      ${row('IP',txt('propIp',o.props.ip))}${row(L('责任人'),txt('propOwner',o.props.owner))}
      ${row(L('照片'),`<input type="file" accept="image/*" data-photo-input><button type="button" class="icon-btn danger" data-photo-clear title="${esc(L('移除照片'))}" ${o.props.photoId?'':'disabled'}>×</button>`)}
      ${o.props.photoId?`<div class="span2" style="grid-column:1/-1"><img data-photo-img="${esc(o.props.photoId)}" alt="${esc(L('设备照片'))}" style="max-width:100%;max-height:160px;border-radius:4px;border:1px solid #334155"></div>`:''}
      ${row(L('图标大小'),`<input type="range" min=".5" max="3" step=".05" data-field="iconSize" value="${Number(o.iconSize)||1}"><span class="hint-text">${(Number(o.iconSize)||1).toFixed(2)}×（${esc(L('顶栏还有全局点大小'))}）</span>`)}
      ${canScale?row(L('物理尺寸(m)'),`<input type="number" min="0" step=".1" data-field="phys" value="${fmt(o.phys||0)}">`):''}
      ${doriInputs}${fovHint}${physHint}
      ${renderAnnotToggles(o)}`;
  }else if(o.kind==='text'){
    specific=`${row(L('文字'),`<input type="text" data-field="text" value="${esc(o.text||'')}">`)}
      ${row(L('X 坐标'),num('x',fmt(o.x)))}${row(L('Y 坐标'),num('y',fmt(o.y)))}
      ${row(L('字高(m)'),num('height',fmt(o.height),.05))}${row(L('旋转角'),num('angle',Math.round(o.angle),1))}
      ${row(L('颜色'),`<input type="color" data-style="color" value="${esc(o.style.color||t.color)}">`)}`;
  }
  const props=Object.entries(o.props||{}).map(([k,v],i)=>`<div class="custom-prop"><input value="${esc(k)}" data-prop-key="${i}"><input value="${esc(v)}" data-prop-val="${i}"><button class="icon-btn" data-prop-del="${i}" aria-label="${esc(L('删除'))}">×</button></div>`).join('');
  box.innerHTML=`
    <div class="section"><h3>${esc(L('对象属性'))} <span class="hint-text">${esc(o.name)}</span></h3>
      <div class="form-grid">
        ${row(L('编号'),txt('name',o.name))}${row(L('类型'),typeSel)}${row(L('图层'),layerSel)}${specific}
      </div>
      <div class="form-actions">
        <button class="mini" data-action="duplicate">${esc(L('复制'))}</button>
        <button class="mini" data-action="raise">${esc(L('上移一层'))}</button>
        <button class="mini" data-action="lower">${esc(L('下移一层'))}</button>
        <button class="mini" data-action="visibility">${esc(L(o.visible?'隐藏':'显示'))}</button>
        <button class="mini" data-action="lock">${esc(L(o.locked?'解锁':'锁定'))}</button>
        <button class="mini" data-action="publish">${esc(L(isDelivered(o)?'取消交付':'标记交付'))}</button>
        <button class="mini danger" data-action="delete">${esc(L('删除'))}</button>
      </div>
    </div>
    <div class="section"><h3>${esc(L('自定义属性'))}</h3>
      ${props||`<div class="hint-text">${esc(L('暂无自定义属性'))}</div>`}
      <div class="custom-prop" style="margin-top:7px"><input id="propKey" placeholder="${esc(L('键'))}"><input id="propValue" placeholder="${esc(L('值'))}"><button class="icon-btn" id="propAdd">＋</button></div>
    </div>`;
  bindPropEvents(box,o);
}
function renderMultiProps(box,objs){
  box.innerHTML=`<div class="section"><h3>${esc(L('批量属性'))} <span>${objs.length} ${esc(L('个对象'))}</span></h3>
    <div class="form-grid">
      <label>${esc(L('移动到'))}</label><select id="multiLayer">${state.layers.map(l=>`<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('')}</select>
      <label>${esc(L('旋转角'))}</label><input type="number" id="multiAngle" step="1" value="0">
    </div>
    <div class="form-actions">
      <button class="mini" id="multiLayerBtn">${esc(L('应用图层'))}</button>
      <button class="mini" id="multiRotateBtn">${esc(L('批量旋转'))}</button>
      <button class="mini" id="multiHideBtn">${esc(L('隐藏'))}</button>
      <button class="mini" id="multiLockBtn">${esc(L('锁定'))}</button>
      <button class="mini" id="multiPublishBtn">${esc(L('交付'))}</button>
      <button class="mini danger" id="multiDeleteBtn">${esc(L('全部删除'))}</button>
    </div></div>
    <div class="section"><h3>${esc(L('对齐 / 分布'))}</h3>
      <div class="align-grid">
        <button class="mini" data-align="left">${esc(L('左对齐'))}</button>
        <button class="mini" data-align="centerX">${esc(L('水平居中'))}</button>
        <button class="mini" data-align="right">${esc(L('右对齐'))}</button>
        <button class="mini" data-align="top">${esc(L('上对齐'))}</button>
        <button class="mini" data-align="centerY">${esc(L('垂直居中'))}</button>
        <button class="mini" data-align="bottom">${esc(L('下对齐'))}</button>
        <button class="mini" data-distribute="x">${esc(L('水平分布'))}</button>
        <button class="mini" data-distribute="y">${esc(L('垂直分布'))}</button>
      </div>
      <p class="hint-text">${esc(L(TX_ALIGNTIP))}</p>
    </div>
    <div class="section"><h3>${esc(L('编号 / 层级'))}</h3>
      <div class="form-grid">
        <label>${esc(L('编号前缀'))}</label><input id="multiPrefix" value="P">
        <label>${esc(L('起始序号'))}</label><input type="number" id="multiStart" min="0" step="1" value="1">
        <label>${esc(L('步长'))}</label><input type="number" id="multiStep" min="1" step="1" value="1">
      </div>
      <div class="form-actions">
        <button class="mini" id="multiRenumberBtn">${esc(L('批量编号'))}</button>
        <button class="mini" id="multiFrontBtn">${esc(L('置顶'))}</button>
        <button class="mini" id="multiBackBtn">${esc(L('置底'))}</button>
      </div>
      <p class="hint-text">${esc(L('编号跨楼层自动避让；置顶/置底改变叠放顺序。'))}</p>
    </div>`;
  $('multiLayerBtn').onclick=()=>{ if(!guardWrite()) return; const items=objs.filter(isEditable); if(!items.length) return toast(TX_LOCKED,'warn'); pushHistory(); items.forEach(o=>o.layerId=$('multiLayer').value); commitChange('已修改图层', items.map(o=>o.id)); };
  $('multiRotateBtn').onclick=()=>{ rotateSelected(Number($('multiAngle').value)||0); };
  $('multiHideBtn').onclick=()=>{ if(!guardWrite()) return; const items=objs.filter(isEditable); if(!items.length) return toast(TX_LOCKED,'warn'); pushHistory(); items.forEach(o=>o.visible=false); commitChange('已隐藏对象', items.map(o=>o.id)); };
  $('multiLockBtn').onclick=()=>{ if(!guardWrite()) return; const items=objs.filter(isEditable); if(!items.length) return toast(TX_LOCKED,'warn'); pushHistory(); items.forEach(o=>o.locked=true); commitChange('已锁定对象', items.map(o=>o.id)); };
  /* 批量交付：全选都已交付时整体取消，否则整体标记（一键切换，不额外增加按钮） */
  $('multiPublishBtn').onclick=()=>{
    if(!guardWrite()) return;
    const items=objs.filter(isEditable); if(!items.length) return toast(TX_LOCKED,'warn');
    const all=items.every(isDelivered); pushHistory(); setDelivered(items,!all);
    commitChange(all?'已取消交付':'已标记交付', items.map(o=>o.id));
  };
  $('multiDeleteBtn').onclick=deleteSelected;
  box.querySelectorAll('[data-align]').forEach(b=>{
    b.onclick=()=>{
      if(!guardWrite()) return;
      const items=objs.filter(isEditable);
      if(items.length<2) return toast(L('至少选择两个对象'),'warn');
      pushHistory();
      const n=alignObjects(items,b.dataset.align);
      commitChange(L('已对齐 {n} 个对象',{n}), n?items.map(o=>o.id):[]);
    };
  });
  box.querySelectorAll('[data-distribute]').forEach(b=>{
    b.onclick=()=>{
      if(!guardWrite()) return;
      const items=objs.filter(isEditable);
      if(items.length<3) return toast(L('至少选择三个对象'),'warn');
      pushHistory();
      const n=distributeObjects(items,b.dataset.distribute);
      commitChange(L('已分布 {n} 个对象',{n}), n?items.map(o=>o.id):[]);
    };
  });
  if($('multiRenumberBtn')) $('multiRenumberBtn').onclick=()=>{
    if(!guardWrite()) return;
    const items=objs.filter(isEditable);
    if(!items.length) return toast(L(TX_LOCKED),'warn');
    const prefix=String($('multiPrefix').value||'').trim()||'P';
    const startRaw=Number($('multiStart').value), stepRaw=Number($('multiStep').value);
    const start=Number.isFinite(startRaw)?Math.max(0,Math.floor(startRaw)):1;
    const step=Number.isFinite(stepRaw)?Math.max(1,Math.floor(stepRaw)):1;
    const used=allObjectNames(); items.forEach(o=>used.delete(o.name));
    pushHistory();
    const n=renumberObjects(items,prefix,start,step,used);
    commitChange(L('已重新编号 {n} 个对象',{n}), n?items.map(o=>o.id):[]);
  };
  const restack=mode=>{
    if(!guardWrite()) return;
    const items=objs.filter(isEditable);
    if(!items.length) return toast(L(TX_LOCKED),'warn');
    pushHistory();
    const n=restackObjects(state.objects,new Set(items.map(o=>o.id)),mode);
    commitChange((mode==='front'?L('已置顶'):L('已置底'))+' '+n+' '+L('个对象'));
  };
  if($('multiFrontBtn')) $('multiFrontBtn').onclick=()=>restack('front');
  if($('multiBackBtn')) $('multiBackBtn').onclick=()=>restack('back');
}
function bindPropEvents(box,o){
  /* 属性面板所有写路径统一走 commitObjectEdit([id]) 打点：手写 updatedAt 会绕过 stampObjects
     的同毫秒严格递增保护，合并时本地较新修改可能被判旧而被远端覆盖（P1-5）。 */
  const changed=()=>commitObjectEdit([o.id]);
  box.querySelectorAll('[data-field]').forEach(el=>{
    el.addEventListener('input',()=>applyField(el,o,changed));
    /* C1：半成品输入（"-"、"12."）在输入过程中不重置，失焦仍非法时恢复旧值并标红 */
    if(el.dataset.field==='x'||el.dataset.field==='y')['blur','change'].forEach(ev=>el.addEventListener(ev,()=>{
      if(isCoordInput(el)) return;
      el.value=fmt(o[el.dataset.field]);
      markFieldInvalid(el);
    }));
  });
  /* 逐对象「图上标注」开关：勾选即写入对象 annot 并重绘（与场地面板共用同一绑定实现） */
  bindAnnotToggleInputs(box,{apply:(key,val)=>setAnnot(o,key,val),changed});
  box.querySelectorAll('[data-style]').forEach(el=>el.addEventListener('input',()=>{
    if(!guardWrite()){ renderProps(); return; }
    const k=el.dataset.style; o.style=o.style||{};
    if(k==='noFill'){ o.style.fillAlpha=el.checked?0:.15; }
    else o.style[k]=el.type==='checkbox'?el.checked:(el.type==='number'?Number(el.value):el.value);
    changed();
  }));
  box.querySelectorAll('[data-prop-key]').forEach(el=>el.addEventListener('change',()=>{
    if(!guardWrite()){ renderProps(); return; }
    const entries=Object.entries(o.props||{}), idx=Number(el.dataset.propKey), newKey=el.value.trim();
    if(!entries[idx]||!newKey) return;
    const next={}; entries.forEach(([k,v],i)=>{ next[i===idx?newKey:k]=v; }); o.props=next; changed();
  }));
  box.querySelectorAll('[data-prop-val]').forEach(el=>el.addEventListener('change',()=>{
    if(!guardWrite()){ renderProps(); return; }
    const key=Object.keys(o.props||{})[Number(el.dataset.propVal)];
    if(key!==undefined){ o.props[key]=el.value; changed(); }
  }));
  bindNodeEditorEvents(box,{
    points:()=>o.points,
    setCoord:(i,axis,v)=>setNodeCoord(o,i,axis,v),
    insert:i=>{
      const a=o.points[i], c=o.points[i+1];
      const p=c?[(a[0]+c[0])/2,(a[1]+c[1])/2]:[a[0]+1,a[1]];
      pushHistory(); insertLineNode(o,i,p); commitChange('已插入节点',[o.id]);
    },
    remove:i=>{
      if(o.points.length<=lineMinNodes(o)) return toast(L('至少保留 {n} 个节点',{n:lineMinNodes(o)}),'warn');
      pushHistory(); removeLineNode(o,i); commitChange('已删除节点',[o.id]);
    },
    move:(i,dir)=>{
      /* M-12：先判可移动再压栈，失败不产生历史 */
      if(!isPolylineEditable(o)||!Array.isArray(o.points)) return;
      const to=i+(dir<0?-1:1);
      if(to<0||to>=o.points.length) return;
      pushHistory(); moveNodeStep(o,i,dir); commitChange(dir<0?'节点已上移':'节点已下移',[o.id]);
    },
    changed,
    focusNode:i=>setFocusNode(i===null?null:{id:o.id,index:i})
  });
  if(o.kind==='line') bindNodeRowDrag(box,{move:(from,to)=>{
    if(!guardWrite()) return;
    pushHistory(); moveNode(o,from,to); commitChange('节点顺序已调整');
  }});
  box.querySelector('[data-action="duplicate"]').onclick=()=>duplicateSelected();
  box.querySelector('[data-action="delete"]').onclick=()=>deleteSelected();
  box.querySelector('[data-action="raise"]').onclick=()=>reorderSelected(1);
  box.querySelector('[data-action="lower"]').onclick=()=>reorderSelected(-1);
  box.querySelector('[data-action="visibility"]').onclick=()=>{ if(!guardWrite()) return; if(!isEditable(o)) return toast('对象或图层已锁定','warn'); pushHistory(); o.visible=!o.visible; commitChange(undefined,[o.id]); };
  box.querySelector('[data-action="lock"]').onclick=()=>{ if(!guardWrite()) return; if(layerOf(o).locked) return toast('图层已锁定','warn'); pushHistory(); o.locked=!o.locked; commitChange(undefined,[o.id]); };
  box.querySelector('[data-action="publish"]').onclick=()=>{ if(!guardWrite()) return; if(!isEditable(o)) return toast('对象或图层已锁定','warn'); pushHistory(); setDelivered([o],!isDelivered(o)); commitChange(isDelivered(o)?'已标记交付':'已取消交付',[o.id]); };
  $('propAdd')?.addEventListener('click',()=>{
    if(!guardWrite()) return;
    const k=$('propKey').value.trim(),v=$('propValue').value.trim(); if(!k) return;
    pushHistory(); o.props[k]=v; commitChange(undefined,[o.id]);
  });
  box.querySelectorAll('[data-prop-del]').forEach(btn=>btn.onclick=()=>{
    if(!guardWrite()) return;
    const k=Object.keys(o.props)[Number(btn.dataset.propDel)]; if(k===undefined) return;
    pushHistory(); delete o.props[k]; commitChange(undefined,[o.id]);
  });
  /* 设备照片：复用内容寻址资产库（与底图同一 storage），照片随撤销栈可达集合保留 */
  box.querySelectorAll('[data-photo-input]').forEach(inp=>inp.addEventListener('change',async()=>{
    if(!guardWrite()){ inp.value=''; return; }
    const f=inp.files&&inp.files[0]; if(!f) return;
    if(!isEditable(o)) return toast('对象或图层已锁定','warn');
    try{
      const bytes=new Uint8Array(await f.arrayBuffer());
      const id=assetIdFor(bytes);
      await assetPut(id,{bytes,mime:f.type||'image/jpeg'});
      pushHistory(); o.props=o.props||{}; o.props.photoId=id; commitObjectEdit([o.id]); renderProps();
      toast('照片已附加','success');
    }catch(e){ toast(L('照片保存失败：{msg}',{msg:e.message}),'error'); }
  }));
  box.querySelectorAll('[data-photo-clear]').forEach(btn=>btn.onclick=()=>{
    if(!guardWrite()) return;
    if(!isEditable(o)) return toast('对象或图层已锁定','warn');
    if(!o.props.photoId) return;
    pushHistory(); delete o.props.photoId; commitObjectEdit([o.id]); renderProps();
  });
  box.querySelectorAll('[data-photo-img]').forEach(async img=>{
    try{
      const rec=await assetGet(img.dataset.photoImg);
      if(rec) img.src=bytesToDataUrl(rec.bytes,rec.mime||'image/jpeg');
    }catch(_){}
  });
  if(!isEditable(o)) box.querySelectorAll('input,select,textarea,button:not(.danger)').forEach(el=>{ el.disabled=true; });
}
/** 节点行 HTML5 拖拽排序：仅抓手可拖，落到目标行=移动到该位置。
 *  spec={move(from,to)}：由调用方负责 pushHistory/写状态/提交；未提供 move 时不绑定，
 *  业务折线与场地多边形共用这一实现（此前只给 line 绑、场地抓手拖了没反应）。 */
function bindNodeRowDrag(box,spec){
  const move=spec&&spec.move;
  if(typeof move!=='function') return;
  /* 无抓手（锁定/非折线/非多边形）时不挂 dragend，避免每次渲染净增无用监听 */
  if(!box.querySelector('[data-node-grip]')) return;
  let dragFrom=-1;
  box.querySelectorAll('.node-row').forEach(row=>{
    row.addEventListener('dragover',e=>{ e.preventDefault(); row.classList.add('drag-over'); });
    row.addEventListener('dragleave',()=>row.classList.remove('drag-over'));
    row.addEventListener('drop',e=>{
      e.preventDefault(); row.classList.remove('drag-over');
      const to=Number(row.dataset.nodeRow);
      if(dragFrom<0||to===dragFrom) return;
      move(dragFrom,to);
    });
  });
  box.querySelectorAll('[data-node-grip]').forEach(g=>g.addEventListener('dragstart',()=>{
    dragFrom=Number(g.dataset.nodeGrip);
    g.closest('.node-row')?.classList.add('drag-source');
  }));
  /* C1/L-29：#propPanel 在多次渲染间复用，{once:true} 会让监听器逐次累积；改命名 handler 并在重绑前移除 */
  if(box.__nodeDragEnd) box.removeEventListener('dragend',box.__nodeDragEnd);
  const endDrag=()=>{ dragFrom=-1; box.querySelectorAll('.node-row').forEach(r=>r.classList.remove('drag-over','drag-source')); };
  box.__nodeDragEnd=endDrag;
  box.addEventListener('dragend',endDrag);
}
/** C1：坐标输入是否可提交（空串/非有限数不提交；"-"、"12." 等半成品由 validity.badInput 标识） */
function isCoordInput(el){
  const raw=String(el.value).trim();
  return raw!==''&&Number.isFinite(Number(raw));
}
/** C1：非法坐标标红 1.5s；恢复显示由调用方决定（半成品输入保留光标） */
function markFieldInvalid(el){
  el.classList.add('field-invalid');
  clearTimeout(el.__invalidTimer);
  el.__invalidTimer=setTimeout(()=>el.classList.remove('field-invalid'),1500);
}
function applyField(el,o,changed){
  if(!guardWrite(L('修改属性'))){ renderProps(); return false; }
  const k=el.dataset.field;
  /* 基点坐标允许负值（可在场地外，与拖拽移动同一基准）；尺寸类字段仍非负 */
  if(k==='x'||k==='y'){
    /* C1：空值/非有限数不写 state（旧实现写 0 会把对象静默打到原点） */
    if(!isCoordInput(el)){
      if(!(el.validity&&el.validity.badInput)) el.value=fmt(o[k]);
      markFieldInvalid(el);
      return;
    }
    el.classList.remove('field-invalid');
    o[k]=Number(el.value);
  }
  else if(k==='width'||k==='height'){
    /* T-D：尺寸字段必须为正有限数。旧实现把空值/负值写成 0，而载入清洗会丢弃
       width<=0 / height<=0 的平行四边形，重开工程即静默丢对象。 */
    const v=Number(el.value);
    if(!isCoordInput(el)||!(v>0)){
      if(!(el.validity&&el.validity.badInput)) el.value=fmt(o[k]);
      markFieldInvalid(el);
      return;
    }
    el.classList.remove('field-invalid');
    o[k]=v;
  }
  else if(['angle','strokeWidth','phys'].includes(k)) o[k]=Math.max(0,Number(el.value)||0);
  else if(k==='closed'){
    if(el.checked && o.points.length<3){ el.checked=false; toast('闭合区域至少需要 3 个节点，请先插入节点','warn'); return; }
    o.closed=el.checked;
  }
  else if(k==='visible'||k==='locked') o[k]=el.checked;
  else if(k==='iconSize') o.iconSize=Math.min(3,Math.max(.5,Number(el.value)||1));
  else if(k==='shapeType'){
    convertAreaShape(o,el.value); changed(); renderProps(); return;
  }
  else if(k==='shapeR'&&o.shape){ o.shape.r=Math.max(.05,Number(el.value)||0); }
  else if(k==='shapeRx'&&o.shape){ o.shape.rx=Math.max(.05,Number(el.value)||0); }
  else if(k==='shapeRy'&&o.shape){ o.shape.ry=Math.max(.05,Number(el.value)||0); }
  else if(k==='shapeA0'&&o.shape){
    const sweep=o.kind==='arc'?arcSweep(o.shape):sectorSweep(o.shape);
    o.shape.a0=normalizeAngle(Number(el.value)||0); o.shape.a1=o.shape.a0+sweep;
  }
  else if(k==='shapeSweep'&&o.shape){
    /* 圆弧张角上限 359.9°：360 会被清洗侧按"想要圆就画圆"拒收，这里先钳住避免存盘丢对象。
       空值才回落 90；显式输入 0 对弧抬到 0.1（扇形维持 1° 下限） */
    const isArc=o.kind==='arc', n=Number(el.value);
    const v=(String(el.value??'').trim()!==''&&Number.isFinite(n))?n:90;
    const sweep=isArc?Math.min(359.9,Math.max(.1,v)):Math.min(360,Math.max(1,v));
    o.shape.a1=(Number(o.shape.a0)||0)+sweep;
  }
  else if(k==='shapeSkew'&&o.shape){
    o.shape.skew=clampSkewDeg(Number(el.value)||0);
  }
  else if(k==='propQty'){
    o.props=o.props||{};
    const n=Number(el.value);
    if(el.value!==''&&Number.isFinite(n)&&n>=0)o.props.qty=n; else delete o.props.qty;
  }
  else if(k==='propVendor'||k==='propModel'||k==='propIp'||k==='propOwner'){
    o.props=o.props||{};
    const key=k.slice(4).toLowerCase(), v=String(el.value||'').trim();
    if(key==='model'&&v!==String(o.props.model||'')) delete o.props.vendor;
    if(v) o.props[key]=v; else delete o.props[key];
  }
  else if(k==='propMountHeight'){
    o.props=o.props||{};
    const n=Number(el.value);
    if(el.value!==''&&Number.isFinite(n)) o.props.mountHeight=Math.max(0,n); else delete o.props.mountHeight;
  }
  else if(k==='propCamResPx'||k==='propCamFov'){
    o.props=o.props||{};
    const n=Number(el.value);
    if(el.value!==''&&Number.isFinite(n)&&n>0) o.props[k==='propCamResPx'?'camResPx':'camFov']=k==='propCamResPx'?Math.round(n):Math.min(179,n);
    else delete o.props[k==='propCamResPx'?'camResPx':'camFov'];
  }
  else o[k]=el.value;
  if(k==='typeId'){ const t=getType(o.typeId); if(!o.style.color) o.style.color=t.color; }
  changed();
}
function rotateSelected(delta){
  if(!guardWrite(L('旋转')) || !delta) return;
  const objs=state.objects.filter(o=>selectedIds.has(o.id)&&isEditable(o));
  if(!objs.length) return toast('没有可旋转的选中对象','warn');
  pushHistory();
  objs.forEach(o=>{
    if(o.kind==='dimension') return;
    if(o.kind==='arc'&&o.shape&&o.shape.type===ARC){
      /* 圆弧：绕圆心转起止角，张角不变（同一对象不产生旋转后失真） */
      const sweep=arcSweep(o.shape), a0=normalizeAngle((Number(o.shape.a0)||0)+delta);
      o.shape.a0=a0; o.shape.a1=a0+sweep;
    }else if(o.kind==='rect'&&areaShapeType(o)===SEC&&o.shape){
      o.shape.a0=normalizeAngle((Number(o.shape.a0)||0)+delta);
      o.shape.a1=(Number(o.shape.a1)||0)+delta;
    }else if(o.points&&o.points.length){
      const c=objectCenter(o); o.points=o.points.map(p=>rotatePoint(p,c,delta)); syncFirstPoint(o);
    }else o.angle=normalizeAngle((o.angle||0)+delta);
  });
  commitChange('已旋转选中对象', objs.map(o=>o.id));
}
/* core 在切层、载入工程后需要重绘属性面板：走必需钩子，未注册时启动断言直接失败 */
registerHook('ui.renderProps', renderProps);
