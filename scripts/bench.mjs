/**
 * bench.mjs —— 渲染性能基准（零依赖、无头，提供 CI 阈值）
 *
 * 场景：2000 个对象、1600×900 画布。
 *   1) 缓存帧：拖拽 1 个选中对象时的每帧耗时（静态层命中缓存，只画动态层）
 *   2) 重建帧：静态层失效后的完整重建耗时（对象增删改时发生）
 *   3) 直接帧：导出/打印路径（全量绘制，作为对照）
 *   4) 视口裁剪有效性：高倍缩放下应只绘制视野附近的对象
 *   5) 覆盖率分析：栅格化耗时与缩放无关性
 *   6) C-05 规则检查：2000 对象 / 30 类型阈值；默认 minX 扫描线，--brute 额外全量对照
 *
 * 用法：node scripts/bench.mjs [--json] [--no-gate] [--brute]
 * 门禁（默认启用，--no-gate 仅本地快速跑时关闭）：
 *   缓存帧平均 ≤ 8ms（50fps 预算 20ms 的一半，保留为下限保护）
 *   缓存帧 P95    ≤ 3ms（偶发卡顿不能靠平均帧掩盖）
 *   缓存帧 P99    ≤ 10ms（仅告警，不阻断）
 *   静态层重建    ≤ 60ms（对象增删改时触发）
 *   直接全量帧    ≤ 60ms（导出/打印路径）
 *   heapUsed      ≤ 64MB
 *   覆盖率分析    ≤ 300ms
 *   布点优化      ≤ 2.60 × 同形探针 v2（相对判据，不分 Node 大版本，见下）
 *   布点优化兜底  ≤ 4000ms（绝对值，防探针异常时静默放过）
 *   探针守卫      v2 探针 ≥ 50ms 且固定工作量校验位三轮一致；v1 探针 ≥ 50ms 且两次同工作量结果一致
 *   v1 校准比     只打印 + 参考线告警（不判红）
 *   规则检查      ≤ 500ms（2000 对象 / 30 类型阈值）
 *   视口裁剪      ≥ 60%
 * 任一阻断项超出 → 退出码 1，并打印实测值 / 阈值 / 超出比例。
 *
 * 2026-11-14：阈值数值不变，改为「3 轮独立进程取各指标最小值」再判定，以压掉单轮抖动。
 * 2026-12-01（第一步）：布点优化改「同轮校准相对判据」。原绝对阈值 1500ms 只受宿主机单核吞吐影响，
 *   同源码在托管 runner 上 1292–1704 ms 摆动（7 次 CI 里 4 次判红），而比值口径同机型重复性 ≤3.7%。
 * 2026-12-01（第二步，现行）：分母换成与优化器内核同形的 v2 探针，判据 ≤ 2.60（不分 Node 大版本）。
 *   v1 探针是纯标量循环，跨机型残差 18.2%（CI 6.249–7.389），灵敏度只到 1.26–1.59×，1.2× 抓不住；
 *   v2 把 Math.hypot/atan2 与逐格分配这类真正的大头一起量进去后，跨机型残差 3.9%、同机型 0.7%，
 *   于是判据可以收紧到 ×1.2 必红（负控实测 2.755–2.895）。v1 比值降级为只打印 + 参考线告警。
 *   来历与取样见 docs/plans/bench-relative-gate-2026-12-01.md §13。
 *   **硬规矩**：若合法读数超过 2.60，先复核探针与取样（同机型重复性、固定工作量校验位），
 *   **不得放宽 lim**——放宽等于把刚拿到的灵敏度又还回去。
 *   CI=true 时禁止 --no-gate / PERF_NO_GATE（不允许 CI 关闸）。
 *
 * 2026-12-01（v2 探针仪器）：优化器的耗时大头在「每格一次数组字面量分配 + Math.hypot / Math.atan2
 *   + 14×14×12 的候选扫描」，v2 逐项同形复制该内核（140×140 覆盖率格 + 积分图上界剪枝 +
 *   直接复用产物里的 pointInFootprint）。负控 BENCH_SLOW_OPT=k 按「本次真实耗时」等比追加，
 *   保证 k=1.2 真的是 +20%（原先按开跑前一次性基准换算，实际只抬升约 13%）。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const SELF = fileURLToPath(import.meta.url);
const ROUNDS = 3;
/* 每轮的「优化 × 探针」交错配对数：3 轮 × 5 对 = 15 对参与中位数。
   2026-12-01 从 3 提到 5：分母（v2 探针单次约 400–450 ms）比分子（优化约 1 s）短，
   单次读数更容易被负载/GC 抬高，实测出现过「×1.2 负控比值被稀释到 2.433」的假阴性；
   15 对的中位数把这个尾巴压住（判据与工作量口径都不变，只是取样更密）。 */
const PAIRS = 5;

/* ---- 布点优化的相对判据（2026-12-01 二次切换：分母换成同形 v2 探针）----
   绝对耗时判据（≤1500 ms）在托管 runner 上受宿主机机型影响：同一份源码实测 1292.0–1682.8 ms
   （EPYC 9V74 / EPYC 7763 / Xeon 8370C，见 docs/known-issues.md §4.3），快机余量仅 ~13%。
   第一版相对判据（分母 = 纯标量 v1 探针，按 Node 大版本分建 3.6 / 8.6）已消除宿主快慢，
   但残差仍有 18.2%：v1 只量算术吞吐，优化器真正的耗时大头（每格一次数组字面量分配 +
   Math.hypot/Math.atan2 + 候选扫描的访存形态）跨机型差异远大于标量循环。
   分母换成与优化器内核同形的 v2 探针后（140×140 覆盖率格 + 积分图剪枝 + pointInFootprint）：
     本地 Node 26 二十次 2.211–2.450（中位 2.355）；CI Node 20 四样本 2.334–2.425（残差 3.9%，
     同机型重复性 0.7%，对照 v1 同批 18.2% / 2.5%）。Node 20 与 Node 26 已基本重合，
     因此**不分 Node 大版本**，单一判据即可。
   ref = 观测最大 2.45（n=24：本地 20 + CI 4）；lim = 2.60 取「合法上界 2.450」与
   「×1.2 负控实测下界 2.755」的中点，两侧余量约 +6.1% / +6.0%；
   warn = 2.50（超过只告警）。负控 ×1.2 必红（最低合法读数 2.211 × 1.2 = 2.653 > 2.60）。
   统计量 = 「背靠背配对 → 逐对相除 → 中位数 + 剔除偏离 >20%」：一对只隔一次探针调用，
   负载尖峰很难只砸中一边；median/median 作为交叉核对同时打印（两者期望相同）。
   来历与取样见 docs/plans/bench-relative-gate-2026-12-01.md §13。 */
const PROBE_V2_LIMIT = { ref: 2.45, lim: 2.60, warn: 2.50 };
/* v1 探针（纯标量循环）的基准只留作参考线：跨机型残差 18.2%，按 Node 大版本分登，
   比值只打印 + 超过参考线告警，**不再判红**。v1 的绝对耗时仍进 4000ms 兜底。 */
const V1_REFERENCE_BY_NODE = {
  '26': { ref: 2.738, warn: 3.01 },   // i5-11400，五次中位数
  '20': { ref: 7.17, warn: 7.9 }      // CI 七次样本，观测最大 6.824 × 1.05
};
const CALIB_MIN_MS = 50;       // 探针异常判据：探针耗时下限（v1 / v2 共用）
const OPT_FLOOR_MS = 4000;     // 绝对兜底：防探针自身异常（比值失真）时静默放过

/* 父进程只负责「编排 3 轮 + 取最小值 + 判定」；真正测量在 BENCH_CHILD=1 的子进程里。 */
if (process.env.BENCH_CHILD !== '1') runParent();

const html = readFileSync(join(root, 'index.html'), 'utf8');
const srcs = [...html.matchAll(/<script\s+src="([^"]+)"><\/script>/g)].map(m => m[1]);
let code = srcs.map(s => readFileSync(join(root, s), 'utf8')).join('\n');

function makeUniversal() {
  const target = function () {};
  return new Proxy(target, {
    get(t, p) {
      if (p === Symbol.toPrimitive) return () => '';
      if (p === 'then') return undefined;
      if (p === 'measureText') return () => ({ width: 10 });
      if (p === 'getContext') return () => ctxStub;
      if (p === 'getBoundingClientRect') return () => ({ width: 1600, height: 900, top: 0, left: 0, right: 1600, bottom: 900 });
      if (p in t) return t[p];
      return makeUniversal();
    },
    set(t, p, v) { t[p] = v; return true; },
    apply() { return makeUniversal(); },
    construct() { return makeUniversal(); }
  });
}
const ctxStub = makeUniversal();
const elMap = new Map();
const elStub = id => { if (!elMap.has(id)) elMap.set(id, makeUniversal()); return elMap.get(id); };
const lsMap = new Map();
const sandbox = {
  console, Math, JSON, Date, RegExp, Map, Set, Promise, Proxy, Reflect, Symbol,
  ArrayBuffer, DataView, Uint8Array, Uint16Array, Uint32Array, Uint8ClampedArray,
  Float32Array, Float64Array, Int8Array, Int32Array, Array, Object, String, Number,
  Boolean, Error, TypeError, isFinite, isNaN, parseInt, parseFloat, encodeURIComponent,
  decodeURIComponent, escape, unescape, TextEncoder, TextDecoder, Blob, atob, btoa,
  setTimeout, clearTimeout, clearInterval,
  setInterval: (...a) => { const h = setInterval(...a); h.unref?.(); return h; },
  document: {
    getElementById: id => elStub(id),
    createElement: () => makeUniversal(),
    querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {},
    activeElement: null,
    body: elStub('body'), documentElement: elStub('documentElement')
  },
  localStorage: { getItem: k => (lsMap.has(k) ? lsMap.get(k) : null), setItem: (k, v) => lsMap.set(k, String(v)), removeItem: k => lsMap.delete(k), clear: () => lsMap.clear(), key: i => Array.from(lsMap.keys())[i] ?? null, get length() { return lsMap.size; } },
  navigator: {}, URL: { createObjectURL: () => 'blob:stub', revokeObjectURL() {} },
  Image: function () { return makeUniversal(); },
  devicePixelRatio: 1, requestAnimationFrame: () => 0, cancelAnimationFrame() {},
  addEventListener() {}, removeEventListener() {}
};
sandbox.window = sandbox; sandbox.globalThis = sandbox;
vm.createContext(sandbox);

code += `\n;globalThis.__bench = {
  get state(){ return state; },
  resetState(){ state=createInitialState(); resetFrameRef(); return state; },
  baseObject, drawScene, invalidateStatic, visibleWorldRect, objectBounds, boundsIntersect, selectedIds,
  resetFrameRef, worldDims, analyzeCoverage, optimizeCameraPlacement, runRuleCheck, listRules, buildSymbolIndex, parseSvgSymbol,
  doriRows, pointInFootprint
};`;
vm.runInContext(code, sandbox, { filename: 'index.html<scripts>', displayErrors: true });
const api = sandbox.__bench;

/* 2000 个对象：点设备/区域/折线混合，分布在大范围场地上 */
api.resetState();
/* 双槽模型：场地槽承载 2000×1500m 世界域，图片槽为空 */
api.state.background = { kind: 'empty', fileName: '', assetId: '', width: 0, height: 0, origin: [0, 0], metersPerPixel: 0.1, calibrated: false, transform: null };
api.state.site = { id:'site.bench', name:'基准场地', layerId:'layer.default', visible:true, locked:false, annot:{}, style:{}, updatedAt:'',
  kind:'rect', shape:{ type:'rect', x:0, y:0, w:2000, h:1500 } };
api.state.viewport = { zoom: 0.6, panX: 20, panY: 20 };
api.resetFrameRef();
const objs = [];
for (let i = 0; i < 2000; i++) {
  const x = (i * 37) % 1900 + 20, y = (i * 53) % 1400 + 20;
  if (i % 3 === 0) objs.push(api.baseObject('point', 'point.marker', { x, y, name: 'P' + i }));
  else if (i % 3 === 1) objs.push(api.baseObject('rect', 'rect.area', { x, y, width: 4 + (i % 7), height: 3 + (i % 5), name: 'R' + i }));
  else objs.push(api.baseObject('line', 'line.custom', { x, y, points: [[x, y], [x + 6, y], [x + 6, y + 4]], name: 'L' + i }));
}
objs.forEach((o, i) => { o.z = i; });
api.state.objects = objs;
/* 拖拽场景：仅 1 个对象被选中，静态层可命中缓存 */
api.selectedIds.add(objs[1].id);

const W = 1600, H = 900;
const now = () => performance.now();

/* 预热 */
api.invalidateStatic(); api.drawScene(ctxStub, api.state.viewport, W, H, { interactive: true, markerScale: 1 });

/* ---- 同轮校准探针（观测项：只打印，未参与判据）----
   固定计算量 + 固定内存布局 + 零分配，指令组合与布点优化同源（TypedArray 读写 +
   整数/浮点标量运算 + 二维索引运算），用来把「宿主机快慢」从「代码变慢」里分离。
   口径必须是**固定工作量**：曾试「按时长自适应（钉 400 ms）」——校准被钉成常数后，
   比值退化成 opt/400ms，跨机型极差 44.8%（EPYC 9V74 3.28 / 9V45 2.26），归一化失效。
   固定 6000 圈时，同一批数据折算的跨机型差只有 ~6.4%。 */
const CALIB_N = 140;              // 行
const CALIB_M = 140;              // 列
const CALIB_PASS = 6000;          // 固定圈数：各宿主耗时不同才是可比的「固定工作量」
let calibSink = 0;
let spinSink = 0;
/* 缓冲区在模块级一次性分配并复用：每次调用都 new 两个 TypedArray 会把分配与 GC 计入耗时，
   实测导致单对读数极差 33–46%（本机三次），比被测对象本身的抖动还大。 */
const CALIB_W = CALIB_M + 1;
const CALIB_I = new Uint32Array(CALIB_W * (CALIB_N + 1));
const CALIB_G = new Uint8Array(CALIB_N * CALIB_M);
function calibWork(passes) {
  const I = CALIB_I, G = CALIB_G, w = CALIB_W;
  I.fill(0);
  let sum = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let j = 0; j < CALIB_N; j++) {
      let row = 0;
      const base = j * w, next = (j + 1) * w;
      for (let i = 0; i < CALIB_M; i++) {
        const v = ((i * 7 + j * 13 + pass * 29) & 31) < 16 ? 1 : 0;
        row += v;
        I[next + i + 1] = I[base + i + 1] + row;
        G[j * CALIB_M + i] = v;
      }
    }
    for (let k = 0; k < G.length; k += 7) sum += I[k] & 1023;
  }
  return sum;
}
/** 预热一次（JIT + 缓存状态），之后所有计时都在同一工作量上进行 */
function calibWarmup() {
  calibSink = (calibSink + calibWork(CALIB_PASS)) & 1023;
}

/* ---- 同轮校准探针 v2（观测项：只打印，未参与判据）----
   v1 是纯标量循环（整数 + 二维索引 + L1 内工作集），只覆盖「算术吞吐」；
   而布点优化的耗时大头在别处：每格一次 `[px,py]` 数组字面量分配（GC 压力）
   + Math.hypot / Math.atan2（libm，跨机型差异远大于整数乘法）+ 140×140 量级的栅格/
   积分图读写。这就是比值跨机型残差 26.1% 的来源（EPYC 9V74 6.8 / Xeon 8573C 5.4）。
   v2 因此按优化器内核逐项同形复制：14×14 候选网格 × 12 角度 × 覆盖率栅格
   + 积分图上界剪枝（剪掉整个位置的全部角度）+ pointInFootprint 逐格判定（复用产物同一函数，
   连分配的时机与形状都一致）。固定圈数（固定工作量），圈数不随宿主快慢自适应。 */
const PRB_CELLS = 140;                 // 覆盖率格每边（19,600 格，比 analyzeCoverage 默认 6000 格大一档）
const PRB_CAND = 14;                   // 候选网格每边：optimizeCameraPlacement 的 grid 默认值
const PRB_ANG = 12;                    // 角度数：360 / 30
const PRB_STEPS = 5;                   // 每圈最多新增台数：maxAdd 默认值
const PRB_PASS = 1;                    // 固定圈数（≈ 一次 optimizeCameraPlacement 的完整工作量）
const PRB_CELL_M = 14;                 // 每格边长（米）：r/cell ≈ 8.6，与优化器实测 ≈9.3 同量级
const PRB_R = 120;                     // 视距（米）：optimizeCameraPlacement 的 phys 默认值
const PRB_SPAN = PRB_CELLS * PRB_CELL_M;
const PRB_W2 = PRB_CELLS + 1;
/* 缓冲区模块级复用（与 v1 同理：每次调用都 new 会把分配与 GC 计入耗时）；
   积分图的首行/首列永不写入、始终保持分配时的 0，与优化器里「每次 new 一个零矩阵」等价，
   因此不需要额外 fill(0)。逐格的 [px,py] 字面量是**故意保留**的分配压力，见上。 */
const PRB_GRID = new Uint8Array(PRB_CELLS * PRB_CELLS);
const PRB_COV = new Uint8Array(PRB_CELLS * PRB_CELLS);
const PRB_INT = new Uint32Array(PRB_W2 * PRB_W2);
const PRB_POS = new Float64Array((PRB_CAND + 1) * (PRB_CAND + 1) * 2);
let probeSink = 0;
for (let j = 0, k = 0; j <= PRB_CAND; j++) {
  for (let i = 0; i <= PRB_CAND; i++, k += 2) {
    PRB_POS[k] = PRB_SPAN * i / PRB_CAND;
    PRB_POS[k + 1] = PRB_SPAN * j / PRB_CAND;
  }
}
/** 一圈 = 栅格化 + (积分图重建 → 候选扫描 → 落子) × PRB_STEPS；返回值是确定性校验位 */
function probeV2Work(passes) {
  const N = PRB_CELLS, w = PRB_W2, cell = PRB_CELL_M, r = PRB_R;
  const grid = PRB_GRID, cov = PRB_COV, I = PRB_INT, pos = PRB_POS;
  const footprint = api.pointInFootprint;
  const cam = { kind: 'sector', x: 0, y: 0, r, fov: 90, angle: 0 };
  let sink = 0;
  for (let pass = 0; pass < passes; pass++) {
    /* (1) 栅格化：与 analyzeCoverage 同形的「逐格判定 + 写掩码」——0=区内未覆盖 1=已覆盖 2=区外 */
    const seed = pass * 29;
    for (let j = 0, idx = 0; j < N; j++) {
      for (let i = 0; i < N; i++, idx++) {
        const v = (i * 7 + j * 13 + seed) & 31;
        grid[idx] = v < 16 ? 0 : (v < 24 ? 1 : 2);
        cov[idx] = v < 16 ? 0 : (v < 24 ? 1 : 0);
      }
    }
    for (let step = 0; step < PRB_STEPS; step++) {
      /* (2) 积分图重建：「区内且未覆盖」格的二维前缀和（Uint32，逐格 2 读 1 写 + 1 次行累加） */
      for (let j = 0; j < N; j++) {
        let rowSum = 0;
        const base = j * w, next = (j + 1) * w;
        for (let i = 0; i < N; i++) {
          const idx = j * N + i;
          rowSum += (grid[idx] === 0 && cov[idx] === 0) ? 1 : 0;
          I[next + i + 1] = I[base + i + 1] + rowSum;
        }
      }
      /* (3) 候选扫描：先用积分图算「外接圆内未覆盖格数」上界，上界不超过当前最优就整位置跳过；
         否则 12 个角度逐个用 pointInFootprint 判定外接窗口内的格子 */
      let bestGain = 0, bestP = 0, bestAngle = 0;
      for (let p = 0; p < pos.length; p += 2) {
        const x = pos[p], y = pos[p + 1];
        const i0 = Math.max(0, Math.floor((x - r) / cell));
        const i1 = Math.min(N - 1, Math.ceil((x + r) / cell));
        const j0 = Math.max(0, Math.floor((y - r) / cell));
        const j1 = Math.min(N - 1, Math.ceil((y + r) / cell));
        const upper = I[(j1 + 1) * w + (i1 + 1)] - I[j0 * w + (i1 + 1)] - I[(j1 + 1) * w + i0] + I[j0 * w + i0];
        if (upper <= bestGain) continue;
        for (let a = 0; a < PRB_ANG; a++) {
          cam.x = x; cam.y = y; cam.angle = (a * 360) / PRB_ANG;
          let gain = 0;
          for (let j = j0; j <= j1; j++) {
            const py = (j + 0.5) * cell, row = j * N;
            for (let i = i0; i <= i1; i++) {
              const idx = row + i;
              if (grid[idx] !== 0 || cov[idx] !== 0) continue;
              if (!footprint([(i + 0.5) * cell, py], cam)) continue;
              gain++;
            }
          }
          if (gain > bestGain) { bestGain = gain; bestP = p; bestAngle = a; }
        }
      }
      if (bestGain <= 0) break;
      /* (4) 落子：把选中候选实际覆盖到的格子写进覆盖掩码（次数远小于候选扫描） */
      const bx = pos[bestP], by = pos[bestP + 1];
      cam.x = bx; cam.y = by; cam.angle = (bestAngle * 360) / PRB_ANG;
      const bi0 = Math.max(0, Math.floor((bx - r) / cell)), bi1 = Math.min(N - 1, Math.ceil((bx + r) / cell));
      const bj0 = Math.max(0, Math.floor((by - r) / cell)), bj1 = Math.min(N - 1, Math.ceil((by + r) / cell));
      for (let j = bj0; j <= bj1; j++) {
        const py = (j + 0.5) * cell, row = j * N;
        for (let i = bi0; i <= bi1; i++) {
          const idx = row + i;
          if (grid[idx] !== 0 || cov[idx] !== 0) continue;
          if (!footprint([(i + 0.5) * cell, py], cam)) continue;
          cov[idx] = 1;
        }
      }
      sink += bestGain;
    }
    sink += I[w + 1] & 1023;
  }
  return sink;
}
/** 预热一圈（JIT + 分支预测器进入稳态），之后所有计时都在同一工作量上进行 */
function probeV2Warmup() {
  probeSink = (probeSink + probeV2Work(PRB_PASS)) & 1023;
}

function timeSamples(n, fn) {
  const arr = new Float64Array(n);
  for (let i = 0; i < n; i++) { const t0 = now(); fn(i); arr[i] = now() - t0; }
  return arr;
}
function avgOf(arr) { let s = 0; for (const v of arr) s += v; return s / arr.length; }
function pctOf(arr, p) { const a = Array.from(arr).sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(a.length * p))]; }
function timeIt(label, n, fn) { return avgOf(timeSamples(n, fn)); }

/* 1) 重建帧：每次强制静态层失效 */
const rebuildMs = timeIt('rebuild', 10, () => {
  api.invalidateStatic();
  api.drawScene(ctxStub, api.state.viewport, W, H, { interactive: true, markerScale: 1 });
});
/* 2) 缓存帧：静态层命中，只绘制选中对象与动态层 */
const cachedSamples = timeSamples(200, () => {
  api.drawScene(ctxStub, api.state.viewport, W, H, { interactive: true, markerScale: 1 });
});
const cachedMs = avgOf(cachedSamples);
const cachedP50Ms = pctOf(cachedSamples, 0.5);
const cachedP95Ms = pctOf(cachedSamples, 0.95);
const cachedP99Ms = pctOf(cachedSamples, 0.99);
/* 3) 直接全量绘制（导出路径对照） */
const directMs = timeIt('direct', 10, () => {
  api.drawScene(ctxStub, api.state.viewport, W, H, { interactive: false, markerScale: 1.6 });
});
const out = { rebuildMs: +rebuildMs.toFixed(2), cachedMs: +cachedMs.toFixed(2), cachedP50Ms: +cachedP50Ms.toFixed(2), cachedP95Ms: +cachedP95Ms.toFixed(2), cachedP99Ms: +cachedP99Ms.toFixed(2), directMs: +directMs.toFixed(2), objects: 2000 };
/* 4) 视口裁剪：放大到 6 倍后统计实际绘制的对象数 */
const saved = { ...api.state.viewport };
api.state.viewport = { zoom: 6, panX: 100, panY: 100 };
const d = api.worldDims();
const viewRect = api.visibleWorldRect(api.state.viewport, d, W, H);
const drawn = api.state.objects.filter(o => api.boundsIntersect(api.objectBounds(o), viewRect)).length;
out.drawnObjects = drawn;
out.culledRatio = +(1 - drawn / 2000).toFixed(3);
/* 默认视图（zoom 0.6）实际参与绘制的对象数，用于解释重建耗时 */
const viewBase = api.visibleWorldRect(saved, api.worldDims(), W, H);
out.baseDrawn = api.state.objects.filter(o => api.boundsIntersect(api.objectBounds(o), viewBase)).length;
api.state.viewport = saved;

/* 5) 覆盖率分析：1000×1000m 场地 + 30 个摄像头，目标 36000 格 */
api.resetState();
api.state.objects = [api.baseObject('rect', 'rect.area', { x: 0, y: 0, width: 1000, height: 1000 })];
for (let i = 0; i < 30; i++) {
  const gx = ((i % 6) + 0.5) * 1000 / 6, gy = (Math.floor(i / 6) + 0.5) * 1000 / 5;
  api.state.objects.push(api.baseObject('point', 'point.camera', { x: gx, y: gy, phys: 160, angle: (i * 37) % 360 }));
}
const tCov = now();
const cov = api.analyzeCoverage(api.state, { targetCells: 36000 });
out.coverageMs = +(now() - tCov).toFixed(1);
out.coverageRatio = +(cov.ratio * 100).toFixed(1);

/* 5a) 布点优化（D1）：默认 14×14 网格 × 12 角度 × 最多 5 台；取 3 次最小值，防止单次抖动。 */
/* 负控钩子（仅测量用，默认关闭）：BENCH_SLOW_OPT=k 让「布点优化路径」多花 (k-1) 份校准工作，
   用来验证「同轮校准相对判据」能抓出人为拖慢——它不改产物代码，也不影响判据是否生效。 */
{
  const slow = Math.max(1, Number(process.env.BENCH_SLOW_OPT) || 1);
  const times = [];
  const ctimes = [];
  const ratios = [];
  const ptimes = [];
  const v2ratios = [];
  let last = null;
  let lastProbe = 0;
  /* 负控用的空转：按毫秒烧 CPU，用来把「布点优化路径」等比拖慢。
     用独立 sink，避免污染校准探针的校验位（否则负控会被误报成「探针被改写」）。 */
  const spin = (ms) => { const t = now(); while (now() - t < ms) spinSink = (spinSink + 1) & 1023; };
  /* 交错采样：每次量完布点优化，立刻量一次校准探针（同一热稳态、同一进程），
     optimizerMs 仍是「多次取最小」，现行绝对判据的输入口径不变；校准与比值只作观测。 */
  calibWarmup();
  probeV2Warmup();
  const calibPasses = CALIB_PASS;
  const probePasses = PRB_PASS;
  for (let i = 0; i < PAIRS; i++) {
    const t0 = now();
    last = api.optimizeCameraPlacement(api.state);
    /* 负控按「本次真实耗时」等比追加，而不是按开跑前一次性测得的基准：后者会把
       「优化器本身变慢」也算进基准，导致 x1.2 实际只抬升 ~13%，负控强度被稀释。 */
    if (slow > 1) spin((slow - 1) * (now() - t0));
    const opt = now() - t0;
    times.push(opt);
    const t1 = now();
    calibSink = (calibSink + calibWork(calibPasses)) & 1023;
    const cal = now() - t1;
    ctimes.push(cal);
    if (opt > 0 && cal > 0) ratios.push(opt / cal);
    /* v2 探针紧跟 v1 之后：同一热稳态、同一进程，只记录不判定 */
    const t2 = now();
    const rv = probeV2Work(probePasses);
    const prb = now() - t2;
    probeSink = (probeSink + rv) & 1023;
    lastProbe = rv;
    ptimes.push(prb);
    if (opt > 0 && prb > 0) v2ratios.push(opt / prb);
  }
  out.optimizerMs = +Math.min(...times).toFixed(1);
  out.optimizerSuggestions = last.suggestions.length;
  out.optimizerBeforeRatio = +(last.beforeRatio * 100).toFixed(1);
  out.optimizerAfterRatio = +(last.afterRatio * 100).toFixed(1);
  /* 5a-2) 同轮校准读数：比值中位数在父进程跨轮统一算（中位数 + 偏离 20% 剔除） */
  out.calibPasses = calibPasses;
  out.calibMs = +Math.min(...ctimes).toFixed(1);
  out.calibSink = calibSink;
  /* 配对噪声太大（单次优化调用本身就有 ±30% 的窗口抖动），
     所以除了「配对比值」，同时输出两边的原始样本中位数，供父进程算 median/median。 */
  out.optimizerTimesMs = times.map(v => +v.toFixed(1));
  out.calibTimesMs = ctimes.map(v => +v.toFixed(1));
  /* 探针完整性（观测用）：同一工作量两次结果必须相同，且不能退化成 0（被 JIT 折叠） */
  out.calibDeterministic = calibWork(200) === calibWork(200);
  out.optimizerCalibRatios = ratios.map(v => +v.toFixed(3));
  /* 5a-3) v2 探针读数（观测项）：口径与 v1 完全对齐（median/median + 配对剔除），便于横向比较。
     probeV2Sink 是固定工作量校验位——同一份源码在任何机型上都必须是同一个数，
     变了就说明工作量被改（例如某个循环被 JIT 折掉），此时比值不可信。 */
  out.probeV2Passes = probePasses;
  out.probeV2Ms = +Math.min(...ptimes).toFixed(1);
  out.probeV2TimesMs = ptimes.map(v => +v.toFixed(1));
  out.probeV2Sink = lastProbe;
  out.optimizerProbeV2Ratios = v2ratios.map(v => +v.toFixed(3));
}

/* 5b) 大场地：5000×5000m + 30 摄像头，固定目标格数（B-09 验收口径） */
api.resetState();
api.state.objects = [api.baseObject('rect', 'rect.area', { x: 0, y: 0, width: 5000, height: 5000 })];
for (let i = 0; i < 30; i++) {
  const gx = ((i % 6) + 0.5) * 5000 / 6, gy = (Math.floor(i / 6) + 0.5) * 5000 / 5;
  api.state.objects.push(api.baseObject('point', 'point.camera', { x: gx, y: gy, phys: 800, angle: (i * 37) % 360 }));
}
const tBig = now();
const covBig = api.analyzeCoverage(api.state);
out.coverageBigMs = +(now() - tBig).toFixed(1);
out.coverageBigCells = covBig.gridCells;
out.coverageBigRatio = +(covBig.ratio * 100).toFixed(1);

/* 5c) 缩放无关性：同一图纸在 4 个缩放级别下的覆盖率差异（B-09 验收 ≤1 个百分点） */
api.resetState();
api.state.objects = [api.baseObject('rect', 'rect.area', { x: 0, y: 0, width: 1000, height: 1000 })];
for (let i = 0; i < 30; i++) {
  const gx = ((i % 6) + 0.5) * 1000 / 6, gy = (Math.floor(i / 6) + 0.5) * 1000 / 5;
  api.state.objects.push(api.baseObject('point', 'point.camera', { x: gx, y: gy, phys: 160, angle: (i * 37) % 360 }));
}
const zoomRatios = [0.25, 1, 4, 16].map(z => {
  api.state.viewport = Object.assign({}, api.state.viewport, { zoom: z });
  return api.analyzeCoverage(api.state).ratio;
});
out.coverageZoomSpreadPp = +((Math.max(...zoomRatios) - Math.min(...zoomRatios)) * 100).toFixed(2);
out.coverageZoomRatios = zoomRatios.map(r => +(r * 100).toFixed(2));

/* 6) C-05 规则检查：2000 对象 + 30 类型阈值（site 2000×1500）
 *    默认 minX 扫描线；--brute 额外跑一次全量两两对照（慢，仅供记录收益） */
{
  api.resetState();
  api.state.site = { id:'site.bench.rules', name:'规则基准场地', layerId:'layer.default', visible:true, locked:false,
    annot:{}, style:{}, updatedAt:'', kind:'rect', shape:{ type:'rect', x:0, y:0, w:2000, h:1500 } };
  const ruleTypes = [];
  for (let i = 0; i < 30; i++) {
    const id = 'bench.ruletype' + i;
    ruleTypes.push(id);
    api.state.objectTypes.push({ id, kind:'point', name:'规则类型' + i, color:'#334155', icon:'custom', builtin:false, scaleShape:'none' });
  }
  const ruleObjs = [];
  for (let i = 0; i < 2000; i++) {
    const x = (i * 37) % 1900 + 20, y = (i * 53) % 1400 + 20;
    const typeId = ruleTypes[i % 30];
    if (i % 3 === 0) ruleObjs.push(api.baseObject('point', typeId, { x, y, name: 'RP' + i }));
    else if (i % 3 === 1) ruleObjs.push(api.baseObject('rect', typeId, { x, y, width: 4 + (i % 7), height: 3 + (i % 5), name: 'RR' + i }));
    else ruleObjs.push(api.baseObject('line', typeId, { x, y, points: [[x, y], [x + 6, y], [x + 6, y + 4]], name: 'RL' + i }));
  }
  ruleObjs.forEach((o, i) => { o.z = i; });
  api.state.objects = ruleObjs;
  ruleTypes.forEach((id, i) => { api.state.rules.spacing.types[id] = 1 + (i % 5) * 0.5; });
  const ruleSamples = timeSamples(5, () => { api.runRuleCheck(); });
  const ruleMs = pctOf(ruleSamples, 0.5);
  const ruleRes = api.runRuleCheck();
  out.ruleCheckMs = +ruleMs.toFixed(1);
  out.ruleObjects = ruleRes.stats.objects;
  out.ruleFloors = ruleRes.stats.floors;
  out.rulePairs = ruleRes.stats.pairs;
  out.ruleTheoretical = ruleRes.stats.theoretical;
  out.rulePairRatio = +(ruleRes.stats.theoretical ? ruleRes.stats.pairs / ruleRes.stats.theoretical : 0).toFixed(4);
  out.ruleViolations = ruleRes.violations.length;
  out.ruleTypeCount = ruleTypes.length;
  out.rulePerRuleMs = Object.keys(ruleRes.perRule).map(id => `${id}:${ruleRes.perRule[id].ms}`).join(' ');
  if (process.argv.includes('--brute')) {
    const tBrute = now();
    const bruteRes = api.runRuleCheck({ mode: 'brute' });
    out.ruleCheckBruteMs = +(now() - tBrute).toFixed(1);
    out.ruleBrutePairs = bruteRes.stats.pairs;
    out.ruleBruteViolations = bruteRes.violations.length;
  }
}

/* 7) C-04 符号渲染：单页 500 个符号图元 + 符号库索引加载耗时 */
{
  api.resetState();
  api.state.background = { kind: 'empty', fileName: '', assetId: '', width: 0, height: 0, origin: [0, 0], metersPerPixel: 0.1, calibrated: false, transform: null };
  api.state.site = { id:'site.bench.sym', name:'符号基准场地', layerId:'layer.default', visible:true, locked:false,
    annot:{}, style:{}, updatedAt:'', kind:'rect', shape:{ type:'rect', x:0, y:0, w:1000, h:800 } };
  api.state.viewport = { zoom: 0.8, panX: 10, panY: 10 };
  const symIds = ['sym.camera_gun','sym.smoke','sym.barrier','sym.switch','sym.card_reader','sym.elevator'];
  const symObjs = [];
  for (let i = 0; i < 500; i++) {
    symObjs.push(api.baseObject('point', symIds[i % symIds.length], {
      x: (i * 41) % 960 + 20, y: (i * 59) % 760 + 20,
      angle: (i * 13) % 360, phys: (i % 10 === 0) ? (1 + i % 3) : 0, name: 'SYM' + i
    }));
  }
  symObjs.forEach((o, i) => { o.z = i; });
  api.state.objects = symObjs;
  api.resetFrameRef();
  const symRebuildMs = timeIt('sym-rebuild', 10, () => {
    api.invalidateStatic();
    api.drawScene(ctxStub, api.state.viewport, W, H, { interactive: true, markerScale: 1 });
  });
  const symCachedSamples = timeSamples(100, () => {
    api.drawScene(ctxStub, api.state.viewport, W, H, { interactive: true, markerScale: 1 });
  });
  const symDirectMs = timeIt('sym-direct', 10, () => {
    api.drawScene(ctxStub, api.state.viewport, W, H, { interactive: false, markerScale: 1.6 });
  });
  const loadSamples = timeSamples(200, () => { api.buildSymbolIndex(); });
  out.symbolObjects = 500;
  out.symbolRebuildMs = +symRebuildMs.toFixed(2);
  out.symbolCachedMs = +avgOf(symCachedSamples).toFixed(2);
  out.symbolDirectMs = +symDirectMs.toFixed(2);
  out.symbolLoadMs = +avgOf(loadSamples).toFixed(3);
  out.symbolLibraryCount = api.buildSymbolIndex().length;
}

/* 8) SVG 符号导入极限：199 路径 / 总字节贴近 64 KB（安全上限内的可达最坏组合）
 *    SVG_ELEMENTS=200 会把根 <svg> 计入，因此 path 元素有效上限是 199（实测边界）。
 *    另测「200 × 5000 字符」超限样本：该组合约 1 MB，会被 64 KB 上限结构性拒绝，
 *    只验证快速失败，不设耗时门禁。 */
{
  const svgHead = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">';
  const svgTail = '</svg>';
  const pathBody = 'M0 0' + 'h1v1'.repeat(74); /* 单条 300 字符 */
  const reachable = svgHead + Array(199).fill('<path d="' + pathBody + '"/>').join('') + svgTail;
  const overPath = 'M0 0' + 'h1v1'.repeat(1249); /* 单条 5000 字符 */
  const overLimit = svgHead + Array(200).fill('<path d="' + overPath + '"/>').join('') + svgTail;

  const reachableSamples = timeSamples(20, () => { api.parseSvgSymbol(reachable); });
  let rejectSamples = [];
  let rejectError = '';
  for (let i = 0; i < 20; i++) {
    const t0 = now();
    try { api.parseSvgSymbol(overLimit); } catch (e) { rejectError = String(e && e.message || e); }
    rejectSamples.push(now() - t0);
  }
  out.svgImportPaths = 199;
  out.svgImportReachableBytes = reachable.length;
  out.svgImportReachableMs = +avgOf(reachableSamples).toFixed(3);
  out.svgRejectBytes = overLimit.length;
  out.svgRejectMs = +avgOf(rejectSamples).toFixed(3);
  out.svgRejectContains64KB = /64 KB/i.test(rejectError);
  if (!out.svgRejectContains64KB) console.error('❌ SVG 超限样本未按 64 KB 上限拒绝：' + rejectError);
}

/* 9) P3-A DORI：200 相机场景。DORI 不进入 analyzeCoverage 的栅格路径，面板渲染（doriRows）
 *    才是增量成本，因此覆盖率与 doriRows 分开测，不能用一个数字含糊带过。
 *    A 组仅 phys/angle；B 组追加 props.camResPx=1920 / props.camFov=90。各 5 次取中位数。 */
{
  const buildDoriScene = (withDori) => {
    api.resetState();
    api.state.site = { id: 'site.bench.dori', name: 'DORI 基准场地', layerId: 'layer.default', visible: true, locked: false,
      annot: {}, style: {}, updatedAt: '', kind: 'rect', shape: { type: 'rect', x: 0, y: 0, w: 2000, h: 2000 } };
    const objs = [api.baseObject('rect', 'rect.area', { x: 0, y: 0, width: 2000, height: 2000 })];
    for (let i = 0; i < 200; i++) {
      const gx = ((i % 20) + 0.5) * 100, gy = (Math.floor(i / 20) + 0.5) * 100;
      const o = api.baseObject('point', 'point.camera', { x: gx, y: gy, phys: 80, angle: (i * 37) % 360, name: 'C' + i });
      if (withDori) o.props = Object.assign({}, o.props, { camResPx: 1920, camFov: 90 });
      objs.push(o);
    }
    api.state.objects = objs;
    return objs;
  };
  const median = arr => arr.slice().sort((a, b) => a - b)[Math.floor(arr.length / 2)];
  const runCoverage = () => {
    const t0 = now();
    api.analyzeCoverage(api.state, { targetCells: 36000 });
    return now() - t0;
  };
  /* 交替顺序采样：A/B 两组各自预热后交替测量，抵消「后测更快」的 JIT/缓存顺序偏差 */
  buildDoriScene(false); runCoverage();
  buildDoriScene(true); runCoverage();
  const samplesA = [], samplesB = [];
  for (let i = 0; i < 5; i++) {
    if (i % 2 === 0) {
      buildDoriScene(false); samplesA.push(runCoverage());
      buildDoriScene(true); samplesB.push(runCoverage());
    } else {
      buildDoriScene(true); samplesB.push(runCoverage());
      buildDoriScene(false); samplesA.push(runCoverage());
    }
  }
  const objsWithDori = buildDoriScene(true);
  const dori200CoverageMs = median(samplesA);
  const dori200CoverageBMs = median(samplesB);
  const dori200RowsMs = pctOf(timeSamples(100, () => { for (const o of objsWithDori) api.doriRows(o); }), 0.5);
  out.dori200CoverageMs = +dori200CoverageMs.toFixed(1);
  out.dori200CoverageBMs = +dori200CoverageBMs.toFixed(1);
  out.dori200CoverageDeltaPct = +(dori200CoverageMs ? ((dori200CoverageBMs - dori200CoverageMs) / dori200CoverageMs) * 100 : 0).toFixed(1);
  out.dori200RowsMs = +dori200RowsMs.toFixed(2);
  out.dori200RowsFilled = objsWithDori.filter(o => {
    const r = api.doriRows(o);
    return r && r.levels.every(v => v > 0);
  }).length;
}

out.heapUsedMB = +(process.memoryUsage().heapUsed / 1048576).toFixed(2);

/* 子进程只输出本轮 JSON；3 轮编排、取最小值与判定都在父进程完成。 */
process.stdout.write(JSON.stringify(out) + '\n');

/* ————————————————— 父进程：3 轮取最小值 + 判定 ————————————————— */

function mergeMin(rounds) {
  /* 计时类指标取多轮最小值；确定性计数取第一轮（不让「最小值」掩盖违规数上升）。 */
  const MIN_FIELDS = new Set([
    'rebuildMs', 'cachedMs', 'cachedP50Ms', 'cachedP95Ms', 'cachedP99Ms', 'directMs',
    'coverageMs', 'coverageBigMs', 'ruleCheckMs', 'symbolRebuildMs', 'symbolCachedMs',
    'symbolDirectMs', 'symbolLoadMs', 'svgImportReachableMs', 'svgRejectMs',
    'dori200CoverageMs', 'dori200CoverageBMs', 'dori200RowsMs', 'heapUsedMB',
    'coverageZoomSpreadPp', 'dori200CoverageDeltaPct', 'coverageRatio', 'coverageBigRatio',
    'culledRatio', 'rulePairRatio'
  ]);
  const merged = { ...rounds[0] };
  for (const k of Object.keys(merged)) {
    if (!MIN_FIELDS.has(k)) continue;
    const nums = rounds.map(r => r[k]).filter(v => typeof v === 'number' && Number.isFinite(v));
    if (nums.length) merged[k] = Math.min(...nums);
  }
  /* 缩放无关性取「离散度最小」那一轮的整组比例，逐元素取最小会破坏比值语义 */
  const best = rounds.reduce((a, b) => (Math.abs(a.coverageZoomSpreadPp) <= Math.abs(b.coverageZoomSpreadPp) ? a : b));
  merged.coverageZoomRatios = best.coverageZoomRatios;
  return merged;
}

function hostInfo() {
  const cpus = os.cpus();
  return `Node ${process.version} / ${((cpus[0] && cpus[0].model) || '未知 CPU').trim()} / ${cpus.length} 逻辑核 / ${process.platform}`;
}

function gateList(out) {
  return [
    { name: '缓存帧平均', value: out.cachedMs, limit: 8, op: '≤', unit: 'ms' },
    { name: '缓存帧 P95', value: out.cachedP95Ms, limit: 3, op: '≤', unit: 'ms' },
    { name: '静态层重建', value: out.rebuildMs, limit: 60, op: '≤', unit: 'ms' },
    { name: '直接全量帧', value: out.directMs, limit: 60, op: '≤', unit: 'ms' },
    { name: 'heapUsed', value: out.heapUsedMB, limit: 64, op: '≤', unit: 'MB' },
    { name: '覆盖率分析', value: out.coverageMs, limit: 300, op: '≤', unit: 'ms' },
    { name: '布点优化/探针v2比(14×14×12 ÷ 同形探针)', value: out.optimizerProbeV2Ratio, limit: PROBE_V2_LIMIT.lim, op: '≤', unit: '' },
    { name: '布点优化兜底(绝对值)', value: out.optimizerMs, limit: OPT_FLOOR_MS, op: '≤', unit: 'ms' },
    { name: '大场地覆盖率分析', value: out.coverageBigMs, limit: 300, op: '≤', unit: 'ms' },
    { name: '覆盖率缩放差异', value: out.coverageZoomSpreadPp, limit: 1, op: '≤', unit: 'pp' },
    { name: '规则检查(2000对象/30类型)', value: out.ruleCheckMs, limit: 500, op: '≤', unit: 'ms' },
    { name: '符号渲染(500图元直接帧)', value: out.symbolDirectMs, limit: 60, op: '≤', unit: 'ms' },
    { name: '符号库索引加载', value: out.symbolLoadMs, limit: 10, op: '≤', unit: 'ms' },
    { name: 'SVG 导入(199路径/≤64KB)', value: out.svgImportReachableMs, limit: 50, op: '≤', unit: 'ms' },
    { name: '视口裁剪率', value: out.culledRatio, limit: 0.6, op: '≥', unit: '' }
  ];
}

function printHuman(out, rounds) {
  console.log(`渲染基准（2000 对象 / 1600×900，${rounds.length} 轮独立进程取最小值）`);
  console.log(`  环境：${hostInfo()}`);
  rounds.forEach((r, i) => {
    console.log(`  第 ${i + 1} 轮：重建 ${r.rebuildMs} / 缓存 P95 ${r.cachedP95Ms} / 直接 ${r.directMs} / heap ${r.heapUsedMB} MB / 覆盖率 ${r.coverageMs} / 规则 ${r.ruleCheckMs} / 符号 ${r.symbolDirectMs} / SVG ${r.svgImportReachableMs}`);
  });
  console.log(`  采用（各计时项取最小）：重建 ${out.rebuildMs} / 缓存 P95 ${out.cachedP95Ms} / 直接 ${out.directMs} / heap ${out.heapUsedMB} MB`);
  console.log(`  静态层重建：${out.rebuildMs} ms/帧（对象增删改时触发）`);
  console.log(`  缓存命中帧：${out.cachedMs} ms/帧（P50 ${out.cachedP50Ms} / P95 ${out.cachedP95Ms} / P99 ${out.cachedP99Ms} ms）`);
  console.log(`  直接全量帧：${out.directMs} ms/帧（导出/打印对照）`);
  console.log(`  堆内存 heapUsed：${out.heapUsedMB} MB`);
  console.log(`  视口裁剪：放大 6 倍时绘制 ${out.drawnObjects} / 2000 个对象（裁剪 ${(out.culledRatio * 100).toFixed(1)}%）`);
  console.log(`  默认视图绘制对象：${out.baseDrawn} / 2000`);
  console.log(`  覆盖率分析：1000×1000m + 30 摄像头 ${out.coverageMs} ms（覆盖率 ${out.coverageRatio}%，目标 < 300ms）`);
  console.log(`  布点优化：默认 14×14 网格 × 12 角度 ${out.optimizerMs} ms（建议 ${out.optimizerSuggestions} 台，覆盖率 ${out.optimizerBeforeRatio}% → ${out.optimizerAfterRatio}%；兜底 ≤ ${OPT_FLOOR_MS}ms）`);
  console.log(`  布点优化/探针 v2 比（**本门禁判据**）：${out.optimizerProbeV2Ratio}【逐对相除后取中位数，${out.optimizerProbeV2Dropped} 个偏离 >20% 样本已剔除，保留极差 ${out.optimizerProbeV2SpreadPct}%】` +
    `；交叉核对 median/median ${out.optimizerProbeV2MediansRatio}（opt ${out.optimizerMedianMs} ms / probe ${out.probeV2MedianMs} ms）` +
    `；探针最小 ${out.probeV2Ms} ms / 固定工作量校验位 ${out.probeV2Sink}${out.probeV2Deterministic ? '（三轮一致）' : '（三轮不一致）'}`);
  console.log(`  归一化：R_REF = ${PROBE_V2_LIMIT.ref}（不分 Node 大版本）→ 本次 ${out.probeV2Normalized}×`
    + `（判据 ${PROBE_V2_LIMIT.lim}，参考线 ${PROBE_V2_LIMIT.warn}；合法读数超过判据时先复核探针与取样，不得放宽 lim）`);
  console.log(`  v1 校准比（只打印 / 不判红）：${out.optimizerCalibMediansRatio}【median/median：opt ${out.optimizerMedianMs} ms / calib ${out.calibMedianMs} ms】` +
    `；配对比值中位数 ${out.optimizerCalibMedian}（原始 ${out.optimizerCalibRawMedian}，剔除 ${out.optimizerCalibDropped} 个偏离 >20% 的样本，保留极差 ${out.optimizerCalibSpreadPct}%）` +
    `；校准 ${out.calibPasses} 圈 / 最小 ${out.calibMsMin} ms，确定性 ${out.calibDeterministic ? '是' : '否'}`
    + (out.v1Reference ? `；参考线 Node ${out.nodeMajor} = ${out.v1Reference.warn}` : '；该 Node 大版本未登记参考线'));
  console.log(`  探针 v2 内核（与布点优化同形：14×14 候选 × 12 角度 × 140×140 格 + 积分图剪枝 + pointInFootprint）：`
    + `${out.probeV2Passes} 圈，最小 ${out.probeV2Ms} ms；比值按「背靠背配对后逐对相除」统计，负载尖峰很难只砸中一边`);
  console.log(`  大场地覆盖率：5000×5000m + 30 摄像头 ${out.coverageBigMs} ms（${out.coverageBigCells} 格，覆盖率 ${out.coverageBigRatio}%，目标 < 300ms）`);
  console.log(`  缩放无关性：zoom 0.25/1/4/16 覆盖率 ${out.coverageZoomRatios.join(' / ')}%，差异 ${out.coverageZoomSpreadPp} 个百分点（目标 ≤ 1）`);
  console.log(`  规则检查：2000 对象 / ${out.ruleTypeCount} 类型阈值 ${out.ruleCheckMs} ms（候选对 ${out.rulePairs} / 理论 ${out.ruleTheoretical}，${(out.rulePairRatio * 100).toFixed(2)}%，违规 ${out.ruleViolations} 条，目标 ≤ 500ms）`);
  console.log(`  规则分项：${out.rulePerRuleMs} ms`);
  if (out.ruleCheckBruteMs !== undefined) {
    console.log(`  规则全量对照（--brute）：${out.ruleCheckBruteMs} ms，候选对 ${out.ruleBrutePairs}（扫描线加速 ${(out.ruleCheckBruteMs / out.ruleCheckMs).toFixed(1)}×）`);
  }
  console.log(`  符号渲染：${out.symbolObjects} 个符号点 重建 ${out.symbolRebuildMs} ms / 缓存帧 ${out.symbolCachedMs} ms / 直接帧 ${out.symbolDirectMs} ms（目标 ≤ 60ms）`);
  console.log(`  符号库加载：索引构建 ${out.symbolLoadMs} ms（${out.symbolLibraryCount} 个图元，目标 ≤ 10ms）`);
  console.log(`  SVG 导入：199 路径（元素上限 200 含根节点）/ ${out.svgImportReachableBytes} 字节 ${out.svgImportReachableMs} ms（安全上限内可达最坏组合）`);
  console.log(`  SVG 超限拒绝：200 路径 × 5000 字符 / ${out.svgRejectBytes} 字节 ${out.svgRejectMs} ms（快失败，不设耗时门禁）`);
  console.log(`  DORI 200 相机：覆盖率 A 组 ${out.dori200CoverageMs} ms / B 组 ${out.dori200CoverageBMs} ms（差异 ${out.dori200CoverageDeltaPct}%），doriRows ${out.dori200RowsMs} ms（${out.dori200RowsFilled}/200 行四级齐全）`);
}

function runParent() {
  const brute = process.argv.includes('--brute');
  const wantJson = process.argv.includes('--json');
  const noGate = process.argv.includes('--no-gate') || process.env.PERF_NO_GATE === '1';
  if (process.env.CI && noGate) {
    console.error('❌ CI 环境不允许关闭性能门禁（--no-gate / PERF_NO_GATE）');
    process.exit(1);
  }
  const rounds = [];
  for (let i = 0; i < ROUNDS; i++) {
    const args = [SELF, '--json', '--no-gate'];
    if (brute) args.push('--brute');
    const r = spawnSync(process.execPath, args, {
      encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, BENCH_CHILD: '1' }
    });
    if (r.status !== 0) {
      console.error(`❌ 第 ${i + 1} 轮基准子进程失败（exit ${r.status}）`);
      if (r.stderr) console.error(r.stderr.trim());
      process.exit(1);
    }
    try { rounds.push(JSON.parse(r.stdout.trim().split('\n').pop())); }
    catch (e) { console.error(`❌ 第 ${i + 1} 轮输出无法解析：${e.message}`); process.exit(1); }
  }
  const out = mergeMin(rounds);
  out.node = process.version;
  out.cpu = hostInfo();
  out.rounds = rounds;
  out.adopted = 'min';
  /* 同轮校准比（观测项）：每轮内部是「优化 ×PAIRS 与校准 ×PAIRS 交错采样」；
     父进程把 3 轮的所有配对比值汇总成一个池子（PAIRS×3 个），
     统计量 = 「中位数 + 偏离中位数 >20% 的样本剔除后再取中位数」：
     单对读数受调度干扰会偏离几十个百分点（CI 实测池内极差 53.5%），
     直接取中位数仍会被半边噪声拖动，剔除后再取中位数可把干扰挡在外面。 */
  const medianOf = (arr) => {
    const s = [...arr].sort((a, b) => a - b);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  };
  const pooled = rounds.flatMap(r => r.optimizerCalibRatios || []).filter(Number.isFinite);
  if (pooled.length) {
    const raw = medianOf(pooled);
    const kept = pooled.filter(v => Math.abs(v / raw - 1) <= 0.2);
    const robust = kept.length >= 3 ? medianOf(kept) : raw;
    out.optimizerCalibMedian = +robust.toFixed(3);
    out.optimizerCalibRawMedian = +raw.toFixed(3);
    out.optimizerCalibDropped = pooled.length - kept.length;
    out.optimizerCalibMin = +Math.min(...pooled).toFixed(3);
    out.optimizerCalibMax = +Math.max(...pooled).toFixed(3);
    const kMin = Math.min(...(kept.length ? kept : pooled)), kMax = Math.max(...(kept.length ? kept : pooled));
    out.optimizerCalibSpreadPct = +(((kMax / kMin) - 1) * 100).toFixed(1);
    out.optimizerCalibRatio = out.optimizerCalibMedian;
  }
  /* 主统计量：median(优化样本) ÷ median(校准样本)。
     交错采样下两者共享同一个「慢窗口」，取各自中位数再相除，比逐对相除稳健得多
     （逐对相除时，任一次调用的窗口抖动都会直接进比值）。 */
  const optAll = rounds.flatMap(r => r.optimizerTimesMs || []).filter(Number.isFinite);
  const calAll = rounds.flatMap(r => r.calibTimesMs || []).filter(Number.isFinite);
  if (optAll.length && calAll.length) {
    const oMed = medianOf(optAll), cMed = medianOf(calAll);
    if (cMed > 0) {
      out.optimizerCalibMediansRatio = +(oMed / cMed).toFixed(3);
      out.optimizerMedianMs = +oMed.toFixed(1);
      out.calibMedianMs = +cMed.toFixed(1);
      out.optimizerCalibRatio = out.optimizerCalibMediansRatio;
    }
  }
  out.calibPasses = rounds[0] && rounds[0].calibPasses;
  out.calibDeterministic = rounds.every(r => r.calibDeterministic);
  /* v2 探针（观测项）：统计口径与 v1 完全一致，才谈得上横向比较哪一版残差更小 */
  const prbAll = rounds.flatMap(r => r.probeV2TimesMs || []).filter(Number.isFinite);
  if (optAll.length && prbAll.length) {
    const pMed = medianOf(prbAll);
    if (pMed > 0) {
      out.optimizerProbeV2MediansRatio = +(medianOf(optAll) / pMed).toFixed(3);
      out.probeV2MedianMs = +pMed.toFixed(1);
    }
  }
  /* 主统计量 v2：逐对相除后取「中位数 + 偏离 >20% 剔除」。
     交错采样里一对是背靠背（约 1.4 s 窗口），负载尖峰很难只砸中其中一边；
     而 median/median 是两次独立的 15 样本中位数相除，实测同一次负载下会一起被抬高且幅度不一致
     （本机实测合法读数 median/median 曾到 2.588，配对比值只有 2.361）。两者期望相同，
     所以判据数值（2.45 / 2.60）不受影响，只是把估计量换成抗负载尾巴的那个。 */
  const v2pooled = rounds.flatMap(r => r.optimizerProbeV2Ratios || []).filter(Number.isFinite);
  if (v2pooled.length) {
    const raw = medianOf(v2pooled);
    const kept = v2pooled.filter(v => Math.abs(v / raw - 1) <= 0.2);
    out.optimizerProbeV2Ratio = +(kept.length >= 3 ? medianOf(kept) : raw).toFixed(3);
    out.optimizerProbeV2RawMedian = +raw.toFixed(3);
    out.optimizerProbeV2Dropped = v2pooled.length - kept.length;
    const kMin = Math.min(...(kept.length ? kept : v2pooled)), kMax = Math.max(...(kept.length ? kept : v2pooled));
    out.optimizerProbeV2SpreadPct = +(((kMax / kMin) - 1) * 100).toFixed(1);
  }
  out.probeV2Passes = rounds[0] && rounds[0].probeV2Passes;
  out.probeV2Ms = +Math.min(...rounds.map(r => r.probeV2Ms)).toFixed(1);
  /* 固定工作量校验：三轮（三个独立进程）的校验位必须完全一致 */
  out.probeV2Sink = rounds[0] && rounds[0].probeV2Sink;
  out.probeV2Deterministic = rounds.every(r => r.probeV2Sink === out.probeV2Sink);
  /* 判据：v2 比值 ≤ PROBE_V2_LIMIT.lim，不分 Node 大版本；v1 比值按 Node 大版本取参考线（只告警） */
  out.nodeMajor = process.versions.node.split('.')[0];
  out.probeV2Limit = PROBE_V2_LIMIT;
  out.probeV2Normalized = Number.isFinite(out.optimizerProbeV2Ratio)
    ? +(out.optimizerProbeV2Ratio / PROBE_V2_LIMIT.ref).toFixed(3)
    : null;
  out.v1Reference = Object.prototype.hasOwnProperty.call(V1_REFERENCE_BY_NODE, out.nodeMajor)
    ? V1_REFERENCE_BY_NODE[out.nodeMajor]
    : null;
  out.calibMsMin = +Math.min(...rounds.map(r => r.calibMs)).toFixed(1);
  out.optimizerCalibRatios = rounds.map(r => (r.optimizerCalibRatios || []).map(v => +v.toFixed(3)));

  if (wantJson) console.log(JSON.stringify(out));
  else printHuman(out, rounds);

  if (noGate) process.exit(0);
  const failed = [];
  if (!out.svgRejectContains64KB) failed.push('❌ SVG 超限样本未被 64 KB 上限拒绝（安全边界失效）');
  /* 探针守卫：v2 探针已是判据的分母，耗时崩塌 / 固定工作量被改（校验位不一致）必须判红，
     否则比值会失真成「看起来很快」而静默放过。v1 只打印，守卫保留但降为告警。 */
  if (!(out.probeV2Ms >= CALIB_MIN_MS) || out.probeV2Deterministic === false) {
    failed.push(`❌ v2 探针失效：probe ${out.probeV2Ms} ms / 固定工作量校验位 ${out.probeV2Sink}`
      + `${out.probeV2Deterministic ? '（三轮一致）' : '（三轮不一致）'}（比值判据不可信）`);
  }
  if (!Number.isFinite(out.optimizerProbeV2Ratio)) {
    failed.push('❌ 布点优化/探针 v2 比缺失（探针未运行）');
  }
  if (!(out.calibMsMin >= CALIB_MIN_MS) || out.calibDeterministic === false) {
    console.warn(`⚠️  v1 校准探针异常：calib ${out.calibMsMin} ms / 确定性 ${out.calibDeterministic ? '是' : '否'}`
      + '（该比值已不判红，仅提示参考线读数可能失真）');
  }
  if (Number.isFinite(out.optimizerCalibMediansRatio)) {
    if (!out.v1Reference) {
      console.warn(`⚠️  Node ${out.nodeMajor} 的 v1 参考线未登记（v1 比值只打印，不判定）`);
    } else if (out.optimizerCalibMediansRatio > out.v1Reference.warn) {
      console.warn(`⚠️  v1 校准比 ${out.optimizerCalibMediansRatio} > 参考线 ${out.v1Reference.warn}（仅告警，判据看 v2 探针比 ${PROBE_V2_LIMIT.lim}）`);
    }
  }
  if (Number.isFinite(out.optimizerProbeV2Ratio)
    && out.optimizerProbeV2Ratio > PROBE_V2_LIMIT.warn
    && out.optimizerProbeV2Ratio <= PROBE_V2_LIMIT.lim) {
    console.warn(`⚠️  布点优化/探针 v2 比 ${out.optimizerProbeV2Ratio} > 参考线 ${PROBE_V2_LIMIT.warn}`
      + `（判红线 ${PROBE_V2_LIMIT.lim}，仅告警不阻断；若后续合法读数反复贴近或超过判红线，先复核探针与取样，不得放宽 lim）`);
  }
  for (const g of gateList(out)) {
    const bad = g.op === '≤' ? g.value > g.limit : g.value < g.limit;
    if (bad) {
      const ratio = g.op === '≤'
        ? `超出 ${(((g.value / g.limit) - 1) * 100).toFixed(1)}%`
        : `低于阈值 ${((1 - g.value / g.limit) * 100).toFixed(1)}%`;
      failed.push(`❌ ${g.name}：实测 ${g.value}${g.unit} ${g.op} 阈值 ${g.limit}${g.unit}（${ratio}）`);
    }
  }
  if (out.cachedP99Ms > 10) {
    console.warn(`⚠️  缓存帧 P99 告警：${out.cachedP99Ms} ms > 10 ms（仅告警，不阻断）`);
  }
  if (failed.length) {
    failed.forEach(f => console.error(f));
    console.error(`[bench] 门禁失败，主机快照：${hostInfo()} / 空闲内存 ${(os.freemem() / 1073741824).toFixed(1)}GB`);
    process.exit(1);
  }
  /* --json 模式下 stdout 必须只有一行 JSON，成功摘要只在人类可读模式打印 */
  if (!wantJson) console.log(`✅ 渲染基准通过（3 轮取最小）：缓存帧 avg ${out.cachedMs} ms ≤ 8 ms / P95 ${out.cachedP95Ms} ms ≤ 3 ms，重建 ${out.rebuildMs} ms ≤ 60 ms，heapUsed ${out.heapUsedMB} MB ≤ 64 MB，裁剪 ${(out.culledRatio * 100).toFixed(1)}% ≥ 60%，覆盖率 ${out.coverageMs} ms ≤ 300 ms，大场地覆盖率 ${out.coverageBigMs} ms ≤ 300 ms，缩放差异 ${out.coverageZoomSpreadPp}pp ≤ 1pp，SVG 导入 ${out.svgImportReachableMs} ms ≤ 50 ms`);
  process.exit(0);
}
