# 工程规范与门禁（engineering）

> **读者**：要改代码、跑门禁、判断「绿了到底保证什么」、准备发布的开发者。
> **回答**：构建链与压缩参数、体积预算、13 步门禁逐条约束、`npm run ci` 的真实构成、SW 版本规则、提交前硬门禁、禁止事项，以及**门禁本身的假绿清单**。
> **不回答**：测试分层与用例清单见 [testing](testing.md)，性能读数见 [performance](performance.md)，发布逐条清单见 [release-checklist](release-checklist.md)。
> **原则**：任何「我们保证了 X」都必须能指向一条会变红的判据；没有判据的，就明说不保证。
> **数字口径**：本文数字取自 2026-11-30 本机实测（代码基线 `dcdf8a3`）。易漂移的汇总值以 [facts](facts.md) 与命令现场输出为准。

## 1. 目录与分层

```text
index.html            唯一入口（51 个 classic <script> 按序加载，无内联脚本）
sw.js                 Service Worker（必须在站点根目录，VERSION='359'）
js/common/            第 0 层：纯数据/算法/适配器，不依赖 core/features（9 文件 / 3,180 行）
js/core/              第 1 层：状态、模型、渲染、交互、持久化（14 文件 / 8,700 行）
js/features/          第 2 层：页面级功能（导出、面板、规则、插件…，15 文件 / 8,985 行）
js/core/app.js        第 3 层：入口装配（最后加载）
scripts/              开发期工具与门禁（20 个顶层 .mjs + 4 个 lib + 3 个数据文件，零运行时依赖）
tests/e2e/            Playwright 功能用例（53 spec / 222 用例，devDependency）
tests/perf/           Playwright 真实浏览器性能采集（8 文件）
tests/golden/         逐字节 golden 基线（11 个文件）
contracts/            机器可读契约（adapters / conventions / coupling / plugin-api，共 218 行）
ngm.local/            3 个本地包（core-lease / core-svg-sanitize / format-pdf-vector，726 行 .js）
```

加载链：10 个 vendor + 3 个本地包 + 38 个项目脚本 = **51** 个 classic script，`js/core/app.js` 最后。

分层判据（`scripts/check.mjs` 第 9 步）：

- `js/` 下只允许 `common / core / features` 三个目录；
- `index.html` 的脚本加载顺序必须按层**非递减**（0 → 1 → 2 → 3），不允许层序倒退；
- 新增 `js/**/*.js` 必须被 `index.html` 引用（第 3 步双向核对）；
- 每个 `js/**/*.js` 必须有且仅有一行文件头 `/* 文件名.js —— 职责 */`（`contracts/conventions.json` 的 `headers`）。

classic `<script>` 共享全局作用域，**目录边界是唯一还能被机器核对的模块边界**。跨层直接读取下层数据允许，反向依赖不允许新增：`check.mjs` 按 `contracts/coupling.json` 对 `core → features`（21 条 / 91 次）与 `common → core`（3 条 / 3 次）做「文件+符号+次数」静态计数，并配对必需钩子、登记软调用。但它只统计全仓唯一的顶层声明/调用，局部同名、对象键、1–2 字符标识符与 `globalThis[…]` 动态访问仍会漏，运行时反向回调（persistence→UI 等）也依然存在，见 [ARCHITECTURE](ARCHITECTURE.md)§2。

PDF 出图两条路径：默认 `pdf` 是整页位图（JPEG）+ 清单页；显式 `pdf-vector` 为混合模式——底图/场地/网格整页 JPEG（DCTDecode），对象轮廓与尺寸线走矢量内容流，文字/名称/面积/周长/尺寸、点位图标、标题栏与页脚为透明位图（Flate RGB + SMask）；图纸页与清单页各写一条独立内容流（Type3 空字形 + ToUnicode + `3 Tr`）供选中/搜索/复制。标签数 >300 自动降到 150 DPI（文字层不受档位影响）；`CompressionStream` 不可用时回退整页位图，不产出坏文件。

## 2. 构建链与体积预算

### 2.1 两种使用形态

| 形态 | 入口 | 说明 |
|---|---|---|
| 源码直开 | `index.html` | 双击即可用；脚本逐文件加载，便于调试 |
| 单文件发行包 | `dist/plotpin-standalone.html` | `node scripts/build.mjs` 生成：内联全部 CSS/JS，51 段脚本合并为 1 段、CSP 只签 1 条 sha256，可离线分发 |

### 2.2 内联与压缩的四道工序

1. **`scripts/pack-core.mjs` 内联**：先删 HTML 注释，再折叠标签行首缩进；`<script src="…">` 按 `index.html` 声明顺序替换为内联体。i18n 属性名在源与发行包统一缩写（`data-i18n` / `-title` / `-aria-label` / `-placeholder` → `data-x` / `data-xt` / `data-xa` / `data-xp`）；发行包里 `data-x` 节点文本与 `data-xt/-xa/-xp` 对应的 `title`/`aria-label`/`placeholder` 值，**与 `DICT.zh` 逐字相同**时删除，启动时由 `I18N.apply` 从字典回填（源文件保持可读）。
2. **`scripts/minify-core.mjs` 自研无损压缩**：只做语义安全的删除与等价替换——删注释、行首缩进、空行与行尾空白；字符串/模板字面量/正则逐字节保留；`}` 前语句分号可省；`0.5→.5`；`}` 后换行接标识符时可省。**不做重命名**，源文件不压缩。
3. **terser 合并压缩**（`pack-core.mjs`）：合并后的单脚本交给 terser，参数逐字为

   ```text
   ecma: 2020
   compress: { passes: 6, keep_fargs: false, pure_getters: true, unsafe: true, unsafe_arrows: true }
   mangle:   { toplevel: false }
   ```

   - `mangle.toplevel: false` 是**产品约束**：`plugins.js` 按名探测 `state / toast / scheduleSave / commitChange` 等全局，全量改名会让插件路径失效。
   - 不启用 `compress.toplevel`：它会把未被静态引用的顶层声明当死代码删除（实测 dist 入口 40+ 用例 `ReferenceError`）。
   - `unsafe` 只做本仓库可证明等价的替换（`new Error`→`Error`、`String(x)`→`""+x`、`new RegExp(字面量)`→`RegExp`、常量折叠）；`unsafe_arrows` 只把不使用 `this`/`arguments`/`super`/`new.target` 的函数表达式改为箭头函数。terser 版本精确锁定（devDependency `5.51.2`），发行包仍零运行时依赖。
   - 不采用且已证伪的开关：`unsafe_methods` + `unsafe_undefined`（实测 dist **+36 B**）、i18n 四表前缀共享（**+9,212 B**）、i18n 五表压成扁平数据块（**+2,473 B**）。`booleans_as_integers` 因仓库大量 `x !== false` 语义检查而不启用。
4. **CSP 签名**：合并体整体交给 `vm.Script` 解析（顶层 `let/const` 重名等词法冲突直接让构建失败），再对合并体算 1 条 `sha256` 写入 `Content-Security-Policy`。

代价：构建耗时增加、生产栈帧变短名、对未文档化全局名的隐式依赖会静默失效。**变更 terser 版本或任一参数都会让产物 SHA256 漂移**，进而使 `build --check` 与 SW 版本抖动；升级必须同批重跑构建、双入口 e2e 与 SW 校验。

### 2.3 `build.mjs --check` 的真实判据

| 判据 | 失败条件 |
|---|---|
| 体积上限 | 产物 > 901,120 B（880 KiB，`scripts/lib/budget.mjs`） |
| 构建确定性 | 同一份源连续两次构建的 SHA256 或字节数不同 |
| CSP 存在 | 发行包缺少 `Content-Security-Policy` |
| CSP 脚本策略 | `script-src` 含 `'unsafe-inline'` |
| CSP 哈希数 | 内联脚本数（剔除 HTML 注释）≠ `sha256-…` 白名单条数 |
| 登记哈希 | 构建结果的 SHA256 / 字节数 / gzip 字节数与 `scripts/dist-manifest.json` 不一致 |
| 登记缺失 | `scripts/dist-manifest.json` 不存在或不是合法 JSON |
| 本地产物 | `dist/` 存在时，其字节或哈希与源码重建不一致 |
| gzip 体积 | gzip > 307,200 B（300 KiB）；> 290,816 B（284 KiB）只预警 |
| 预算常量 | `dist-manifest.json` 的 `maxBytes / gzipMaxBytes` 与 `scripts/lib/budget.mjs` 不一致 |

改 `js/**`、`css/**`、`index.html` 后必须运行 `node scripts/build.mjs` 刷新登记值，否则门禁必红。**它不校验「产物能双击打开、运行正确」，只校验可复现、哈希、体积、CSP 结构与登记一致。**

### 2.4 体积现状与红线

| 指标 | 值（2026-11-30 实测，来源 `scripts/dist-manifest.json` + `scripts/lib/budget.mjs`） |
|---|---|
| 源码重建 raw | 871,861 B（851.4 KB） |
| 源码重建 gzip | 283,871 B（276.2 KB） |
| raw 硬上限 | **901,120 B（880 KiB）**，余量 **29,259 B** |
| gzip 硬上限 / 预警 | **307,200 B（300 KiB）** / 290,816 B（284 KiB），余量 **23,329 B** |
| 分级预警（不阻断） | raw 余量 <8,000 B 警告、<6,000 B 强警告；gzip >284 KiB 预警、>300 KiB 判红 |
| `dist/` 实际文件 | 871,861 B，sha256 `d41d76cc…`，与源码重建一致（`dist/` 未被 git 跟踪） |

- 改造期红线（逐任务执行，任一触发即停并上报）：单任务 raw ≤3,000 B、单阶段 ≤5,000 B、单任务 gzip ≤1,200 B；余量 <8,000 B 时不得开新功能，必须先用实测（raw 与 gzip 各自降幅）证明有可兑现的回收来源，或先砍口径。
- 阈值常量只在 `scripts/lib/budget.mjs` 维护，`build.mjs --check` 会交叉校验 manifest 与常量一致（避免「报告一套、门禁另一套」）。
- **不得自行调高上限**：880/300 KiB 是 2026-11-28 用户两次明确授权后的边界（820/280 → 840/288 → 880/300）。再调必须再次获得明确授权，并同批记录理由与实测余量；不得改预算常数来规避回收。
- 已证伪的回收手段不得重复列入计划：dist 注释、行首缩进、重复字符串池化、i18n 英文包、terser 全量改名。`size-report` 的重复字符串/重复行是压缩前账面值，只能当线索，dist 可回收应为 0。

### 2.5 单文件发行版与 Service Worker

- 源码多文件入口（`index.html`，经 http(s) 打开）：根目录 `sw.js` 负责 PWA 预缓存与版本升级，预缓存输入 **56** 个；`file://` 下不注册。
- 单文件发行版：**不含 Service Worker**，也不含 `js/`、`css/`、`sw.js`；CSS/JS/图标全部内联，离线由文件自身保证。PWA 安装、预缓存与版本升级只对源码多文件入口成立。
- `file://` 历史实测（Chromium，2026-11-14 记录）：IndexedDB 读写、`localStorage`、Blob 下载、CSP 内联哈希正常；导入图片/PDF 底图、比例预设、点位与区域、PDF/CSV 导出通过；唯一差异是 SW/PWA（按协议置 `sw=false`，不注册、不报错）。

**SW 版本规则（`check.mjs` 第 12 步 + `scripts/check-sw.mjs`）**：

1. 预缓存输入的内容指纹必须与提交入库的 `scripts/sw-inputs.sha256` 一致（当前 `version=350` + 56 条哈希）；
2. 清单里的 `version` 必须等于 `sw.js` 的 `VERSION`（工作树为 `350`，上一轮基线为 `339`；56 个预缓存输入未变）；
3. **改了任何预缓存输入（`js/**`、`css/**`、`index.html`、`manifest.webmanifest`、图标等）必须先 bump `VERSION`，再运行 `node scripts/check-sw.mjs --update`**；未 bump 时 `--update` 会**拒绝写入**；
4. `VERSION` 不允许回退（`check-gates` 场景 9 会构造回退让它变红）。

## 3. 门禁总闸

### 3.1 `npm run ci` 的 12 条命令

```text
npm run ci = node scripts/check.mjs --selftest            # 13 步总闸（含 selftest / 契约 / 插件 API / SW / CSS）
          && node scripts/check-ngm.mjs                    # vendor ↔ ngm.json ↔ ngm.lock 三角对账
          && node scripts/test-local.mjs                   # 3 个本地包共 54 项
          && node scripts/check-sw.mjs                     # 预缓存指纹 ↔ sw-inputs.sha256 + VERSION
          && node scripts/check-contracts.mjs              # 4 类约定 11 项真实核对
          && node scripts/check-plugin-api.mjs             # PlotPin 31 键 ↔ 契约双向
          && node scripts/i18n-scan.mjs --check            # i18n 5 条阈值
          && node scripts/check-discipline.mjs --strict    # 文档纪律 13 问（低于 L3 退 1）
          && node scripts/check-deletions.mjs              # docs/deletions.md 六字段 + 假删除
          && node scripts/bench.mjs                        # Node 桩 14 条性能阈值
          && node scripts/build.mjs --check                # 单文件产物重建与登记比对
          && node scripts/check-gates.mjs                  # 正面基线 10 条 + 25 种人为破坏

npm run ci:full = npm run ci && npm run test:e2e           # 追加源码入口 e2e
```

共 **12** 条命令，不含 e2e、perf-browser。`check.mjs --selftest` 内部已经聚合执行 `check-contracts` / `check-plugin-api` / `check-sw` / `badge --check` / `i18n-scan` / CSS 结构等判据，单列只是失败时用来定位到具体判据，**不要因为它们单独绿就跳过总闸**。

| 命令 | 角色与归属 |
|---|---|
| `node scripts/check.mjs` | 不带参数：不跑 selftest、不跑 i18n 的快速自检（`npm run lint`） |
| `node scripts/check.mjs --selftest` | 13 步总闸（见 §3.2）；`npm run ci` 第 1 条、Actions `test` job |
| `node scripts/check-gates.mjs` | 门禁的牙齿：基线 10 条 + 25 种破坏（见 §3.4） |
| `node scripts/e2e.mjs` | Chromium 功能 e2e；不在 `npm run ci`，`npm run ci:full` 才含 |
| `node scripts/perf-browser.mjs` | 浏览器性能采集；不在 `npm run ci`、不在 CI |

`--selftest` 与 `npm run lint`（不带参数）的口径不同：`npm run lint` 不跑 selftest、不跑 i18n。

### 3.2 `check.mjs` 的 13 步与逐条约束

| # | 检查 | 执行条件 | 约束（违反即红） |
|---|---|---|---|
| 1 | 语法 | 总是 | `node --check` 覆盖 `js/**`（38）、`ngm.local/**/*.js`（3 包）与 `scripts/**/*.mjs`、`sw.js`；并校验 `app.js` 注册路径指向根目录 `sw.js`。当前读数：39 项目脚本 + 3 本地包语法正确 |
| 2 | 入口资源存在 | 总是 | `index.html` 引用的本地脚本/样式/manifest 必须存在 |
| 3 | 入口引用完整 | 总是 | `js/**` 每个脚本都必须被 `index.html` 引用；本地 ngm 包的 `browser`/`adapter`/`test` 由 `check-ngm` 核对 |
| 4 | 离线承诺 | 总是 | 入口、CSS、JS 与本地 ngm 包不得出现远程脚本/样式/资源（白名单集中在 `scripts/lib/offline-scan.mjs`） |
| 5 | 断言数一致 | 总是 | `scripts/badge.mjs --check`：README 三处锚点存在且等于 selftest 实际断言数（4,665），并校验 facts/testing/engineering/modules 计数 |
| 6 | 契约 | 总是 | `check-contracts.mjs` 先做结构校验（规则被删空即红），再真实核对四类约定；当前 **11 项核对 / 0 违约** |
| 7 | 插件 API 面 | 总是 | `check-plugin-api.mjs`：`PlotPin` 顶层键 ↔ 契约双向一致；当前 **31 键 / 清单 31 条 / 0 泄漏 / 0 落空 / 0 运行时改写**，API 1.1.0 / 8 项能力 |
| 8 | 删除账本 | 总是 | `check-deletions.mjs`：`docs/deletions.md` 六字段齐全、日期合法、路径不在 `git ls-files`（抓假删除）；当前 1 条记录 / 269 个受跟踪文件 / 0 违约 |
| 9.1 | 状态写入口 | 总是 | `state = …` 只允许出现在 `model.js` 的 `let state` 声明与 `persistence.js` 的 `replaceState()` 内；`scripts/**` 仅放行显式夹具 |
| 9.2 | 跨层耦合计数 | 总是 | `contracts/coupling.json` 按「文件+符号+次数」**严格相等**；`core → features` 21 条 / 91 次、`common → core` 3 条 / 3 次，只减不增 |
| 9.3 | 钩子配对 | 总是 | `callHook ↔ registerHook` 一一配对；8 个 `REQUIRED_HOOKS` 必须同时有提供方与调用点。当前 **13 个提供方 / 13 个被调钩子 / 44 处调用 / 8 个必需** |
| 9.4 | 软调用登记 | 总是 | `typeof X==='function'` 形式必须按 `required / host / optional / param` 分类登记；当前 13 条（5/2/5/1），次数严格相等、只减不增 |
| 10 | 逻辑层自测 | 仅 `--selftest` | 执行 `scripts/selftest.mjs`，退出码纳入门禁；当前 179 个分区 / 4,665 条断言 / 加载 52 个脚本 |
| 11 | i18n | 仅 `--selftest` | 覆盖率 ≥40%（当前 **55.01%**，按出现次数逐次判定）、缺口 ≤10（当前 **0**）、UI 硬编码 ≤20（当前 **17**）、已字典待接入 ≤150（当前 **150**）、模板内 UI 文案 =0 |
| 12 | SW 缓存版本 | 总是 | 预缓存输入指纹必须与 `scripts/sw-inputs.sha256` 一致，清单 `version` 等于 `sw.js` 的 `VERSION`（工作树 350；`VERSION` 339→350 已随 P0/T-08/T-09/T-10 逐次 bump，56 个预缓存输入不变） |
| 13 | CSS 结构 | 总是 | 去注释/字符串后花括号必须配平（未闭合的 `@media` 会静默吞掉其后所有规则） |

注意：第 5 步 `badge.mjs --check` 内部会先跑一次 selftest，第 10 步再跑一次；`--selftest` 下 selftest 实际执行两次。这是刻意保留的「README 断言数必须与真实断言数同源」判据。

**9.1～9.4 各抓什么、盲区剩什么**：

- **9.1 状态直赋值**：抓「绕过 `replaceState` 改现场」。盲区：`state.x = …` 字段级写、`Object.assign(state, …)`、别名赋值、**跨行赋值**（`state` 换行后再 `=`）。
- **9.2 耦合计数**：抓「新增跨层调用」。跳过同文件局部同名、对象字面量键与 1–2 字符标识符；按「文件+符号+次数」而不是行号，注释/格式化不会误报，但 `eval`/字符串内调用、`globalThis[…]` 访问会漏。`common → core` 的 3 条是已知违规，只能下调。
- **9.3 钩子配对**：抓「调用了但没人注册 / 注册了但没人调用」。盲区：`REQUIRED_HOOKS` 由正则从源码字符串解析（见 §4.1），且钩子实现体内部再引其他层符号不在本规则范围（由 9.2 看）。
- **9.4 软调用**：抓「用 `typeof` 猜能力」的隐式依赖。分类后 `required` 仍是真实依赖，只是登记而非消除；新增必须说明为什么不能改成钩子。

单项命令：`npm run contracts[:selftest]`、`npm run api[:selftest]`、`npm test`、`npm run bench`、`npm run gates`、`npm run test:e2e`、`npm run perf:browser`、`npm run build`、`npm run test:local`、`npm run check:ngm`。

### 3.3 本地包测试（`scripts/test-local.mjs`）

跑 `ngm.local/**/test/*.test.mjs`，3 个包共 **54 项**断言：

| 包 | 断言 |
|---|---:|
| `@local/core-lease` | 23 |
| `@local/core-svg-sanitize` | 20 |
| `@local/format-pdf-vector` | 11 |
| 合计 | **54**（不计入 selftest 的 4,665） |

`check-ngm` 在 vendor 之外还核对 `ngm.local`：manifest 合法、`browser` 入口被 `index.html` 加载且排在自包 adapter 之前、`contracts/adapters.json` 的 `localAdapters` 已登记并保留承诺名。已知强度差：`ngm.local` **没有**逐文件 sha256 / 聚合 digest / CRLF 校验（vendor 有 `scripts/ngm-vendor-digest.json`），`test` 入口只查存在，实际执行靠 `test-local.mjs`。

### 3.4 门禁牙齿（`scripts/check-gates.mjs`）

在系统临时目录整仓副本里先跑**正面基线**（10 条，未破坏副本必须全绿），再构造 **25 种**破坏，断言对应门禁非 0 退出且输出命中目标错误关键字；仓库本身一个字节不改。全量本机约 4–5 分钟，可用 `--only 1,3,18` 分批。

代表性场景：渲染入口注入 4 ms 忙等 → `bench.mjs`（P95）红；`dist` 产物追加一行 / CSP 哈希与脚本体错位 → `build.mjs --check` 红；新增未登记跨层调用 / 未分类软调用 / 缺必需钩子 / `replaceState` 外直赋值 → `check.mjs` 红；预缓存输入变更不 bump → `check-sw.mjs` 红；UI 模板新增硬编码中文 / 覆盖率跌破 → `i18n-scan.mjs --check` 红；删除一条真实 selftest 断言 → `badge.mjs --check` 红。逐条表见 [testing](testing.md)§5。

一条从未红过的判据不算成立；新增判据必须同时准备可构造的负例。

**工作树遗留**：本轮改了 4 条门禁脚本（`offline-scan` 协议相对 URL、`check.mjs` 的 `REQUIRED_HOOKS` 解析、`bench.mjs` 的 `--brute` 过滤、`check-deletions.mjs` 的 `###` 块边界），并已把这 4 条落成可复跑的破坏样本（`check-gates.mjs` 场景 21–24，场景集由 21 条扩到 25 条）。

## 4. 门禁可信度（必须知情）

### 4.1 五处已确认的假绿与当前状态

> **状态基准：2026-11-30 工作树，未提交；本轮未跑 ci/e2e/bench/perf。**

这些不是「可能会」，而是**基线 `dcdf8a3` 上可一行构造、门禁仍然全绿**的绕过路径。看到相应门禁绿，不能推出「这件事没问题」。工作树已改了其中四条脚本，但**四条都没有对应的 `check-gates.mjs` 破坏样本**，因此只能记「门禁已改，破坏样本未补」。

| # | 假绿 | 位置 | 一行构造 | 后果 | 工作树状态 |
|---|---|---|---|---|---|
| 1 | X-12 删除账本只解析 `##` | `scripts/check-deletions.mjs`（旧实现只对 `## ` 触发 flush，`###` 被当功能级说明跳过） | 新删除写成 `### 2026-12-01 · 删除 xxx` | `docs/deletions.md` 的真实记录全是 `###`，唯一 `##` 记录内容是「暂无」。六字段齐全、日期、`git ls-files` 假删除三项校验对真实记录一次都没跑过 | **门禁已改，破坏样本未补**：`###` 现在也作为块边界，并检查「`###` 功能级记录里出现受跟踪路径」的错层形态 |
| 2 | G-01 协议相对 URL 漏检 | `scripts/lib/offline-scan.mjs`（旧三套正则都要求字面 `http(s)://`） | `<script src="//cdn.example.com/a.js">`、`url(//cdn/a.png)`、`fetch('//cdn/api')` | 离线承诺（第 4 步）与发行包外链校验同时被绕；发行包会被判「离线安全」 | **门禁已改，破坏样本未补**：html / css / js 三组正则均已支持 `//host/...` |
| 3 | G-02 i18n 三通道 | `scripts/i18n-scan.mjs`（模板属性只匹配双引号；`markup()` 排除含 `<`/`>` 的字面量；`\uXXXX` 不参与 HAN 判定） | `<span title='删除'>` / `'<b>删除</b>'` / `'\u5220\u9664'` | 三条都不进任何计数，连 `hardcoded` 分母都不进；覆盖率与 UI 硬编码读数偏低 | **未修** |
| 4 | G-03 `REQUIRED_HOOKS` 正则解析 | `scripts/check.mjs` 第 9.3 步（旧实现用正则从保留字符串的源码里抓数组） | 在 `js/core/config.js` 放一行字符串 `"REQUIRED_HOOKS = Object.freeze(['collab.onLocalChange'])"` | 首个匹配优先，必需钩子从 8 条退化为 1 条，其余 7 条失去「必须注册 + 必须有调用方」检查；旧兜底只覆盖「解析为空」，没有条数下限与去重 | **门禁已改，破坏样本未补**：改为锚定声明行 + 去重 + `REQUIRED_HOOK_MIN` 最少 8 条 |
| 5 | G-04 `bench --brute` 移除 `heapUsed` | `scripts/bench.mjs` 的 `gateList()` 尾部旧 `.filter(g => !(out.ruleCheckBruteMs !== undefined && g.name === 'heapUsed'))` | `node scripts/bench.mjs --brute` | `heapUsed ≤ 64 MB` 这条内存门禁被静默摘掉，无注释、无日志；`check-gates` 也不覆盖该组合 | **门禁已改，破坏样本未补**：该过滤逻辑已移除 |

**仍未修**（改脚本也不代表这些消失）：G-05 `check-ngm.mjs` 的 `--update-vendor-digest` 可一键重写字节基线、`keeps` 只做子串匹配；G-06 `build.mjs` / `pack-core.mjs` 的 terser `unsafe` / `pure_getters` 没有产物指纹哨兵；`badge.mjs` 的写模式可把断言数锚点自动改小（无单调性基线）；`lib/budget.mjs` 的上限可上调且无棘轮；`build.mjs` 的内联脚本计数只认无属性 `<script>`（内联 `type="module"` 不计）；`check-discipline.mjs` 的第 11 问按**文件名模式**豁免长文档；`selftest.mjs --filter` 命中 0 个分区仍退 0；`check-deletions.mjs` 用 UTC 日期判「未来」会假红。

### 4.2 修复卡

| 卡 | 目标 | 判据（修完必须同时满足） | 现状 |
|---|---|---|---|
| **T-05** | `tests/perf/browser-baseline.perf.mjs` 的性能门禁改用「中位数或最差轮」，不再「3 轮逐指标取最小值」 | `MIN_ROUNDS`/`mergeMin`/`adopted:'min'` 改为中位数（或最差轮），并在文件头写明「阈值 × 轮数」口径；同时把跨机硬编码基线（`frameP95:16.7` 等，2026-11-06 本机 ×2 余量）参数化到 host 档位或改同机对照实现 | **未修**。当前门禁实为「3 次抽奖取最好」，真实退化只要能凑出 1 轮好成绩就放行；`frameP95:16.7` 与负载无关，等于对 10k 对象也要求 60 fps |
| T-05a（同源） | `scripts/bench.mjs` 的 `heapUsedMB` 也在 `MIN_FIELDS` 里 | 堆类指标改取最大轮或中位数；`gateList` 前置断言每个 `value` 是有限数值，否则记为失败项（当前 `undefined > limit` 恒 false → 指标缺失静默通过） | **未修** |
| G-01 / G-03 / G-04 / X-12 | 上表 1、2、4、5 条假绿 | 每条都要配一个 `check-gates` 破坏场景（协议相对 URL 探针、`###` 删除记录含受跟踪路径、`title='中文'`、`REQUIRED_HOOKS` 部分匹配、`--brute` 下门禁条数不变） | 脚本侧：**工作树已实现（未提交）**；破坏样本：**已补**（`check-gates.mjs` 场景 21–24，全量 25/25 通过） |
| G-02 / G-05 / G-06 | 上表第 3 条 + vendor digest / terser 哨兵 | 见 §4.1 末段 | **未修** |

### 4.3 当前门禁状态

> **状态基准：2026-11-30 工作树，未提交；本轮已实跑 `npm run ci`（exit 0）与受影响域 e2e（8 例）；e2e 全量与 perf-browser 未跑。**

「上一轮」= 基线 `dcdf8a3` 的实测；「工作树」= 带本轮 P0/P1 修复、尚未提交但已重跑门禁的状态。两者不可混用。

| 门禁 | 上一轮实测（基线 `dcdf8a3`） | 工作树（未提交，2026-11-30 实跑） |
|---|---|---|
| `node scripts/check.mjs` | 绿（39 项目脚本 + 3 本地包语法正确；契约 11 项 0 违约；插件 API 31 键 0 泄漏；钩子 13/13/43/8；SW `VERSION=339`） | 绿（同左，钩子 13/13/44/8，SW `VERSION=359`） |
| `node scripts/selftest.mjs` | 4,613 断言 / 176 分区 / 加载 52 个脚本 | 4,702 断言 / 0 失败（+52：P0 11 条 + T-02/T-03/T-07 14 条 + T-08 9 条 + T-09 18 条） |
| `node scripts/badge.mjs --check` | 绿（176 分区 / 51 脚本 / 53 spec / 13 步） | 绿（断言锚点已同步到 4,665 / 179 分区） |
| `node scripts/i18n-scan.mjs --check` | 绿（55.28% / 缺口 0 / UI 17 / 待接入 150） | 绿（**55.01% / 缺口 7** / UI 17 / 待接入 150）：新增只读提示文案带来 7 条缺口，阈值 ≤10 仍有余量 |
| `node scripts/check-discipline.mjs --strict` | 绿（13/13 → L4） | 绿（13/13 → L4，124 条命令可解析） |
| `node scripts/check-deletions.mjs` | 绿（1 条记录 / 269 文件 / 0 违约） | 绿（1 条 / 0 违约）；`###` 块边界与场景 21 已补 |
| `node scripts/test-local.mjs` | 绿（54 项） | 绿（54 项，随 ci 重跑） |
| `node scripts/bench.mjs` | 未运行 | 绿（随 ci 实跑；`heapUsed` 过滤已移除，实测 25.91 MB ≤ 64 MB） |
| `node scripts/build.mjs --check` | **红** | **绿**（871,861 B / gzip 283,871 B / sha256 `d41d76cc…`） |
| `npm run ci` 全链 | 未运行 | **绿（exit 0）**：12 条命令串联通过 |
| e2e / perf-browser | 未运行 | e2e 全量已跑：221 通过 + 1 跳过（`collab.spec` 的 5 分钟浸泡默认 `COLLAB_SOAK` 门控）；perf-browser 已按 T-10 取 before/after 读数（见 [performance](performance.md)§4.3） |

**`build.mjs --check` 已转绿（工作树，T-10 重建后）**：

1. `dist/plotpin-standalone.html` 已重建为 **871,861 B / gzip 283,871 B / sha256 `d41d76cc…`**，二次构建同哈希；
2. `scripts/dist-manifest.json` 已同步为 **871,861 / 283,871**，`--check` 逐字节比对通过。

体积余量按新值算：raw 29,259 B、gzip 23,329 B（相对 901,120 / 307,200），仍高于 8,000 B 的分级预警线。

**结论：工作树 `npm run ci` 已 exit 0，`build --check` 绿。** 但 e2e 全量与 perf-browser 仍未跑，且工作树未提交；任何「发布验证完成」的说法仍需在发布环境重跑后才成立。

### 4.4 其余必须知情的边界

| 判据 | 真实边界 |
|---|---|
| `check-sw.mjs` | 基线是提交入库的 `scripts/sw-inputs.sha256`，不依赖 git 工作区，干净检出同样生效 |
| `bench.mjs` | 绝对阈值在本机负载/Node 版本变化时会漂移；不同机器不可直接比较，只能看是否越线；`heapUsed` 取 3 轮最小值 |
| `build.mjs --check` | 不校验运行正确性；terser `unsafe` / `pure_getters` 的等价性**没有产物指纹哨兵**，只靠 selftest + e2e 兜底 |
| `badge.mjs --check` | 只校验计数锚点一致，不校验断言本身是否有效（见 [testing](testing.md)§6） |
| `i18n-scan.mjs` | 只扫静态字面量与模板 `${}` 内的字面量，不证明译文语义正确；动态拼接与 §4.1 三条通道仍会漏 |
| `e2e` | 不在 `npm run ci`；缺 Playwright/Chromium 时打印 `[SKIP]` 并退 **2**，不伪装通过 |
| `perf:browser` | 不在 `npm run ci`、不在 CI；本机为 SwiftShader，数据不能当真实 GPU 结论 |
| Actions | 最后核查 2026-11-15（`test` 转绿，两个 `e2e` job 一绿一红，红的为 `perf-render.spec.mjs` 像素采样），**不作发布门禁**；发布以本地门禁为准 |
| 本地纪律 | 漏跑、跑一半、看到红仍合并，只能靠人工约束 |

## 5. 契约与对外 API 面

### 5.1 `contracts/conventions.json`（四条静默漂移）

| 约定 | 判据 |
|---|---|
| 版本号三处一致 | `package.json.version` = `ngm.json.version` = `PlotPin.version` |
| i18n 键对齐 | `zh`/`en` 同键集；`index.html` 的 `data-x` / `data-xt` / `data-xa` / `data-xp` 键都有译文 |
| 文件头唯一 | 每个 `js/**/*.js` 恰好一行 `/* 文件名.js —— 职责 */` |
| 枚举同源 | `POINT_SCALE_SHAPES` 的键集 = `TYPE_SHAPES` |

契约文件既是判据来源又是被检查对象，因此逐条核对前先做结构校验：`versionSources` 至少 3 条、`i18n`（`source` + `html`）、`headers.root`、`enums` 至少 1 条，缺一即报违约；全部核对完成后读数还须 ≥6，低于基线同样报违约。`--selftest` 造一棵必然违约的临时树，断言四类漂移各被识别一次，并断言「规则清空」会被拒绝。

### 5.2 `contracts/plugin-api.json`（31 个顶层键）

`check-plugin-api.mjs` 用词法器（不是正则）抽取 `js/features/plugins.js` 的 `PlotPin` **顶层键**，与清单双向比对；遇到无法静态确认的结构（动态赋值、计算属性、非字面量对象）直接 **fail-closed** 报错退出，不猜、不跳过。

- 代码有、清单无 → API 泄漏（插件可依赖、下次改名即静默破坏兼容）；
- 清单有、代码无 → 承诺落空（运行时 `undefined`）。

盲区：运行时改写探测只认 4 种形态（`window.PlotPin.x=1`、`Reflect.set`、`Object.defineProperty` 之外的写法可能漏）。

### 5.3 插件 API 版本与能力白名单

- `PlotPin.apiVersion`（插件 API 版本，当前 1.1.0）≠ `PlotPin.version`（应用版本，须与 `package.json` 一致）。
- 兼容矩阵：`1.0 / 1.0.0 / 1.1` 通过；`1.2` 拒绝（次版本高于宿主）；`2.0` 拒绝（主版本不兼容）；缺失/畸形拒绝并说明合法写法。
- 能力白名单（封闭集合，未知能力直接拒绝，共 8 项）：`state:read`、`state:write`、`annotate`、`types`、`icons`、`export`、`import`、`rules`。`rules` 在沙箱 Worker 内注册会被明确拒绝，规则只能经 `PlotPin.registerRule(def, owner)` 注册。
- 隔离：`loadPlugin` 把插件源码放进 `Blob`，用 `new Worker(blobURL)` 执行；主线程与 Worker 只通过带随机 token 的 `postMessage` 通信，Worker 内硬化 `fetch`/`indexedDB`/`XMLHttpRequest`/`WebSocket`/`EventSource`/`importScripts`/`caches`/`localStorage`/`sessionStorage`/`navigator`/`location`/`postMessage`/`addEventListener`/`self`/`Worker`/`SharedWorker`/`BroadcastChannel`/`MessageChannel`/`MessagePort`（全局与原型链）。
- 超时：初始化与每次调用（含导出/导入）上限 2000 ms，超时由主线程 `worker.terminate()` 硬终止；失败只让该插件进入 `disabled` 并 toast。
- 明确限制：一个插件一个 Worker；`code` 必须为字符串；`addObjects` 单次 ≤500；`getState / addObjects / addAnnotation` 按固定 60 s 窗口限流（60 / 30 / 60 次）；清单原文超过 192 KB 在 `JSON.parse` 前按 UTF-8 字节拒绝；Worker 是**隔离边界而非完整语言级沙箱**，仍可访问 `console/Blob/crypto` 等无主工程权限的 Worker 全局，且不设 CPU/内存配额。
- 弃用策略：`contracts/plugin-api.json` 是唯一键清单，不得为临时需求改键。旧键退出走三步：契约标记 `deprecated since <minor>，替代键 <key>` → 至少跨 2 个次版本新旧并存 → 增加「旧键不再被示例/文档引用」断言、登记 `docs/deletions.md`、同批 bump minor。

### 5.4 `contracts/coupling.json`（耦合计数基线）

`check.mjs` 9.2～9.4 的唯一基线文件，按 `文件 + 符号 + 次数` 记录，**不做位置断言**：

| 字段 | 当前基线 | 规则 |
|---|---|---|
| `coreToFeatures` | 21 条 / 91 次 | 实际计数必须与登记**严格相等**；只允许删除或下调次数 |
| `commonToCore` | 3 条 / 3 次 | 已知违规，只减不增 |
| `softCalls` | 13 条（5 required / 2 host / 5 optional / 1 param） | 新增必须带理由 |
| 必需钩子 | 13 个提供方 / 13 个被调钩子 / 44 处调用 / 8 个必需 | 定义在 `js/core/config.js` 的 `REQUIRED_HOOKS` |

**为什么不用行号**：行号随注释、空行、格式化漂移，会导致基线频繁失效并被「顺手放宽」；次数只在真实增删调用时变化。改基线的唯一合法方向是减少：先改代码，再同步 `coupling.json` 的计数。

## 6. 资源上限（`APP_LIMITS`，唯一来源 `js/core/config.js`）

| 常量 | 值 | 作用 |
|---|---|---|
| `ZOOM_MIN` / `ZOOM_MAX` | 0.02 / 200 | 画布缩放夹取 |
| `ICON_SCALE_MIN` / `ICON_SCALE_MAX` | 0.2 / 8 | 图标倍率 |
| `SEG_LABEL_MIN_PX`（可调 10–60） | 26 px | 段长标注最小屏幕像素 |
| `LABEL_LOD_NAME_PX` / `LABEL_LOD_TAG_PX` | 18 / 16 px | 屏幕标签 LOD 阈值（仅交互帧；导出恒带标签，选中对象始终显示） |
| `LABEL_LOD_POINT_DENSITY` | 3600 个/百万像素² | 点符号标签密度阈值 |
| `BG_MAX_EDGE` / `BG_JPEG_QUALITY` | 3000 px / 0.85 | 底图降采样与透明图转 JPEG |
| `BG_RECOMPRESS_LIMIT` / `BG_MAX_DECODE_PIXELS` | 6 MB / 40 MP | 透明底图转 JPEG 阈值 / 单张底图解码上限 |
| `ASSET_MAX_BYTES` / `IMPORT_FILE_MAX_BYTES` | 16 MB / 32 MB | 单个内容寻址资产 / 所有导入文件 |
| `IMPORT_TEXT_MAX_CHARS` / `IMPORT_ROWS_MAX` / `IMPORT_ENTITIES_MAX` | 32 MB / 20000 / 100000 | 文本字符数 / 表格行数 / DXF·PDF 实体数 |
| `OBJECTS_MAX` / `HISTORY_MAX` | 100000 / 20 | 单工程对象总数 / 撤销栈深度 |
| `TOMBSTONE_MAX` / `TOMBSTONE_EVICT_BATCH` / `TOMBSTONE_RETENTION_DAYS` | 100000 / 2000 / 730 天 | 墓碑硬上限 / 增量淘汰批量 / 保留窗口 |
| `COVERAGE_TARGET_CELLS` / `COVERAGE_MAX_CELLS` | 18000 / 200000 | 覆盖率固定目标格数 / 单次分析总格数上限 |
| `COVERAGE_CELL_MIN_M` / `COVERAGE_CELL_MAX_M` | 0.03 / 10 | 格边夹取区间（m） |
| `SNAPSHOT_MAX_PER_PROJECT` / `SNAPSHOT_MAX_BYTES_PER_PROJECT` | 20 / 16 MB | 每工程快照条数 / 数据总量 |
| `SHAPE_POINTS_MAX` / `PROPS_KEYS_MAX` | 10000 / 64 | 顶点数 / 自定义属性键数（载入截断并记 audit） |
| `DORI_LEVELS`（独立常量，不在 `APP_LIMITS`） | 25 / 62.5 / 125 / 250 px/m | 侦测/观察/识别/辨认判读距离阈值（IEC 62676-4 表 1，Johnson 判据） |

导入侧统一由 `importLimitErrors(spec)` 判定；业务代码不得另写魔法数字。DORI 最远判读距离由 `doriMaxDistance()` 计算：`d = resPx / (2·T·tan(fov/2))`；水平像素与张角存可选字段 `props.camResPx` / `props.camFov`（缺失时显示「未填」，不进 schema 必填项）。

### 6.1 标签 LOD（`render.js`）

- **尺寸判据**（矩形/折线/圆弧等有世界尺寸的对象）：对象世界包围盒投影到当前屏幕后的高度低于标签自身高度时不画——名称 chip 18 px、面积/周长与坐标/段长 tag 16 px。旋转/斜切已含在 AABB 内；开放折线取包围盒长边。
- **密度判据**（点符号，`phys=0`）：图标按屏幕像素固定绘制，尺寸判据永远不成立；改为「可见符号点数 / 其屏幕包围盒面积」，阈值 3600 个/百万像素²（由 dense 夹具标定：1:200 实测 1419 保留、1:500 实测 8860 隐藏，取几何中点圆整）。计数复用静态层重建的既有可见性遍历，不另开遍历。
- **作用范围**：仅交互帧的静态层。导出（PNG/SVG/PDF）、命中测试、快照、协作数据一律不经过 LOD，任何缩放下导出的标签都与改动前逐字节一致。选中对象始终显示全部标签：静态层内容键包含「被 LOD 隐藏的选中对象」，选中变化强制重建一次位图。
- **场地标注**不进 LOD，继续按自身规则绘制。

## 7. 提交前硬门禁

每次本地提交前，**至少**跑完这五项并逐条核对数字（不是只看退出码）：

| # | 命令 | 通过条件 |
|---|---|---|
| 1 | `node scripts/check.mjs --selftest` | 13 步全绿；断言数与 README 一致 |
| 2 | `node scripts/badge.mjs --check` | 断言 / 分区 / 脚本 / spec / 步数五个锚点全部等于实测 |
| 3 | `node scripts/build.mjs`（改了 `js/**`、`css/**`、`index.html` 时） | 登记值刷新，二次构建同哈希 |
| 4 | `node scripts/check-sw.mjs --update`（改了预缓存输入时，**先 bump `VERSION`**） | 清单与当前输入一致 |
| 5 | `node scripts/check-discipline.mjs --strict` + `node scripts/i18n-scan.mjs --check`（改了文档/文案时） | 13/13；i18n 五条阈值不越线 |

完整发布链见 [release-checklist](release-checklist.md)；渲染/性能相关改动额外跑 `node scripts/bench.mjs`，再考虑 `node scripts/perf-browser.mjs`（读数口径见 [performance](performance.md)）。

约定式提交：`feat(scope): …` / `fix(scope): …` / `perf(scope): …` / `test(scope): …` / `docs(scope): …`。Body 必须带实测数据（如 `heapUsed +2.20MB`、`P95 < 3ms`、`体积 -36 B / 余量 36,108 B`）；禁止 `fix bug` / `update` / `optimize` 之类无信息提交。禁止私自 `git push`：除非明确授权，只能本地 `git commit`。

## 8. 文档同步

修改 `js/**` 业务逻辑或 `scripts/**` 行为时，同一批改动内必须同步：

| 变化 | 必须更新 |
|---|---|
| 公共 API / 函数签名 | [modules](modules.md) / [features](features.md) |
| 架构策略、缓存、几何内核 | [ARCHITECTURE](ARCHITECTURE.md) |
| 数据模型、持久化、合并 | [DATA-MODEL](DATA-MODEL.md) |
| CLI / 门禁 / 使用行为 | [user-guide](user-guide.md) / 本文 |
| 测试用例增删 | [testing](testing.md) |
| 阈值或基线 | [performance](performance.md) |
| 删除系统性能力 | [deletions](deletions.md) |
| 任意计数变化 | [facts](facts.md) + 跑 `node scripts/badge.mjs` |

公共抽象：新增代码必须主动识别可复用的公共类型、函数、常量，禁止复制粘贴式实现。门禁脚本共用 `scripts/lib/fs-utils.mjs`（`walkFiles` / `readJson`）、`scripts/lib/budget.mjs`（体积阈值）、`scripts/lib/offline-scan.mjs`（远程引用）；新增门禁不得再各写一份目录遍历 / JSON 解析 / 体积阈值。

**文档纪律 13 问**（`npm run discipline`，当前 13/13 → L4）关键硬约束：单文档 ≤60 KB 且 ≤600 行；每条判据都在总闸里（没有「写了但从不跑」）；文档里的 `node scripts/*.mjs` 文件必须存在、`npm run <name>` 必须在 `package.json` 中。第 2 问（判据在 CI 上跑）只核对 workflow 定义里是否调用了判据/总闸——Actions 虽有运行但未全绿且不作门禁，该问不代表判据已被可靠执行。

## 9. 怎么加一条新判据

1. **先问三件事**：违反了会怎样？能不能用「读文件 / 跑命令 / 比数据」回答？过去 3 个月违反过吗？
2. **写成单项**：能单独跑，打印读数（扫了多少、比了多少）；读数为 0 视为失败（空跑比漏报更糟）。
3. **配一颗牙齿**：构造一份「应当失败」的输入并断言它失败（`--selftest` 是现成形状）。
4. **挂进 `scripts/check.mjs`**，确认本地与 `npm run ci` 走同一条命令。
5. **在本文档登记**：守什么、违反的后果、什么情况下可以删。

一条判据被阻断过一次才算成立。加进来三个月没红过、也没人看得懂它在守什么，就应该删掉。

## 10. 禁止事项

| 禁止 | 原因 |
|---|---|
| 新增运行时依赖 | 产品承诺离线、零依赖、双击即用；Playwright 仅限 devDependency，不得进入发行包 |
| 未经授权调高体积上限 / 放宽门禁阈值 / 删断言 | 门禁不达标必须改代码，不得改尺子；880/300 KiB 是 2026-11-28 授权后的硬边界 |
| 把 `build.mjs --check` 写成绿、把未跑的 e2e/bench 写成通过 | 本轮 `dist/` 已重建、`build --check` 转绿；但 e2e/bench/perf 仍须以实跑为准，未跑就写「未运行」 |
| 伪造日志、测试数据、性能指标 | 未跑就写「未验证」，失败就写失败 |
| 修改或读取仓库根目录 `camera-*` 文件 | 与产品无关的外部文件 |
| 未授权 `git push` / 强制推送 | 只允许本地提交；远端分叉时停止并报告 |
| 静默破坏公共 API 签名 | 必须保留兼容入口或明确迁移说明与受影响调用方 |
| 跨工程清理资产 | 资产必须按工程命名空间隔离，禁止跨工程 prune |
| 在导出中绕过公式注入防护 | CSV/TSV/XLSX 必须沿用统一 `guardFormula` |
| 未 bump SW `VERSION` 就 `check-sw --update` | 脚本会拒绝写入；绕过等于让指纹与真实预缓存集合脱钩 |
| 用人工验收替代自动化门禁 | 人工结果只说明当次设备/语料可用，不能替代 `ci`/`selftest`/`bench`/`gates` |
| 未备份就改代码 | 每个任务开工前先建备份目录存原件，并在改动清单登记一行；无登记不得开工 |
