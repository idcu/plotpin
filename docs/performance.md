# 性能与基线（performance）

> **读者**：做渲染/数据重构、判断「这次改动有没有变慢」的开发者。
> **回答**：两套口径怎么测、阈值在哪、历史读数是多少、当前已知热点有哪些、哪些结论不能外推。
> **不回答**：门禁整体结构见 [engineering](engineering.md)，测试分层见 [testing](testing.md)。
> **口径**：本文读数是**带日期的快照**，不是当前承诺；复跑命令见 §2。阈值唯一来源是 `scripts/bench.mjs` 的 `gateList()` 与 `tests/perf/*.perf.mjs` 的 `GATES` 常量，本文只摘录。
> **铁律**：Node 桩数据不得冒充浏览器数据；SwiftShader 数据不得冒充真实 GPU；同机双标签不得冒充双设备。
> **本轮（2026-11-30，基线 `dcdf8a3` + 工作树 T-01～T-14）已跑完整 `perf-browser` 基线**：`node scripts/perf-browser.mjs` 19 passed / 0 failed / 1.7m（exit 0）；2000/5000/10000@DPR1 与 5000@DPR2 四档全部通过门禁，读数与 heap 口径复核见 §4.2 末段。
> **状态基准：2026-11-30 提交批次（`7ce1efd` 起）；`npm run ci` exit 0、全量 e2e 221 通过 + 1 跳过、`perf-browser` 全量通过。**

## 1. 两套口径，互不替代

| 口径 | 工具 | 测什么 | 不能证明什么 |
|---|---|---|---|
| **Node 桩基准** | `scripts/bench.mjs` | 纯算法/逻辑耗时、相对退化、绝对阈值 | 真实 Canvas2D 光栅、真实 GPU、真机帧率 |
| **浏览器基线** | `scripts/perf-browser.mjs` + `tests/perf/*.perf.mjs` | Chromium 中真实 Canvas2D 帧耗时、静态层重建、heap、导入 | 真实 GPU（本机 SwiftShader）、真机温控/功耗 |
| 人工/真机 | 见 [manual-acceptance](manual-acceptance.md) | 目标设备连续平移、低端机插件体验 | 可回归性（不可自动重跑） |

两套系统的**指标名相同、阈值不同、数值不可直接比较**。典型事实：2000 对象静态层重建在 Node 桩约 23–35 ms，在真实浏览器 P95 约 40–60 ms（历史读数）。Node 绿不代表浏览器绿。

## 2. 测量命令与产物

```text
node scripts/bench.mjs                       # Node 桩：3 轮独立进程取最小 + 14 条阈值判定
node scripts/bench.mjs --json                # 机器可读（stdout 只有一行 JSON）
node scripts/bench.mjs --brute               # 规则全量对照（工作树已不再摘掉 heapUsed 门禁；未提交）
node scripts/perf-browser.mjs                # 浏览器基线：采数 + 门禁（仅显式调用时生效）
node scripts/perf-browser.mjs --no-gate      # 只采数不判定
node scripts/perf-browser.mjs tests/perf/p2-render.perf.mjs
node scripts/perf-browser.mjs tests/perf/speed.perf.mjs -g "N-22"
```

- **Node 桩**：Canvas 为桩；`bench.mjs` 起 **3 个独立子进程**，计时类指标逐轮**取最小值**后再判定（压抖动，不降阈值）。`CI=true` 时 `--no-gate` / `PERF_NO_GATE=1` 直接报错退出。
- **浏览器基线**：配置在 `playwright.perf.config.mjs`（独立端口 4174、`testMatch:'**/*.perf.mjs'`、`serviceWorkers:'block'`、`--enable-precise-memory-info`、`workers:1`、`retries:0`）；CSS 视口 1920×1080、DPR1/DPR2；世界域 2000×1500 m；对象构成 1/3 `point.marker` + 1/3 `rect.area` + 1/3 三节点 `line.custom`，全在视野内（静态层重建最坏情况）。
- **指标**：逐帧主线程耗时 P50/P95/P99（含强制光栅）、静态层重建 P50/P95、导入耗时、`performance.memory.usedJSHeapSize` 峰值、画布/静态层字节、WebGL renderer 字符串。
- **产物**：`test-results/perf-browser-baseline.json` 等；`test-results/` 被 `.gitignore` 忽略且会被 Playwright 清空，**不作为长期证据**，需要留档复制到 `acceptance-evidence/`。
- 缺 Playwright/Chromium 时 `perf-browser.mjs` 打印 `[SKIP]` 并退 **2**，不得当通过。
- 报告里的「画布可视区 1472×1028」是页面内 `canvasWrap` 实际尺寸，不是视口尺寸。
- **宿主必须空闲**：同一台机器上不要并行跑其它构建/测试/IDE 重任务。实测过 4 次连跑 2 绿 2 红，红时 CPU 占用 52%–58% 且存在仓库之外的 node 进程；门禁失败会打印主机快照（逻辑核 / 可用并行度 / CPU 型号 / 空闲内存 / Node 版本），先看快照再判断是否代码退化。

## 3. 阈值

### 3.1 Node 桩（`scripts/bench.mjs` 的 14 条，逐条硬编码）

| 指标 | 阈值 | 说明 |
|---|---|---|
| 缓存帧平均 | ≤8 ms | 50 fps 预算的一半 |
| 缓存帧 **P95** | ≤3 ms | 偶发卡顿不能被平均掩盖 |
| 缓存帧 P99 | ≤10 ms | 仅告警，不阻断 |
| **静态层重建**（2000 对象） | ≤60 ms | 对象增删改时触发 |
| 直接全量帧 | ≤60 ms | 导出/打印路径 |
| **`heapUsed`** | ≤64 MB | 3 轮**取最小值**后比（见 §3.3） |
| 覆盖率分析（1000×1000 m / 30 摄像头） | ≤300 ms | |
| 布点优化（默认 14×14×12） | **≤2.60 × 同形探针 v2**（不分 Node 大版本，参考线 2.50；兜底 ≤4000 ms） | 贪心上界剪枝；分母按优化器内核同形复制（140×140 覆盖率格 + 积分图 + pointInFootprint），跨机型残差 3.9%、×1.2 必红，见 [bench-relative-gate-2026-12-01.md](plans/bench-relative-gate-2026-12-01.md) §13 |
| 大场地覆盖率（5000×5000 m） | ≤300 ms | 173,889 格 |
| 覆盖率缩放差异 | ≤1 个百分点 | 同一图纸 4 个缩放级别 |
| 规则检查（2000 对象 / 30 类型） | ≤500 ms | minX 扫描线 |
| 符号渲染（500 图元直接帧） | ≤60 ms | 六类混合 + 真实尺寸 + 旋转 |
| 符号库索引加载 | ≤10 ms | `buildSymbolIndex()` |
| 视口裁剪率 | ≥60% | 高倍缩放 |
| SVG 导入（可达最坏组合） | ≤50 ms | 199 路径 / 62 KB；「200×5000」被 64 KB 上限快速拒绝，不设耗时门禁 |

改阈值必须在 commit body 写「旧值 → 新值 + 理由 + 连续实测」。注意：文件头部注释只列了 9 条，`gateList()` 实有 14 条，**以代码为准**。

### 3.2 浏览器基线（`tests/perf/browser-baseline.perf.mjs` 的 `GATES`）

| 场景 | 帧 P95 | 重建 P95 | heap 峰值 | 空工程导入 | 已有工程导入 | 静态层字节 |
|---|---|---|---|---|---|---|
| 2000 @ DPR1 | 16.7 ms | 100 ms | 64 MB | 300 ms | 250 ms | 8 MB |
| 5000 @ DPR1 | 16.7 ms | 250 ms | 128 MB | 500 ms | 400 ms | 8 MB |
| 10000 @ DPR1 | 16.7 ms | 450 ms | 200 ms | 900 ms | 900 ms | 8 MB |
| 5000 @ DPR2 | 33.3 ms | 500 ms | 128 MB | 600 ms | 600 ms | 32 MB |

DPR2 组帧 P99 >16.7 ms 只告警不阻断。门禁仅在显式 `npm run perf:browser` 时生效，**不在 `npm run ci`、不在 CI**。

阈值来源是 2026-11-06 本机实测值留约 2 倍余量，是**跨机硬编码绝对值**：`frameP95:16.7` 与负载无关，等于对 5000/10000 对象也要求 60 fps；不同 CPU 机器上不可直接横比。

### 3.3 取数方法本身的问题（必读）

> 状态基准：2026-11-30 工作树，未提交；`npm run ci` 与全量 e2e 已跑，`perf-browser` 全量未跑。以下问题没有一条因本轮改动而消失，改过的只有第 2 条的门禁脚本本身。

- **`bench.mjs` 的「3 轮取最小」**：对计时项是抗抖动，但 `MIN_FIELDS` 里包含 `heapUsedMB`，对堆指标是**系统性放宽**（永远拿最乐观的一轮去比 64 MB）。**未修**。
- **`bench.mjs --brute` 曾静默摘掉 `heapUsed` 门禁**（旧 `gateList()` 尾部按 `ruleCheckBruteMs !== undefined` 过滤掉 `heapUsed`）：**门禁已改，破坏样本未补**——工作树已移除该过滤，但 `check-gates` 里没有「`--brute` 下门禁条数不变」的破坏场景，改动仍缺回归断言。
- **`bench.mjs` 指标缺失静默通过**：`gateList()` 若某指标为 `undefined`，`undefined > limit` 为 false → 该门禁不报错，也没有「读数缺失即红」的兜底。**未修**。
- **`browser-baseline.perf.mjs` 的「3 轮逐指标取最小值」**（`MIN_ROUNDS=3` / `mergeMin` / `adopted:'min'`）：全部指标（帧/重建/heap/导入）都取 `Math.min`，门禁变成「3 次抽奖取最好」，真实退化只要能凑出 1 轮好成绩就放行；min 与「按单轮实测定」的阈值口径不一致，阈值被隐式放宽约一个抖动幅度。**未修**（修复卡编号 T-05），方案见 [engineering](engineering.md)§4.2（改中位数或最差轮，并把跨机基线参数化 / 改同机对照）。
- **功能 e2e 里混入绝对耗时阈值**（`snapshot` / `history-increment` / `mobile`）与 `perf-render.spec` 的「循环重绘直到像素出现」（T-06）都不属于本文件口径，但会污染「性能有门禁」的判断，见 [testing](testing.md)§6。**未修**。
- 方法上正确的范本（可复用）：`f1-save` / `f2-render` / `f4-scale` / `speed` / `p2-perf` 的「同机、同 harness、双实现对照」；`p2-perf` 里「堆增量不得高于对照布局 15%」就是这种范式。

## 4. 历史读数（引用必须带日期与命令）

### 4.1 Node 桩

**2026-11-08 本机**（Windows 10 19045 / i5-13400 / 15.8 GB / Node v24.14.0），`node scripts/bench.mjs --json`，独立进程复跑两次取后一次，抖动约 ±5%：

| 指标 | 实测 | 阈值 | 结论 |
|---|---|---|---|
| 缓存帧 avg / P50 / P95 / P99 | 0.38 / 0.36 / 0.46 / 0.63 ms | 8 / 3 / — / 10 | 通过 |
| 静态层重建（2000 对象） | 23.46 ms | 60 ms | 通过 |
| 直接全量帧 | 21.41 ms | 60 ms | 通过 |
| 视口裁剪率 | 99.4%（绘制 13 / 2000） | ≥60% | 通过 |
| `heapUsed` | 30.19 MB | 64 MB | 通过 |
| 覆盖率 1000×1000 m（30 摄像头） | 7.7 ms（44.3%） | 300 ms | 通过 |
| 大场地覆盖率 5000×5000 m | 14.7 ms / 173,889 格 / 44.3% | 300 ms | 通过 |
| 覆盖率缩放差异 | 0 pp（4 级均 44.42%） | ≤1 pp | 通过 |
| 规则检查（2000 对象 / 30 类型） | 13.3 ms | 500 ms | 通过 |
| 符号渲染（500 图元） | 重建 3.51 / 缓存帧 0.09 / 直接 2.88 ms | 60 ms | 通过 |
| 符号库索引加载（36 图元） | 0.018 ms | 10 ms | 通过 |
| SVG 导入（199 path / 62,154 B） | 1.124 ms | 50 ms | 通过 |

**2026-11-14 本机复跑**（i5-11400 / 12 逻辑核 / Node v26.13.0，与 2026-11-08 的 i5-13400 **不是同一台，数字不可横比**），`node scripts/bench.mjs` 连跑 5 次（单轮采数）：静态层重建 31.33 / 29.43 / 31.14 / 35.41 / 30.22 ms（最大 ÷ 最小 = 1.20），`heapUsed` 25.17–28.05 MB，缓存帧 P95 0.11–0.14 ms；5 次均未越过 60 ms / 64 MB / 3 ms。同日起改为「3 轮取最小」后，连跑 5 次采用值 33.41 / 26.90 / 24.90 / 26.84 / 26.36 ms，5/5 判绿。

### 4.2 浏览器基线（Chromium + SwiftShader）

**采集环境（2026-11-07/08 两轮）**：CSS 视口 1920×1080（`canvasWrap` 1472×1028），DPR1 三组 + DPR2 一组，headless，SwiftShader（ANGLE Vulkan 1.3.0）。命令 `node scripts/perf-browser.mjs --repeat-each=2`。**这是代理值，不能判断真机通过。**

| 场景（2026-11-08 复跑，两轮并列） | 帧 P50 / P95 / P99 / max (ms) | 重建 P50 / P95 (ms) | heap 峰值 |
|---|---|---|---|
| 2000 对象 DPR1 | 0.6 / 2.0 / 2.4 / 2.5；0.6 / 2.4 / 4.0 / 4.9 | 37.6 / 42.4；38.1 / 40.1 | 23.55；23.64 MB |
| 5000 对象 DPR1 | 0.7 / 2.1 / 3.4 / 4.6；0.7 / 2.3 / 3.6 / 4.5 | 86.6 / 90.9；87.5 / 100.9 | 26.57；33.92 MB |
| 10000 对象 DPR1 | 0.9 / 3.1 / 4.9 / 5.2；1.0 / 3.7 / 4.6 / 4.7 | 175.6 / 182.3；181.8 / 199.4 | 65.92；62.10 MB |
| 5000 对象 DPR2 | 7.9 / 11.6 / 14.5 / 15.1；8.2 / 12.3 / 16.2 / 16.3 | 167.6 / 175.1；190.6 / 301.6 | 56.32；26.57 MB |

四组均通过门禁。DPR2 重建 P95 轮 2 达 301.6 ms（阈值 500），同用例两轮相差 72%，属 SwiftShader 抖动；heap 峰值受导入路径与 GC 时机影响可相差一倍。

**2026-11-30 全量复跑**（本机 i5-11400 / 12 逻辑核 / Node v26.13.0，源码入口，已提交批次）：`node scripts/perf-browser.mjs` 19 passed / 0 failed / 1.7m（exit 0）。默认口径（用例内 3 轮，计时取最小；heap 取峰值最大那一轮，base/peak 同轮）读数：

| 场景 | 帧 P95 (ms) | 重建 P95 (ms) | heap 峰值 (MB) | 导入：覆盖 / 空工程 (ms) |
|---|---|---|---|---|
| 2000 @ DPR1 | 2.5 | 23.9 | 52.05 | 111.3 / 103.3 |
| 5000 @ DPR1 | 2.7 | 56.0 | 77.18 | 269.0 / 244.4 |
| 10000 @ DPR1 | 3.0 | 93.5 | 146.85 | 426.5 / 406.6 |
| 5000 @ DPR2 | 8.1 | 116.2 | 71.86 | 292.5 / 244.1 |

四档均过绝对门禁；重建较 11-08 改善约 40–50%，帧耗时同量级。

**heap 峰值口径复核（2026-11-30）**：`--repeat-each=2` 复跑时 10000 档因同机相对判据 `峰值 ≤ 基线×4+32MB` 判红（154.05 > 29.72×4+32 = 150.88）。定位为 **T-11 聚合口径放大，不是代码回归**：同一页面内连续 3 轮 `collect`，`state`/缓存未完全释放，heap 逐轮抬升（DPR2 实测基线 16.59 → 53.95 → 61.57 MB），而 `mergeMin` 对 base 取最小、对 peak 取最大，跨轮混用放大了比值。按 11-08 同口径（每页只跑 1 轮 + `--repeat-each=2`）复测，heap 峰值为 2000 23.64 / 14.70、5000 46.66 / 26.32、10000 58.56 / 54.56、DPR2 42.65 / 42.76 MB，与 11-08 的 23.55 / 23.64、26.57 / 33.92、65.92 / 62.10、56.32 / 26.57 MB 同量级，**无系统性抬高**。

**修复与负控（2026-11-30）**：`mergeMin` 的 heap 改为取「峰值最大的那一轮」，base 与 peak 必须同轮（`worstHeapRound`）；不再 base 取最小、peak 取最大。负控结果：同一份漂移样本（base 29.72 / peak 154.05）旧口径判红、新口径通过；真实泄漏样本（同一轮 base 10 / peak 90）在新口径下仍判红，证明修复只消除假红、不放过真泄漏。修复后 `--repeat-each=2` 全量 **38 passed / 0 failed / 3.0m（exit 0）**，10000 档为 base 109.18 / peak 144.96（同轮），未再假红。后续若增加轮次，需每轮新建页面，或保证 base/peak 取自同一轮。

**B3 undo P95 判红复核（2026-11-30）**：B3 共观测 **15 次执行**（单轮全量 1 次、`--repeat-each=2` 全量 2 次、隔离 `--repeat-each=10` 10 次、修复后全量 2 次），**k/N = 1/15** 判红（P95 34.8 ms，阈值 30）。失败那次不是 B3 独有：同一时间窗内 N-23 点选 P95 203.7 ms（平常 109.2）、N-24 undo 30.2–35.0 ms（平常 15–17.1）、B3 p50 17.7 ms（平常 9.8–10.6），全部计算型用例同比例放慢 **1.8–2.3×**；`syncScanCalls=0`，无全库扫描，undo 路径为快照差分 + 物化 O(1k)。**失败机制**：该窗口整机计算吞吐下降（候选为 CPU 降频/资源竞争；Windows `loadavg` 恒 0，无法用现有探针直接证实），p50 与 P95 同时翻倍，排除单次 GC 尖峰；B3 的绝对余量最小（平常 13–15 ms vs 阈值 30）所以先红。**结论：环境吞吐问题，不是 undo 代码回归，也不是随机抖动**；若需稳定判定，应在 perf 前加同轮校准基准或记录 CPU 频率，而不是放宽阈值。

**2026-11-15 空闲基线（标签 LOD 落地前的参照值）**：10000 档 `staticRebuild` P50 225.9 / P95 248.0 ms，2000/5000 档 P50 46.6 / 117.0 ms（`p2-render`，同机空闲）。

> 上述 182.3 / 294–344 ms 等旧值均为**历史快照**，换机或换负载后不可直接比较，也不构成当前目标区间。后续判断需标注当轮是否有竞争负载。

### 4.3 专项打点（都有可复跑命令；读数均为历史记录）

| 主题 | 命令 | 关键结果（历史） |
|---|---|---|
| 10k 拖动捕捉（N-22） | `node scripts/perf-browser.mjs tests/perf/speed.perf.mjs -g "N-22"` | 捕捉解析 P95 3.2 ms 级；拖动帧 P95 约 19 ms（阈值 50） |
| 10k 连续点选（N-23） | 同上 `-g "N-23"` | 点选帧 P95 124.4 / 95.9 ms（阈值 350）；静态层单次重建 82.8 / 87.0 ms（阈值 250）；30 次点选触发重建 20 次（选中即豁免 LOD，每次最多 1 次） |
| undo（B3，A1 打点后） | `node scripts/perf-browser.mjs tests/perf/speed.perf.mjs -g "B3"` | undo P95 18.8 / 15.5 ms（阈值 30） |
| 场地手柄拖拽（R-07） | `node scripts/perf-browser.mjs tests/perf/p2-perf.perf.mjs -g "R-07"` | 40 次拖动重建 40 → 0；整帧 P95 224.8 → 18.2 ms |
| 历史快照别名（CORE-P2-3） | 同上 `-g "CORE-P2-3" --repeat-each=2` | 20 条历史堆增量 19.657 → 8.912 MB（−54.7%） |
| 快照列表 IDB 读取（CORE-P2-4） | 同上 `-g "CORE-P2-4"` | 列表/淘汰各 1 次 `idbGetKey`（P95 0.9 / 0.6 ms）；全量读 20 次（P95 360 / 350 ms） |
| 导出字段去重（IO-P2-11） | 同上 `-g "IO-P2-11"` | `objectLength`/`objectArea` 13,333 → 10,000 次；墙钟差异在抖动内，**不宣称提速** |
| 历史含照片内存（N-24） | `node scripts/perf-browser.mjs tests/perf/speed.perf.mjs -g "N-24"` | 20 条含照片历史堆增量 28.01 → 1.00 MB（−96.43%） |
| 保存路径快照（F1） | `node scripts/perf-browser.mjs tests/perf/f1-save.perf.mjs` | 10k 对象 `persistableState` P95 89.6 → 64.3 ms；单次保存分配 27.7 → 6.3 MB；快照 JSON 与旧实现逐字节一致 |
| 静态层重建排序与参照层空转（F2） | `node scripts/perf-browser.mjs tests/perf/f2-render.perf.mjs` | 每次重建的大数组排序 1 → 0 次（冷排序本身 0.2 ms，整层差分在噪声内）；参照版不可见时 1.5 s 内 `invalidateStatic` 3 → 0 次 |
| 20k/50k 线性裁剪占比（F4 前置基准） | `node scripts/perf-browser.mjs --no-gate tests/perf/f4-scale.perf.mjs` | 裁剪占整层重建 0.22%–0.36%（10k 1.2 ms / 20k 1.8 ms / 50k 3.9 ms），`drawObject` 占 82%–95% → 空间索引收益上限约 4 ms/次重建，**F4 不开工** |
| 标签 LOD（D3） | `node scripts/perf-browser.mjs tests/perf/p2-render.perf.mjs` | 空闲态重建 P50/P95：2000 18.9/25.8、5000 44.6/54.3、10000 82.6/98.7 ms（较 2026-11-15 基线 −60%~−63%）。收益来源是「低缩放不再画标签」，**不是绘制变快**：dense 夹具 fit 档 P50 85.8 → 86.5 ms（噪声内）。导出六档 PNG 与 `git archive HEAD` 旧树**逐字节一致**，导出标签数不变 |
| `measureText` 缓存（第一次证伪） | `2026-11-15/perf-d3/work/mtext.perf.mjs` | 2k/5k/10k 命中率 49.0 / 49.6 / 49.8%，但零开销上界仅 1.2–1.3%；实做 Map 缓存反而慢 7–14%。**结论：不做，后续不再列入优化清单** |
| T-10 面板三片（2026-11-30） | `node scripts/perf-browser.mjs tests/perf/t10-probe.perf.mjs --no-gate`（临时探针，测完即删；复跑需按本行口径重建同夹具） | 5000 对象：搜索框逐键 `input` 同步耗时 P50 **22.8 → 0 ms**（12 键合计 230 → 0 ms；400 ms 合并刷新后行数 1111 = 期望值）；行勾选 P50 **115.6 → 9.2 ms**（5000 全选下连点 8 次，行高亮/勾选仍同步）。10000 对象全选：`lodSelectedSig` P50 **2.8 → 1.0 ms**。首帧/重建耗时差异在抖动内（78.4 vs 88.6 ms、296.5 vs 339.2 ms，单轮、SwiftShader），**不宣称提速** |
| `measureText` 缓存（T-10 复测，维持不做） | 同上，同进程 A/B：页面内把 `measureTextWidth` 在「缓存实现」与「直通实现」间交替切换，各 10 轮取中位数 | 标准夹具 5000 对象：缓存 **48.1 ms** vs 直通 **45.0 ms**（**慢 6.89%**）；文字密集 3000（`text.note` + 唯一名 + 唯一 text）：26.8 vs 27.0 ms（−0.74%，噪声）。与 2026-11-15 结论方向一致 → **T-10 的 measureText 缓存不予采纳，已回退**，仅保留 `lodSelectedSig` 索引缓存 |

专项打点的测量口径：拖动/点选帧耗时用 `PointerEvent.timeStamp` 到 rAF 完成；拖动每轮 96 个真实 `pointermove`，点选 30 个样本、前 6 次预热；重建耗时用 `invalidateStatic()` + `drawScene()` + `getImageData()` 强制光栅，2 次预热后取 3 个稳态样本 P95；堆读数经 CDP `HeapProfiler.collectGarbage` 强制 GC 两次后取 `Runtime.getHeapUsage`。

### 4.4 静态层局部补绘（M6，2026-11-13 记录）

`patchStaticObjects` 对每个受影响 id 取**旧包围盒 ∪ 新 `objectSnapBounds`**（`patchUnionRect`，96 px pad、60% 面积阈值）；`clip`/`clearRect` 恒等于并集矩形，重绘 `view` 再按 pad 外扩（`applyPatchRect`），把矩形外 96 px 内的邻居一起重画。旧盒缺失或对象已删除时回退整层重建。

证据：`tests/e2e/perf-render.spec.mjs` 3 条像素采样用例（对象位移、放大、编辑 A 后 B 的标签仍在）。改前分别红在 `atNew`、`inside1`、`after=0`，且 `patched=true`（`staticRev` 未变，证明缺陷在局部补绘路径而非被整层重建掩盖）；改后绿。

**未验证 / 残留（不得写成「已解决」）**：

- 标签溢出超出 96 px pad（宽度约 >192 px）仍可能被擦；`objectSnapBounds` 对 point 只返回锚点，未做 `measureText` 精确外扩。
- 只在 **dpr=1 的 headless Chromium** 下测过；dpr=2 的设备像素对齐未实测，真实 GPU/真机也未验证。
- 只覆盖属性面板 `commitObjectEdit` 路径；鼠标拖拽期间走整层重建，未在同一用例覆盖。
- 这三条用例的判据本身存在「循环重绘直到像素出现」的问题（T-06），见 [testing](testing.md)§6。

## 5. 已知热点（代码里已定位，工作树未改）

> 状态基准：2026-11-30 工作树，未提交。T-10 已修掉 X-11 与 `lodSelectedSig` 两条（读数见 §4.3）；`measureText` 经复测仍判「不做」；其余热点未改。

| 热点 | 位置 | 机制与代价 | 工作树状态 |
|---|---|---|---|
| **X-02 隐藏/卸载全量克隆** | `js/core/interaction.js:1671-1692` 对比 `persistence.js:944-948` | 短路条件 `if(!pending&&block==='') return false;` 永不成立（`saveBlockState()` 只返回 `'rescue'/'lease'/'ok'`）→ 每次切后台/关闭都先 `persistableState()` 全量克隆整个工程才返回。10k 对象量级约 6 MB / 60 ms，移动端高频触发 | **未修** |
| **X-11 面板每击键重建** | `js/features/ui-panels.js:74`、`:231-233` | 搜索框 `input` 直连 `renderList`，绕过同文件声明的 400 ms 合并刷新；行勾选框调 `refreshUI()` 而非 `refreshSelectionUI()` → 万级对象下每次击键/每勾选重建整张 tbody + 统计 + 存储扫描（文件自注 240 ms/次）。`refreshUI` 为 O(L×N) 并伴随全量 `localStorage` | **已修（T-10）**：搜索改走 `scheduleListsRefresh`，勾选改走 `refreshSelectionUI`；5000 对象实测逐键 22.8 → 0 ms、勾选 115.6 → 9.2 ms（§4.3） |
| **`measureText` 无缓存** | `js/core/render.js` 文本测量路径 | 每次绘制重复测量；D3 专项实测「零开销上界仅 1.2–1.3%，实做 Map 缓存反而慢 7–14%」；T-10 同进程 A/B 复测缓存实现再慢 6.89%（标准夹具）、文字密集场景 −0.74%（噪声）→ **两次独立测量方向一致，维持不做** | 不做（两次证伪，含 T-10 实现后回退） |
| **`lodSelectedSig` 每帧建 Map** | `js/core/render.js`（选择集签名） | 全选场景下每帧为 10k 对象构建 Map；点选可能合法触发一次静态层重建（`n23RebuildsPerClick: 1` 是当前容忍度） | **已修（T-10）**：改为帧级 `frameObjectIndex()` 缓存（键=对象数+zVersion，与 `hitOrderObjects` 同规则），10000 对象全选 P50 2.8 → 1.0 ms（§4.3） |
| **缩放/小数平移整层重建** | `js/core/render.js` 静态层签名与 `panScrollDelta` | 缩放与小数平移会使静态层内容键失效 → 整层重建；F2 的「参照层不可见时空转」与 R-07 的「拖拽期 0 次重建」是历史上已修的两处，其余仍在 | **未修** |
| `drawSelection` 每帧全量 filter | `js/core/render.js` | 每帧对全部对象过滤一遍选中项 | **未修** |
| 节点编辑器万点 DOM | `js/core/interaction.js` 节点编辑 | 万点场景 8–10 万 DOM 节点 | **未修** |
| 场地轮廓段数无上限 | `js/geometry-site` 相关路径 | 低缩放下可展开到 40 万顶点 | **未修** |

这些热点的共同特征：**在 Node 桩里几乎看不出来**（桩不画真实 Canvas、不跑真实 DOM），只能靠浏览器基线或真机感知。修之前先按 §6 的采数纪律取一份当前读数，不要用本文的历史数字当基线。T-10 的新读数只覆盖 X-11 与 `lodSelectedSig` 两条；其余热点仍沿用 §4 的历史记录。

## 6. 已知风险与边界

| 风险 | 证据 | 影响 |
|---|---|---|
| 静态层重建随对象数近似线性 | 2026-11-07 P50：45.5 → 104.9 → 219.4 ms（2000/5000/10000）；2026-11-08 轮 1 37.6 → 86.6 → 175.6 ms | 10k 每次全量重绘约 0.2 s；平移/缩放依赖缓存帧 |
| 高 DPR 光栅成本 | DPR2 帧 P95 17.1（11-07）、11.6 / 12.3（11-08） | 高分屏低端设备可能掉到 50 fps 附近 |
| heap 随对象数增长 | 11-07 16.85 → 36.98 → 68.88 MB；11-08 轮 1 23.55 → 26.57 → 65.92 MB | 仍在门禁内，长时编辑斜率未测 |
| Node 桩与真实 Canvas 差异 | 2000 对象重建 23.46 ms（Node）vs 51.6 ms（浏览器 P95） | 两套阈值必须分别维护 |
| SwiftShader 与真实 GPU 差异 | 本机无独立 GPU | 绝对值不可外推 |
| 大底图首次解码 | `APP_LIMITS.BG_MAX_DECODE_PIXELS = 40 MP` | 可能一次性卡顿，未量化 |
| 性能门禁不在主 CI | `npm run ci` 只跑 Node `bench.mjs`；`perf-nightly.yml` 已挂载但**尚无有效统计** | 合并前不拦截浏览器回归 |
| 机器差异 | 全部是绝对阈值 | 共享机器负载高时误报；记录必须带机器信息与主机快照 |

## 7. 未实测 / 未验证（不得当作通过）

| 项 | 状态 |
|---|---|
| 本轮（2026-11-30）任何基准 | **只跑了 T-10 三片的小样本探针**（`t10-probe` / `t10-mtext`，临时文件已删）：见 §4.3 最后两行。完整 `perf-browser` 基线（2000/5000/10000 + DPR2 全量门禁）**未运行** |
| 真实 GPU 帧率与长跑 | 未验证：本机 Chromium 走 SwiftShader |
| 低端 Android/iOS 真机 | 未验证：无真机、无 HTTPS 站点 |
| 真实双设备 WebRTC 性能 | 未验证：仅同机双标签；未配中继 |
| 10000 对象以上 | 未实测：导入上限 100000，性能只测到 10000 |
| 长事务/soak 内存曲线 | 未实测：只有单次 heap 峰值 |
| 5000×5000 m 覆盖率在真实浏览器 | 未实测：只有 Node 桩的毫秒级读数 |
| 真实 5 万行 XLSX 解析 | 未实测：只有构造样本断言 |

## 8. 采数与提交规范

1. 先跑 `node scripts/bench.mjs --json`；涉及渲染改动再加 `node scripts/perf-browser.mjs`。
2. commit body 写「机器、日期、命令、关键读数、阈值、结论」；不达标不提交，禁止改阈值或删断言。
3. 只引用本文格式的数据（日期 + 命令 + 环境）；无法核对来源的旧数字不再引用；**未跑就写「未运行」**。
4. 浏览器数据留档复制到 `acceptance-evidence/`，不要依赖 `test-results/`。
5. 调整阈值必须写「旧值 → 新值、理由、连续 N 轮实测」，且不得放宽到无法拦住已知退化；同时更新本文 §3 与 [facts](facts.md)。
6. 任何「取最小值 / 取最好一轮」的合并策略都要在提交说明里写明并解释方向（计时项可以取最小，heap 与计数项不应取最小），参照修复卡 T-05。
