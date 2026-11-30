/**
 * bundle-guard.mjs —— 发行包结构哨兵（G-06 方案 B，零第三方依赖）
 *
 * 背景：`pack-core.mjs` 用 terser（`unsafe` / `pure_getters` / `passes:6`）压缩 52 段脚本，
 * 产物只有 SHA-256 与体积检查。SHA 只能证明「字节稳定」，不能证明「内容仍完整」——
 * 压缩器语义错误、拼接截断、模块漏接时，哈希照样稳定。本模块在构建内对产物文本做结构断言。
 *
 * 判据（任一为假即红，构建不写 dist/）：
 *   1. 入口脚本：`index.html` 声明的每个 `<script src>` 都能读到且非空；
 *   2. 产物形状：恰好 1 个内联 `<script>` 块、结尾为 `</html>`、无 NUL/替换符、
 *      无 `undefinedundefined` 之类拼接痕迹、无残留外链脚本、无 sourceMappingURL；
 *   3. 全局面：`contracts/adapters.json` 的 `keeps` 归一化后在产物里仍以标识符/赋值形态出现
 *      （适配层把公共模块接回旧全局名；terser 改了导出名或胶水丢失就会红）；
 *   4. 错误码字面量：固定的诊断码在源码与产物**两侧**都存在——源码侧缺失说明哨兵本身失效
 *      （判据腐烂），产物侧缺失说明压缩折叠/丢失了提示；
 *   5. 体积/比例：产物脚本体 / 源脚本体 落在 [0.40, 1.10]；与上次登记的字节数相比
 *      偏离 >8% 告警、缩水 >20% 判红（截断级别的信息丢失），确为有意缩减时用
 *      `--allow-size-drop` 显式放行。
 *
 * 已知局限（不宣称覆盖这些）：
 * - **不做逐模块追踪**。`pack-core` 有意删除了每段脚本的来源标记（省约 700 B），
 *   而且 terser 会内联单次调用的函数：实测 1,005 个顶层函数里有 29 个在产物中消失，
 *   「按函数名追踪模块」会稳定假红。因此「整段模块被漏接但全局名与诊断码都还在」
 *   这种情形本哨兵抓不到，靠 `check.mjs` 的入口扫描与 e2e 兜底。
 * - 抓不住「函数返回错值」这类语义错误（那是 G-06 方案 A 双入口差分的职责）。
 *
 * 负控复现（改动后必须仍为红）：对 `buildStandalone` 的产物做下列变形后调用本函数——
 * 截断 30%、把 `items empty` 改名、把 `.__idcuDxf` 整名替换、插入 NUL、
 * 插入 `undefinedundefined`、把 1 段脚本拆成 2 段、把上次登记字节数放大到 -25% 缩水。
 */
import vm from 'node:vm';
import { gzipSync } from 'node:zlib';

const NUL = /\u0000|\uFFFD/;
const GLITCH = /undefinedundefined|NaNNaN|\[object Object\]\[object Object\]/;

/** adapters 的 keeps 写法归一：`global.Dxf=` → 名字 `Dxf` + 需要赋值形态 */
function normalizeKeep(keep) {
  const k = String(keep).trim();
  const assign = /=$/.test(k);
  const name = k.replace(/=$/, '').replace(/^(?:global|globalThis|window|self)\./, '');
  return { name, assign, raw: k };
}


/**
 * 错误码字面量清单（与 js/features/camera-catalog.js 的 camFail 诊断码对应）。
 * 两侧都要有：源码里消失说明判据已失效，产物里消失说明 terser 把提示折掉了。
 */
const ERROR_LITERALS = [
  { literal: 'items empty', source: 'js/features/camera-catalog.js' },
  { literal: 'sensor 0.5-200', source: 'js/features/camera-catalog.js' },
  { literal: 'focalMm 0.5-2000', source: 'js/features/camera-catalog.js' }
];

/** 体积比例区间（实测基线 0.624：脚本体 843 KB / 源脚本体 1,350 KB） */
const RATIO_MIN = 0.40;
const RATIO_MAX = 1.10;
/** 与上次登记值的偏离：>8% 告警（设计口径），缩水 >20% 判红 */
const DRIFT_WARN = 0.08;
const SHRINK_FAIL = 0.20;

/**
 * @param {object} o
 * @param {string} o.html         入口 HTML 原文
 * @param {(p:string)=>string} o.readSource  仓库相对路径 → 源码文本
 * @param {string} o.bundled      打包完成的单文件 HTML
 * @param {object|null} o.previousManifest  上次登记的 scripts/dist-manifest.json
 * @param {boolean} [o.allowSizeDrop]       显式放行超过 20% 的缩减
 * @returns {{errors:string[], warnings:string[], stats:object}}
 */
export function guardBundle({ html, readSource, bundled, previousManifest = null, allowSizeDrop = false }) {
  const errors = [];
  const warnings = [];
  const stats = {};

  /* 1. 入口脚本：声明了就要读得到，且不能是空文件（空文件是「被打包器跳过」的前兆） */
  const srcs = [...String(html).matchAll(/<script\s+src="([^"]+)"><\/script>/g)].map((m) => m[1]);
  if (!srcs.length) errors.push('入口 HTML 没有可内联的 <script src>（打包对象为空）');
  let sourceBytes = 0;
  for (const src of srcs) {
    try {
      const code = readSource(src);
      const bytes = Buffer.byteLength(code, 'utf8');
      if (!code.trim()) errors.push(`入口脚本 ${src} 是空文件`);
      sourceBytes += bytes;
    } catch (e) {
      errors.push(`入口脚本 ${src} 读不到：${e.message}`);
    }
  }
  stats.modules = srcs.length;
  stats.sourceBytes = sourceBytes;

  /* 2. 产物形状：截断/双拼/编码损坏最直接的痕迹 */
  if (!/<\/html>\s*$/.test(bundled)) errors.push('产物结尾不是 </html>（疑似截断）');
  if (NUL.test(bundled)) errors.push('产物含 NUL 或替换字符（编码/拼接损坏）');
  if (GLITCH.test(bundled)) errors.push('产物含拼接痕迹（undefinedundefined / NaNNaN / [object Object] 重复）');
  if (/<script\s+src=/i.test(bundled)) errors.push('产物仍引用外部脚本（单文件打包失败）');
  if (/sourceMappingURL/.test(bundled)) errors.push('产物含 sourceMappingURL（会引入外部引用）');
  const scriptBlocks = (bundled.match(/<script>/g) || []).length;
  if (scriptBlocks !== 1) errors.push(`产物内联脚本块应为 1 段，实际 ${scriptBlocks} 段`);
  const m = bundled.match(/<script>([\s\S]*?)<\/script>/);
  const scriptBody = m ? m[1] : '';
  stats.bundleScriptBytes = Buffer.byteLength(scriptBody, 'utf8');
  if (!scriptBody) errors.push('产物内联脚本块为空');
  else {
    /* 语法可解析：HTML 层压缩后脚本不应再变，但这一步能兜住「模板串被外层改写」 */
    try { new vm.Script(scriptBody, { filename: 'bundle' }); }
    catch (e) { errors.push(`产物内联脚本无法解析：${e.message}`); }
  }

  /* 3. 全局面：适配层 keeps 在产物里仍存在（剥空白后匹配；`global.X=` 要求赋值形态） */
  let contracts = null;
  try { contracts = JSON.parse(readSource('contracts/adapters.json')); }
  catch (e) { errors.push(`contracts/adapters.json 读不到或不是合法 JSON：${e.message}`); }
  if (contracts) {
    const entries = [...(contracts.adapters || []), ...(contracts.localAdapters || [])];
    const keeps = [...new Set(entries.flatMap((a) => a.keeps || []))].map(normalizeKeep);
    /* 不 squash 后再匹配：`function releaseEditorLease(` 压缩空白后会与关键字粘连，
       导致合法名字被判缺失。用 `\b` 词边界即可——`exportDxf=` 里的 Dxf 前面是词字符，不会命中。 */
    const missing = keeps.filter(({ name, assign }) => {
      const esc = name.replace(/[$]/g, '\\$&');
      const re = assign ? new RegExp(`\\b${esc}\\s*=`) : new RegExp(`\\b${esc}\\b`);
      return !re.test(scriptBody);
    });
    stats.keeps = keeps.length;
    if (!keeps.length) errors.push('contracts/adapters.json 没有任何 keeps（全局面判据失效）');
    for (const k of missing) errors.push(`产物丢失适配层保留名：${k.raw}`);
  }

  /* 4. 错误码字面量：源码侧与产物侧都要在（两侧都查，判据腐烂与压缩丢失都能红） */
  for (const { literal, source } of ERROR_LITERALS) {
    let srcText = '';
    try { srcText = readSource(source); }
    catch (e) { errors.push(`错误码哨兵的来源 ${source} 读不到：${e.message}`); }
    if (srcText && !srcText.includes(literal)) {
      errors.push(`错误码哨兵失效：${source} 里已找不到 "${literal}"，请更新 bundle-guard 的清单`);
    }
    if (!bundled.includes(literal)) {
      errors.push(`产物丢失错误码字面量 "${literal}"（压缩折叠或模块漏接）`);
    }
  }

  /* 5. 体积/比例：截断级缩小直接红，常规漂移只告警并打印数值 */
  if (sourceBytes > 0) {
    const ratio = stats.bundleScriptBytes / sourceBytes;
    stats.ratio = Number(ratio.toFixed(3));
    if (ratio < RATIO_MIN || ratio > RATIO_MAX) {
      errors.push(`产物脚本体/源脚本体 = ${stats.ratio}，超出 [${RATIO_MIN}, ${RATIO_MAX}]`
        + `（${stats.bundleScriptBytes} B / ${sourceBytes} B，疑似截断或重复拼接）`);
    }
  }
  const bytes = Buffer.byteLength(bundled, 'utf8');
  stats.bytes = bytes;
  stats.gzipBytes = gzipSync(Buffer.from(bundled, 'utf8')).length;
  if (previousManifest && previousManifest.bytes > 0) {
    const prev = previousManifest.bytes;
    const delta = (bytes - prev) / prev;
    stats.deltaPct = Number((delta * 100).toFixed(2));
    if (Math.abs(delta) > DRIFT_WARN) {
      warnings.push(`产物字节数 ${bytes} 与上次登记 ${prev} 偏离 ${stats.deltaPct}%`
        + '（>8%：若非有意改动，先核对是否漏接/重复）');
    }
    if (delta < -SHRINK_FAIL && !allowSizeDrop) {
      errors.push(`产物字节数比上次登记缩水 ${Math.abs(stats.deltaPct)}%（${prev} → ${bytes}），`
        + '达到截断级，确认是有意缩减后加 --allow-size-drop 重跑');
    }
    const prevGzip = previousManifest.gzipBytes;
    if (prevGzip > 0) {
      const gzipDelta = (stats.gzipBytes - prevGzip) / prevGzip;
      stats.gzipDeltaPct = Number((gzipDelta * 100).toFixed(2));
      if (Math.abs(gzipDelta) > DRIFT_WARN) {
        warnings.push(`产物 gzip ${stats.gzipBytes} B 与上次登记 ${prevGzip} 偏离 ${stats.gzipDeltaPct}%`);
      }
      if (gzipDelta < -SHRINK_FAIL && !allowSizeDrop) {
        errors.push(`产物 gzip 字节数比上次登记缩水 ${Math.abs(stats.gzipDeltaPct)}%（${prevGzip} → ${stats.gzipBytes}），`
          + '达到截断级，确认是有意缩减后加 --allow-size-drop 重跑');
      }
    }
  }

  return { errors, warnings, stats };
}
