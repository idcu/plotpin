/* io-import.js —— 文件导入路由、DXF/PDF/图片底图、底图/场地选择 */
/** CSV/TSV 行数预判：引号内换行不计；超限时在 parseRows 之前返回 true（边界仍由行数校验兜底） */
function dsvRowsExceed(text,limit){
  let n=0,q=false;
  for(let i=0;i<text.length;i++){
    const c=text.charCodeAt(i);
    if(c===34) q=!q;
    else if(c===10&&!q&&++n>limit) return true;
  }
  return false;
}
function extOfFile(name){ const m=String(name||'').toLowerCase().match(/\.([a-z0-9]+)$/); return m?m[1]:''; }
/**
 * 导入 JSON 工程（事务化）：先构建候选、校验限值、转存资产，全部成功后才替换 state；
 * 提交阶段失败回滚到导入前现场（审计 P1-9 / P1-14）。
 */
async function importJsonFile(f){
  /* P0-04：救援模式下导入会替换现场，先显式确认 */
  if(!await guardRescueSwitch()) return;
  /* 替换现场前强制落盘：租约被占用或保存失败时中止导入并提示（P2-A3） */
  try{ await flushPendingSave(); }
  catch(e){ toast(L('工程导入失败：{msg}',{msg:e.message}),'error'); return; }
  const prevState=state, prevHistory=history, prevSelected=new Set(selectedIds), prevDraft=draft;
  let swapped=false;
  try{
    const fileErrs=importLimitErrors({bytes:f.size});
    if(fileErrs.length) throw new Error('超限：'+importLimitMessage(fileErrs));
    const text=await f.text();
    const textErrs=importLimitErrors({chars:text.length});
    if(textErrs.length) throw new Error('超限：'+importLimitMessage(textErrs));
    const p=JSON.parse(text);
    if(p.schema===CAMERA_CATALOG_SCHEMA){
      /* T-14 片1：相机目录数据包走独立校验通道；失败不落库、不触碰当前工程 */
      try{ await importCameraCatalog(p); toast(L('目录已导入：{n} 个型号',{n:currentCameraCatalog.items.length}),'success'); }
      catch(e){ toast(L('目录导入失败：{msg}',{msg:e.message}),'error'); }
      return;
    }
    if(p.schema===CATALOG_SCHEMA){
      try{ await importCatalog(p); renderProps(); toast(L('目录已导入：{n} 个型号',{n:currentCatalog.items.length}),'success'); }
      catch(e){ toast(L('目录导入失败：{msg}',{msg:e.message}),'error'); }
      return;
    }
    if(!isReadableSchema(p.schema)) throw new Error('SCHEMA');
    const next=buildProject(p);
    /* 跨设备导入的 JSON 不接管本机工程库绑定，避免覆盖同名工程；需要时可另存到工程库 */
    delete next.meta.projectId;
    const objErrs=importLimitErrors({objects:countProjectObjects(next)});
    if(objErrs.length) throw new Error('超限：'+importLimitMessage(objErrs));
    await ensureBackgroundAsset(next);      /* 候选状态上准备资产；失败不影响当前现场 */
    swapped=true;
    /* 导入即新基线：清空撤销栈，避免 Ctrl+Z 把导入前的工程撤回来；
       资产回收必须走全库可达集（其他工程库记录仍可达），不能只保留当前底图 */
    history={past:[],future:[]};
    selectedIds.clear(); draft=null;
    await replaceState(next);           /* 先等全楼层照片 dataUrl→资产转换完成，导入才算提交 */
    await pruneBgAssets();              /* N-11：提交成功后才回收；失败回滚不误删旧工程资产 */
    scheduleSave(); toast('工程已导入','success');
  }catch(err){
    if(swapped){
      history=prevHistory;                              /* 提交阶段失败：完整回滚 */
      selectedIds.clear(); prevSelected.forEach(x=>selectedIds.add(x)); draft=prevDraft;
      replaceState(prevState,{fit:false}); requestRender();
    }
    const msg=String(err&&err.message||'');
    if(msg==='SCHEMA') toast(TX_BADJSON,'error');
    else if(msg.startsWith('超限：')) toast(L('工程导入失败：{msg}',{msg:msg.slice(3)}),'error');
    else toast(L('工程导入失败（已回滚）：{msg}',{msg}),'error');
  }
}
/* C3：@idcu/format-xlsx-read 只检查 cells.length，不检查单元格 r 的列号；
   `r="A1000000"` 会撑出百万长度稀疏数组。vendor 字节锁定不能在本仓改，
   导入前先扫工作表 XML 的列引用，超过 1000 列直接拒绝（与 vendor XLSX_LIMITS.maxCols 同口径）。 */
const XLSX_COLS_MAX=1000;
async function assertXlsxColumnRefs(buf){
  const Zip=ensureVendor('Zip');
  const entries=await Zip.readEntries(buf);
  for(const name of Object.keys(entries||{})){
    if(!/^xl\/worksheets\/[^/]+\.xml$/.test(name)) continue;
    const xml=Zip.readText(entries,name)||'';
    for(const m of xml.matchAll(/<c\b[^>]*\br="([A-Za-z]+)\d+"/g)){
      let idx=0;
      for(const ch of m[1].toUpperCase()) idx=idx*26+(ch.charCodeAt(0)-64);
      if(idx>XLSX_COLS_MAX) throw new Error('XLSX 单元格列号超过 '+XLSX_COLS_MAX+' 列上限，请精简后导入');
    }
  }
}
async function handleImportFile(f){
  const ext=extOfFile(f.name);
  const fileErrs=importLimitErrors({bytes:f.size});
  if(fileErrs.length) return toast(L('导入失败：{msg}',{msg:importLimitMessage(fileErrs)}),'error');
  if(ext==='json') return importJsonFile(f);
  if(ext==='csv'||ext==='tsv'||ext==='txt'){
    try{
      const text=await f.text();
      const textErrs=importLimitErrors({chars:text.length});
      if(textErrs.length) return toast(L('表格导入失败：{msg}',{msg:importLimitMessage(textErrs)}),'error');
      if(dsvRowsExceed(text,APP_LIMITS.IMPORT_ROWS_MAX)) return toast(L('表格导入失败：{msg}',{msg:importLimitMessage(['rows'])}),'error');
      const rows=DSV.parseRows(text,ext==='tsv'?'\t':DSV.detectDelimiter(text));
      const rowErrs=importLimitErrors({rows:rows.length});
      if(rowErrs.length) return toast(L('表格导入失败：{msg}',{msg:importLimitMessage(rowErrs)}),'error');
      /* G1：含厂商/型号/单价的表格按设备目录导入；用户取消则维持对象表格导入 */
      const cat=catalogFromRows(rows);
      if(cat&&await showConfirm(L('检测到厂商目录列（厂商/型号/单价），导入为设备目录？取消则按对象表格导入。'))){
        try{ await importCatalog(cat); renderProps(); toast(L('目录已导入：{n} 个型号',{n:currentCatalog.items.length}),'success'); }
        catch(e){ toast(L('目录导入失败：{msg}',{msg:e.message}),'error'); }
        return;
      }
      showTableImportPreview(f.name,rowsToObjectsPlan(rows));
    }catch(e){ toast(L('表格读取失败：{msg}',{msg:e.message}),'error'); }
    return;
  }
  if(ext==='xlsx'){
    try{
      /* C6：多工作表不再无差别拼接（第二张表头会被当成数据行）；只取第一张非空表并明确提示。
         C7：XLSX inlineStr 未做公式引号防护，导入时不剥前导单引号。 */
      const buf=await f.arrayBuffer();
      await assertXlsxColumnRefs(buf);
      const sheets=await ensureVendor('Xlsx').readSheets(buf,{skipOversizedSheets:true});
      if(sheets.skippedSheets) toast(L('已跳过 {n} 个超过 5 万行的附表，仅导入可用工作表',{n:sheets.skippedSheets}),'warn');
      const picked=pickTableSheet(sheets);
      if(!picked.rows.length) return toast('XLSX 中没有可导入的工作表','warn');
      if(picked.ignored>0) toast(L('XLSX 有多张非空工作表，仅导入第一张「{name}」，其余 {n} 张已忽略',{name:picked.name,n:picked.ignored}),'warn');
      const rows=picked.rows;
      const rowErrs=importLimitErrors({rows:rows.length});
      if(rowErrs.length) return toast(L('表格导入失败：{msg}',{msg:importLimitMessage(rowErrs)}),'error');
      showTableImportPreview(f.name,rowsToObjectsPlan(rows,{unguard:false}));
    }catch(e){ toast(L('XLSX 解析失败：{msg}',{msg:e.message}),'error'); }
    return;
  }
  if(ext==='dwg') return importDwgFile(f);
  if(ext==='dxf') return importDxfFile(f);
  if(ext==='pdf') return importPdfFile(f);
  if(/^image\//.test(f.type||'')||['png','jpg','jpeg','gif','webp','bmp','svg'].includes(ext)) return importBackgroundFile(f);
  /* 第三方插件注册的导入器 */
  if(typeof PlotPin!=='undefined'){
    const imp=PlotPin.findImporter(ext);
    if(imp) return importViaPlugin(imp,f);
  }
  toast(L(TX_UNSUP,{ext:(ext||'未知')}),'error');
}

/* -------------------- DWG 兼容入口（不内置 DWG 内核，只做识别与转换指引） -------------------- */
function dwgVersionInfo(head){
  const m=String(head||'').match(/AC10\d{2}/);
  const code=m?m[0]:'';
  const names={AC1009:'R12',AC1012:'R13',AC1014:'R14',AC1015:'2000',AC1018:'2004',AC1021:'2007',AC1024:'2010',AC1027:'2013',AC1032:'2018'};
  return {code,name:names[code]||'',label:code?(code+(names[code]?'（'+names[code]+'）':'（未知版本）')):'无法识别（文件头不是 AC10xx）'};
}
async function importDwgFile(f){
  let head='';
  try{
    const buf=new Uint8Array(await f.arrayBuffer()).slice(0,32);
    for(const b of buf) head+=String.fromCharCode(b);
  }catch(e){ /* 读取失败按无法识别处理，仍给出转换指引 */ }
  const info=dwgVersionInfo(head);
  openModal(L('DWG 文件兼容入口：{name}',{name:f.name}),
    '<p style="line-height:1.7;margin:0 0 8px">'+esc(L('检测到 DWG 文件版本：'))+'<b>'+esc(info.label)+'</b></p>'+
    '<p class="hint-text">'+esc(L(TX_DWG))+'</p>'+
    '<ul class="hint-text" style="margin:8px 0 0;padding-left:20px;line-height:1.7">'+
      '<li><b>'+esc(L('转 DXF'))+'</b>：'+esc(L(TX_DXFSAVE))+'</li>'+
      '<li><b>'+esc(L('转 PDF'))+'</b>：'+esc(L(TX_PDFSAVE))+'</li>'+
      '<li>'+esc(L(TX_DXFLOSS))+'</li>'+
    '</ul>'+
    '<p class="hint-text">'+esc(L(TX_LOCALCONV))+'</p>',
    [{text:L('转 DXF 后选择文件'),class:'primary',click:()=>{closeModal();pickConvertedFile('.dxf');}},
     {text:L('转 PDF 后选择文件'),click:()=>{closeModal();pickConvertedFile('.pdf');}},
     {text:L('取消'),click:closeModal}]);
}
/** 从 DWG 指引里选转换产物：临时创建 file input，选完即移除，不污染主入口的 accept */
function pickConvertedFile(accept){
  const inp=document.createElement('input');
  inp.type='file'; inp.accept=accept; inp.style.display='none';
  inp.addEventListener('change',()=>{
    const f=inp.files&&inp.files[0];
    inp.remove();
    if(f) handleImportFile(f).catch(err=>toast(L('导入失败：{msg}',{msg:err&&err.message||err}),'error'));
  });
  document.body.appendChild(inp);
  inp.click();
}

/* -------------------- DXF 导入（预检 → 单位确认/落点 → 事务化提交） -------------------- */
function dxfUnitText(meta,dft){
  if(!meta||meta.insUnits==null) return '未声明（按米处理）';
  return dft.unitLabel(meta.insUnits)+'（$INSUNITS='+meta.insUnits+'）';
}
/** 保真度报告的唯一渲染源；返回纯文本行，模态与自测共用 */
function dxfFidelityLines(meta,parsed){
  if(!meta) return [];
  const lines=[];
  lines.push('版本：'+(meta.version||'未声明')+(meta.versionName?'（'+meta.versionName+'）':'')+(meta.knownVersion?'':' · 未知版本，按通用规则解析'));
  lines.push('单位：'+dxfUnitText(meta,ensureVendor('Dxf')));
  lines.push('可导入实体：'+(parsed?parsed.entities.length:meta.supportedCount)+' 个'+(parsed&&parsed.supplemental?'（含补充解析 '+parsed.supplemental+' 个）':''));
  lines.push('块定义：'+(meta.blocks||0)+' 个');
  if(Object.keys(meta.supplementalTypes||{}).length) lines.push('补充解析：'+Object.keys(meta.supplementalTypes).join(' / '));
  const uns=Object.keys(meta.unsupportedTypes||{});
  if(uns.length) lines.push('未落地（已跳过）：'+uns.join(' / ')+'（'+Object.values(meta.unsupportedTypes).reduce((a,b)=>a+b,0)+' 条）');
  /* ARC/ELLIPSE/SPLINE/INSERT 由解析器统一展开为多段线（含块插入变换），报告里如实给出条数；
     勾选保留圆弧时 ARC 走 arc 实体，不再计入折线近似 */
  const arcKept=!!(parsed&&parsed.arcCount!=null);
  const hasArcs=!!(meta.entityCounts&&meta.entityCounts.ARC);
  const approx=['ARC','ELLIPSE','SPLINE','INSERT']
    .filter(t=>meta.entityCounts&&meta.entityCounts[t]&&!(t==='ARC'&&arcKept));
  if(approx.length) lines.push('折线近似落地：'+approx.map(t=>t+' '+meta.entityCounts[t]).join(' / ')+'（弧/椭圆/样条按折线，块参照按插入变换展开）');
  if(arcKept){
    const deg=parsed.arcsDegraded||0;
    lines.push('圆弧落地：'+parsed.arcCount+' 条写入圆弧对象'+(deg?'（另有 '+deg+' 条张角退化，仍按折线）':''));
  }else if(hasArcs){
    lines.push('圆弧：ARC '+meta.entityCounts.ARC+' 条默认按折线近似；勾选「保留圆弧」写入圆弧对象（旧版打开会丢弃）');
  }
  if(meta.r12Bulge) lines.push('R12 凸度：'+meta.r12Bulge+' 段 VERTEX 42 会被拉直');
  /* E4：缺码/错位被丢弃的实体如实汇总，不静默 */
  if(parsed&&parsed.droppedEntities) lines.push(L('跳过非法实体：{n} 个（缺少坐标或必需参数）',{n:parsed.droppedEntities}));
  return lines;
}
function dxfRefLayerName(fileName,version){
  const stem=String(fileName||'未命名').replace(/\.[a-z0-9]+$/i,'').slice(0,40);
  return 'DXF参考 · '+stem+(version?' · '+version:'');
}
async function importDxfFile(f){
  if(!guardWrite(L('导入'))) return;
  let text;
  try{ text=await f.text(); }
  catch(e){ return toast(L('DXF 读取失败：{msg}',{msg:e.message}),'error'); }
  const Dxf=ensureVendor('Dxf');
  const meta=Dxf.inspect?Dxf.inspect(text):null;
  if(meta&&meta.binary){
    return toast(L(TX_BDXF),'error');
  }
  let parsed;
  try{ parsed=Dxf.parseDxf(text,{strictUnits:true}); }
  catch(e){ return toast(L('DXF 解析失败：{msg}',{msg:e.message}),'error'); }
  const ents=parsed.entities;
  const uns=meta?Object.keys(meta.unsupportedTypes):[];
  if(!ents.length){
    if(uns.length){
      const n=Object.values(meta.unsupportedTypes).reduce((a,b)=>a+b,0);
      return toast('DXF 中暂未找到可导入实体；文件含未落地类型：'+uns.join(' / ')+'（'+n+' 条），已无法保真转换','error');
    }
    return toast('DXF 中未找到支持的实体（线/多段线/圆/弧/椭圆/样条/块参照/点/文字）','error');
  }
  const entErrs=importLimitErrors({entities:ents.length});
  if(entErrs.length) return toast(L('DXF 导入失败：{msg}',{msg:importLimitMessage(entErrs)}),'error');
  /* 预检：单位确认 + 落点选择，确认后才提交 */
  const detected=meta&&meta.insUnits!=null?meta.insUnits:null;
  const unitOpts=[];
  if(detected!=null) unitOpts.push(['auto',L('按文件单位：{unit}（$INSUNITS={code}）',{unit:Dxf.unitLabel(detected),code:detected})]);
  else unitOpts.push(['auto',L('按文件（未声明，按米处理）')]);
  [4,5,6,1,2].forEach(c=>{ if(c!==detected) unitOpts.push([String(c),L('按{unit}',{unit:Dxf.unitLabel(c)})]); });
  const lines=dxfFidelityLines(meta,parsed);
  openModal(L('DXF 导入预检：{name}',{name:f.name}),
    '<p style="line-height:1.7;margin:0 0 8px">'+esc(L(TX_IMPORTFIRST))+'</p>'+
    '<div style="margin:8px 0;padding:8px 10px;border:1px solid var(--line);border-radius:8px;line-height:1.7">'+
      lines.map(l=>'<div class="hint-text">'+esc(l)+'</div>').join('')+'</div>'+
    '<label style="display:block;margin:8px 0">'+esc(L('单位确认'))+
      ' <select id="dxfUnitSelect">'+unitOpts.map(([v,t])=>'<option value="'+v+'">'+esc(t)+'</option>').join('')+'</select></label>'+
    '<label style="display:block;margin:8px 0">'+esc(L('落点'))+
      ' <select id="dxfLanding"><option value="editable">'+esc(L('可编辑对象（按原图层）'))+'</option><option value="reference">'+esc(L('只读参考层（新建层并锁定）'))+'</option></select></label>'+
    (meta&&meta.entityCounts&&meta.entityCounts.ARC?
      '<label style="display:flex;gap:6px;align-items:flex-start;margin:8px 0;line-height:1.6">'+
        '<input type="checkbox" id="dxfKeepArcs" style="margin-top:3px">'+
        '<span>'+esc(L('保留圆弧（ARC {n} 条）：写入圆弧对象；旧版 PlotPin 打开该工程会丢弃这些圆弧',{n:meta.entityCounts.ARC}))+'</span></label>'+
      '<p class="hint-text">'+esc(L(TX_ARCIMP))+'</p>'
      :'')+
    '<p class="hint-text">'+esc(L(TX_REF))+'</p>',
    [{text:L('取消'),click:closeModal},
     {text:L('导入'),class:'primary',click:()=>{
       const unit=$('dxfUnitSelect').value, landing=$('dxfLanding').value;
       const keepBox=$('dxfKeepArcs');
       closeModal();
       applyDxfImport(f.name,text,meta,{unit,reference:landing==='reference',keepArcs:!!(keepBox&&keepBox.checked)});
     }}]);
}
function applyDxfImport(fileName,text,meta,opts){
  const Dxf=ensureVendor('Dxf');
  let parsed;
  try{ parsed=Dxf.parseDxf(text,{strictUnits:true,forceUnit:opts.unit==='auto'?null:Number(opts.unit),keepArcs:!!opts.keepArcs}); }
  catch(e){ return toast(L('DXF 解析失败：{msg}',{msg:e.message}),'error'); }
  const ents=parsed.entities;
  if(!ents.length) return toast('DXF 中没有可导入实体','error');
  const entErrs=importLimitErrors({entities:ents.length});
  if(entErrs.length) return toast(L('DXF 导入失败：{msg}',{msg:importLimitMessage(entErrs)}),'error');
  /* C4：实体上限之外还要校验「现有对象 + 新增」；否则 10 万上限可被推到 20 万 */
  if(!ensureObjectCapacity(ents.length)) return;
  const backup=snapshotHistoryState(state), prevFuture=history.future;
  pushHistory();
  try{
    let refLayer=null;
    if(opts.reference){
      const name=dxfRefLayerName(fileName,meta&&meta.version);
      refLayer=state.layers.find(l=>l.name===name);
      if(!refLayer){ refLayer={id:safeId('layer_'+name,'LAYER'),name,visible:true,locked:true}; state.layers.push(refLayer); }
      else refLayer.locked=true;
    }else{
      ents.map(e=>e.layer).forEach(n=>{
        if(n&&!state.layers.some(l=>l.name===n)) state.layers.push({id:safeId('layer_'+n,'LAYER'),name:n,visible:true,locked:false});
      });
    }
    const layerIdFor=n=>{
      if(refLayer) return refLayer.id;
      const l=state.layers.find(x=>x.name===n); return l?l.id:'layer.default';
    };
    const counts={line:0,rect:0,point:0,text:0,arc:0};
    let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
    const bounds=p=>p.forEach(([x,y])=>{minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);});
    /* 批量实体一次建立编号作用域：避免逐个 baseObject → nextObjectId 扫描全量 state（O(E²)） */
    withObjectNameScope(allObjectNames(), () => {
      ents.forEach(e=>{
        if(e.type==='LWPOLYLINE'){
          const pts=e.points.map(p=>[p[0],p[1]]);
          if(pts.length<2) return;
          bounds(pts);
          const o=baseObject('line','line.custom',{points:pts,closed:!!e.closed,x:pts[0][0],y:pts[0][1],layerId:layerIdFor(e.layer)});
          state.objects.push(o); counts.line++;
        }else if(e.type==='CIRCLE'){
          if(!(e.r>0)) return;
          const x=e.x,y=e.y,r=e.r; bounds([[x-r,y-r],[x+r,y+r]]);
          const o=baseObject('rect','rect.area',{x,y,shape:{type:CIR,r},width:0,height:0,layerId:layerIdFor(e.layer)});
          state.objects.push(o); counts.rect++;
        }else if(e.type==='ARC'){
          /* S4：保真回填的圆弧（公共模块只给折线，ARC 由适配层产出） */
          const x=Number(e.x), y=Number(e.y), r=Number(e.r), a1=Number(e.a1);
          if(!(r>0)||!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(a1)) return;
          bounds([[x-r,y-r],[x+r,y+r]]);
          const o=baseObject('arc','arc.builtin',{x,y,shape:{type:ARC,r,a0:Number(e.a0)||0,a1},layerId:layerIdFor(e.layer)});
          state.objects.push(o); counts.arc++;
        }else if(e.type==='POINT'){
          const x=e.x,y=e.y; bounds([[x,y]]);
          const o=baseObject('point','point.marker',{x,y,layerId:layerIdFor(e.layer)});
          state.objects.push(o); counts.point++;
        }else if(e.type==='TEXT'){
          const x=e.x,y=e.y,h=e.height||1; bounds([[x,y],[x+h*4,y+h]]);
          const o=baseObject('text',null,{x,y,text:e.text||'文字',height:h>0?h:1,layerId:layerIdFor(e.layer)});
          o.typeId='text.builtin';
          state.objects.push(o); counts.text++;
        }
      });
    });
    if(state.site&&state.site.kind==='rect'&&state.site.shape?.type==='rect'&&Number.isFinite(maxX)){
      state.site.shape.w=Math.max(state.site.shape.w,maxX+10);
      state.site.shape.h=Math.max(state.site.shape.h,maxY+10);
    }
    selectedIds.clear();
    const unitCode=opts.unit==='auto'?(meta&&meta.insUnits!=null?meta.insUnits:0):Number(opts.unit);
    const lines=dxfFidelityLines(meta,parsed).filter(l=>!l.startsWith('单位：'));
    const extra=' · '+(counts.arc?counts.arc+' 圆弧 · ':'')+L('单位')+' '+Dxf.unitLabel(unitCode)+(opts.reference?' · '+L('落点 只读参考层（已锁定）'):'')+
      (lines.length?' · '+lines.join(' · '):'');
    commitChange(L(TX_DXFIMP,
      {line:counts.line,rect:counts.rect,point:counts.point,text:counts.text,extra}));
    if(meta&&meta.r12Bulge) toast('提示：该 DXF 含 '+meta.r12Bulge+' 段 R12 多段线凸度（VERTEX 42），当前按折线导入，弧段会被拉直','warn');
    if(parsed.unitFallback!=null) toast(L('单位 {code} 未知，已按文件单位导入（$INSUNITS={ins}）',{code:parsed.unitFallback,ins:meta&&meta.insUnits!=null?meta.insUnits:'无'}),'warn');
    fitView();
  }catch(e){
    /* 导入异常回滚：走统一入口补上叠放缓存/静态层/取景基准与 UI 刷新 */
    replaceState(materializeHistoryState(backup),{fit:false});
    if(history.past.length) history.past.pop();
    history.future=prevFuture;
    selectedIds.clear();
    requestRender(); updateHistoryButtons();
    toast('DXF 导入失败（已回滚）：'+(e&&e.message||e),'error');
  }
}

/* -------------------- PDF 底图导入（矢量优先，扫描件取最大内嵌图） -------------------- */
/** G-01：从 PDF 文本层提取「1:100」类比例（去重升序）。只做提示，绝不参与自动标定 */
function pdfScaleHints(texts){
  const out=[];
  (texts||[]).forEach(t=>{
    const s=String(t&&t.text||'');
    for(const m of s.matchAll(/(?:^|[^\d])1\s*[:：]\s*(\d{1,4})/g)){
      const n=Number(m[1]);
      if(n>0&&out.indexOf(n)<0) out.push(n);
    }
  });
  return out.sort((a,b)=>a-b);
}
/* -------------------- PDF 多页导入：页范围 / 落位 / 容量（纯函数，预检与 selftest 共用） -------------------- */
/**
 * 解析页范围表达式：`1-3,5` → {pages:[1,2,3,5]}；非法时返回 {error:code}。
 * 只认阿拉伯数字与 `-`（含全角/波浪号写法），不猜「全部」「奇数页」等语义，避免歧义。
 * code：empty / tooLong / syntax / range / none，由调用方翻成可读文案。
 */
function parsePdfPageRange(text,total){
  const raw=String(text==null?'':text).trim();
  if(!raw) return {error:'empty'};
  if(raw.length>200) return {error:'tooLong'};
  const n=Number(total);
  if(!Number.isFinite(n)||n<1) return {error:'range'};
  const out=[];
  for(const part of raw.split(/[,，;；]/)){
    const s=part.trim();
    if(!s) continue;
    let m=/^(\d+)$/.exec(s);
    if(m){
      const p=Number(m[1]);
      if(p<1||p>n) return {error:'range'};
      out.push(p);
      continue;
    }
    m=/^(\d+)\s*[-–—~～]\s*(\d+)$/.exec(s);
    if(!m) return {error:'syntax'};
    const a=Number(m[1]), b=Number(m[2]);
    if(a<1||b>n||a>b) return {error:'range'};
    for(let p=a;p<=b;p++) out.push(p);
  }
  const pages=Array.from(new Set(out)).sort((a,b)=>a-b);
  if(!pages.length) return {error:'none'};
  return {pages};
}
/**
 * 多页落位：所选页按升序横向并排，第一页锚定原点，后续页 x = 前一页 x + 页宽 + 间距。
 * 返回 [{pageNo,xM,yM,wM,hM}]，单位米；第 1 页的 0 偏移保证默认路径坐标不变。
 */
function pdfPagePlacements(pages,unitMeter,gapM){
  const k=Number(unitMeter)>0?Number(unitMeter):0, gap=Number(gapM)>0?Number(gapM):1;
  let x=0;
  return (pages||[]).map(p=>{
    const wM=(Number(p&&p.width)||0)*k, hM=(Number(p&&p.height)||0)*k;
    const at={pageNo:Number(p&&p.pageNo)||0,xM:x,yM:0,wM:wM,hM:hM};
    x+=wM+gap;
    return at;
  });
}
/** 所选页实体数（与既有上限口径一致：paths + texts，去噪前计数）与按当前工程对象数的容量校验 */
function pdfImportCapacity(pages,existingObjects){
  const list=pages||[];
  const entities=list.reduce((n,p)=>n+((p&&p.paths?p.paths.length:0)+(p&&p.texts?p.texts.length:0)),0);
  const objects=(Number(existingObjects)||0)+entities;
  return {entities,objects,errors:importLimitErrors({entities,objects})};
}
/** 每页实体数：预检里列出 0 实体的页，避免用户以为导入失败 */
function pdfPageEntityCounts(pages){
  return (pages||[]).map(p=>({pageNo:Number(p&&p.pageNo)||0,
    entities:(p&&p.paths?p.paths.length:0)+(p&&p.texts?p.texts.length:0)}));
}
/* 多页并排的页间距（米）：只影响第 2 页起的 x 偏移，第 1 页恒为 0，默认路径不受影响 */
const PDF_PAGE_GAP_M=1;
/** 单页内嵌图：优先该页实际绘制过的图；仅 1 张图时兜底（与默认第 1 页口径一致） */
function pdfPageImage(pdf,page){
  if(!pdf||!pdf.images||!pdf.images.length||!page) return null;
  const nums=Array.isArray(page.imageNums)?new Set(page.imageNums):null;
  const img=nums?(pdf.images.find(x=>nums.has(x.num))||null):pdf.images[0];
  return img||(pdf.images.length===1?pdf.images[0]:null);
}
/** 多页图层：每页独立命名，便于在图层表里区分来源页；已存在则复用 */
function pdfPageLayer(pageNo){
  const name='PDF 第 '+pageNo+' 页';
  let l=state.layers.find(x=>x.name===name);
  if(!l){ l={id:safeId('layer_pdf_p'+pageNo,'LAYER'),name,visible:true,locked:false}; state.layers.push(l); }
  return l;
}
/** 单页矢量转对象：dx 为多页并排的米偏移；默认路径传 0 与 null，字段与旧代码一致 */
function addPdfPageVectors(page,k,dx,layerId,counts){
  for(const p of (page&&page.paths)||[]){
    const pts=p.points.map(q=>[q[0]*k+dx,q[1]*k]);
    if(pts.length<2) continue;
    const len=polylineLength(pts);
    if(len<0.05) continue;   /* 去噪 */
    const props={points:pts,closed:!!p.closed,x:pts[0][0],y:pts[0][1]};
    if(layerId) props.layerId=layerId;
    const o=baseObject('line','line.custom',props);
    if(p.closed){ o.style={strokeWidth:.05}; counts.area++; } else counts.line++;
    state.objects.push(o);
  }
  for(const t of (page&&page.texts)||[]){
    const h=(t.size||1)*k;
    if(!(h>0)||!t.text) continue;
    const props={x:t.x*k+dx,y:t.y*k,text:t.text,height:h,style:{color:'#111827'}};
    if(layerId) props.layerId=layerId;
    const o=baseObject('text',null,props);
    o.typeId='text.builtin';
    if(!state.objectTypes.some(x=>x.id==='text.builtin')) state.objectTypes.push({id:'text.builtin',kind:'text',name:'文字',color:'#111827',icon:'text',builtin:true});
    state.objects.push(o); counts.text++;
  }
}
/** 把内嵌图写成图片底图（资产入库 + 米/像素）：调用方负责 pushHistory */
async function pdfApplyImageBackground(f,img,widthPt,k){
  const mime=img.mime, bin=img.bytes;
  let dataUrl='data:'+mime+';base64:';
  let s=''; const CH=0x4000;
  for(let i=0;i<bin.length;i+=CH) s+=String.fromCharCode.apply(null,bin.subarray(i,i+CH));
  dataUrl+=btoa(s);
  const mpp=widthPt*k/img.width;   /* PDF 页宽(米)/图像像素宽 */
  const id=assetIdFor(bin);
  let stored=true;
  try{ await assetPut(id,{bytes:bin,mime}); }
  catch(e){ stored=false; }   /* IndexedDB 不可用时降级：保留 dataUrl，避免静默丢图 */
  state.background.kind='image';
  state.background.fileName=f.name.replace(/\.pdf$/i,'')+'（PDF内嵌图）';
  state.background.assetId=stored?id:'';
  state.background.dataUrl=stored?'':dataUrl;   /* 无资产时保留最后一份数据 */
  state.background.width=img.width; state.background.height=img.height;
  state.background.metersPerPixel=mpp; state.background.calibrated=true;
  state.background.transform=null;   /* 新图像素坐标改变，清除旧仿射校准 */
  bgDataUrl=dataUrl;
  try{ bgImage=await loadImageSrc(dataUrl); }catch(e){ bgImage=null; }
  bgImageState=bgImage?'ready':'missing';
  return {stored,note:L('底图 {w}×{h}',{w:img.width,h:img.height})};
}
/** 页范围错误码 → 可读提示（预检弹窗内即时反馈） */
function pdfRangeErrorText(code,total){
  if(code==='empty') return L('请输入页范围');
  if(code==='tooLong') return L('页范围过长（最多 200 字符）');
  if(code==='syntax') return L('页范围格式如 1-3,5');
  if(code==='range') return L('页码必须在 1–{n} 内，且起始页不大于结束页',{n:total});
  return L('没有有效页码');
}
/**
 * 多页 PDF 的导入预检：默认「仅第 1 页」（直接沿用既有单页路径），
 * 只有用户选「指定页范围」才走多页。返回 {mode,pages}，取消返回 null。
 */
function pdfPagePicker(pdf){
  const pages=pdf.pages||[], total=pages.length, k=pdf.unitMeter;
  const stats=pdfPageEntityCounts(pages), existing=countProjectObjects(state);
  const size=p=>((Number(p.width)||0)*k).toFixed(2)+' × '+((Number(p.height)||0)*k).toFixed(2)+' m';
  const rows=pages.map((p,i)=>'<tr><td>'+(i+1)+'</td><td>'+size(p)+'</td><td>'+(stats[i].entities||0)+
    '</td><td>'+((p.imageNums&&p.imageNums.length)?esc(L('有内嵌图')):'—')+'</td></tr>').join('');
  const html=
    '<p class="hint-text">'+esc(L('检测到多页 PDF（共 {n} 页）。默认只导入第 1 页；选择页范围才会走多页导入。',{n:total}))+'</p>'+
    '<div class="form-grid">'+
      '<label><input type="radio" name="pdfPageMode" value="first" checked> '+esc(L('仅第 1 页（默认，与旧版一致）'))+'</label>'+
      '<label><input type="radio" name="pdfPageMode" value="range"> '+esc(L('指定页范围'))+
        ' <input id="pdfPageRange" placeholder="1-3,5" style="width:120px;margin-left:6px"></label>'+
    '</div>'+
    '<table class="hint-text" style="width:100%;margin:6px 0"><thead><tr><th>'+esc(L('页'))+'</th><th>'+esc(L('尺寸'))+
      '</th><th>'+esc(L('图形'))+'</th><th>'+esc(L('内嵌图'))+'</th></tr></thead><tbody>'+rows+'</tbody></table>'+
    '<div id="pdfPickSummary" class="hint-text"></div>'+
    '<p class="hint-text">'+esc(L(TX_PDFMP,{gap:PDF_PAGE_GAP_M}))+'</p>';
  return new Promise(resolve=>{
    let settled=false;
    const finish=v=>{ if(settled) return; settled=true; resolve(v); };
    const read=()=>{
      const mode=document.querySelector('input[name="pdfPageMode"]:checked');
      if(!mode||mode.value==='first') return {mode:'first',pages:[pages[0]]};
      const r=parsePdfPageRange($('pdfPageRange')?$('pdfPageRange').value:'',total);
      if(r.error) return {error:r.error};
      return {mode:'multi',pages:r.pages.map(n=>pages[n-1])};
    };
    const refresh=()=>{
      const sel=read(), out=$('pdfPickSummary'), btn=$('pdfPickImport');
      const mode=document.querySelector('input[name="pdfPageMode"]:checked');
      const box=$('pdfPageRange');
      if(box) box.disabled=!mode||mode.value!=='range';
      if(!out||!btn) return;
      if(sel.error){ out.textContent='⚠ '+pdfRangeErrorText(sel.error,total); btn.disabled=true; return; }
      const cap=pdfImportCapacity(sel.pages,existing);
      const n=sel.pages.length;
      if(cap.errors.length){
        out.textContent='⚠ '+importLimitMessage(cap.errors);
        btn.disabled=true; return;
      }
      out.textContent=L('已选 {n} 页 · 图形 {e} 个 · 导入后对象 {o} / {max}',{n,e:cap.entities,o:cap.objects,max:APP_LIMITS.OBJECTS_MAX});
      btn.disabled=false;
    };
    openModal(L('PDF 导入预检'),html,[
      {text:L('取消'),click:()=>{ finish(null); closeModal(); }},
      {text:L('导入'),class:'primary',click:()=>{
        const sel=read();
        if(sel.error) return;
        if(pdfImportCapacity(sel.pages,existing).errors.length) return;
        finish(sel); closeModal();
      }}
    ],{onClose:()=>finish(null)});
    const btn=$('modalFooter').children[1];
    if(btn) btn.id='pdfPickImport';
    if($('pdfPageRange')) $('pdfPageRange').addEventListener('input',refresh);
    document.querySelectorAll('input[name="pdfPageMode"]').forEach(r=>r.addEventListener('change',refresh));
    refresh();
  });
}
/** 多页导入：整份校验→一次 pushHistory→失败恢复快照（不回滚成「导入一半」） */
async function importPdfPages(f,pdf,pages){
  const k=pdf.unitMeter;
  const cap=pdfImportCapacity(pages,countProjectObjects(state));
  if(cap.errors.length) return toast(L('PDF 导入失败：{msg}',{msg:importLimitMessage(cap.errors)}),'error');
  const stats=pdfPageEntityCounts(pages);
  const placements=pdfPagePlacements(pages,k,PDF_PAGE_GAP_M);
  const anchor=pages[0], img=pdfPageImage(pdf,anchor);
  /* 只有锚定页的内嵌图会被写入底图；其余页即使有图也不参与，避免误报为「已导入」 */
  const usable=pages.map((p,i)=>!!(stats[i]&&stats[i].entities)||(i===0&&!!pdfPageImage(pdf,p)));
  if(!usable.some(Boolean)) return toast(L('所选页没有可导入的图形'),'error');
  const skipped=pages.filter((p,i)=>!usable[i]).map(p=>p.pageNo);
  const backup=snapshotHistoryState(state), prevFuture=history.future;
  pushHistory();
  try{
    const counts={line:0,area:0,text:0};
    withObjectNameScope(allObjectNames(),()=>{
      pages.forEach((p,i)=>{
        if(!stats[i].entities) return;
        addPdfPageVectors(p,k,placements[i].xM,pdfPageLayer(p.pageNo).id,counts);
      });
    });
    let bgNote='';
    if(img){
      const r=await pdfApplyImageBackground(f,img,anchor.width,k);
      bgNote=r.note;
      if(!r.stored) toast(TX_PDFST,'warn');
    }
    /* 无底图时按并排总宽/最高页扩张场地，保证 fitView 覆盖所有页 */
    const totalW=placements.reduce((m,a)=>Math.max(m,a.xM+a.wM),0);
    const maxH=placements.reduce((m,a)=>Math.max(m,a.hM),0);
    if(!img&&state.site&&state.site.kind==='rect'&&state.site.shape?.type==='rect'){
      state.site.shape.w=Math.max(state.site.shape.w,totalW||100);
      state.site.shape.h=Math.max(state.site.shape.h,maxH||70);
    }
    selectedIds.clear();
    const imported=pages.filter((p,i)=>stats[i].entities).map(p=>p.pageNo);
    const textErrors=pages.reduce((n,p)=>n+(p.textErrors||0),0);
    const badOps=pages.reduce((n,p)=>n+(p.badOps||0),0);
    const notes=' / '+L('共 {total} 页，已导入第 {list} 页（横向并排，间距 {gap} m）',
      {total:(pdf.pages||[]).length,list:imported.join('、'),gap:PDF_PAGE_GAP_M})+(bgNote?' / '+bgNote:'');
    commitChange(L('PDF 已导入：{line} 线 / {area} 区域 / {text} 文字{notes}',
      {line:counts.line,area:counts.area,text:counts.text,notes}));
    if(skipped.length) toast(L('第 {list} 页没有可导入的图形，已跳过',{list:skipped.join('、')}),'warn');
    if(textErrors) toast(L('文字 {n} 条无法解码，已跳过',{n:textErrors}),'warn');
    if(badOps) toast(L('已跳过 {n} 个非法绘制操作',{n:badOps}),'warn');
    if(pdf.imageErrors) toast(L('{n} 张内嵌图无法解码，已跳过',{n:pdf.imageErrors}),'warn');
    const hints=pdfScaleHints(pages.flatMap(p=>p.texts||[]));
    if(hints.length) toast(L(TX_DSCALE,{a:hints[0],more:hints.length>1?L('、1:{b}',{b:hints[1]}):''}),'warn');
    fitView();
  }catch(e){
    replaceState(materializeHistoryState(backup),{fit:false});
    if(history.past.length) history.past.pop();
    history.future=prevFuture;
    selectedIds.clear();
    requestRender(); updateHistoryButtons();
    toast(L('PDF 导入失败（已回滚）：{msg}',{msg:e&&e.message||e}),'error');
  }
}
async function importPdfFile(f){
  if(!guardWrite(L('导入'))) return;
  let pdf;
  try{ pdf=await ensureVendor('PdfRead').parsePdf(await f.arrayBuffer()); }
  catch(e){ return toast(L('PDF 解析失败：{msg}',{msg:e.message}),'error'); }
  const k=pdf.unitMeter;
  /* PDF 单位点→米：内容坐标已按 MediaBox 左下角归零（Y 向上），直接映射 */
  /* 只导入第 1 页：多页 PDF 不做静默合并；多页是显式选项，须在预检里选页范围才走多页路径 */
  const pageList=Array.isArray(pdf.pages)&&pdf.pages.length?pdf.pages:null;
  if(pageList&&pageList.length>1){
    const choice=await pdfPagePicker(pdf);
    if(!choice) return;
    if(choice.mode==='multi') return importPdfPages(f,pdf,choice.pages);
  }
  const page1=pageList?pageList[0]:null;
  const pagePaths=page1?page1.paths:pdf.paths;
  const pageTexts=page1?page1.texts:pdf.texts;
  /* E1：无法解码的文字条数只统计第 1 页（与只导入第 1 页一致），丢弃必须可见 */
  const pageTextErrors=page1?(page1.textErrors||0):(pdf.textErrors||0);
  /* E2：非法绘制算子与解码失败的图像同样只统计第 1 页范围 */
  const pageBadOps=page1?(page1.badOps||0):(pdf.badOps||0);
  const imageErrors=pdf.imageErrors||0, imageSkipped=pdf.imageSkipped||0;
  const page1Nums=page1&&Array.isArray(page1.imageNums)?new Set(page1.imageNums):null;
  /* 底图只认第 1 页实际绘制的内嵌图；仅 1 张图时允许兜底，避免资源映射缺失导致整页丢图 */
  let img=null;
  if(pdf.images.length){
    img=page1Nums?pdf.images.find(x=>page1Nums.has(x.num))||null:pdf.images[0];
    if(!img&&pdf.images.length===1) img=pdf.images[0];
  }
  if(!pagePaths.length && !pageTexts.length && !img){
    return toast(TX_PDFE,'error');
  }
  const pdfErrs=importLimitErrors({entities:pagePaths.length+pageTexts.length});
  if(pdfErrs.length) return toast(L('PDF 导入失败：{msg}',{msg:importLimitMessage(pdfErrs)}),'error');
  /* C4：单页 PDF 与 DXF 一样，提交前校验「现有对象 + 新增」总量 */
  if(!ensureObjectCapacity(pagePaths.length+pageTexts.length)) return;
  /* P3-20：解析与限额校验通过后，提交阶段整体事务化；失败回滚到导入前现场 */
  const backup=snapshotHistoryState(state), prevFuture=history.future;
  pushHistory();
  try{
  /* 扫描件/带底图的 PDF：第 1 页内嵌图作为图片底图 */
  let bgNote='';
  let bgStored=true;
  if(img){
    const r=await pdfApplyImageBackground(f,img,pdf.pageWidth,k);
    bgStored=r.stored; bgNote=r.note;
    /* 矢量叠加仍以 PDF 页世界尺寸为场地，图片米/像素一致 */
  }
  /* 矢量内容：路径转折线/区域，文本转文字对象。点→米。只取第 1 页。 */
  const counts={line:0,area:0,text:0};
  const wM=(page1?page1.width:pdf.pageWidth)*k, hM=(page1?page1.height:pdf.pageHeight)*k;
  /* 矢量内容批量建对象：同样使用编号作用域，避免逐个扫描全量 state */
  withObjectNameScope(allObjectNames(), () => { addPdfPageVectors(page1,k,0,null,counts); });
  /* 无内嵌图时，把矢量场地设为第 1 页的矩形域，保证坐标框正确 */
  if(!img && state.site && state.site.kind==='rect' && state.site.shape?.type==='rect'){
    state.site.shape.w=Math.max(state.site.shape.w,wM||100);
    state.site.shape.h=Math.max(state.site.shape.h,hM||70);
  }
  selectedIds.clear();
  const totalPages=pageList?pageList.length:(Number(pdf.pageCount)||1);
  const pageNote=totalPages>1?' / '+L('共 {n} 页，已导入第 1 页',{n:totalPages}):'';
  fitView();
  commitChange(L('PDF 已导入：{line} 线 / {area} 区域 / {text} 文字{notes}',
    {line:counts.line,area:counts.area,text:counts.text,notes:pageNote+(bgNote?' / '+bgNote:'')}));
  if(pageTextErrors) toast(L('文字 {n} 条无法解码，已跳过',{n:pageTextErrors}),'warn');
  if(pageBadOps) toast(L('已跳过 {n} 个非法绘制操作',{n:pageBadOps}),'warn');
  if(imageErrors) toast(L('{n} 张内嵌图无法解码，已跳过',{n:imageErrors}),'warn');
  if(imageSkipped) toast(L('{n} 张内嵌图超过总量预算，已跳过',{n:imageSkipped}),'warn');
  if(!bgStored) toast(TX_PDFST,'warn');
  const scaleHints=pdfScaleHints(pageTexts);
  if(scaleHints.length) toast(L(TX_DSCALE,{a:scaleHints[0],more:scaleHints.length>1?L('、1:{b}',{b:scaleHints[1]}):''}),'warn');
  }catch(e){
    replaceState(materializeHistoryState(backup),{fit:false});
    if(history.past.length) history.past.pop();
    history.future=prevFuture;
    selectedIds.clear();
    requestRender(); updateHistoryButtons();
    toast(L('PDF 导入失败（已回滚）：{msg}',{msg:e&&e.message||e}),'error');
  }
}

/* -------------------- 底图/场地：选择弹窗与矢量场地应用 -------------------- */
function openSitePicker(){
  const imgBg=isImageBackground(state.background);
  openModal(L('底图 / 场地'),
    `<div class="site-current"><b>${esc(L('当前：'))}</b>${esc(L('图片底图：{file}；{site}',{file:(imgBg?(state.background.fileName||L('已导入')):L('未设置')),site:siteDescription(state.site)}))}</div>
     ${imgBg?`<div class="form-grid">
       <label>${esc(L('图纸比例'))}</label>
       <select id="presetScale">${[50,100,150,200,500].map(v=>`<option value="${v}" ${v===100?'selected':''}>1:${v}</option>`).join('')}</select>
       <label>${esc(L('扫描 DPI'))}</label>
       <select id="presetDpi">${[150,200,300,400].map(v=>`<option value="${v}" ${v===300?'selected':''}>${v} dpi</option>`).join('')}</select>
       <label>${esc(L('像素比例'))}</label>
       <div class="hint-text"><span id="presetChip"></span> <button type="button" id="presetApply">${esc(L('应用比例'))}</button></div>
     </div>`:''}
     <div class="site-pick">
       <button class="site-card" data-site="image"><b>🖼 ${esc(L('上传图片底图'))}</b><span class="hint-text">${esc(L('PNG/JPG/WebP/BMP；再用「比例尺」校准米/像素'))}</span></button>
       <button class="site-card" data-site="rect-num"><b>▭ ${esc(L('矩形场地（输入尺寸）'))}</b><span class="hint-text">${esc(L('直接输入长×宽（米）'))}</span></button>
       <button class="site-card" data-site="rect-draw"><b>▭ ${esc(L('矩形场地（拖画）'))}</b><span class="hint-text">${esc(L('在画布上拖出对角'))}</span></button>
       <button class="site-card" data-site="circle-num"><b>● ${esc(L('圆形场地（输入半径）'))}</b><span class="hint-text">${esc(L('按半径（米）生成'))}</span></button>
       <button class="site-card" data-site="circle-draw"><b>● ${esc(L('圆形场地（拖画）'))}</b><span class="hint-text">${esc(L('拖出半径长度'))}</span></button>
       <button class="site-card" data-site="ellipse-num"><b>⬭ ${esc(L('椭圆场地（输入半径）'))}</b><span class="hint-text">${esc(L('输入长/短轴半径（米）'))}</span></button>
       <button class="site-card" data-site="ellipse-draw"><b>⬭ ${esc(L('椭圆场地（拖画）'))}</b><span class="hint-text">${esc(L('拖出外接包围盒'))}</span></button>
       <button class="site-card" data-site="sector-draw"><b>◔ ${esc(L('扇形场地（拖画）'))}</b><span class="hint-text">${esc(L('拖出半径后输入起止角'))}</span></button>
       <button class="site-card" data-site="para-num"><b>▱ ${esc(L('平行四边形场地（输入尺寸）'))}</b><span class="hint-text">${esc(L('输入 底边, 高, 倾角（米/度）'))}</span></button>
       <button class="site-card" data-site="para-draw"><b>▱ ${esc(L('平行四边形场地（拖画）'))}</b><span class="hint-text">${esc(L('拖出底×高，生成后默认倾角 30°'))}</span></button>
       <button class="site-card" data-site="polygon"><b>⬡ ${esc(L('多边形场地（描边）'))}</b><span class="hint-text">${esc(L('沿边界逐点单击，双击/✓闭合；三角形同理'))}</span></button>
     </div>
     <p class="hint-text">${esc(L('图片底图与矢量场地可共存：每层最多 1 张图 + 1 个场地。矢量场地直接以米为世界坐标，缩放时保持真实比例；替换场地不会删除已导入的图片底图，已有标注对象保留（如需请重新对齐）。'))}</p>`,
    [{text:L('关闭'),click:closeModal}]);
  const sSel=$('presetScale'), dSel=$('presetDpi'), pBtn=$('presetApply'), chip=$('presetChip');
  if(pBtn&&sSel&&dSel){
    const chipText=()=>{
      const mpp=mppFromScale(sSel.value,dSel.value);
      return mpp>0?L('1 px = {mpp} m（1:{s} @ {d}dpi）',{mpp:mppText(mpp),s:sSel.value,d:dSel.value}):'';
    };
    const syncChip=()=>{ if(chip) chip.textContent=chipText(); };
    sSel.onchange=syncChip; dSel.onchange=syncChip; syncChip();
    pBtn.onclick=async()=>{
      const scale=Number(sSel.value), dpi=Number(dSel.value), mpp=mppFromScale(scale,dpi);
      if(!(mpp>0)) return toast(L('图纸比例与 DPI 必须为正数'),'error');
      const old=positiveNum(state.background.metersPerPixel,0.05);
      const ok=await showConfirm(L('将覆盖当前标定：1 px = {old} m → {mpp} m（1:{s} @ {d}dpi）。确定应用？',{old:mppText(old),mpp:mppText(mpp),s:scale,d:dpi}));
      if(!ok) return;
      pushHistory();
      const factor=mpp/old;
      /* 与两点标定同语义：对象/底图一起等比迁移，已有对象在底图上的像素位置不变 */
      applyWorldTransform([factor,0,0,0,factor,0]);
      state.background.metersPerPixel=mpp;
      state.background.calibrated=true;
      state.background.transform=null;
      scalePreset={scale,dpi};
      closeModal(); refreshCalibStatus(); fitView(); commitChange(L('图纸比例已应用'));
    };
  }
  $('modalBody').querySelectorAll('[data-site]').forEach(btn=>btn.onclick=async()=>{
    const act=btn.dataset.site;
    if(act==='image'){ closeModal(); $('bgInput').click(); return; }
    if(act==='rect-draw'){ closeModal(); setTool('site-rect'); return; }
    if(act==='circle-draw'){ closeModal(); setTool('site-circle'); return; }
    if(act==='ellipse-draw'){ closeModal(); setTool('site-ellipse'); return; }
    if(act==='sector-draw'){ closeModal(); setTool('site-sector'); return; }
    if(act==='para-draw'){ closeModal(); setTool('site-parallelogram'); return; }
    if(act==='para-num'){
      const v=await showPrompt({title:L('平行四边形场地'),label:L('底边, 高, 倾角（米/度，用逗号分隔），例如 120,80,30'),value:'120,80,30'});
      if(v===null) return;
      const m=v.split(/[,，x×*\s]+/).map(Number);
      if(m.length<2||!(m[0]>0)||!(m[1]>0)) return toast(L('请输入底边与高（均为正数），如 120,80,30'),'error');
      const skew=Number.isFinite(m[2])?m[2]:PARALLELOGRAM_DEFAULT_SKEW;
      closeModal();
      applyVectorSite(PARA,{type:PARA,x:0,y:0,w:m[0],h:m[1],skew});
      return;
    }
    if(act==='polygon'){ closeModal(); setTool('site-polygon'); return; }
    if(act==='ellipse-num'){
      const v=await showPrompt({title:L('椭圆场地'),label:L('长轴半径, 短轴半径（米，用逗号分隔），例如 40,25'),value:'40,25'});
      if(v===null) return;
      const shape=ellipseShapeFromInput(v);
      if(!shape) return toast(L('请输入两个正数半径，如 40,25'),'error');
      closeModal();
      applyVectorSite(ELL,shape);
      return;
    }
    if(act==='rect-num'){
      const v=await showPrompt({title:L('矩形场地'),label:L('长 × 宽（米，用逗号或 x 分隔），例如 120,80'),value:fmt(siteDomainOf().w)+','+fmt(siteDomainOf().h)});
      if(v===null) return;
      const m=v.split(/[,，x×*\s]+/).map(Number);
      if(m.length<2||!(m[0]>0)||!(m[1]>0)) return toast(L('请输入两个正数，如 120,80'),'error');
      closeModal(); applyVectorSite('rect',{type:'rect',w:m[0],h:m[1]});
      return;
    }
    if(act==='circle-num'){
      const v=await showPrompt({title:L('圆形场地'),label:L('半径（米）'),value:'30'});
      const r=Number(v);
      if(!(r>0)) return toast(L('请输入正数半径'),'error');
      closeModal(); applyVectorSite(CIR,circleShapeFrom([0,0],r));
    }
  });
}
/** 椭圆数值输入解析（纯函数）：输入只提供长/短轴半径，中心固定在**世界原点**。
 * 旧实现把 `m[0]/m[1]` 同时当半径与圆心，导致椭圆整体偏移 (rx,ry)（审计 P1-5）。 */
function ellipseShapeFromInput(text){
  const m=String(text||'').split(/[,，x×*\s]+/).map(Number);
  if(m.length<2||!(m[0]>0)||!(m[1]>0)) return null;
  return {type:ELL,cx:0,cy:0,rx:m[0],ry:m[1],angle:0};
}
/* applyVectorSite 已下沉到 core/model.js（C-01）：它是站点槽的状态写入，core 的拖拽落笔不应依赖导入模块 */

/* -------------------- 底图导入：字节入资产库 + 大图自动降采样 -------------------- */
/** 底图降采样策略（纯函数）：最长边一律限制在 BG_MAX_EDGE，避免大尺寸图片解码后占用巨量内存。
 *  透明格式（PNG/WebP/GIF/BMP）在未超过体积上限时重编码为 PNG 以保留透明，否则转 JPEG。 */
function backgroundScalePlan(w,h,mime,byteLen){
  if(/^image\/svg\+xml$/i.test(String(mime||''))) return null;
  const width=Math.max(1,Math.round(Number(w)||0));
  const height=Math.max(1,Math.round(Number(h)||0));
  const edge=Math.max(width,height);
  if(!(edge>BG_MAX_EDGE)) return null;
  const scale=BG_MAX_EDGE/edge;
  const tw=Math.max(1,Math.round(width*scale)), th=Math.max(1,Math.round(height*scale));
  const huge=Number(byteLen)>BG_RECOMPRESS_LIMIT;
  const keepAlpha=/^image\/(png|webp|gif|bmp)/i.test(String(mime||''))&&!huge;
  return {width:tw,height:th,format:keepAlpha?'image/png':'image/jpeg',quality:keepAlpha?undefined:BG_JPEG_QUALITY};
}
async function prepareBackgroundBytes(f){
  /* 与主导入共用同一字节上限：底图按钮 `bgInput` 与拖拽图片两条入口都经过这里，
     必须在 arrayBuffer() 之前拦截，否则大文件先整份读入内存再报错（P2-04） */
  const byteErrs=importLimitErrors({bytes:f&&f.size});
  if(byteErrs.length) throw new Error('超限：'+importLimitMessage(byteErrs));
  const raw=new Uint8Array(await f.arrayBuffer());
  const mime=f.type||'image/png';
  const url=URL.createObjectURL(new Blob([raw],{type:mime}));
  let img;
  try{ img=await loadImageSrc(url); }finally{ URL.revokeObjectURL(url); }
  const errs=importLimitErrors({pixels:img.naturalWidth*img.naturalHeight});
  if(errs.length) throw new Error(importLimitMessage(errs)+'（'+img.naturalWidth+'×'+img.naturalHeight+'）');
  const plan=backgroundScalePlan(img.naturalWidth,img.naturalHeight,mime,raw.length);
  if(plan){
    const c=document.createElement('canvas'); c.width=plan.width; c.height=plan.height;
    c.getContext('2d').drawImage(img,0,0,plan.width,plan.height);
    const blob=await new Promise((res,rej)=>c.toBlob(b=>b?res(b):rej(new Error('图片压缩失败')),plan.format,plan.quality));
    return {bytes:new Uint8Array(await blob.arrayBuffer()),mime:plan.format,width:plan.width,height:plan.height,
      note:'底图过大，已降采样至 '+plan.width+'×'+plan.height+'（原始 '+img.naturalWidth+'×'+img.naturalHeight+'）'};
  }
  return {bytes:raw,mime,width:img.naturalWidth,height:img.naturalHeight};
}
/** 替换底图时写入新图元数据，并强制重置旧图的校准与仿射：新图像素坐标不同，
 *  沿用旧 metersPerPixel 会让新图按错误比例测量（P2-A5）。 */
function applyImageBackground(bg,meta){
  if(!guardWrite(L('导入'))) return bg;
  bg.kind='image'; bg.fileName=meta.fileName; bg.assetId=meta.assetId;
  bg.width=meta.width; bg.height=meta.height;
  bg.transform=null; bg.calibrated=false; bg.metersPerPixel=0.05;
  return bg;
}
async function importBackgroundFile(f){
  if(!guardWrite(L('导入'))) return;
  if(!f || !(/^image\//.test(f.type||'')||['png','jpg','jpeg','gif','webp','bmp','svg'].includes(extOfFile(f.name)))){
    return toast('请选择图片文件（PNG/JPG/WebP/BMP/GIF/SVG）','error');
  }
  let prepared;
  try{ prepared=await prepareBackgroundBytes(f); }
  catch(e){ return toast(L('底图读取失败：{msg}',{msg:e.message}),'error'); }
  /* 先完成解码与 dataUrl 生成，再改现场：失败不留半更新状态（审计 P1-9） */
  let dataUrl;
  try{ dataUrl=await bytesToDataUrl(prepared.bytes,prepared.mime); }
  catch(e){ return toast(L('底图读取失败：{msg}',{msg:e.message}),'error'); }
  let image;
  try{ image=await loadImageSrc(dataUrl); }
  catch(e){ return toast(L('底图读取失败：{msg}',{msg:e.message}),'error'); }
  const id=assetIdFor(prepared.bytes);
  let stored=true;
  try{ await assetPut(id,{bytes:prepared.bytes,mime:prepared.mime}); }
  catch(e){ stored=false; }   // IndexedDB 不可用时降级：底图仅本次会话保留
  pushHistory();
  applyImageBackground(state.background,{fileName:f.name,assetId:stored?id:'',width:prepared.width,height:prepared.height});
  /* 不立即删除旧资产：pushHistory 的撤销快照仍引用它，立即删会导致撤销后底图无法恢复；
     待历史栈不再可达时由 pruneBgAssets 统一回收（评估报告 5.2） */
  bgDataUrl=dataUrl;
  const seq=++bgLoadSeq;
  bgImage=image;
  bgImageState='ready';
  if(seq===bgLoadSeq) requestRender();
  refreshCalibStatus();   /* 图片解码完成：三个校准/变换入口从「未就绪」恢复可用 */
  fitView();
  pruneBgAssets().catch(e=>toast(L('资产回收已跳过：{msg}，未删除任何文件',{msg:e&&e.message||e}),'warn'));
  commitChange('底图已导入');
  if(!stored) toast('浏览器本地存储不可用，底图仅本次会话有效，请改用 JSON 工程保存','warn');
  else if(prepared.note) toast(prepared.note,'warn');
}

/* -------------------- 文件输入绑定 -------------------- */
$('bgBtn').onclick=openSitePicker;
$('calibBtn').onclick=()=>startCalibTool('calibrate');
$('fileInput').addEventListener('change',e=>{
  const f=e.target.files[0]; e.target.value='';
  if(f) handleImportFile(f).catch(err=>toast(L('导入失败：{msg}',{msg:err&&err.message||err}),'error'));
});
$('bgInput').addEventListener('change',e=>{
  const f=e.target.files[0]; e.target.value='';
  if(f) importBackgroundFile(f).catch(err=>toast(L('底图读取失败：{msg}',{msg:err&&err.message||err}),'error'));
});
