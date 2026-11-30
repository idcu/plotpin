/* app.js —— 启动：恢复工程、首屏适配、能力探测与离线缓存注册 */
/* -------------------- 启动 -------------------- */
(async function init(){
  /* 片C：必需钩子缺注册是装配错误，先断言再启动（门禁 9.3 静态配对 + 此处运行期兜底） */
  assertHooksReady();
  const caps=detectRuntimeCapabilities();
  const loaded=await loadSavedProject();
  /* 载入路径已在 persistence 内通过 replaceState 换现场（quiet）；此处只消费返回值 */
  showLoadAuditBanner(loaded);
  /* D-09 同工程多标签租约：先注册横幅回调，再开始心跳；不阻塞编辑 */
  onLeaseConflict(info=>{ if(info&&info.active) showLeaseConflictBanner(info); else hideLeaseConflictBanner(); });
  acquireEditorLease();
  /* CORE-P2-1：工程记录是设置唯一真源；仅「没有已保存工程」时用本机设置兜底，
     并复用 sanitizeSettings 白名单，避免跨工程覆盖与 __proto__ 污染。 */
  if(!(loaded&&loaded.state)) applyLocalSettings();
  await catalogLoad();
  /* T-14 片1：相机目录数据包只做格式/通道/校验，损坏记录同样降级提示，不阻塞启动 */
  await cameraCatalogLoad();
  const catalogLoadErrs=[catalogLoadError,cameraCatalogLoadError].filter(Boolean).join('；');
  if(catalogLoadErrs) toast(L('目录数据损坏，已忽略：{msg}',{msg:catalogLoadErrs}),'warn');
  /* 界面语言先于首屏渲染：动态面板/ARIA 标签也按当前语言生成 */
  I18N.setLang(state.settings.lang);
  I18N.apply(document);
  refreshI18nRuntimeText();
  afterStateLoaded(!state.viewport.zoom || state.viewport.zoom===1);
  resizeCanvas();
  if(state.viewport.zoom===1) fitView();
  updateOsnapChip();
  /* 首次启动引导：仅有「无已保存工程」且当前来源从未完成引导时展示；老工程一律不打扰 */
  if(!(loaded.audit&&loaded.audit.level==='error') && firstRunGuideState(savedProjectHasContent(loaded.state)).shouldShow) showFirstRunGuide();
  /* IndexedDB 不可用：首次启动即提示降级，避免自动保存静默失效 */
  if(!caps.idb) notifyIdbFallback();
  /* 仅托管（http/https）部署可注册 Service Worker；file:// 双击模式本身即离线。
     更新检测：新 SW 装好且已有旧版在控制页面时提示刷新；注册/更新失败只是保持旧版本，不影响使用。 */
  if(caps.sw){
    try{
      const reg=await navigator.serviceWorker.register('sw.js');
      /* D-10：预缓存不完整必须让用户看见，不能静默变成「没网就用不了」。
         PRECACHE_INCOMPLETE 由 SW 在 install 阶段主动推来（首次安装时尚无 controller，也要收）；
         STATUS 是页面主动查询的安装结果，failed>0 时同样落到常驻横幅。
         只有「已有旧版在控制本页」时才提示「新版本可用」——首次安装没有旧版。 */
      navigator.serviceWorker.addEventListener('message',ev=>{
        const d=ev.data;
        if(!d) return;
        if(d.type==='PRECACHE_INCOMPLETE'){
          callHook('ui.precacheIncomplete',{failed:d.failed,total:d.total,degraded:!!d.degraded});
          return;
        }
        if(d.type!=='STATUS') return;
        if(d.failed>0){
          callHook('ui.precacheIncomplete',{failed:d.failed,total:d.total,degraded:!!d.degraded});
        }else if(!d.quiet&&navigator.serviceWorker.controller){
          toast(L('新版本可用：刷新页面后生效'),'warn');
        }
      });
      /* 开机自检：上次安装若预缓存不完整（SW 重启后内存计数会归零，结果存在缓存标记里），
         这次打开也要把常驻横幅拉起来——不能只依赖安装那一刻的消息。quiet 只查失败项。 */
      if(navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage({type:'STATUS',quiet:true});
      const notify=()=>{
        /* 首次安装也会短暂出现 waiting，此时页面尚无 controller，不应提示「新版本可用」 */
        if(reg.waiting && navigator.serviceWorker.controller) reg.waiting.postMessage({type:'STATUS'});
      };
      reg.addEventListener('updatefound',()=>{
        const w=reg.installing;
        if(w) w.addEventListener('statechange',()=>{ if(w.state==='installed') notify(); });
      });
      notify();
      document.addEventListener('visibilitychange',()=>{
        if(document.visibilityState==='visible') reg.update().catch(()=>{ /* 离线时更新失败保持旧版本 */ });
      });
    }catch(_){ /* 注册失败不影响离线使用 */ }
  }
})();
