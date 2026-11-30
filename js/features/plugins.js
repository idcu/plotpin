/* plugins.js —— 插件注册点与隔离沙箱（纯 JS，无构建）
 *
 * 两条加载路径：
 *   1) 旧路径（兼容入口，受信任）：页面内 <script> 直接调用 PlotPin.register*；
 *      同源脚本天然拥有页面权限，不做沙箱，仅保留给已审查的自有插件。
 *   2) 隔离路径（推荐）：PlotPin.loadPlugin({id,apiVersion,capabilities,code})。
 *      插件代码在独立 Worker 中执行，只能通过消息传递使用白名单能力；
 *      无 DOM / window / parent / IndexedDB / 网络，单次调用 >2s 直接 terminate。
 *
 * 沙箱能力白名单（未声明一律不可用）：
 *   state:read   读取工程快照（getState / 导出器 ctx.state）
 *   state:write  新增对象（addObjects，经主工程 sanitizeObjects 清洗后提交）
 *   annotate     新增文字/尺寸标注（addAnnotation）
 *   types        注册/注销自定义对象类型
 *   icons        自定义类型允许携带 symbol 图元（否则 symbol 一律拒绝）
 *   export       注册/执行导出器
 *   import       注册/执行导入器
 *   rules        声明规则意图；沙箱不提供注册入口，规则只能经受信任同源路径注册
 */
(function (global) {
  'use strict';
  const exporters = [];
  const importers = [];
  const pluginTypes = new Map();   /* typeId -> 规范化类型 */
  const typeOwners = new Map();    /* typeId -> 沙箱插件 id（旧路径无 owner） */

  const normExt = e => String(e || '').replace(/^\./, '').toLowerCase();
  /** 实时工程状态是全局词法绑定（let state），不是 window 属性；用裸引用安全取值 */
  const appState = () => { try { return state; } catch (_) { return undefined; } };
  const cloneJSON = v => JSON.parse(JSON.stringify(v));
  const TYPE_KINDS = ['point', 'rect', 'line'];
  /* 契约要求与 config.js 的 POINT_SCALE_SHAPES 键集逐项相等，故此处保留字面量（不改写为常量） */
  const TYPE_SHAPES = ['none', 'circle', 'square', 'sector', 'bar'];

  /* -------------------- 版本与能力 ---------------------------------------- */
  const PLUGIN_API_VERSION = '1.1.0';
  const PLUGIN_CALL_TIMEOUT = 2000;   /* 单次调用/初始化上限，超时直接 terminate */
  /* RT-P2-07：上限按 UTF-8 字节而非字符数，避免多字节文案绕过（复用 snapshot.js 的 utf8Length） */
  const PLUGIN_MANIFEST_MAX_BYTES = APP_LIMITS.PLUGIN_MANIFEST_MAX_BYTES;   /* 清单 192 KB */
  const PLUGIN_CODE_MAX_BYTES = APP_LIMITS.PLUGIN_CODE_MAX_BYTES;           /* 插件源码 64 KB */
  const PLUGIN_CAPABILITIES = Object.freeze({
    'state:read': '读取工程对象快照',
    'state:write': '新增对象（经主工程清洗后提交）',
    'annotate': '新增文字/尺寸标注',
    'types': '注册/注销自定义对象类型',
    'icons': '自定义类型允许携带 symbol 图元',
    'export': '注册/执行导出器',
    'import': '注册/执行导入器',
    'rules': '声明规则意图；沙箱不提供注册入口，仅受信任同源路径可注册'
  });
  const CAP_KEYS = Object.keys(PLUGIN_CAPABILITIES);
  const API_MAJOR = 1;
  const API_MINOR = 1;

  /**
   * 版本协商：只接受 1.x 且次版本不高于宿主；失败必须给出可读原因，绝不抛异常。
   * 解析成功的声明额外回传 major/minor（缺失/畸形为 null），供兼容矩阵与诊断复用；
   * 旧调用方只读 ok/reason 不受影响。
   */
  function checkPluginApiVersion(v) {
    const raw = String(v == null ? '' : v).trim();
    if (!raw) return { ok: false, reason: '未声明 apiVersion（本宿主兼容 1.1，示例：apiVersion: "1.0"）', major: null, minor: null };
    const m = raw.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-[0-9A-Za-z.-]+)?$/);
    if (!m) return { ok: false, reason: 'apiVersion 格式非法：' + raw + '（示例：1.0）', major: null, minor: null };
    const major = Number(m[1]);
    const minor = Number(m[2] || 0);
    if (major !== API_MAJOR) return { ok: false, reason: '插件声明 API ' + raw + '，本宿主为 ' + PLUGIN_API_VERSION + '：主版本不兼容', major, minor };
    if (minor > API_MINOR) return { ok: false, reason: '插件声明 API ' + raw + '，本宿主最高 ' + PLUGIN_API_VERSION + '：次版本高于宿主', major, minor };
    return { ok: true, major, minor };
  }
  /** 能力声明校验：未知能力直接拒绝；空数组合法（等于什么都做不了） */
  function checkPluginCapabilities(v) {
    if (v === undefined) return { ok: false, reason: '未声明 capabilities（可用能力：' + CAP_KEYS.join(' / ') + '）' };
    if (!Array.isArray(v)) return { ok: false, reason: 'capabilities 需为字符串数组（可用能力：' + CAP_KEYS.join(' / ') + '）' };
    const caps = [];
    for (const item of v) {
      const c = String(item == null ? '' : item).trim();
      if (!PLUGIN_CAPABILITIES[c]) return { ok: false, reason: '未知能力：' + (c || '(空)') + '（可用能力：' + CAP_KEYS.join(' / ') + '）' };
      if (!caps.includes(c)) caps.push(c);
    }
    return { ok: true, caps };
  }
  const PLUGIN_ID_RE = /^[A-Za-z0-9_.-]{2,64}$/;
  /** 供插件/工具在加载前自检；同步、不执行任何代码 */
  function checkPlugin(spec) {
    const s = spec && typeof spec === 'object' ? spec : {};
    if (s.id !== undefined && !PLUGIN_ID_RE.test(String(s.id).trim())) {
      return { ok: false, reason: '插件 id 需为 2–64 位字母、数字、点、下划线或短横线' };
    }
    const ver = checkPluginApiVersion(s.apiVersion);
    if (!ver.ok) return ver;
    const caps = checkPluginCapabilities(s.capabilities);
    if (!caps.ok) return caps;
    return { ok: true, caps: caps.caps, major: ver.major, minor: ver.minor };
  }

  /**
   * 清单校验（plotpin.plugin/v1）：纯函数，不执行代码、不改注册表。
   * 通过时返回规范化 spec，导入方可先确认能力再调用 loadPlugin；失败不产生任何副作用。
   */
  function validatePluginManifest(raw) {
    let m = raw;
    if (typeof raw === 'string') {
      /* B11：先按原文 UTF-8 字节拦截，避免超大清单先 JSON.parse 再 stringify 造成 2~3 倍内存峰值 */
      if (utf8Length(raw) > PLUGIN_MANIFEST_MAX_BYTES) return { ok: false, reason: '清单超过 192 KB（UTF-8 字节）上限' };
      try { m = JSON.parse(raw); } catch (_) { return { ok: false, reason: '清单不是合法 JSON' }; }
    }
    if (!m || typeof m !== 'object' || Array.isArray(m)) return { ok: false, reason: '清单必须是 JSON 对象' };
    let total;
    try { total = utf8Length(JSON.stringify(m)); }
    catch (_) { return { ok: false, reason: '清单包含循环引用，无法序列化' }; }
    if (total > PLUGIN_MANIFEST_MAX_BYTES) return { ok: false, reason: '清单超过 192 KB（UTF-8 字节）上限' };
    if (m.schema !== 'plotpin.plugin/v1') return { ok: false, reason: 'schema 必须为 plotpin.plugin/v1' };
    const id = String(m.id == null ? '' : m.id).trim();
    if (!PLUGIN_ID_RE.test(id)) return { ok: false, reason: 'id 需为 2–64 位字母、数字、点、下划线或短横线' };
    const name = String(m.name == null ? '' : m.name).trim();
    if (!name || name.length > 80) return { ok: false, reason: 'name 必填且不超过 80 字符' };
    const version = String(m.version == null ? '' : m.version).trim();
    if (!/^\d+\.\d+\.\d+$/.test(version)) return { ok: false, reason: 'version 需为 x.y.z' };
    const check = checkPlugin({ id, apiVersion: m.apiVersion, capabilities: m.capabilities });
    if (!check.ok) return check;
    const code = String(m.code == null ? '' : m.code);
    if (!code.trim()) return { ok: false, reason: 'code 必填' };
    if (utf8Length(code) > PLUGIN_CODE_MAX_BYTES) return { ok: false, reason: 'code 超过 64 KB（UTF-8 字节）上限' };
    return { ok: true, spec: { id, name, version, apiVersion: String(m.apiVersion), capabilities: check.caps.slice(), code } };
  }

  /* -------------------- 本地插件库（G2） ----------------------------------
   * 独立键 plugins:library，只存清单与源码；不存「启用」意图。
   * 刷新后必须由用户显式启用，loadPlugin 才会创建 Worker。
   * 启用前用 SHA-256 校验 id/version/apiVersion/能力/源码，不匹配即拒绝。 */
  const PLUGIN_LIB_KEY = 'plugins:library', PLUGIN_LIB_SCHEMA = 'plotpin.plugins/v1', PLUGIN_LIB_MAX = 20;
  const pluginLibCache = [];
  let pluginLibLoaded = false, pluginLibPending = null;
  /** 库条目规范化：非法条目返回 null（整条丢弃），不抛异常 */
  function normalizeLibEntry(e) {
    if (!e || typeof e !== 'object') return null;
    const v = validatePluginManifest({ schema: 'plotpin.plugin/v1', id: e.id, name: e.name, version: e.version, apiVersion: e.apiVersion, capabilities: e.capabilities, code: e.code });
    return v.ok && typeof e.hash === 'string' && e.hash.length === 64 ? Object.assign(v.spec, { hash: e.hash }) : null;
  }
  async function pluginLibHash(spec) {
    const subtle = global.crypto && global.crypto.subtle;
    if (!subtle || !subtle.digest) throw new Error('当前环境不支持完整性校验');
    const buf = await subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([spec.id, spec.version, spec.apiVersion, spec.capabilities.slice().sort(), spec.code])));
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  function ensureLibrary() {
    if (pluginLibLoaded) return Promise.resolve(pluginLibCache);
    if (!pluginLibPending) pluginLibPending = (async () => {
      let items = [];
      try {
        const rec = await idbGetKey(PLUGIN_LIB_KEY);
        if (rec && rec.schema === PLUGIN_LIB_SCHEMA && Array.isArray(rec.items)) items = rec.items.map(normalizeLibEntry).filter(Boolean).slice(0, PLUGIN_LIB_MAX);
      } catch (_) { /* 读失败按空库处理，不影响工程 */ }
      pluginLibCache.length = 0;
      pluginLibCache.push(...items);
      pluginLibLoaded = true;
      return pluginLibCache;
    })().finally(() => { pluginLibPending = null; });
    return pluginLibPending;
  }
  /** 保存/更新库条目；入参可为清单或已校验的 spec */
  async function savePlugin(raw) {
    const v = validatePluginManifest(raw && raw.schema ? raw : Object.assign({ schema: 'plotpin.plugin/v1' }, raw));
    if (!v.ok) throw new Error(v.reason);
    const spec = v.spec, items = await ensureLibrary();
    const entry = Object.assign({}, spec, { hash: await pluginLibHash(spec) });
    const i = items.findIndex(x => x.id === spec.id);
    if (i >= 0) items[i] = entry;
    else if (items.length >= PLUGIN_LIB_MAX) throw new Error('插件库已满（最多 ' + PLUGIN_LIB_MAX + ' 个）');
    else items.push(entry);
    await idbPutKey(PLUGIN_LIB_KEY, { schema: PLUGIN_LIB_SCHEMA, items: pluginLibCache });
    return entry;
  }
  /** 显式启用库条目：先校验完整性再交给既有 loadPlugin（沙箱与超时不变） */
  async function enableSaved(id) {
    const items = await ensureLibrary();
    const e = items.find(x => x.id === String(id));
    if (!e) throw new Error('插件未保存：' + String(id));
    const spec = { id: e.id, name: e.name, version: e.version, apiVersion: e.apiVersion, capabilities: e.capabilities.slice(), code: e.code };
    if (await pluginLibHash(spec) !== e.hash) throw new Error(e.error = '源码校验失败');
    const prev = sandboxPlugins.get(spec.id);
    if (prev) unloadPlugin(spec.id);
    const r = await loadPlugin(spec);
    if (r && r.ok) delete e.error;
    else e.error = String(r && r.reason || '加载失败');
    return r;
  }
  /** 删除库条目：只改 plugins:library，不触碰目录/工程键；使用中拒绝 */
  async function deleteSaved(id) {
    const key = String(id);
    if (sandboxPlugins.has(key)) throw new Error('使用中，先卸载');
    const items = await ensureLibrary();
    const i = items.findIndex(x => x.id === key);
    if (i < 0) return false;
    items.splice(i, 1);
    await idbPutKey(PLUGIN_LIB_KEY, { schema: PLUGIN_LIB_SCHEMA, items: pluginLibCache });
    return true;
  }

  /* -------------------- 注册表（旧路径与沙箱共用） ------------------------- */
  function builtinTypes() {
    try { return Array.isArray(BUILTIN_TYPES) ? BUILTIN_TYPES : null; } catch (_) { return null; }
  }
  function typeInUse(id) {
    const st = appState();
    if (!st) return false;
    const has = arr => Array.isArray(arr) && arr.some(o => o && o.typeId === id);
    return has(st.objects) || (Array.isArray(st.floors) && st.floors.some(f => has(f && f.objects)));
  }
  function refreshTypeUI() {
    if (typeof global.populateSelects === 'function') global.populateSelects();
    if (typeof global.renderTypes === 'function') global.renderTypes();
    if (typeof global.requestRender === 'function') global.requestRender();
  }
  /** 类型表变更统一提交：进入自动保存/协作广播，否则刷新或崩溃后插件类型丢失（F06） */
  function markTypesChanged() {
    if (typeof global.markDirty === 'function') global.markDirty('settings');
    else if (typeof global.scheduleSave === 'function') global.scheduleSave();
  }
  /** 注册类型进入当前工程（若不存在则追加；同 id 覆盖时替换定义）；落盘随工程走，不跨工程泄漏 */
  function installType(t) {
    /* T-C：插件类型会写入工程、落盘并广播，只读态必须拒绝。 */
    if (!guardWrite(L('注册插件类型'))) return false;
    const st = appState();
    if (st && Array.isArray(st.objectTypes)) {
      const i = st.objectTypes.findIndex(x => x && x.id === t.id);
      if (i >= 0) st.objectTypes[i] = cloneJSON(t);
      else st.objectTypes.push(cloneJSON(t));
      markTypesChanged();
    }
    refreshTypeUI();
  }
  /** 校验并规范化插件类型定义（与 persistence.js 的清洗规则保持同形，避免保存后被改写） */
  function normalizeObjectType(def) {
    if (!def || typeof def !== 'object') throw new Error('类型定义必须是对象');
    const id = String(def.id || '').trim();
    if (!PLUGIN_ID_RE.test(id)) throw new Error('类型 id 需为 2–64 位字母、数字、点、下划线或短横线');
    if (!TYPE_KINDS.includes(def.kind)) throw new Error('类型 kind 仅支持 point / rect / line');
    const name = String(def.name || '').trim().slice(0, 30);
    if (!name) throw new Error('类型需提供名称 name');
    const color = /^#[0-9a-fA-F]{6}$/.test(String(def.color || '')) ? String(def.color) : '#7c3aed';
    const t = {
      id, kind: def.kind, name, color,
      icon: normalizeIcon(def.icon, def.kind),
      builtin: false, plugin: true
    };
    if (def.kind === 'point') {
      if (def.iconSize !== undefined) {
        const n = Number(def.iconSize);
        if (!(Number.isFinite(n) && n >= 0.5 && n <= 5)) throw new Error('iconSize 需在 0.5–5');
        t.iconSize = n;
      }
      if (def.scaleShape !== undefined) {
        if (!TYPE_SHAPES.includes(def.scaleShape)) throw new Error('scaleShape 仅支持 ' + TYPE_SHAPES.join(' / '));
        t.scaleShape = def.scaleShape;
        if (def.scaleShape === SEC) {
          const fov = Number(def.fov);
          if (!(Number.isFinite(fov) && fov >= 10 && fov <= 360)) throw new Error('扇形视场需提供 10–360 的 fov');
          t.fov = Math.round(fov);
        }
      }
      if (def.symbol !== undefined) {
        if (!Array.isArray(def.symbol) || !def.symbol.length) throw new Error('symbol 需为非空路径数组');
        if (def.symbol.length > 200) throw new Error('symbol 路径最多 200 条');
        t.symbol = def.symbol.map(p => {
          if (!p || typeof p.d !== 'string' || !p.d.trim() || p.d.length > 5000) {
            throw new Error('每条 symbol 需提供不超过 5000 字符的 d');
          }
          return { d: p.d, fill: !!p.fill };
        });
        if (def.symbolViewBox !== undefined) {
          const vb = def.symbolViewBox;
          if (!vb || !['x', 'y', 'w', 'h'].every(k => Number.isFinite(Number(vb[k]))) || Number(vb.w) <= 0 || Number(vb.h) <= 0) {
            throw new Error('symbolViewBox 需为 {x,y,w>0,h>0}');
          }
          t.symbolViewBox = { x: Number(vb.x), y: Number(vb.y), w: Number(vb.w), h: Number(vb.h) };
        }
      }
    }
    if (def.defaultStyle !== undefined) {
      if (!def.defaultStyle || typeof def.defaultStyle !== 'object') throw new Error('defaultStyle 需为对象');
      const fill = Number(def.defaultStyle.fillAlpha);
      const stroke = Number(def.defaultStyle.strokeWidth);
      t.defaultStyle = {
        fillAlpha: Math.min(1, Math.max(0, Number.isFinite(fill) ? fill : 0.15)),
        strokeWidth: Math.max(0.01, Number.isFinite(stroke) ? stroke : 0.1)
      };
    } else if (def.kind === 'rect') {
      t.defaultStyle = { fillAlpha: 0.15, strokeWidth: 0.1 };
    } else if (def.kind === 'line') {
      t.defaultStyle = { strokeWidth: 0.1 };
    }
    return t;
  }

  function syncExportOptions() {
    const sel = typeof document !== 'undefined' && document.getElementById && document.getElementById('exportKind');
    if (!sel || !sel.querySelectorAll) return;
    sel.querySelectorAll('option[data-plugin]').forEach(o => o.remove());
    exporters.forEach(ex => {
      const opt = document.createElement('option');
      opt.value = 'plugin:' + ex.id;
      opt.textContent = ex.label;
      opt.dataset.plugin = '1';
      sel.appendChild(opt);
    });
  }

  /** ownerId 非空 = 沙箱插件；沙箱导出器没有本地 run，执行时回 Worker 调用 */
  function addExporter(def, ownerId) {
    const sandbox = !!ownerId;
    if (!def || !def.id) throw new Error('导出器需提供 id' + (sandbox ? '' : ' 与 run(ctx)'));
    if (!sandbox && typeof def.run !== 'function') throw new Error('导出器需提供 run(ctx)');
    const id = String(def.id).trim();
    if (!id || id.length > 64) throw new Error('导出器 id 需为 1–64 字符');
    if (exporters.some(e => e.id === id)) throw new Error('导出器 id 已存在：' + id);
    exporters.push({
      id,
      label: String(def.label || def.name || id).slice(0, 80),
      ext: normExt(def.ext).slice(0, 16),
      mime: String(def.mime || 'application/octet-stream').slice(0, 100),
      run: sandbox ? null : def.run,
      pluginId: ownerId || null,
      sandbox
    });
    syncExportOptions();
    return true;
  }
  function removeExporter(id, ownerId) {
    const i = exporters.findIndex(e => e.id === id && (!ownerId || e.pluginId === ownerId));
    if (i < 0) return false;
    exporters.splice(i, 1);
    syncExportOptions();
    return true;
  }
  function addImporter(def, ownerId) {
    const sandbox = !!ownerId;
    if (!def || !normExt(def.ext)) throw new Error('导入器需提供 ext' + (sandbox ? '' : ' 与 run(ctx)'));
    if (!sandbox && typeof def.run !== 'function') throw new Error('导入器需提供 run(ctx)');
    const ext = normExt(def.ext);
    if (ext.length > 16) throw new Error('导入器扩展名过长');
    if (importers.some(e => e.ext === ext)) throw new Error('导入器扩展名已存在：' + ext);
    importers.push({
      ext,
      label: String(def.label || ext.toUpperCase()).slice(0, 80),
      run: sandbox ? null : def.run,
      pluginId: ownerId || null,
      sandbox
    });
    return true;
  }
  function removeImporter(ext, ownerId) {
    const e = normExt(ext);
    const i = importers.findIndex(x => x.ext === e && (!ownerId || x.pluginId === ownerId));
    if (i < 0) return false;
    importers.splice(i, 1);
    return true;
  }
  function addType(def, ownerId) {
    if (!guardWrite(L('注册插件类型'))) return false;
    const t = normalizeObjectType(def);
    const prev = pluginTypes.get(t.id);
    const prevOwner = typeOwners.get(t.id) || '';
    /* RT-P2-09：卸载时仍被对象引用的类型会保留注册（否则对象丢失外观）。
       同一插件重载需允许覆盖自己的旧定义，否则会被「类型 id 已存在」永久拒绝；
       其它插件或可信调用方仍不可抢占。 */
    const sameOwner = !!prev && !!ownerId && prevOwner === ownerId;
    if (prev && !sameOwner) throw new Error('类型 id 已存在：' + t.id);
    /* T-12：内置类型仍不可被插件占用；但插件类型只进当前工程，不再并入全局内置表
       （旧实现写 BUILTIN_TYPES，导致新工程/其它工程都带上该类型，等于跨工程泄漏）。 */
    const builtins = builtinTypes();
    if (!prev && builtins && builtins.some(x => x && x.id === t.id)) throw new Error('类型 id 已存在：' + t.id);
    pluginTypes.set(t.id, t);
    if (ownerId) typeOwners.set(t.id, ownerId);
    installType(t);
    return true;
  }
  function removeType(id) {
    if (!guardWrite(L('移除插件类型'))) return false;
    const t = pluginTypes.get(String(id));
    if (!t || typeInUse(t.id)) return false;
    pluginTypes.delete(t.id);
    typeOwners.delete(t.id);
    /* T-12：插件类型从不在全局内置表里，注销只需清当前工程；不再 do builtin 表 splice */
    const st = appState();
    if (st && Array.isArray(st.objectTypes)) {
      st.objectTypes = st.objectTypes.filter(x => !x || x.id !== t.id);
      markTypesChanged();
    }
    refreshTypeUI();
    return true;
  }

  /* -------------------- 沙箱管理 ------------------------------------------ */
  const sandboxPlugins = new Map();   /* id -> 记录（禁用后保留以便 listPlugins 展示原因） */
  let pluginSeq = 0;
  const newPluginToken = () => 'pp' + Date.now().toString(36) + '.' + (++pluginSeq) + '.' + Math.random().toString(36).slice(2, 8);

  /** 生成 Worker 源码：bootstrap（消息协议 + 能力门 + 全局硬化）后拼接插件代码 */
  function sandboxSource(rec) {
    const T = PLUGIN_CALL_TIMEOUT;
    return [
      '(function(){',
      'var g=self,post=g.postMessage.bind(g),add=g.addEventListener.bind(g),later=g.setTimeout.bind(g);',
      /* N-18：初始化期允许插件用定时器，但必须可追踪；载入完成后全部清掉并冻结回调，
         否则插件可在 loaded 之后用 setInterval / 捕获的 setTimeout 永久占用 Worker。 */
      'var frozen=false,tmo=new Set(),tmi=new Set(),_st=g.setTimeout,_si=g.setInterval,_ct=g.clearTimeout,_ci=g.clearInterval,_qm=typeof g.queueMicrotask==="function"?g.queueMicrotask.bind(g):null,freezeId=-1;',
      'g.setTimeout=function(fn,ms){var id=_st(function(){tmo.delete(id);if(frozen)return;return fn.apply(null,arguments);},ms);tmo.add(id);return id;};',
      'g.setInterval=function(fn,ms){var id=_si(function(){if(frozen)return;return fn.apply(null,arguments);},ms);tmi.add(id);return id;};',
      'g.clearTimeout=function(id){if(id===freezeId)return;tmo.delete(id);return _ct(id);};',
      'g.clearInterval=function(id){tmi.delete(id);return _ci(id);};',
      'if(typeof _qm==="function")g.queueMicrotask=function(fn){return _qm(function(){if(frozen)return;return fn();});};',
      'var V=', JSON.stringify(PLUGIN_API_VERSION), ',CAPS=', JSON.stringify(rec.caps),
      ',TOKEN=', JSON.stringify(rec.token), ',T=', String(T), ',MAXCH=', String(APP_LIMITS.PLUGIN_RPC_MAX_CHARS), ';',
      'var seq=0,pend={},runs={exporter:{},importer:{}},dls=[];',
      'function send(m){m.__pp=1;m.token=TOKEN;post(m);}',
      'function need(c){if(CAPS.indexOf(c)<0)throw new Error("能力未声明："+c);}',
      'function rpc(method,args){var a=args||[];',
      /* R-24：写入类调用在 Worker 侧先按 JSON 字符数拦截，超大 props/points 不进主线程（避免克隆即卡死） */
      'if(method==="addObjects"||method==="addAnnotation"){var n=0;try{n=JSON.stringify(a).length;}catch(e){n=Infinity;}if(n>+MAXCH)return Promise.reject(new Error("调用参数超过 2 MB 上限"));}',
      'return new Promise(function(ok,no){var id=++seq;pend[id]={ok:ok,no:no};send({type:"rpc",id:id,method:method,args:a});later(function(){if(pend[id]){delete pend[id];no(new Error("插件调用超时（>"+T+"ms）"));}},T);});}',
      'function toast(msg,level){send({type:"toast",message:String(msg==null?"":msg).slice(0,200),level:String(level||"")});}',
      'function dl(callId,name,data){var base={type:"download",callId:callId,name:String(name||"").slice(0,120)};var p;',
      'if(typeof data==="string"){send(Object.assign({},base,{kind:"text",text:data}));p=Promise.resolve();}',
      'else if(data&&typeof data.arrayBuffer==="function"){p=data.arrayBuffer().then(function(b){send(Object.assign({},base,{kind:"bytes",bytes:b,mime:String(data.type||"")}));});}',
      'else if(data&&typeof data.byteLength==="number"){send(Object.assign({},base,{kind:"bytes",bytes:data,mime:""}));p=Promise.resolve();}',
      'else{p=Promise.reject(new Error("download 仅支持字符串 / Blob / ArrayBuffer"));}',
      'dls.push(p);return p;}',
      'var api={apiVersion:V,capabilities:CAPS.slice(),',
      'getState:function(){need("state:read");return rpc("getState");},',
      'addObjects:function(list,msg){need("state:write");return rpc("addObjects",[list,String(msg||"")]);},',
      'addAnnotation:function(spec,msg){need("annotate");return rpc("addAnnotation",[spec,String(msg||"")]);},',
      'registerObjectType:function(def){need("types");if(def&&def.symbol&&CAPS.indexOf("icons")<0)throw new Error("能力未声明：icons");return rpc("registerObjectType",[def]);},',
      'unregisterObjectType:function(id){need("types");return rpc("unregisterObjectType",[id]);},',
      'registerExporter:function(def){need("export");if(!def||typeof def.run!=="function")throw new Error("导出器需提供 run(ctx)");var id=String(def.id||"").trim();if(!id)throw new Error("导出器需提供 id");runs.exporter[id]=def.run;return rpc("registerExporter",[{id:id,label:String(def.label||def.name||id),ext:def.ext,mime:def.mime}]);},',
      'unregisterExporter:function(id){need("export");delete runs.exporter[String(id)];return rpc("unregisterExporter",[id]);},',
      'registerImporter:function(def){need("import");if(!def||typeof def.run!=="function")throw new Error("导入器需提供 run(ctx)");var ext=String(def.ext||"").replace(/^\\./,"").toLowerCase();if(!ext)throw new Error("导入器需提供 ext");runs.importer[ext]=def.run;return rpc("registerImporter",[{ext:ext,label:String(def.label||ext)}]);},',
      'unregisterImporter:function(ext){need("import");var e=String(ext||"").replace(/^\\./,"").toLowerCase();delete runs.importer[e];return rpc("unregisterImporter",[e]);},',
      'toast:toast};',
      'g.PlotPin=api;',
      'add("message",function(e){var d=e.data;if(!d||d.__pp!==1||d.token!==TOKEN)return;',
      'if(d.type==="rpc-result"){var p=pend[d.id];if(!p)return;delete pend[d.id];if(d.ok)p.ok(d.value);else p.no(new Error(String(d.error||"调用失败")));return;}',
      'if(d.type!=="invoke")return;var fn=runs[d.kind]&&runs[d.kind][d.id];',
      'if(!fn){send({type:"invoke-result",callId:d.callId,ok:false,error:"未找到"+String(d.kind)+"："+String(d.id)});return;}',
      'var input=d.input||{},ctx={state:input.state,projectName:input.projectName,site:input.site,file:input.file,bytes:input.bytes,toast:toast,download:function(data,name){return dl(d.callId,name,data);}};',
      'try{var r=fn.call(api,ctx);Promise.resolve(r).then(function(){return Promise.all(dls);}).then(function(){dls=[];send({type:"invoke-result",callId:d.callId,ok:true});},function(err){dls=[];send({type:"invoke-result",callId:d.callId,ok:false,error:String(err&&err.message||err)});});}catch(err){dls=[];send({type:"invoke-result",callId:d.callId,ok:false,error:String(err&&err.message||err)});}',
      '});',
      /* 全局硬化：直连 API 与原型链一起删；bootstrap 用的引用已提前绑定。
         除网络/存储外，还必须封掉「第二条通信通道」与「事件处理器旁路」：
         BroadcastChannel 可直接加入主工程的协作频道（plotpin-collab-*），
         MessageChannel/MessagePort 可自建端口；onmessage/onerror 可在 token 校验之外
         截获消息、吞掉异常（onerror 返回 true 会让主线程收不到 error 事件）。 */
      '["fetch","indexedDB","XMLHttpRequest","WebSocket","EventSource","importScripts","caches","localStorage","sessionStorage","navigator","location","postMessage","addEventListener","removeEventListener","self","Worker","SharedWorker","close","BroadcastChannel","MessageChannel","MessagePort","onmessage","onerror","onmessageerror"].forEach(function(k){',
      'try{Object.defineProperty(g,k,{value:undefined,configurable:false,writable:false});}catch(e){}',
      'var p=g;while(p){try{delete p[k];}catch(e){}p=Object.getPrototypeOf(p);}});',
      /* 初始化完成：冻结动作走微任务（不占用可被 clearTimeout 取消的定时器 id）；
         没有 queueMicrotask 的旧环境才退回 0ms 定时器，并用 freezeId 拒绝插件取消。
         冻结后删除全局定时器入口；插件仍持有初始化期捕获的包装引用，但回调因 frozen 直接返回。 */
      'function freeze(){frozen=true;tmo.forEach(function(id){_ct(id);});tmi.forEach(function(id){_ci(id);});tmo.clear();tmi.clear();',
      '["setTimeout","setInterval","clearTimeout","clearInterval","queueMicrotask","requestAnimationFrame","requestIdleCallback","setImmediate"].forEach(function(k){try{Object.defineProperty(g,k,{value:undefined,configurable:false,writable:false});}catch(e){}var p=g;while(p){try{delete p[k];}catch(e){}p=Object.getPrototypeOf(p);}});',
      'send({type:"loaded"});}',
      'if(_qm)_qm(freeze);else{freezeId=later(freeze,0);}',
      '})();',
      ''
    ].join('') + '\n' + rec.code;
  }

  function validSandboxMessage(rec, d) {
    return !!d && typeof d === 'object' && d.__pp === 1 && d.token === rec.token;
  }

  function replyRpc(rec, d, ok, value, error) {
    if (!rec.worker) return;
    rec.worker.postMessage({ __pp: 1, token: rec.token, type: 'rpc-result', id: d.id, ok: !!ok, value, error: error == null ? '' : String(error) });
  }
  function needCap(rec, cap) {
    if (!rec.caps.includes(cap)) throw new Error('能力未声明：' + cap);
  }
  function safeFileName(name, fallback) {
    const s = String(name || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim().slice(0, 120);
    return s || fallback;
  }

  /** B11：沙箱调用限流（固定 60s 窗口）。超限抛带 rateLimited 标记的错误，调用方只回错误而不禁用插件。 */
  function pluginRateLimit(rec, method) {
    const maxMap = {
      getState: APP_LIMITS.PLUGIN_GETSTATE_PER_MIN,
      addObjects: APP_LIMITS.PLUGIN_ADD_OBJECTS_PER_MIN,
      addAnnotation: APP_LIMITS.PLUGIN_ADD_ANNOTATION_PER_MIN
    };
    const max = maxMap[method] || 60;
    const now = Date.now();
    if (!rec.rate) rec.rate = Object.create(null);
    let w = rec.rate[method];
    if (!w || now - w.since >= APP_LIMITS.PLUGIN_RATE_WINDOW_MS) { w = { since: now, n: 0 }; rec.rate[method] = w; }
    w.n++;
    if (w.n > max) {
      const e = new Error(method + ' 调用过于频繁（上限 ' + max + ' 次/分钟）');
      e.rateLimited = true;
      throw e;
    }
  }
  /** getState RPC：限流 + 能力校验 + 深拷贝快照。
   *  R-24：快照序列化体积设上限，超限只拒绝本次调用（callRejected），不因工程过大而禁用插件。 */
  function pluginGetState(rec) {
    needCap(rec, 'state:read');
    pluginRateLimit(rec, 'getState');
    const snap = cloneJSON(global.persistableState ? global.persistableState() : appState());
    const maxBytes = APP_LIMITS.PLUGIN_GETSTATE_MAX_BYTES;
    const bytes = utf8Length(JSON.stringify(snap));
    if (bytes > maxBytes) {
      const e = new Error('getState 快照超过 ' + Math.round(maxBytes / 1048576) + ' MB 上限（当前约 ' + Math.ceil(bytes / 1048576) + ' MB）');
      e.callRejected = true;
      throw e;
    }
    return snap;
  }
  function pluginAddObjects(rec, list, msg, annotationOnly) {
    pluginRateLimit(rec, annotationOnly ? 'addAnnotation' : 'addObjects');
    if (!Array.isArray(list)) throw new Error('addObjects 需传入对象数组');
    if (list.length > 500) throw new Error('单次最多添加 500 个对象');
    const st = appState();
    if (!st) throw new Error('当前没有可写入的工程');
    const raw = [];
    for (const src of list) {
      if (!src || typeof src !== 'object') throw new Error('对象必须是对象字面量');
      if (annotationOnly && !['text', 'dimension'].includes(src.kind)) throw new Error('addAnnotation 仅支持 text / dimension');
      const o = Object.create(null);
      for (const k of Object.keys(src)) {
        if (k === 'id' || k === 'createdAt' || k === 'updatedAt') continue;   /* 主工程重新编号与打时间戳 */
        o[k] = src[k];
      }
      raw.push(o);
    }
    const layers = Array.isArray(st.layers) ? st.layers : [];
    const types = Array.isArray(st.objectTypes) ? st.objectTypes : [];
    const sanitize = typeof global.sanitizeObjects === 'function' ? global.sanitizeObjects
      : (typeof sanitizeObjects === 'function' ? sanitizeObjects : null);
    if (!sanitize) throw new Error('主工程清洗函数不可用，拒绝写入');
    const clean = sanitize(raw, layers, types);
    if (!clean.length) throw new Error('没有可添加的有效对象');
    /* 配额按全工程累计（含非当前楼层），与导入/打开/协作合并同一判据（C3） */
    const objectsMax = APP_LIMITS.OBJECTS_MAX;
    if (countProjectObjects(st) + clean.length > objectsMax) {
      throw new Error('对象数量超过上限 ' + objectsMax);
    }
    /* N-18：插件写入与手动绘制走同一撤销语义——先压历史再改状态，Ctrl+Z 可完全移除。
       P1-B1：pushHistory 返回 false 表示只读/锁定，此时必须拒绝写入，不能先改状态。 */
    let pushed = true;
    if (typeof global.pushHistory === 'function') pushed = global.pushHistory();
    else if (typeof pushHistory === 'function') pushed = pushHistory();
    if (pushed === false) return [];
    st.objects.push(...clean);
    if (typeof global.commitChange === 'function') global.commitChange(String(msg || '').slice(0, 80));
    return clean.map(o => o.id);
  }

  function handleSandboxRpc(rec, d) {
    let value;
    let ok = true;
    try {
      const args = Array.isArray(d.args) ? d.args : [];
      const a0 = args[0];
      switch (d.method) {
        case 'getState':
          value = pluginGetState(rec);
          break;
        case 'addObjects':
          needCap(rec, 'state:write');
          value = pluginAddObjects(rec, a0, args[1], false);
          break;
        case 'addAnnotation':
          needCap(rec, 'annotate');
          value = pluginAddObjects(rec, [a0], args[1], true);
          break;
        case 'registerObjectType':
          needCap(rec, 'types');
          if (a0 && a0.symbol !== undefined) needCap(rec, 'icons');
          addType(a0, rec.id);
          rec.types.add(String(a0.id).trim());
          value = true;
          break;
        case 'unregisterObjectType': {
          needCap(rec, 'types');
          const id = String(a0 || '');
          if (typeOwners.get(id) !== rec.id) throw new Error('只能注销本插件注册的类型');
          value = removeType(id);
          if (value) rec.types.delete(id);
          break;
        }
        case 'registerExporter':
          needCap(rec, 'export');
          value = addExporter(a0, rec.id);
          break;
        case 'unregisterExporter':
          needCap(rec, 'export');
          value = removeExporter(String(a0 || ''), rec.id);
          break;
        case 'registerImporter':
          needCap(rec, 'import');
          value = addImporter(a0, rec.id);
          break;
        case 'unregisterImporter':
          needCap(rec, 'import');
          value = removeImporter(a0, rec.id);
          break;
        case 'registerRule':
          throw new Error('沙箱不提供规则注册：规则只能经受信任同源路径注册');
        default:
          throw new Error('未知的插件调用：' + String(d.method));
      }
    } catch (e) {
      ok = false;
      value = undefined;
      replyRpc(rec, d, false, undefined, e && e.message || e);
      /* B11：限流只拒绝本次调用，不禁用插件；R-24 的超大快照同理（callRejected）；其它异常仍按既有策略禁用 */
      if (rec.status === 'loading') rec.errors.push(String(e && e.message || e));
      else if (rec.status === 'active' && !(e && (e.rateLimited || e.callRejected))) disablePlugin(rec, '插件异常：' + String(e && e.message || e));
      return;
    }
    replyRpc(rec, d, ok, value);
  }

  function handleDownload(rec, d) {
    const pending = rec.pending.get(d.callId);
    /* RT-P2-11：只接受仍在调用期内的下载。旧 callId / 伪造 callId 已越过 SDK 调用边界，
       直接禁用并保留原因，而不是静默落盘。 */
    if (!pending) {
      disablePlugin(rec, '下载请求不在调用期内（callId 未授权）');
      return;
    }
    /* 复用导入文件上限，不新增第二套阈值：文本按 UTF-8 字节、二进制按视图字节数 */
    const maxBytes = (typeof APP_LIMITS !== 'undefined' && APP_LIMITS.IMPORT_FILE_MAX_BYTES)
      ? APP_LIMITS.IMPORT_FILE_MAX_BYTES : 32 * 1024 * 1024;
    const isText = d.kind === 'text';
    const text = isText ? String(d.text == null ? '' : d.text) : '';
    const bytes = d.bytes;
    const size = isText
      ? utf8Length(text)
      : ((typeof ArrayBuffer !== 'undefined' && bytes instanceof ArrayBuffer) ? bytes.byteLength
        : (bytes && typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(bytes) ? bytes.byteLength : 0));
    if (size > maxBytes) {
      disablePlugin(rec, '下载超过上限 ' + Math.round(maxBytes / 1048576) + ' MB');
      return;
    }
    const name = safeFileName(d.name, pending.fallback);
    let blob;
    if (isText) {
      blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    } else {
      const buf = (typeof ArrayBuffer !== 'undefined' && bytes instanceof ArrayBuffer)
        ? bytes
        : (bytes && typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(bytes) ? bytes : new ArrayBuffer(0));
      blob = new Blob([buf], { type: String(d.mime || 'application/octet-stream') });
    }
    if (typeof global.downloadBlob === 'function') global.downloadBlob(blob, name);
  }

  function onSandboxMessage(rec, d) {
    if (!validSandboxMessage(rec, d)) return;
    switch (d.type) {
      case 'loaded':
        if (rec.status !== 'loading') return;
        clearTimeout(rec.timer);
        rec.timer = null;
        if (rec.errors.length) { disablePlugin(rec, '插件初始化失败：' + rec.errors[0]); return; }
        rec.status = 'active';
        if (rec.loadResolve) rec.loadResolve({ ok: true, id: rec.id, apiVersion: rec.apiVersion, capabilities: rec.caps.slice() });
        rec.loadResolve = null;
        break;
      case 'rpc':
        handleSandboxRpc(rec, d);
        break;
      case 'toast':
        if (typeof global.toast === 'function') global.toast(String(d.message || '').slice(0, 200), /^(error|warn|success)$/.test(String(d.level || '')) ? String(d.level) : '');
        break;
      case 'download':
        handleDownload(rec, d);
        break;
      case 'invoke-result': {
        const pending = rec.pending.get(d.callId);
        if (!pending) return;
        rec.pending.delete(d.callId);
        clearTimeout(pending.timer);
        if (d.ok) pending.resolve({ ok: true });
        else {
          pending.resolve({ ok: false, error: String(d.error || '插件执行失败') });
          disablePlugin(rec, '插件异常：' + String(d.error || '插件执行失败'));
        }
        break;
      }
      case 'fatal':
        disablePlugin(rec, '插件异常：' + String(d.reason || '未知错误'));
        break;
      default:
        break;
    }
  }

  function terminateWorker(rec) {
    if (rec.timer) { clearTimeout(rec.timer); rec.timer = null; }
    if (rec.worker) { try { rec.worker.terminate(); } catch (_) {} rec.worker = null; }
    if (rec.url) { try { URL.revokeObjectURL(rec.url); } catch (_) {} rec.url = null; }
    rec.pending.forEach(p => { clearTimeout(p.timer); p.resolve({ ok: false, error: '插件已终止' }); });
    rec.pending.clear();
  }

  function removePluginRegistrations(rec) {
    for (let i = exporters.length - 1; i >= 0; i--) if (exporters[i].pluginId === rec.id) exporters.splice(i, 1);
    for (let i = importers.length - 1; i >= 0; i--) if (importers[i].pluginId === rec.id) importers.splice(i, 1);
    /* RT-P2-09：仍被对象引用的类型必须保留（面板/渲染/存盘需要），
       同 id 插件重载由 addType 的同 owner 覆盖分支放行；未被引用的类型照常清理。 */
    Array.from(rec.types).forEach(id => { if (!typeInUse(id)) removeType(id); });
    rec.types.clear();
    syncExportOptions();
    refreshTypeUI();
  }

  function disablePlugin(rec, reason) {
    if (!rec || rec.status === 'disabled' || rec.status === 'unloaded') return;
    rec.status = 'disabled';
    rec.reason = String(reason || '未知原因');
    terminateWorker(rec);
    removePluginRegistrations(rec);
    if (rec.loadResolve) { rec.loadResolve({ ok: false, id: rec.id, reason: rec.reason }); rec.loadResolve = null; }
    if (typeof global.toast === 'function') global.toast('插件已禁用：' + rec.id + ' · ' + rec.reason, 'error');
  }

  function invokeSandbox(rec, kind, id, input, fallback) {
    if (!rec || rec.status !== 'active' || !rec.worker) {
      return Promise.resolve({ ok: false, error: '插件不可用：' + (rec ? rec.status + (rec.reason ? ' · ' + rec.reason : '') : '未加载') });
    }
    const callId = ++rec.callSeq;
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        rec.pending.delete(callId);
        /* T-12：超时只拒绝本次调用并给出可见提示，不禁用整个插件。
           旧实现直接 disablePlugin，一次坏文件/一次超时就让插件永久不可用。 */
        const msg = '调用超时（>' + PLUGIN_CALL_TIMEOUT + 'ms），本次调用已终止';
        if (typeof global.toast === 'function') global.toast('插件调用超时：' + rec.id + ' · ' + msg, 'warn');
        resolve({ ok: false, error: msg, timeout: true });
      }, PLUGIN_CALL_TIMEOUT);
      rec.pending.set(callId, { resolve, timer, fallback });
      rec.worker.postMessage({ __pp: 1, token: rec.token, type: 'invoke', callId, kind, id, input });
    });
  }

  /** 隔离加载：所有校验失败都返回 {ok:false,reason}，不抛异常、不影响主工程 */
  function loadPlugin(spec) {
    const s = spec && typeof spec === 'object' ? spec : {};
    const fail = reason => {
      if (typeof global.toast === 'function') global.toast('插件未加载：' + reason, 'error');
      return Promise.resolve({ ok: false, reason });
    };
    const id = String(s.id == null ? '' : s.id).trim();
    if (!PLUGIN_ID_RE.test(id)) return fail('插件 id 需为 2–64 位字母、数字、点、下划线或短横线');
    if (sandboxPlugins.has(id)) return fail('插件 id 已存在：' + id);
    const check = checkPlugin({ id, apiVersion: s.apiVersion, capabilities: s.capabilities });
    if (!check.ok) return fail(check.reason);
    if (s.code !== undefined && typeof s.code !== 'string') return fail('插件 code 需为字符串');
    if (!String(s.code || '').trim()) return fail('插件需提供 code');
    /* RT-P2-08：直调 loadPlugin 与清单导入共用同一字节上限，避免绕过 UI 走无界代码 */
    const code = String(s.code);
    if (utf8Length(code) > PLUGIN_CODE_MAX_BYTES) return fail('code 超过 64 KB（UTF-8 字节）上限');
    if (typeof global.Worker !== 'function' || typeof global.Blob !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return fail('当前环境不支持 Worker 隔离，拒绝以同源方式执行插件');
    }
    const rec = {
      id,
      apiVersion: String(s.apiVersion),
      caps: check.caps,
      code,
      status: 'loading',
      reason: '',
      token: newPluginToken(),
      types: new Set(),
      errors: [],
      pending: new Map(),
      callSeq: 0,
      worker: null,
      url: null,
      timer: null,
      loadResolve: null
    };
    sandboxPlugins.set(id, rec);
    let resolveLoad;
    const done = new Promise(r => { resolveLoad = r; });
    rec.loadResolve = resolveLoad;
    try {
      const blob = new Blob([sandboxSource(rec)], { type: 'text/javascript' });
      rec.url = URL.createObjectURL(blob);
      rec.worker = new global.Worker(rec.url);
    } catch (e) {
      sandboxPlugins.delete(id);
      if (rec.url) { try { URL.revokeObjectURL(rec.url); } catch (_) {} }
      return fail('无法创建隔离 Worker：' + (e && e.message || e));
    }
    rec.worker.onmessage = e => {
      /* 专用 Worker 的消息只会来自它自己，source 校验是 token 之外的第二道闸 */
      if (e && e.source && e.source !== rec.worker) return;
      onSandboxMessage(rec, e.data);
    };
    rec.worker.onerror = e => {
      disablePlugin(rec, '插件异常：' + String(e && e.message ? e.message : '脚本错误'));
    };
    rec.timer = setTimeout(() => disablePlugin(rec, '插件初始化超时（>' + PLUGIN_CALL_TIMEOUT + 'ms）'), PLUGIN_CALL_TIMEOUT);
    return done;
  }

  function unloadPlugin(id) {
    const key = String(id);
    const rec = sandboxPlugins.get(key);
    if (!rec) return false;
    sandboxPlugins.delete(key);
    terminateWorker(rec);
    removePluginRegistrations(rec);
    rec.status = 'unloaded';
    rec.reason = '已卸载';
    if (rec.loadResolve) { rec.loadResolve({ ok: false, id: rec.id, reason: '已卸载' }); rec.loadResolve = null; }
    return true;
  }

  function listPlugins() {
    return Array.from(sandboxPlugins.values()).map(p => ({
      id: p.id,
      apiVersion: p.apiVersion,
      capabilities: p.caps.slice(),
      status: p.status,
      reason: p.reason,
      types: Array.from(p.types)
    }));
  }

  const PlotPin = {
    version: '0.2.0',
    apiVersion: PLUGIN_API_VERSION,
    capabilities: PLUGIN_CAPABILITIES,
    checkPlugin: checkPlugin,
    validatePluginManifest: validatePluginManifest,
    loadPlugin: loadPlugin,
    unloadPlugin: unloadPlugin,
    listPlugins: listPlugins,
    ensureLibrary: ensureLibrary,
    library: pluginLibCache,
    savePlugin: savePlugin,
    enableSaved: enableSaved,
    deleteSaved: deleteSaved,
    libEntry: normalizeLibEntry,
    libHash: pluginLibHash,
    registerExporter(def) { return addExporter(def, null); },
    unregisterExporter(id) { return removeExporter(String(id), null); },
    registerImporter(def) { return addImporter(def, null); },
    unregisterImporter(ext) { return removeImporter(ext, null); },
    /** 注册自定义设备/区域/折线类型：写入当前工程并立即出现在类型下拉（工程级，不并入全局内置表） */
    registerObjectType(def) { return addType(def, null); },
    /** 注销插件类型；被对象使用时拒绝，避免既有图纸丢失外观 */
    unregisterObjectType(id) { return removeType(id); },
    listPluginTypes() { return Array.from(pluginTypes.values()).map(cloneJSON); },
    /** 规则注册/注销/列表：owner 可选，受信任同源路径传入插件 id 以便来源标识 */
    registerRule(def, owner) { return registerRule(def, owner); },
    unregisterRule(id) { return unregisterRule(id); },
    listRules() { return listRules(); },
    findExporter(id) { return exporters.find(e => e.id === id) || null; },
    findImporter(ext) { const e = normExt(ext); return importers.find(x => x.ext === e) || null; },
    listExporters() { return exporters.map(e => ({ id: e.id, label: e.label, ext: e.ext, mime: e.mime })); },
    listImporters() { return importers.map(e => ({ ext: e.ext, label: e.label })); },
    get state() { return appState(); },
    syncExportOptions
  };

  global.PlotPin = PlotPin;

  /** 导出按钮把 plugin:<id> 交给这里执行 */
  function exportViaPlugin(id) {
    const ex = PlotPin.findExporter(id);
    if (!ex) return global.toast('插件导出器不存在：' + id, 'error');
    if (ex.sandbox) {
      const rec = sandboxPlugins.get(ex.pluginId);
      if (!rec || rec.status !== 'active') {
        return global.toast('插件不可用：' + (ex.pluginId || id) + (rec && rec.reason ? ' · ' + rec.reason : ''), 'error');
      }
      const live = appState();
      const read = rec.caps.includes('state:read');
      const input = read ? {
        state: global.persistableState(),
        projectName: live && live.meta ? live.meta.name : '',
        site: typeof global.siteDescription === 'function' ? global.siteDescription() : ''
      } : {};
      const fallback = safeFileName('', (typeof global.safeName === 'function' ? global.safeName() : '图纸工程') + '.' + (ex.ext || 'bin'));
      return invokeSandbox(rec, 'exporter', ex.id, input, fallback);
    }
    try {
      const live = appState();
      const result = ex.run({
        state: global.persistableState(),
        liveState: live,
        projectName: live && live.meta ? live.meta.name : '',
        site: typeof global.siteDescription === 'function' ? global.siteDescription() : '',
        download: (blob, name) => global.downloadBlob(blob, name || (global.safeName() + '.' + (ex.ext || 'bin'))),
        toast: global.toast
      });
      if (result && typeof result.then === 'function') {
        result.catch(err => global.toast('插件导出失败：' + (err && err.message || err), 'error'));
      }
    } catch (err) {
      global.toast('插件导出失败：' + (err && err.message || err), 'error');
    }
  }
  /** 导入路由把未知扩展交给已注册插件 */
  function importViaPlugin(imp, file) {
    if (imp && imp.sandbox) {
      const rec = sandboxPlugins.get(imp.pluginId);
      if (!rec || rec.status !== 'active') {
        return global.toast('插件不可用：' + (imp.pluginId || imp.ext) + (rec && rec.reason ? ' · ' + rec.reason : ''), 'error');
      }
      const max = typeof APP_LIMITS !== 'undefined' && APP_LIMITS.IMPORT_FILE_MAX_BYTES ? APP_LIMITS.IMPORT_FILE_MAX_BYTES : 32 * 1024 * 1024;
      if (file && file.size > max) return global.toast('插件导入失败：文件过大（上限 ' + Math.round(max / 1048576) + ' MB）', 'error');
      const read = rec.caps.includes('state:read');
      return Promise.resolve(file && typeof file.arrayBuffer === 'function' ? file.arrayBuffer() : new ArrayBuffer(0)).then(buf => {
        /* E1：file.size 可被伪造；读出的真实字节同样按上限拦截，再注入 ctx.bytes 供沙箱导入器使用。 */
        if (!buf || buf.byteLength > max) throw new Error('文件过大（上限 ' + Math.round(max / 1048576) + ' MB）');
        const st = read ? appState() : null;
        const input = {
          file: { name: String(file && file.name || ''), size: Number(file && file.size || 0), type: String(file && file.type || '') },
          bytes: buf,
          state: read ? global.persistableState() : null,
          /* T-12：导入器 ctx 补齐工程名与场地描述（与导出器 ctx 同名同义，同受 state:read 约束） */
          projectName: st && st.meta ? String(st.meta.name || '') : '',
          site: read && typeof global.siteDescription === 'function' ? global.siteDescription() : ''
        };
        return invokeSandbox(rec, 'importer', normExt(imp.ext), input, '');
      }).catch(err => {
        if (typeof global.toast === 'function') global.toast('插件导入失败：' + (err && err.message || err), 'error');
      });
    }
    try {
      const st = appState();
      const result = imp.run({
        file,
        state: st,
        /* T-12：与导出器 ctx 对齐，补齐 projectName 与场地描述 */
        projectName: st && st.meta ? String(st.meta.name || '') : '',
        site: typeof global.siteDescription === 'function' ? global.siteDescription() : '',
        toast: global.toast,
        commitChange: global.commitChange,
        downloadBlob: global.downloadBlob
      });
      if (result && typeof result.then === 'function') {
        result.catch(err => global.toast('插件导入失败：' + (err && err.message || err), 'error'));
      }
    } catch (err) {
      global.toast('插件导入失败：' + (err && err.message || err), 'error');
    }
  }

  global.exportViaPlugin = exportViaPlugin;
  global.importViaPlugin = importViaPlugin;
  if (typeof document !== 'undefined' && document.readyState !== 'loading') syncExportOptions();
  else if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('DOMContentLoaded', syncExportOptions);
})(typeof window !== 'undefined' ? window : globalThis);
