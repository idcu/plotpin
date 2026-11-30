# 测试体系（testing）

> **读者**：要加测试、判断「绿了保证什么」、准备发布验收的开发者。
> **回答**：测试分几层、各层规模与退出码、golden 锁什么、门禁自检的 25 种破坏、证据分级、已知弱断言与覆盖缺口。
> **不回答**：门禁实现与体积预算见 [engineering](engineering.md)，性能读数与阈值见 [performance](performance.md)，人工验收见 [manual-acceptance](manual-acceptance.md)。
> **原则**：不把「计划要加」写成「已有」；不把「跳过」写成「通过」；不把未跑过的浏览器写成「已支持」。
> **口径**：本文数字取 2026-11-30 实测（代码基线 `dcdf8a3`）；易漂移值以 [facts](facts.md) 与命令现场输出为准。本轮只做只读审计，**未运行 e2e / bench / perf-browser / 完整 `npm run ci`**。
> **状态基准：2026-11-30 工作树，未提交；本轮未跑 ci/e2e/bench/perf。** 本节起凡写「工作树」的，指带本轮 P0 修复但未提交、未重跑全闸的状态；与之并列的「上一轮实测」指基线 `dcdf8a3`。

## 1. 四层结构

| 层 | 入口 | 运行环境 | 规模 | 在 `npm run ci` |
|---|---|---|---|---|
| 逻辑自测 | `scripts/selftest.mjs` | Node（真实 `js/` 源码 + canvas/DOM 桩） | **179 个分区 / 4730 条断言 / 加载 52 个脚本**（工作树读数；上一轮 4,728，增量 +2 = 布点 maxAdd=0） | 是（`check.mjs --selftest` 第 10 步） |
| 本地包测试 | `scripts/test-local.mjs` | Node（`ngm.local/**/test/*.test.mjs`） | **3 个包 / 54 项**（core-lease 23 + core-svg-sanitize 20 + format-pdf-vector 11；不计入 selftest） | 是（独立第 3 条命令） |
| 浏览器 e2e | `scripts/e2e.mjs` → Playwright | 真实 Chromium（headless） | **54 个 spec / 225 个用例**（**2026-11-30 全量实跑：源码入口 224 通过 + 1 跳过 4.9m；dist 入口 218 通过 + 7 跳过 4.4m**） | 否（`npm run ci:full` 才含） |
| 真实浏览器性能 | `scripts/perf-browser.mjs` → `tests/perf/*.mjs` | Chromium + 真实 Canvas2D（本机 SwiftShader） | **8 个文件**（含共用夹具 `fixture.mjs`） | 否（不进 CI，不进 `perf-nightly` 的有效统计） |
| 门禁自检 | `scripts/check-gates.mjs` | 临时目录整仓副本 | 正面基线 10 条 + **25 种**人为破坏 | 是（第 12 条命令） |

四层职责不同，**数据不可互换**：

- selftest 证明「函数/数据/导出字节」正确，但 DOM/Canvas 是桩，不能证明真实渲染；
- e2e 证明「用户路径能走通」，但不能替代逐字节 golden 与大对象性能；
- perf-browser 只采真实浏览器读数，不证明业务正确性；SwiftShader 数据不能当真实 GPU 结论；
- check-gates 证明「判据本身会红」，不证明产品功能。

### 1.1 运行方式与退出码读法

```text
node scripts/selftest.mjs                    # 全量逻辑自测（约 4,702 条断言）
node scripts/selftest.mjs --list             # 只列 179 个分区名
node scripts/selftest.mjs --filter="缓存"    # 只跑匹配分区（正则可选）
node scripts/test-local.mjs                  # 3 个本地包 54 项
node scripts/check.mjs --selftest            # 13 步总闸（含 selftest）
node scripts/check-gates.mjs                 # 正面基线 + 25 种破坏
node scripts/check-gates.mjs --only 1,18     # 分批跑（全量约 4–5 分钟）
node scripts/e2e.mjs                         # 源码入口全量 e2e（Chromium）
node scripts/e2e.mjs tests/e2e/smoke.spec.mjs
node scripts/e2e.mjs --grep "导出"
node scripts/perf-browser.mjs                # 浏览器性能采集 + 门禁
node scripts/perf-browser.mjs --no-gate      # 只采数不判定
```

退出码约定（**这是本仓库最重要的读数纪律**）：

| 退出码 | 含义 | 处置 |
|---:|---|---|
| 0 | 全部执行且通过 | 才能写「通过」 |
| 1 | 有断言/判据失败、或文档计数不一致 | 修因，不得改尺子 |
| **2** | **依赖缺失而明确跳过**（`e2e.mjs` 缺 `@playwright/test` 或浏览器二进制、`check-gates` 缺 `terser`、`check-deletions` 缺 `git`） | **跳过 ≠ 通过**，必须补依赖重跑 |

`node scripts/e2e.mjs --browser=firefox` 缺二进制同样退 2，不会退 0。环境变量开关：`E2E_ENTRY=dist`（dist 入口）、`E2E_PORT=4174`（换端口）、`COLLAB_SOAK=1`（协作浸泡）、`E2E_BROWSER=firefox`（切浏览器）。**`scripts/e2e.mjs` 自身不设 `E2E_ENTRY`**，dist 入口只能靠人工显式设置，忘记设置就只跑了源码入口。

## 2. 逻辑自测（selftest）

### 2.1 组织方式

- 单文件 `scripts/selftest.mjs`，按 `section('编号. 主题', async () => { … })` 顺序执行；任一断言失败即计数 + 最后退 1。
- 两种断言原语：`eq(说明, 实际, 期望)`（严格相等/深比较）与 `ok(说明, 条件)`；失败信息包含实际值与期望值。
- 每个分区直接对真实模块调用，不启动浏览器；DOM/Canvas 用最小桩替换，**桩不得改写业务分支**。
- **分区编号存在复用**（53/63/64/65/66 各有重号，`28.12` 出现两次，另有未编号的 D-01/D-02 等）；`--list` 输出 178 行分区 + 1 行汇总头，**以 `--list` 的输出顺序为准，不要按编号排序或按编号定位失败项**。
- 断言数口径：`4,702` 是**运行期计数**（循环会展开，如「换形-质心矩阵」一条断言在循环内跑上百次）；源码里行首 `ok/eq/approx(` 的静态点数约 4,076。两者不可互推，**只有跑一遍才能得到 4,702**。
- 新增分区时：先确认没有可复用的既有分区；同一场景的正反例放在同一分区；跨用例公共样本抽到独立辅助模块。
- `--filter` 命中 0 个分区时当前仍打印「✅ … 共 0 项断言」并退 0（已知缺陷，见 [engineering](engineering.md)§4.1）。

### 2.2 分区地图（按功能域归组）

| 功能域 | 代表分区（编号） |
|---|---|
| 基础工具/编码 | 0 命名空间、1 几何、2 CRC32、3 ZIP、4 XLSX、5 CSV/TSV、6 XmlLite、7 底图资产哈希 |
| 资产与导入 | 7.1 底图落盘兜底、8/8.1 表格批量布点、28–28.23 台账往返批次、50 解析器加固、70 导入限值事务 |
| 场地/几何模型 | 9 场地、11 旧工程迁移、12/17 场地形状、14/15/46 区域形状、19 区域基点、13 物理尺寸不变量 |
| 编辑与交互 | 20/21 折线节点与排序、23 Shift 约束、24/25/25b OSNAP 与包围盒预筛、26 测距链、54 方向约束、65 对齐分布、66 编号层级、68 dragChanged |
| 校准与取景 | 39 仿射校准、D-02 校准前置状态机、41 场地节点编辑、47 分层渲染/裁剪/局部补绘（含 `sceneStaticContentKey`/`sceneStaticKey`/`patchUnionRect`/`applyPatchRect`） |
| 标注与统计 | 27 面积长度、40/43/44/45 标注开关与渲染一致性、63 多楼层汇总 |
| 导出/导入产物 | 34 SVG 语义、35 DXF 往返 + PDF 结构、36.1–36.10 DXF 高级实体/ARC 保真/版本审计、37/37b/37c/37d PDF 读取与多页、53 导出双槽、56 单文件发行包、N-26 导出 golden |
| 覆盖率/规则 | 38/48/48.1/48.2 覆盖率与口径 v3、57.2–57.9 规则框架与三条规则、57.7 违规 CSV |
| 插件 | 57/57.1/57.1b/57.1c 注册点、API 版本化与能力白名单、字节上限 |
| 协作/存储 | 59 离线 LWW 与墓碑、62 实时协作分块、66' 存储 v2 + 楼层 `updatedAt`、67' `markDirty`、71 墓碑按 id 保留、73 版本快照、74/74b 历史栈共享、D-09 多标签租约（假时钟） |
| 运行环境/安全 | 49 能力探测、56.1 icon 白名单、69 转义白名单、70 导入限值、ICE-1/ICE-2 中继配置与运行时脱敏 |
| UI 语义 | 58 中英切换与无障碍、60 视觉快照与焦点、D-01 引导、D-03 帮助中心、D-07 加载审计、D-08 保存失败分类 |
| 领域功能 | 51 布点优化、52 台账 + 二维码编码器、61 停车规划、75/75.7 目录 BOM 报价与统计、75.10 图框、75.11 i18n 模板、V-2a–V-6 矢量 PDF 系列 |

> 完整分区名单以 `node scripts/selftest.mjs --list` 为准；本表只做导航，不作为清单。

## 3. 浏览器 e2e

### 3.1 运行配置与浏览器边界

- `playwright.config.mjs`：默认仅 **Chromium**、`workers: 1`、`fullyParallel: false`、`timeout: 30s`、`expect: 5s`、`retries: 0`、headless、`screenshot: only-on-failure`；`webServer` 用 `node scripts/serve.mjs` 起 `http://127.0.0.1:4173/index.html`。`projects` 由 `E2E_BROWSER` 决定（默认 `chromium`，可选 `firefox`），不会默认双跑。
- 全局预置 `firstRunSeenStorage`（跳过首次引导），需要引导的用例（`onboarding.spec`）自行覆盖存储。
- `tests/e2e/helpers/scenes.mjs` 统一构造测试场景，禁止各 spec 各写一份状态样本；左侧工具位于弹出的工具组内，统一用 `tests/e2e/toolbar.mjs` 的 `clickTool/tapTool`。
- **双入口跑法**（发布前必须两个都跑；`scripts/e2e.mjs` 不替你切换入口）：

  ```text
  源码入口：node scripts/e2e.mjs
  dist 入口：$env:E2E_ENTRY='dist'; $env:E2E_PORT='4174'; node scripts/e2e.mjs
  ```

  dist 入口下 `serve.mjs` 把 `/` 与 `/index.html` 映射到 `dist/plotpin-standalone.html`，其余路径仍按仓库解析（残留外链会 404 暴露）。**dist 入口强依赖先构建产物**：干净检出未 `node scripts/build.mjs` 时，`file-dist.spec.mjs` 会硬失败而不是跳过（已知问题）。
- 条件跳过（源码入口默认 3 条 / dist 入口 6 条）：协作 soak（需 `COLLAB_SOAK=1`）、`pdf-text-layer.spec` 的两条提取对比（需 `pdftotext`/poppler，缺二进制时在完成结构断言后 `test.skip`）、dist 入口的 `sw.spec` 1 条 + `sw-atomic.spec` 2 条（单文件发行版无 SW 预缓存输入）、非 Chromium 下的 B-10 真实堆用例（依赖 CDP 通道）。
- `test.fixme` 为 **0**；`test.skip` 共 6 处（5 条用例 + 1 条文件级）。**跳过不计入通过数**——同一提交在装/不装 poppler 的两台机器上通过数不同（219 vs 220），不要误读为不稳定。

### 3.2 最近一次全量实测（历史读数，不是当前结果）

| 入口 | 读数 | 日期 |
|---|---|---|
| 源码入口 | 219 passed / 0 failed / 3 skipped，exit 0 | **2026-11-28** |
| dist 入口 | 216 passed / 0 failed / 6 skipped，exit 0 | **2026-11-28** |

以上是**最近一次 e2e 全量实测**，**本轮（2026-11-30）未运行**，不得当作当前结论转述。2026-11-15 之前的 Actions 远端 e2e 曾在 `perf-render.spec.mjs` 的像素采样上不稳定（`inside1` / M6-P2 / M6-P3 取样值为 0），本地同 spec 全绿，原因未定位；**Actions 至今不作发布门禁**。

### 3.3 用例矩阵（功能域 → spec，数字为 2026-11-28 `--list` 记录）

| 功能域 | spec（用例数） |
|---|---|
| 冒烟/基础交互/加载 | smoke(4)、interaction(21)、load-audit(6)、world-transform(2) |
| 持久化/历史/保存 | persistence(4)、history(7)、history-increment(4)、save-failure(2)、tab-lease(7)、snapshot(7)、project-copy(4)、undo-coverage(3) |
| 协作 | collab(18，含 1 个 soak 条件跳过) |
| 只读 | read-only(3) |
| 导出与图面 | pdf-multipage(10)、pdf-dpi(1)、pdf-vector-option(1)、pdf-text-layer(2)、title-block(1)、export-scope(4)、perf-render(4)、coverage(3)、publish-state(2) |
| 符号与目录 | symbols(3)、catalog(2) |
| 批量与表格 | batch-annot(3)、batch-layout(2)、table-batch(4)、list-filters(1)、layers(3) |
| 导入加固 | import-errors(4)、dxf-version(4) |
| 插件 | plugin-sandbox(24)、plugin-compat(3)、plugin-manifest(3)、rule-plugin(1) |
| 规则 | rules(3) |
| 校准/比例/命中 | calibration-precheck(4)、scale-preset(3)、hit-lock(2) |
| 移动端/离线/file:// | mobile(2)、sw(1)、sw-atomic(2)、sw-offline(3)、file-dist(3) |
| i18n/帮助/引导 | i18n-template(1)、help-center(1)、onboarding(3) |
| 安全/界面加固 | csp(5)、ui-hardening(5)、ghost(1)、comments(5)、curves-angles(3)、rev-compare(1) |

合计 **54 个 spec / 225 个用例**（**2026-11-30 全量实跑：224 通过 + 1 跳过**）。逐 spec 计数以 `playwright test --list` 为准；新增 spec 必须更新本表，只增用例不更新表格视为文档债。

### 3.4 Firefox 三态矩阵（2026-11-14，非门禁）

> 结论只覆盖本机跑过的那几条；未跑的写「未验证」，不写「应该支持」。Firefox 入口不升格为门禁，也不构成支持承诺。

| 场景 | 状态 | 证据 |
|---|---|---|
| 页面启动（无脚本错误 / CSP / 画布就绪） | 实测通过（2026-11-14） | firefox 997ms |
| 导入 JSON（符号包只写入当前工程） | 实测通过（2026-11-14） | firefox 1.4s |
| 导出 PNG（签名 + 尺寸语义 golden） | 实测通过（2026-11-14） | firefox 1.0s |
| 同机双标签协作（等待 → 已连接 → 对端断开） | 实测通过（2026-11-14） | firefox 4.4s |
| 首次引导（三步引导 + 持久化） | 实测通过（2026-11-14） | firefox 1.0s |
| 其余 217 条用例 | **未验证** | 本轮只跑 5 条核心 |
| 真实文件保存到磁盘、打印、Safari/WebKit | **未验证** | 缺真机/外部软件；WebKit on Windows 旧记录为进程级崩溃 |

## 4. Golden 基线

逐字节基线位于 `tests/golden/`（11 个文件），由 selftest / e2e 读取比较：

| 文件 | 锁定的内容 |
|---|---|
| `fixed-pages.pdf` | PDF 容器/页对象结构（画布 JPEG 由浏览器编码，不在此判据内） |
| `plain-scene.svg` / `symbol-scene.svg` | 无符号工程 / 含符号工程的 SVG 全量字节 |
| `plain-scene.dxf` / `symbol-scene.dxf` | 无符号工程 / 含符号工程的 DXF 全量字节（折线近似） |
| `legacy-symbols.svg` | 旧符号逐图标 path 几何哈希的汇总输出 |
| `plain-scene.csv` / `plain-scene.tsv` | 台账 CSV/TSV 全量字节（含 BOM 与表头） |
| `plain-scene.xlsx` | XLSX 容器字节（stored ZIP，同输入两次构建一致后才比 golden） |
| `blindspots.geojson` | 盲区 GeoJSON 全量文本（含 `coverageSpec.version`） |
| `plain-scene.png.meta.json` | PNG 语义基线：签名与尺寸（编码字节随浏览器变化，**不锁字节**） |

口径（判定集中在 `scripts/lib/golden.mjs`）：

- 重建需要**两个变量同时为 1**：`UPDATE_GOLDEN=1`（明确要重建）+ `ALLOW_GOLDEN=1`（确认已审阅差异）；`CI` 环境下一律不可写。缺任一条件时 selftest / e2e 以「拒绝更新基线」判红，**不会静默写盘**。
- 每次写入会打印差异摘要并追加到 `test-results/golden-change.log`，便于追查基线变更。
- **重建 golden 只能用于「确认改动是有意的」**：提交必须说明为什么输出变了、影响哪些导出格式；禁止为了让测试变绿而盲目重建。
- 字节 golden 覆盖 SVG/DXF/PDF/CSV/TSV/XLSX/GeoJSON；PNG 只锁签名与尺寸；JSON 由 selftest 结构断言覆盖。
- 无符号工程「导出字节不变」是硬回归项：不新增符号功能时不得改动既有 golden。
- 查看字节数用 `Get-ChildItem tests/golden | Select-Object Name, Length`（本文不复制这些数字）。

## 5. 门禁自检（25 种破坏）

`node scripts/check-gates.mjs` 在系统临时目录复制整仓，先跑**正面基线**（10 条，未破坏副本必须全绿），再构造 **25 种**「应当失败」的改动，断言对应门禁非 0 退出且输出命中目标错误关键字。仓库本身一个字节不改。

| # | 破坏 | 期望变红的门禁 |
|---|---|---|
| 0 | （正面基线）未破坏副本 | `check.mjs --selftest`、`check-sw`、`check-plugin-api`、`check-ngm`、`badge --check`、`i18n-scan --check`、`build.mjs --check`、`check-deletions`、`check-discipline --strict`、`i18n-scan --json --check` 必须全 0 |
| 1 | 渲染入口注入 4 ms 忙等（平均帧仍达标） | `bench.mjs`（P95） |
| 2 | `dist` 产物追加一行 | `build.mjs --check` |
| 3 | 删除 `ngm.json` | `check-ngm.mjs` |
| 4 | 删除 README 断言数模板锚点 | `badge.mjs --check` |
| 5 | selftest 注入必然失败的断言 | `check.mjs --selftest` |
| 6 | 预缓存输入变更但不递增 `sw.js` 的 `VERSION` | `check-sw.mjs` |
| 7 | UI 模板内新增硬编码中文 | `i18n-scan.mjs --check` |
| 8 | `PlotPin` 新增未登记私有键 | `check.mjs --selftest`（插件 API 面真实判据） |
| 9 | `sw.js` 的 `VERSION` 回退 | `check-sw.mjs` |
| 10 | CSS 花括号不配平（未闭合 `@media`） | `check.mjs --selftest`（CSS 结构判据） |
| 11 | `contracts/conventions.json` 规则数组清空 | `check-contracts.mjs`（契约结构校验） |
| 12 | 预缓存输入变更但未 bump 就执行 `--update` | `check-sw.mjs --update`（拒绝生成） |
| 13 | `css/style.css` 注入远程 `url(https://…)` | `check.mjs --selftest`（离线承诺判据） |
| 14 | 在 `replaceState()` 之外新增 `state = …` | `check.mjs`（9.1 状态写入口） |
| 15 | 新增一条未登记的 `core → features` 调用 | `check.mjs`（9.2 耦合计数严格相等） |
| 16 | 新增一条未分类的 `typeof … === 'function'` 软调用 | `check.mjs`（9.4 软调用登记） |
| 17 | 删除一个必需钩子的注册 | `check.mjs`（9.3 钩子配对） |
| 18 | CSP 内联脚本哈希与脚本体错位（条数不变） | `build.mjs --check` |
| 19 | i18n 覆盖率跌破阈值（按当前覆盖率动态追加未字典化中文） | `i18n-scan.mjs --json --check` |
| 20 | `collabIceRedact` 把凭据拼回错误/诊断出口 | `selftest.mjs --filter=ICE`（ICE-1 + ICE-2 两处零泄露断言都执行） |
| 21 | 删除一条真实 selftest 断言（README 未同步） | `badge.mjs --check`（断言数不一致） |

要点：

- **场景 6/9/12 的基线是提交入库的 `scripts/sw-inputs.sha256`**（预缓存输入内容指纹），与 git 工作区状态无关，干净检出同样生效。
- 场景 14～17 专测新增结构判据：任何一条「破坏后仍绿」都说明判据失效。
- 脚本头部清单目前只列到 20 号（21 号场景存在于 `scenarios` 数组但不在注释里），分批 `--only` 时容易漏掉最后一条。
- 部分场景的期望关键字过宽（如场景 1 只要求输出含 `P95|缓存帧`），子进程崩溃也会命中。
- 一条从未红过的判据不算成立；新增判据必须配可构造的负例。
- **工作树遗留（未提交）**：本轮改了 4 条门禁脚本（`offline-scan` 协议相对 URL、`check.mjs` 的 `REQUIRED_HOOKS` 解析、`bench.mjs` 的 `--brute` 过滤、`check-deletions.mjs` 的 `###` 块边界），但场景集仍是 21 条，**这 4 条没有新增破坏样本**——状态是「门禁已改，破坏样本未补」，即改动后仍缺一条能证明它会红的负例。

## 6. 已知弱断言（本轮审计确认，工作树未改，均未修）

> 状态基准：2026-11-30 工作树，未提交；本轮未跑 ci/e2e/bench/perf。T-01～T-07 七条全部**未修**，工作树只新增了 11 条断言，没有触及下列任何一条。

这些断言当前会亮绿，但它们**不检验声称的语义**。读到这些分区/用例的「通过」时不要推导出相应保证。

| 卡 | 位置 | 弱在哪 | 现状 |
|---|---|---|---|
| **T-01** | `scripts/selftest.mjs`（第 47 分区，N-23 缓存签名） | `api.selectedIds.add('X1')` 加入的是**不存在的对象 id**，`lodSelectedSig()` 恒空 → 紧随的「选择集变化不再使签名失效」断言恒真，对 N-23 语义零鉴别力。紧邻注释已自认此问题但断言未改 | 未修 |
| **T-02** | `scripts/selftest.mjs`（第 47 分区，平移-内容签名） | `eq('平移-内容签名不含视口', api.sceneStaticContentKey(800,600,dims), ck0)` 两次调用**参数完全相同**，自比较恒真；「内容签名不含视口/平移」这一核心语义从未被验证 | 未修 |
| **T-03** | `scripts/selftest.mjs`（DXF 截断、无 `Path2D` 降级、i18n apply、协作未连接提交 4 处） | `let ok=true; try{ … }catch{ ok=true }` —— **任何异常都算通过**，包括 TypeError 与未定义函数；降级路径实际产出了什么完全不断言 | 未修 |
| **T-04** | `scripts/selftest.mjs`（覆盖率优化耗时） | `ok('覆盖率-优化耗时仅记录（不设阈值）', optMs>=0)`：`Date.now()` 差值恒 ≥0，**永远通过**；把「性能回归」写成了假断言 | 未修 |
| **T-05** | `tests/perf/browser-baseline.perf.mjs`（`MIN_ROUNDS`/`mergeMin`/`adopted:'min'`） | 全部指标（帧/重建/heap/导入）**3 轮逐指标取最小值**：门禁变成「3 次抽奖取最好」，真实退化只要能凑出 1 轮好成绩就放行；min 与「按单轮实测定」的阈值口径不一致，阈值被隐式放宽约一个抖动幅度。同类：`scripts/bench.mjs` 的 `heapUsedMB` 也在 `MIN_FIELDS` 里 | 未修（修复方案见 [engineering](engineering.md)§4.2 修复卡 T-05） |
| **T-06** | `tests/e2e/perf-render.spec.mjs`（`__settleSample`） | M6 三条像素用例的判据实质是「最多 3 秒内必然出现期望像素」：循环里反复 `drawScene` 直到读到期望值，局部补绘失效、甚至首帧没画，都会被补画一次「等到」→ **把红变绿** | 未修 |
| **T-07** | `tests/e2e/tab-lease.spec.mjs` | `expect(await p2.evaluate(() => saveHealth.state)).toBe('ok')` 紧跟在「已暂停自动保存」文案之后，断言的是**初始值**，无论暂缓是否真的生效都成立；「保存前拦截」没有任何数据层证据。同文件另有 6 s 固定 `waitForTimeout`，负向断言不可证 | 未修 |

同类但未单列卡片的弱断言：`mouse` 交互里对刚写入的 `coverageResult` 只断 `not.toBeNull()`；`smoke.spec` 断 `scriptCount > 10`（脚本误删到 11 个仍绿）；`plugin-sandbox` 断 `typeof r.ok === 'boolean'` 并写死 `toHaveCount(99999)`；`ghost.spec` 标题含「导出」但无导出断言；`curves-angles.spec` 第 3 条是无 DOM 交互的纯函数级用例；`history-increment` / `snapshot` / `mobile` 把绝对耗时/堆阈值混进功能套件（与 `perf-render.spec` 自述的「功能 e2e 只断言功能正确性，耗时阈值归 perf harness」直接冲突）。

## 7. 覆盖缺口（真实缺口，不等于已通过）

> 状态基准：2026-11-30 工作树，未提交；本轮未跑 ci/e2e/bench/perf。工作树只补了 selftest 侧 5 条只读断言，**e2e 侧缺口一条都没补**，故下表全部仍成立（只读一行已注明增量）。

以下条目经逐文件检索确认**没有对应 e2e 覆盖**；有 selftest 部分覆盖的已在括号中标明。

| 缺口 | 现状 |
|---|---|
| **图片变换拖拽** | 只覆盖 `move` 手柄（`calibration-precheck.spec` 有真实拖动 + 取景框断言）。四角缩放（scale）、旋转（rotate）、斜切/仿射手柄、多手柄协同与吸附锁定、变换的精确撤销回原值（只断言 `history.past.length > 0`）、PDF 多页底图下的变换，**全部无 e2e**；selftest 只有 `imageHandleDragTo` 的对象形态，数组形态 `[a,b,c,d,e,f]` 从未直接喂入 |
| **只读 4 入口** | `read-only.spec` 仅 3 条，只覆盖批量移动、清单可见性、规则配置、`mergeProjectJSON`（外加批注只读与协作恢复两条旁支）。画布绘制/拖动/删除、属性面板任意字段、批量布局全家桶、撤销重做、任何导入（JSON/PDF/DXF/表格/符号/目录）、插件 `state:write`、图层与楼层增删改、快照创建与回滚，**均无拒绝断言**。selftest 侧：工作树已实现（未提交）只读守卫 5 条新断言（G5），此前只覆盖 6 个入口；**e2e 仍是 3 条 / 4 个写入口，缺回归断言** |
| **多标签租约** | 冲突 → claim → `about:blank` 释放有覆盖。**关闭后立即重开（旧租约未过期）的接管、三方标签、心跳超时自动失联、claim 被拒路径、租约与「真实保存（未 stub）」的联合行为全部无覆盖**；且现有断言含 T-07 恒真项 |
| **快照墓碑** | 全仓 `tombstones` 只作为夹具空数组出现。「快照回滚墓碑」「删楼层/删对象的墓碑与协作合并」无任何断言：回滚后删除的对象可能被对端「复活」，当前无证据（selftest 有部分回滚-墓碑保留断言，但不覆盖「快照后创建又删除」的墓碑丢失） |
| **ghost 参照层** | 导入/透明度/清除/不入 `persistableState` 有覆盖；**导出产物未断言**（被烘进 SVG/PNG/DXF 不违反任何断言），selftest 对 `ghostPaint` 零调用，多标签/协作下的 ghost 行为也未覆盖 |
| **dist 入口** | `file-dist.spec` 仅 3 条，且强依赖已构建产物；`file://` 下重开是否读回工程、JSON 导入导出、撤销、楼层、租约、插件、SW 降级**全部无覆盖**；`cap` 探针只写日志不断言 |
| 撤销后时间戳 | 无「编辑 → 撤销 → 对端重连合并」用例：若撤销把 `updatedAt` 回退，对端会当作更旧而丢弃，形成静默数据丢失，而测试全绿 |
| 导入容量上限 | 只有「单文件 32 MB」一维；`OBJECTS_MAX` 导入侧、楼层数上限、快照条数上限、存储配额（只靠注入 QuotaExceeded 模拟）、图片像素尺寸上限、PDF 页数上限均无覆盖 |
| 表格/CSV 大文件 | 只有 2–3 行小样本；无 1k–10k 行、无 GBK/UTF-16 编码、无超长字段截断 |
| 多楼层 × 多底图 × 导出 | 两层图片底图有覆盖；三层以上 + 混合底图类型（空/图/PDF）+ 逐层清单分页未覆盖 |
| 移动端手势/可达性 | 只有点选与侧栏开合；双指缩放、长按、touch 拖拽、模态内 Tab 循环、画布 `tabindex` 顺序未覆盖；无 axe 扫描 |
| 真实双设备 WebRTC | 只有同机双标签；跨 NAT、TURN 鉴权、断网重连长跑未验证 |
| 真实 GPU / 低端真机 / 真实语料 | perf-browser 本机为 SwiftShader；真机帧率与长跑内存、50 组真实工程 A/B 语料均未验证 |
| 英文语义质量 | 只有覆盖率与「无中文残留」自动扫描；语义正确性需人工审校 |

上表任一空白被补上时，必须同时更新本节、§3.3 矩阵与 [performance](performance.md)（如涉及性能读数）。

## 8. 证据分级

回答「这个结论有多硬」时按下面五级标注，**不得跨级转述**：

| 级别 | 来源 | 能证明 | 不能证明 |
|---|---|---|---|
| L1 判据 | `check.mjs` 13 步 / `bench` / `build --check` / `check-sw` / 契约 / `check-gates` | 结构、计数、哈希、体积、阈值越线 | 产品功能正确；且本身可能有 §[engineering](engineering.md)§4.1 的假绿 |
| L2 逐字节 | `tests/golden/` + selftest 导出断言 | 同一输入下产物字节不变 | 画面/语义正确；PNG 只锁签名与尺寸 |
| L3 逻辑自测 | `selftest` 179 分区 / 4,702 断言 | 函数/数据/事务行为（DOM/Canvas 为桩） | 真实渲染、真实浏览器传输层 |
| L4 浏览器 | `tests/e2e`（Chromium，双入口） | 用户路径可走通 | 性能、真实 GPU、其他内核 |
| L5 人工 | [manual-acceptance](manual-acceptance.md) | 当次设备/语料可用 | 可回归性；不得替代 L1–L4 |

未跑就是未跑：**L4 本轮（2026-11-30）未运行**，最近一次为 2026-11-28；L5 无本轮记录。

## 9. 怎么新增一个用例

### 9.1 逻辑自测

1. 在 `scripts/selftest.mjs` 找到对应功能域的分区；没有合适分区时新建 `section('编号. 主题', …)`，编号接在末尾（**不要复用已有编号**，现有重号已让 `--list` 无法唯一定位）。
2. 用 `eq` / `ok` 写断言；失败信息要能直接看出「实际 vs 期望」。
3. 同时写反例（非法输入、越界、缺字段），只写正例的判据不算完成；**不要用 `catch{ ok=true }` 或 `Date.now()>=0` 这类恒真写法**（见 §6）。
4. `node scripts/selftest.mjs` 全绿后断言数会变化 → 跑 `node scripts/badge.mjs` 同步 README 三处锚点与 facts/testing/engineering/modules 计数锚点。
5. 若改了业务输出，先建/更新 golden，并在 commit body 说明输出差异。

### 9.2 浏览器 e2e

1. 在 `tests/e2e/` 新建或追加 `*.spec.mjs`，场景状态放 `helpers/scenes.mjs`。
2. 只断言用户可见结果（DOM 文本、下载字节、弹窗、错误提示），不要断言内部变量名；**耗时/堆阈值不要写进功能 spec**，归 `scripts/bench.mjs` 与 `tests/perf/`。
3. 需要固定数据的用例用 `page.route` 拦截外部请求，禁止真实联网。
4. 等待用 `expect.poll` 或 `waitForFunction`；固定 `waitForTimeout` 只能用于「等一个不可观测的窗口」，且必须同时断言数据层结果（不要用负向 sleep 证明「没发生」）。
5. `node scripts/e2e.mjs <spec>` 本地全绿后，**双入口各跑一遍**（源码 + dist），并确认 dist 产物已重建。
6. 更新本文 §3.3 矩阵与 [facts](facts.md) 的 spec 计数。

### 9.3 新增判据

见 [engineering](engineering.md)§9：必须能单独跑、有读数、配负例、进总闸、写明守什么。

## 10. 测试纪律

- 失败就报失败：禁止放宽断言、删用例、改阈值来变绿；确需调整阈值时按 [performance](performance.md)§3 写「旧值 → 新值 + 理由 + 连续多轮实测」。
- 禁止用 mock / 构造数据冒充真实浏览器或真实语料结果；无法执行的项写「未验证」并说明所需条件。
- 新功能必须同时有 selftest 与 e2e 覆盖；只有一处覆盖时在本文 §7 明确登记。
- 测试样本跨用例共享，禁止每个 spec 各造一份不一致的工程状态；也不要用例尾部手工还原全局变量来依赖执行顺序。
- 断言数量变化必须同步 README 计数锚点与相关文档计数锚点。
- 引用旧读数必须带日期与命令；2026-11-28 之前的 e2e/bench 数字不得当作当前结果。
