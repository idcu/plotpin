/* camera-catalog.js —— 相机目录数据包：格式校验与导入通道（不内置任何厂商数据，数据由外部提供） */
const CAMERA_CATALOG_SCHEMA='plotpin-camera-catalog/v1',CAMERA_CATALOG_KEY='cameraCatalog:current',CAMERA_CATALOG_MAX=2000;
let cameraCatalogLoadError='';
/* 严格数值判据：只接受 JSON number，字符串/布尔/null 一律判红（数据包口径不猜类型） */
function cameraNum(v,lo,hi){return typeof v==='number'&&Number.isFinite(v)&&v>=lo&&v<=hi}
/* 判据码统一走一处中文文案：避免为每条数据错误新增未字典化的中文 UI 文案（i18n 棘轮只降不升） */
function camFail(at,code){throw Error((at?at+': ':'')+L('数据非法（{code}）',{code}))}
function cameraCatalogValidate(r){
  if(!r||typeof r!=='object'||Array.isArray(r))camFail('','root');
  if(r.schema!==CAMERA_CATALOG_SCHEMA)camFail('','schema='+CAMERA_CATALOG_SCHEMA);
  if(!Array.isArray(r.items)||!r.items.length)camFail('','items empty');
  if(r.items.length>CAMERA_CATALOG_MAX)camFail('','items>'+CAMERA_CATALOG_MAX);
  const seen=new Set(),items=r.items.map((it,i)=>{
    const at='#'+(i+1);
    if(!it||typeof it!=='object'||Array.isArray(it))camFail(at,'item not object');
    const vendor=String(it.vendor??'').trim(),model=String(it.model??'').trim();
    if(!vendor||!model)camFail(at,'vendor/model');
    if(vendor.length>80||model.length>80)camFail(at,'name>80');
    if(!cameraNum(it.sensorWidthMm,.5,200)||!cameraNum(it.sensorHeightMm,.5,200))camFail(at,'sensor 0.5-200');
    const hasW=it.widthPx!==undefined,hasH=it.heightPx!==undefined;
    if(hasW!==hasH)camFail(at,'widthPx/heightPx pair');
    if(hasW&&(!Number.isInteger(it.widthPx)||!cameraNum(it.widthPx,16,20000)||!Number.isInteger(it.heightPx)||!cameraNum(it.heightPx,16,20000)))camFail(at,'px 16-20000');
    if(it.focalMm!==undefined&&!cameraNum(it.focalMm,.5,2000))camFail(at,'focalMm 0.5-2000');
    if(it.fov!==undefined&&!cameraNum(it.fov,1,360))camFail(at,'fov 1-360');
    if(it.focalMm===undefined&&it.fov===undefined)camFail(at,'focalMm or fov');
    const key=vendor+'\u0001'+model;
    if(seen.has(key))camFail(at,'dup vendor+model');
    seen.add(key);
    /* 白名单重建：未登记字段一律剥离，不随数据包落库 */
    const o={vendor,model,sensorWidthMm:it.sensorWidthMm,sensorHeightMm:it.sensorHeightMm};
    for(const k of ['category','mount'])if(it[k]!==undefined)o[k]=String(it[k]).slice(0,40);
    if(hasW){o.widthPx=it.widthPx;o.heightPx=it.heightPx}
    if(it.focalMm!==undefined)o.focalMm=it.focalMm;
    if(it.fov!==undefined)o.fov=it.fov;
    return o;
  });
  return {schema:CAMERA_CATALOG_SCHEMA,items};
}
/* IO-P2-22 同口径：损坏记录不覆盖已载入目录、不静默吞掉，保留原因供启动提示 */
async function cameraCatalogLoad(){
  let r;
  try{ r=await idbGetKey(CAMERA_CATALOG_KEY); }catch(_){ return currentCameraCatalog; }
  if(!r){ cameraCatalogLoadError=''; return currentCameraCatalog; }
  try{ currentCameraCatalog=cameraCatalogValidate(r); cameraCatalogLoadError=''; }
  catch(e){ cameraCatalogLoadError=String((e&&e.message)||''); }
  return currentCameraCatalog;
}
async function importCameraCatalog(raw,save){
  const c=cameraCatalogValidate(raw);
  await (save||(x=>idbPutKey(CAMERA_CATALOG_KEY,x)))(c);
  currentCameraCatalog=c; cameraCatalogLoadError='';
  return c;
}
/* 目录版本：复用产品目录的内容指纹口径（FNV-1a 32 位），便于追溯数据包 */
function cameraCatalogVersion(){return catalogVersion(currentCameraCatalog)}
/* T-14 片5：逐条移除（纯函数）。删空返回 null（调用方删除 IDB 键）；下标非法返回原目录不抛错。 */
function cameraCatalogWithout(catalog,index){
  const items=(catalog&&catalog.items)||[];
  if(!Number.isInteger(index)||index<0||index>=items.length)return catalog;
  const next=items.filter((_,i)=>i!==index);
  return next.length?{schema:CAMERA_CATALOG_SCHEMA,items:next}:null;
}
/** 面板：只读展示 + 导入 + 逐条删除 + 整目录删除；不内置任何厂商数据，空目录显示空态。 */
function cameraCatalogPanelHTML(){
  const items=(currentCameraCatalog&&currentCameraCatalog.items)||[];
  const rows=items.slice(0,100).map((it,i)=>`<div class="hint-text">${esc(it.vendor)} · ${esc(it.model)} · ${it.focalMm||'—'} mm <button type="button" data-cam-del="${i}">${esc(L('删除'))}</button></div>`).join('');
  return (items.length?'':`<div class="hint-text">${esc(L('未导入相机目录'))}</div>`)
    +rows+`<div><button type="button" id="cameraCatalogImportBtn">${esc(L('导入相机目录…'))}</button>`
    +(items.length?`<button type="button" id="cameraCatalogClearBtn">${esc(L('删除相机目录'))}</button>`:'')
    +`<input type="file" id="cameraCatalogFile" accept=".json,application/json" hidden></div>`;
}
function bindCameraCatalogPanel(){
  const p=$('cameraCatalogPanel'); if(!p) return;
  const refresh=()=>{ p.innerHTML=cameraCatalogPanelHTML(); bindCameraCatalogPanel(); invalidateStatic(); requestRender(); };
  const b=$('cameraCatalogImportBtn'), f=$('cameraCatalogFile');
  if(b&&f) b.onclick=()=>f.click();
  if(f) f.onchange=async e=>{
    const x=e.target.files[0];
    if(x&&await importCameraCatalogFile(x)){ refresh(); renderProps(); }
    e.target.value='';
  };
  const c=$('cameraCatalogClearBtn');
  if(c) c.onclick=async()=>{ if(await cameraCatalogRemoveAt(null)){ refresh(); renderProps(); } };
  p.onclick=async e=>{
    const t=e.target.closest&&e.target.closest('[data-cam-del]');
    if(t&&await cameraCatalogRemoveAt(+t.getAttribute('data-cam-del'))){ refresh(); renderProps(); }
  };
}
/** 面板导入：独立于工程导入通道，校验失败不落库、不触碰工程状态。 */
async function importCameraCatalogFile(f){
  try{
    if(importLimitErrors({bytes:f.size}).length) throw Error(L('文件过大'));
    const text=await f.text();
    const c=await importCameraCatalog(JSON.parse(text));
    toast(L('目录已导入：{n} 个型号',{n:c.items.length}),'success');
    return c;
  }catch(e){ toast(L('目录导入失败：{msg}',{msg:e&&e.message||e}),'error'); return null; }
}
/** index=null 删除整目录（需确认）；数字下标删除单条，删空时连带清键。 */
async function cameraCatalogRemoveAt(index){
  if(!guardWrite(L('删除相机目录'))) return false;
  const next=index===null?null:cameraCatalogWithout(currentCameraCatalog,index);
  if(next===currentCameraCatalog) return false;
  if(index===null&&!confirm(L('删除相机目录？已用型号将回退类型张角。'))) return false;
  try{
    if(next) await idbPutKey(CAMERA_CATALOG_KEY,next); else await idbDeleteKey(CAMERA_CATALOG_KEY);
    currentCameraCatalog=next;
    return true;
  }catch(e){ toast(L('删除失败：{msg}',{msg:e.message}),'error'); return false; }
}
