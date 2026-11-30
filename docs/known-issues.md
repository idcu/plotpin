# 已知问题与限制（known-issues）

> **读者**：维护者、发布负责人、要判断「这条能不能算缺陷」的开发者。
> **回答**：当前**未关闭**的缺陷（X 系列）、尚未验证的项目（M/E 系列）、明确的技术债与产品限制、哪些现象是有意行为。
> **不回答**：历史修复明细见 [known-issues-archive](known-issues-archive.md)；功能口径见 [features](features.md)；实现见 [ARCHITECTURE](ARCHITECTURE.md)；下一步任务卡见 [plans/next-phase-2026-11](plans/next-phase-2026-11.md)。
> **口径**：按代码基线 `dcdf8a3` 核对，核对日期 2026-11-30；读数取自 2026-11-30 本机实测（Windows PowerShell 5.1 / Node 26）。代码与本文冲突时以代码为准。
> **证据分级**：**已实测**（仓库内命令可复跑）/ **代码可证**（静态核对，未运行）/ **未验证**（缺设备、语料或外部软件）。未验证项不得写成已通过；未关闭缺陷不得写成已修。

## 1. 当前结论

- **结论：P0 级 5 项在工作树已实现、待验证；X-10/X-11 与部分门禁假绿仍未收口。**
- 本轮（2026-11-30，基线 `dcdf8a3`）审计新增 12 条 P1 缺陷 X-01～X-12：X-01、X-04～X-11 为本轮首次识别；X-02/X-03 是上一轮「A6 隐藏前不全量克隆」修复未真正生效后的重新登记；X-12 是删除账本判定口径与真实记录的冲突。
- **工作树状态（2026-11-30，未提交）**：X-01～X-09 在工作树已实现，其中 X-02/X-03、X-05～X-07、X-09 已加断言，X-01、X-04 缺回归断言，X-08 只做到三入口 `guardWrite`（`BUILTIN_TYPES` 污染未改）；X-12 门禁已改，破坏样本未补；X-10、X-11 未修。**实现 ≠ 验证**：上述改动未提交，也未跑 e2e 与完整 `npm run ci`，本文一律不写「已修/已验证」，逐条状态见 §3.1。
- 上一轮（2026-11-28）的 2 个 P0 已修且有代码证据（图片变换快照、租约 claim 补落盘），明细见 [归档](known-issues-archive.md)§3。
- **门禁面「绿」不等于可信**：`check.mjs`（13 步）、`badge.mjs --check`、`i18n-scan.mjs --check`、`check-discipline.mjs --strict`、`check-deletions.mjs`、`test-local.mjs` 均为退出码 0；`node scripts/build.mjs --check` 已随 T-01 转绿；G-01～G-04 的「一行构造」假绿已在 T-05 修复并各补破坏样本（§3.2）。
- `e2e` / `bench` / `perf-browser` / 完整 `npm run ci` **本轮未运行**。最近一次 e2e 全量实跑为 2026-11-28（源码 219 通过 + 3 跳过；dist 216 + 6 跳过），**不得当作 2026-11-30 结果**。
- **2026-12-01 复跑（G-05/G-06/D-10 已提交，HEAD `0596806`）**：本地 `npm run ci` 退出 0、selftest 4,730 断言、e2e 源码入口 **224 通过 + 1 跳过** / dist 入口 **218 通过 + 7 跳过**。GitHub Actions 的 `test` job 仍红，唯一红点是「布点优化」一条，已判定为**宿主机吞吐抖动、非回归**，读数与判据见 §4.3；阈值与代码均未改动。
- 剩余问题集中在四类：**未关闭缺陷**（§3）、**外部条件未验证**（§2）、**明确的容量/精度取舍**（§4.2）、**少量冻结或延后的技术债**（§4.1）。

## 2. 未验证项（缺条件，不得记 PASS）

| 编号 | 项目 | 缺什么 | 现状 |
|---|---|---|---|
| M1 | 移动端 iOS/Android PWA 安装、离线、手势 | 真机 + HTTPS 站点 | 未验证；桌面模拟与同机 HTTP 不能替代 |
| M2 | Safari 原生导入/下载/沙箱/打印 | macOS + Safari 17+ | 未验证；WebKit on Windows 不作支持目标 |
| M2-Fx | Firefox 手工流程 | 可复跑的现代 Firefox 环境 | 2026-11-14 用本机 Playwright Firefox（`firefox-1572`）复跑 5 条核心用例：**5 passed / 11.3s**，逐条读数与命令见 [testing](testing.md)§3.4；其余用例、真实下载保存与打印**未验证**，已知不可用项本轮**无**（仅代表这 5 条未暴露）。**不构成支持承诺**，不进 `npm run ci`、不进默认 e2e |
| M3 | 真实双设备 WebRTC（局域网/跨网络） | 两台设备；跨网络还需 STUN/TURN | 未验证；协作面板可配置 STUN/TURN（本机键 `plotpin.collab.ice.v1`，默认不记忆），但**跨 NAT 建连与 TURN 鉴权（长期/短期凭据）均未在真实网络验证**；不配中继时仍仅限可直连网络 |
| M4 | 英文译文语义质量 | 中英双语评审人 | 未验证；2026-11-30 `node scripts/i18n-scan.mjs --check` 实测覆盖率 **55.01%**、缺口 7、UI 硬编码 **17**（ui-shell 8 / props 7 / interaction 1 / catalog 1）、已字典待接入 **150**；自动化只证明按出现次数的覆盖率与无中文残留，**不证明译文语义正确** |
| M5 | 真实 GPU / 低端设备帧率与首屏 | 目标真机 + Performance 录制 | 未验证；本机 Chromium 为 SwiftShader，只能作代理对照 |
| M6 | 低端设备插件 2 s 超时体验 | 低端 Android 真机 | 未验证；桌面 6× CPU 节流只能标 `PROXY` |
| M7 | 大尺寸符号在真实 CAD 中的 DXF 观感 | AutoCAD/LibreCAD | 未验证；应用内导出可用不等于 CAD 观感通过 |
| M8 | 真实图纸快照差异误报率 | 50 组真实 A/B 语料 + 两名评审人 | 未验证；禁止用构造样本补足 |
| E1 | Excel/WPS 真实打开 CSV/XLSX | Excel 2019+ 或 WPS 11+ | 未验证；不得用文件头魔数代替真实打开 |
| E2 | GIS 软件对盲区 GeoJSON 绕向的接受度 | QGIS/ArcGIS 实机 | 未验证；RFC 7946 外环逆时针为代码口径 |
| E3 | 真实 5 万行 XLSX 解析耗时 | 大样本 + 计时环境 | 未验证；只有静态断言与构造样本 |

## 3. 未关闭缺陷（X 系列）

> 编号、级别、行号取自 `2026-11-30/outputs/full-audit-2026-11-30.md` §4，按基线 `dcdf8a3` 记录；每条都标注复核状态：「**主审已复核**」= 主审本轮亲自读代码确认；「**子审计结论**」= 分域审计给出、主审抽查未逐条复跑。行号随代码漂移，复核时以当前代码为准。
> **工作树旁注**：X-01～X-09 在 2026-11-30 工作树中已实现（未提交）；X-12 门禁已改（破坏样本未补）；X-10、X-11 未修。**实现 ≠ 已修**：下表「状态」列按「工作树已实现（未提交）/ 已加断言（N 条）/ 缺回归断言 / 门禁已改，破坏样本未补 / 未修」如实标注，任何一条都不构成「已验证」。

### 3.1 高危（P1）

| 编号 | 级别 | 位置（基线 `dcdf8a3`） | 现象（基线口径） | 影响 | 对应任务卡 | 复核 / 状态（2026-11-30） |
|---|---|---|---|---|---|---|
| X-01 | P1 | `js/core/interaction.js:1025-1036` | 新建圆/圆弧在 `state.objects.push(o)`（`:1036`）**之前**调用 `commitChange()`（`:1029`、`:1034`），而 `commitChange` 内做 `stampObjects` / `forEach(z=i)` / `bumpZVersion` / `markDirty('object')` | 协作广播与快照不含新对象（对端丢对象）；z 值按旧长度分配留残留 | T-02 | 主审已复核；工作树已实现（未提交）：先 push 后 `commitChange`；缺回归断言 |
| X-02 | P1 | `js/core/interaction.js:1671-1692` | 短路条件 `if(!pending&&block==='') return false;` 中 `block` 来自 `saveBlockState()`，只返回 `'rescue'/'lease'/'ok'`（`persistence.js:944-948`），条件**永不成立** → 无 pending 时仍先 `persistableState()` 全量克隆 | 每次切后台/关闭都克隆整个工程（万级对象约 6 MB / 60 ms 量级），移动端高频触发；上一轮「已修」声明未生效 | T-03 | 主审已复核；工作树已实现（未提交）：短路改为 `block==='ok'`；已加断言（3 条） |
| X-03 | P1 | `js/core/interaction.js:1674-1692` + `js/core/persistence.js:456-461` | 卸载路径用未加守卫的 `idbPutCurrentAndProject`，不走 `isStaleSnapshot`，也不推进 `saveSeq/lastSavedSeq`；`.catch(()=>{})` 静默 | 双标签关闭顺序不当时旧现场覆盖新现场；失败无任何提示 | T-03 | 子审计结论（代码路径已核对）；工作树已实现（未提交）：改走 `idbPutCurrentAndProjectGuarded` 并推进 `saveSeq`；已加断言（3 条，与 X-02 共用） |
| X-04 | P1 | `js/features/collab.js:1003-1012` | `rules-apply` 入站：`pushHistory(true)`（显式绕过只读）→ `state.rules=next` → `markDirty('clear')`；无只读判断、无确认、无来源校验 | 任一进入频道/拿到邀请串的对端可静默关闭全部规则并写入本机磁盘 | T-04 | 主审已复核；工作树已实现（未提交）：入站 `isReadOnly()` 拒绝；缺回归断言（无 e2e 拒绝用例） |
| X-05 | P1 | `js/features/snapshot-ui.js:59-67`、`js/core/snapshot.js:110-130` | 只读态可生成快照；`createSnapshot` 内 `pruneSnapshots` 达上限会删除最旧快照 | 只读期间造成不可逆的版本历史丢失 | T-04 | 主审已复核；工作树已实现（未提交）：`guardWrite` 覆盖入口与核心；已加断言（5 条，X-05～X-07 共用） |
| X-06 | P1 | `js/features/snapshot-ui.js:75-85`、`js/core/snapshot.js:132-139` | 只读态可删除快照（按钮只判 `bound`，核心 `deleteSnapshot` 无守卫） | 只读承诺被绕过且不可撤销 | T-04 | 主审已复核；工作树已实现（未提交）；已加断言（5 条，X-05～X-07 共用） |
| X-07 | P1 | `js/features/catalog.js:66-70` | `deleteCatalog()` 无 `guardWrite`，入口 `io-export.js:19` 直调，绕过 `runExport` 错误出口 | 只读下可永久删除产品目录，BOM/报价降级 | T-04 | 主审已复核（入口与函数）；工作树已实现（未提交）；已加断言（5 条，共用） |
| X-08 | P1 | `js/features/plugins.js:222-231`、`:358-378`、`:389-393` | `installType/addType/removeType` 改 `state.objectTypes` 并 `markDirty('settings')`，无 `guardWrite`、无 `pushHistory`；`addType` 还把插件类型写进全局 `BUILTIN_TYPES`（`persistence.js:1656` 以它做清洗基底） | 只读下改工程+落盘+广播且不可撤销；插件类型跨工程泄漏，单类型 symbol 上限 200×5000 字符 → 工程膨胀 | T-04 / T-12 | 主审已复核 `addType` 与 `BUILTIN_TYPES` 引用链；工作树部分实现（未提交）：三入口已加 `guardWrite`，`BUILTIN_TYPES` 污染未改；缺回归断言 |
| X-09 | P1 | `js/features/props.js:728` + `js/core/persistence.js:1762` | 宽/高统一 `Math.max(0,Number(el.value)\|\|0)`；平行四边形宽/高为 0 时载入清洗 `if(o.width<=0\|\|o.height<=0){audit.dropped++;return;}` | 清空输入框或先输入 `-` → 自动保存 0 → 下次打开对象被静默丢弃 | T-06 | 主审已复核；工作树已实现（未提交）：宽/高拒绝空值与 ≤0 并恢复旧值；已加断言（3 条） |
| X-10 | P1 | `js/core/geometry-transform.js:63-65,111-121,167` | 镜像（det<0）时 `rotationDeg=atan2(d-b,a+e)=0`，对象 `angle` 只加 0；ARC/SEC 的 `a0/a1` 只加 0、半径取 `sqrt\|det\|`，仅标 `degraded` | 翻转/镜像校准后圆弧、扇形朝向错 90°–180°；矩形/椭圆走另一条精确路径不受影响 | T-09 | 子审计结论（主审已读该段公式）；**工作树已实现（未提交）**：相似镜像精确解、非相似按反射轴近似并标 `arc-affine`/`sector-affine` + toast（未硬拒绝）；selftest +18 |
| X-11 | P1 | `js/features/ui-panels.js:74`、`:231-233` | 搜索框 `input` 直连 `renderList`（绕过同文件 `:199-204` 的 400 ms 合并刷新）；行勾选框调 `refreshUI()` 而非 `refreshSelectionUI()` | 万级对象每击键/每勾选重建整张 tbody + 统计 + 存储扫描（文件自注 240 ms/次） | T-10 | 主审已复核 `:74`；**工作树已实现（未提交）**：逐键 22.8→0 ms、勾选 115.6→9.2 ms（真实 Chromium，读数见 [performance](performance.md)§4.3） |
| X-12 | P1 | `scripts/check-deletions.mjs:79-92` + `docs/deletions.md` | 基线只解析 `## `，而真实删除记录是 `### `（`docs/deletions.md` 的 2026-11-08/11-13 各条），唯一 `## ` 记录内容是「暂无」 | 新删除写成 `### ` 即跳过六字段、日期、`git ls-files` 假删除三项校验；「假删除」判据形同可关 | T-05 | 主审已复核两文件；工作树门禁已改：`###` 作块边界且抓错层；破坏样本未补 |

### 3.2 门禁假绿与恒真断言（同批，未修）

> 状态（2026-11-30）：G-01（协议相对 URL）、G-03（`REQUIRED_HOOKS` 锚定真实声明行 + 条数下限/去重）、G-04（移除 `heapUsed` 过滤）工作树已实现（未提交），破坏样本未补；G-02（i18n 三通道）、G-05（vendor digest 可一键重写等）、G-06（terser 无产物指纹）与测试 T-01～T-04 未修。

| 编号 | 级别 | 位置 | 现象 | 影响 | 对应任务卡 | 复核状态 |
|---|---|---|---|---|---|---|
| G-01 | P1 | `scripts/lib/offline-scan.mjs:20-34` | 三套正则都要求字面 `https?://`；`<script src="//cdn/x.js">`、`url(//cdn/a.png)`、`fetch('//cdn/api')` 全部漏检，该函数同时供 `check.mjs` 与 `pack-core.mjs` 使用 | 离线自检可通过引入远程依赖 | T-05 | 主审已复核 |
| G-02 | P1 | `scripts/i18n-scan.mjs:217-233,264,301,312` | 模板属性只匹配双引号；`markup()` 排除含 `<`/`>` 的字面量；`\uXXXX` 中文不进 HAN 判定 | 三条绕过通道，覆盖率虚高 | T-05 | 子审计结论 |
| G-03 | P1 | `scripts/check.mjs:369-374` | `REQUIRED_HOOKS` 仍是正则字符串解析，只兜底「全空」，无条数下限/去重 | 钩子缺失可被注释或字符串构造绕过 | T-05 | 主审已复核 |
| G-04 | P1 | `scripts/bench.mjs:434` | `.filter(g => !(out.ruleCheckBruteMs !== undefined && g.name === 'heapUsed'))`：`--brute` 下静默移除 `heapUsed ≤ 64 MB` 门禁 | 性能门禁可被 CLI 关掉 | T-05 | 主审已复核 |
| T-01 | P2 | `scripts/selftest.mjs:5740-5741` | `selectedIds.add('X1')` 用不存在 id，紧随断言恒真（`:5754` 注释已自认却未改该断言） | 该断言永不失败 | T-11 | 主审已复核 |
| T-02 | P2 | `scripts/selftest.mjs:5781-5782` | `sceneStaticContentKey(800,600,dims)` 与自身比较，「内容签名不含视口」从未被验证 | 同上 | T-11 | 子审计结论 |
| T-03 | P2 | `scripts/selftest.mjs:6178-6179`（另 6646/7558/8501） | `try{…}catch{ truncOk=true }`：任何异常都判通过 | 异常路径被吞成通过 | T-11 | 子审计结论 |
| T-04 | P2 | `scripts/selftest.mjs:6017` | `ok(..., optMs>=0)`：`Date.now()` 差值恒 ≥0 | 耗时断言恒真 | T-11 | 子审计结论 |

### 3.3 数据与导入导出类 P1（D 系列）

| 编号 | 级别 | 位置 | 现象 | 影响 | 对应任务卡 | 复核状态 |
|---|---|---|---|---|---|---|
| D-01 | P1 | `js/core/snapshot.js:164-173` + `js/core/persistence.js:327-343` | 快照回滚用快照墓碑整体替换当前集合，`stampRestoreCommit` 只补 diff 的 removed | 「快照后创建又删除」的对象墓碑永久丢失，合并离线副本会复活 | T-07 | 子审计结论 |
| D-02 | P1 | `js/core/persistence.js:1032-1034` | IDB 已写成功后 `localStorage.setItem` 抛错落入 catch，被报「存储空间不足」且 `lastSavedSeq` 不推进 | 假失败提示 + 重复保存 | 本次收口 | 已修：设置镜像失败不再影响落盘成功判定 |
| D-03 | P1 | `js/core/persistence.js:562-576` + `:1024-1031` | `flushPendingSave` 只把异常当失败；`saveOnce` 的 stale 分支返回 false 不抛错 | 切工程时旧编辑只留 localStorage 兜底 | 本次收口 | 已修：stale 分支阻断切工程并提示 |
| D-04 | P1 | `js/features/io-export.js:1182-1184,1210` | 打印报告「统计摘要」用 `state.objects` 全量计数，清单用 `reportObjects()`（`exportScope`） | 同页数字与行数不一致 | T-08 | 主审已复核 |
| D-05 | P1 | `js/features/io-export.js:450,455,814,1197` | `deliveryGuard` 只接 CSV/XLSX/模板/PDF；PNG/SVG/DXF/打印报告未接 | 「仅导出已交付」下仍导出空产物 | T-08 | 子审计结论 |
| D-06 | P1 | `js/features/io-table.js:551-577` | 新增行不消费「编号」列（`baseObject` 自动取号） | 导出→编辑→回填时提示「编号不存在」 | T-08 | 子审计结论 |
| D-07 | P1 | `js/features/io-table.js:405,497` + `js/core/persistence.js:1599` | 节点坐标列不受 `SHAPE_POINTS_MAX=10000` 限制 | 落盘重载后被静默截断，几何改变 | T-08 | 子审计结论 |
| D-08 | P1 | `js/features/io-fields.js:44` + `js/features/io-table.js:112` | 「显示」列导出 `effectiveVisible`，导回写 `o.visible` | 图层隐藏往返后对象永久隐藏 | T-08 | 子审计结论 |

## 4. 技术债与限制

### 4.1 冻结/延后项

| 编号 | 状态 | 内容 | 影响与边界 |
|---|---|---|---|
| R-24 | 部分收口 | 沙箱 `getState` 快照有 16 MB 上限、写入类 RPC 参数 2 MB 上限；`props` 键数 / `points` 顶点数上限未做 | 16 MB 是资源保护线，不是设计载荷；自旋仍由 2 s 超时兜底 |
| MERGE-09 | 决定保持现状 | 合并输出只保留显式字段白名单，不携带未知顶层字段 | 无消费未知字段的插件契约；保留会扩大原型污染与陈旧数据面 |
| CORE-18 | 剩余未改 | `js/core/interaction.js` 仍通过 `render.js` 的 `isVisible` 别名取可见性 | 覆盖率层已下沉为 `model.js` 的 `effectiveVisible`；这处是 core→render 的残留，语义与 `effectiveVisible` 一致 |
| P2-12 | 已确认不阻塞 | 墓碑上限与对象上限同为 100000（`APP_LIMITS`） | 无需再改 |

- **R-14 已关闭（2026-11-30 复核）**：按本轮审计 DOC-07 核对，`meta` 已走 `META_KEYS` 白名单（`js/core/persistence.js:1313`），`viewport` 已走 `sanitizeViewport`（`js/core/persistence.js:1323`、`:1363`、`:1590`），不再是 `Object.assign` 直拷。结论与依据已移入 [归档](known-issues-archive.md)§2。
- NGM-01 已于 2026-11-24 关闭，结论见 [归档](known-issues-archive.md)§1「vendor 摘要」。

### 4.2 容量与精度取舍（限制，不是缺陷）

| 限制 | 说明与边界 |
|---|---|
| 快照 20 条 / 约 16 MB | UTF-8 字节估算的软上限，超出淘汰最旧、至少保留 1 条；单条超限仍保留；对比最多展示 2000 条差异 |
| 覆盖率是栅格估算 | 面积用解析公式，命中仍按固定段数采样；v1/v2/v3 数值不可直接比较；盲区面板面积与 GeoJSON 盲格面积口径不同 |
| 统计 v2 | 越界判定与规则页同口径（场地包围盒 + 容差）；v2 与旧报告数值不可直接比较，仅标注版本不迁移历史报告 |
| DXF 近似 | 场地独立图层、圆/扇形折线化、不还原填充；R12 凸度按折线拉直；单位毫米而文字按米/度 |
| DXF 椭圆/圆弧保真（圆弧前向不兼容） | 默认 DXF 与旧版本逐字节一致；保真导出为显式选项：椭圆输出 ELLIPSE、圆弧输出 ARC。圆弧已是独立对象（`kind:'arc'`，纯描边，不参与面积与覆盖率）。**前向不兼容**：旧版不认识该 kind，打开含圆弧工程会丢弃这些弧，且旧版保存一次后弧永久消失；含圆弧工程须统一用 ≥ 当前版本打开。旧版是否把未知 kind 计入 `dropped` 未实测，不能据此断言旧版会提示 |
| 箭头线 soft 降级 | 箭头是 `line` + `style.arrow=1`（双向 `2`），几何仍是开放折线。旧版对象清洗会丢弃 `style.arrow`，打开后按普通折线显示（几何不丢）；旧版保存一次后箭头标记永久丢失 |
| 修订云线 DXF 降级 | 云线是 `line` + `style.cloud=1`；画布/SVG/PDF 按扇贝点串绘制，DXF 输出同一点的 LWPOLYLINE 折线（几何与可编辑性保留，扇贝观感不保留） |
| 引线标注 soft 降级 | 引线是 `dimension` + `subtype='leader'`（2 点），文字存 `text`。旧版 `subtype` 白名单不含 `leader`，按 `distance` 载入；箭头/文字仍在画布与导出中，但子类型语义丢失 |
| 半径/直径标注是快照 | 半径/直径标注落成 `leader` 引线 + `R/D` 文字，文字在放置时计算。之后修改圆/圆弧半径**不会**自动更新文字；属性面板与表格导入可手改 |
| 镜像会改变平行四边形的表示 | 平行四边形无法用同一组 `width/height/angle/skew` 参数承载任意轴镜像，镜像副本落成同四角的闭合折线（`kind:'line'`，几何与面积口径不变，参数化改为节点）。文字镜像只移动位置、不反转字形；自定义符号图元不做字形镜像（按角度旋转）。**注意与 X-10 区分**：X-10 是圆弧/扇形朝向错误（缺陷），本条是参数化降级（限制） |
| 偏移的边界 | 折线/多边形按 miter 平行偏移，尖锐角+大距离可能产生长尖角；平行四边形只按宽高扩展（斜边方向为近似）；多边形区域偏移结果落成闭合折线；点/文字/标注不支持偏移。正距离方向：闭合区域向外、开放折线向左 |
| PDF 图纸页为位图 | 默认 `pdf` 与 `pdf-vector` 的视觉都是位图；可选中·可搜索仅指 `pdf-vector` 新增的不可见文字层（Type3 空字形 + ToUnicode）；标签 >300 降到 150 DPI。真实查看器的选中高亮与打印表现未做自动验证；`pdftotext` 默认模式提取清单页时每个单元格占一行，需 `-layout` 才还原表格行（工具行为，不是产品缺陷） |
| PDF 多页导入 | 多页 PDF 默认只导第 1 页（与旧版一致）；只有预检里显式选页范围才横向并排导入，所选项按页号升序、第一页锚定原点、页间 1 m。不提供跨页自动拼图/去重叠。底图只取所选页中第一页的内嵌图 |
| PDF 文本编码 | 支持 UTF-16BE/LE BOM、GBK 与 ASCII；纯中文可完整提取，解不开的按条计数并提示「文字 N 条无法解码，已跳过」。**不解析 ToUnicode/CID 字形映射**；真实 CAD 图纸的字体覆盖未做全量样本验证 |
| 插件隔离非语言级沙箱 | 只承诺能力白名单、2 s 超时与参数上限；仅加载可信插件 |
| 协作无服务端权威 | 逐对象/楼层 LWW；无认证/授权/审计；二维码约 42 字节；双方都未绑定工程时状态显示「已连接（未绑定工程，业务消息被忽略）」 |
| `objectBounds` 仍 72 点采样 | 圆/椭圆/扇形未改解析式包围盒；裁剪预筛已用 `objectSnapBounds`，剩余在动态层绘制、框选、统计 |
| 静态层局部补绘的标签溢出（M6 残留） | 补绘矩形按旧∪新包围盒 + 96 px pad 推导；标签宽于约 192 px 时溢出部分仍可能被擦。只在 dpr=1 headless Chromium、属性面板提交路径验证；dpr=2、拖拽（走整层重建）与真机未实测。P4 的 `measureText` 精确外扩未做 |
| 文件/对象/表格上限 | 单文件 32 MB、实体 10 万、表格单表 2 万行（>5 万行跳过）、对象总数 10 万；顶点上限只在交互侧校验（表格导入侧见 D-07） |
| 导入/导出有损边界 | 表格去空格、按精度量化、未知布尔值告警；CSV/TSV 行尾 CRLF；TSV 引号在部分 Excel 中错列 |

### 4.3 CI 性能门禁的宿主机抖动（已判定：非回归）

`scripts/bench.mjs` 的「布点优化 ≤ 1500 ms」在 GitHub 托管 runner 上会命中随机机型而判红，**不是代码回归**。判定依据（2026-12-01，`gh run view <id> --log-failed` 取的实测打印）：

| CI run | commit | runner CPU（日志原样） | 布点优化实测 | 相对当时阈值 1500 ms |
|---|---|---|---|---|
| 46427030473 | `7720253`（改动前） | AMD EPYC 9V74 80-Core / 4 逻辑核 | 1308.1 ms | 绿，余量 −12.8% |
| 46430424125 | `6d5bc44`（改动前） | AMD EPYC 9V74 80-Core / 4 逻辑核 | 1314.9 ms | 绿，余量 −12.3% |
| 46445404804 | `7d18bf0`（D-10） | AMD EPYC 7763 64-Core / 4 逻辑核 | 1667.2 ms | 红，超出 +11.1% |
| 46457315502 | `0596806`（D-10 收尾） | Intel Xeon Platinum 8370C @ 2.80 GHz / 4 逻辑核 | 1563.2 ms | 红，超出 +4.2% |

- **k/N**：4 次可比 run 中 **2/4 红在这一条**；按机型分是「非 EPYC 9V74 的 2 次全红、EPYC 9V74 的 2 次全绿」。同一份源码（`6d5bc44` 与 `0596806` 都不含布点优化路径改动）在 1314.9 → 1667.2 ms 之间摆动约 +27%，差异只能来自宿主机。
- **第 5 个旁证（不计入上面的 k/N，统计口径仍是判定时的 4 次）**：本文档这次提交触发的 run **46462302171**（`ef090a2`，只改 `docs/known-issues.md` 与 `ci.yml` 注释，无代码差异）落在 **AMD EPYC 9V74**，布点优化 **1292 ms**，`test` job 通过。它与 `0596806` 的差异只有文档，却从 Xeon 8370C 的 1563.2 ms（红）变回 1292 ms（绿），恰好复现「同代码换快机即通过」；因为 commit 与统计窗口都变了，**不并入 k/N，也不因此重算 2/4**。
- **同机 A/B（排除代码因素）**：把 `6d5bc44` 用 `git archive` 解到临时目录，在本机同 Node 下各跑 3 次——`6d5bc44` 989.5 / 970.3 / 989.3 ms，`0596806` 1046.9 / 924.1 / 894.7 ms，**中位数反而低 6.6%**；本次三片（G-05/G-06/D-10）未改布点优化路径（`js/features` 的扫描优化器一行未动）。
- **机制**：`optimizerMs` 量的是 vm 沙箱内纯单线程 CPU 循环（14×14 网格 × 12 角度 × 覆盖率格），无 I/O、canvas 为 stub、heap 各轮 23–32 MB，输入只有源码与宿主机单核吞吐。基准已用「3 个独立进程各跑一轮取最小值」压掉进程内抖动，剩余差异就是机型差异；而该门禁在快机上的余量只有 12.3–12.8%，宿主机慢 15% 即翻红。
- **处置（2026-12-01，当前为观测态）**：曾按批准切换为「布点优化 ÷ 同轮校准探针 ≤ 3.83」（`R_REF=3.06 × 1.25`），但**当天即回滚**——CI run `46539422677`（commit `6d08d1f`，AMD EPYC 9V45，布点优化仅 875.1 ms，是迄今最快的宿主）比值 **3.837，超出 0.2% 判红**；同源码本机（Node 26 / i5-11400）只有 3.05–3.17。差异来自「V8 版本 + 宿主」双因素，单机数据推不出跨环境阈值。**现行判据仍是 `optimizerMs ≤ 1500 ms`**，探针保留为纯观测项（只打印、不阻断）；后续按「探针时长自适应 → 按 Node 大版本分别建 R_REF → CI 收够 ≥3 次实测 → 再定 R_LIM」推进。阈值来历、本机稳定性（五次中位数 3.005–3.165，极差 5.3%）与负控实测（×1.2 落告警带、×1.4/×2 判红）见 [bench-relative-gate-2026-12-01.md](plans/bench-relative-gate-2026-12-01.md)。

## 5. 有意行为（不是缺陷）

| 现象 | 为什么保留 |
|---|---|
| 启动期 `applyLocalSettings()` 整体替换 `state.settings` | 「载入优先」是产品语义；窗口内改设置会被静默覆盖。测试应先等启动落定（参考 `tests/e2e/i18n-template.spec.mjs` 的 `waitBootSettled()`），不要加启动守卫 |
| 设置变更不进撤销栈 | 设置不是图纸内容 |
| CSV/TSV/XLSX 台账保留隐藏对象 | 台账是资产清单；「显示」列按有效可见标注 |
| 多文件拖拽只取第一个 | 刻意口径，不静默合并 |
| 合并本地优先 | 离线协作的产品约束；M2 只增加配置差异可见性，不改变优先级 |
| 删除楼层/清空可撤销、切换楼层不广播 | 活动楼层是各客户端独立状态 |
| 只读态仍允许切楼层、缩放、导出 | 只读约束写入，不约束查看与出图（写入侧漏洞见 §3.1） |

## 6. 维护规则

1. 新增问题先判断属于「未验证 / 限制 / 缺陷」；缺陷必须有可复跑判据才算已修复，且要给出「删除实现能否变红」的负向样本。
2. 关闭一项时写命令与输出摘要（断言数、raw/gzip 增量、退出码），不通过改文字把未做变成已做；关闭后从本文删除并移入 [归档](known-issues-archive.md)。
3. 新编号接在现有序列后（X 系列接 X-13、M 系列接 M9、E 系列接 E4、R 系列接 R-36、G 系列接 G-05、T 系列接 T-05，注意任务卡 T 与测试项 T 分属两套编号，引用时写全「测试 T-01」或「任务卡 T-01」），不改旧号。
4. 条目必须能对应到 [plans/next-phase-2026-11](plans/next-phase-2026-11.md) 的任务卡；暂时没有卡的写「未排卡」并说明随哪张卡复核。
5. 删除系统性能力时同步登记 [deletions](deletions.md)，由 `node scripts/check-deletions.mjs` 守（该门禁当前口径存在冲突，见 [deletions](deletions.md) 的 2026-11-30 复核）。
6. 文档与代码冲突时按代码改，并在提交说明里指出原文档错在哪。
