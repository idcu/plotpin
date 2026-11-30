# 下一阶段路线图（2026-11-30 起）

> **读者**：接手的开发者、发布负责人、决定要不要做新功能的人。
> **回答**：当前基线是什么、下一批任务按什么顺序做、每条的落点/验收/回滚在哪里、哪些事必须先停下拍板。
> **不回答**：历史修复明细见 [known-issues-archive](../known-issues-archive.md)；当前缺陷与限制见 [known-issues](../known-issues.md)；门禁结构见 [engineering](../engineering.md)。
> **性质**：风险与交付路线图，不是已完成账本。文中任务默认**未开工**；只有代码落地、门禁跑过、`CHANGELOG.internal.md` 留有读数，才算交付。
> **输入材料**：全量审计 `2026-11-30/outputs/full-audit-2026-11-30.md`（分域原文 `2026-11-30/work/audit-01..10-*.md`）；定位与竞品 `2026-11-30/positioning/outputs/plotpin-positioning-competitive-2026-11-30.md`。

## 0. 怎么用这份路线图

1. 先读 [known-issues](../known-issues.md) 的三分（未验证 / 限制 / 缺陷），确认任务属于哪一类；本路线图只收「缺陷」与「门禁可信」。
2. 按批次顺序推进，**不跳批**：P0 未收口前不做 P2 的功能扩展。一次只做一张任务卡。
3. 每张卡开工前复核证据行号；行号漂移以当前代码为准并在汇报中注明。
4. 每张卡落盘后立刻报真实读数（断言数、raw/gzip 增量、门禁退出码）；遇到放宽判据、计划与代码不符、需要改 schema/契约时立刻停下。
5. 收工写入 `CHANGELOG.internal.md`；结论并入 [known-issues-archive](../known-issues-archive.md) 对应主题，不新增第二套计数。

## 1. 当前基线（2026-11-30，本机实测）

```powershell
git rev-parse --short HEAD
node scripts/badge.mjs --check
node scripts/check.mjs
node scripts/build.mjs --check
node scripts/check-discipline.mjs --strict
node scripts/i18n-scan.mjs --check
```

| 项 | 读数 | 判读 |
|---|---|---|
| 代码基线 | 已提交 `dcdf8a3` + 工作树未提交的 P0 修复 | 工作区另有未跟踪的 `2026-11-30/` 审计材料 |
| selftest | 4,665 断言 / 178 分区 | `badge.mjs --check` 绿；已提交基线为 4,613 |
| 加载脚本 | 51（38 项目 + 10 vendor + 3 本地包） | `check.mjs` 绿 |
| `check.mjs` | 13 步全绿 | 含契约 11 项、插件 API 31 键、钩子 8 必需 |
| e2e | 53 spec | 仅受影响域 8 例已跑；全量最近实跑为 2026-11-28 |
| 源码重建产物 | 867,770 B / gzip 282,807 B | 上限 901,120 / 307,200；余量 33,350 / 24,393 |
| `dist/` 实际产物 | 867,770 B / `f2750de8…` | 与源码一致，`build --check` 绿（T-10 已重建） |
| i18n | 55.01% / 缺口 7 / UI 硬编码 17 / 待接入 150 | `i18n-scan --check` 绿 |
| 方法论看板 | 13/13 → L4 | `check-discipline --strict` 绿 |
| SW | `VERSION=350`，56 个预缓存输入 | `check-sw` 绿 |

**结论**：`dist/` 已按当前源码重建、门禁四连已配可复跑的负向样本，`npm run ci` exit 0；「绿色不够可信」的两件事已收口。剩余未验证面是 e2e 全量、perf-browser 与工作树未提交。

### 1.1 工作树进度（2026-11-30）

| 卡 | 状态 | 说明 |
|---|---|---|
| T-01 发布物重建 | 已完成 | `dist/` 与 manifest 已随 T-10 重建（当前 867,770 / 282,807），`--check` 绿 |
| T-02 提交顺序 | 已完成 | 顺序已改并补 4 条回归断言（X-01） |
| T-03 隐藏/卸载保存 | 已完成 | 短路改 `block==='ok'`；卸载写走守卫 + 推进序号；selftest +3 |
| T-04 只读边界 | 已完成（X-08 部分） | 快照/目录/插件类型/规则入站均加守卫，selftest +5；`BUILTIN_TYPES` 污染未改 |
| T-05 门禁四连 | 已完成 | 4 条门禁已改并落成 `check-gates` 场景 21–24（25/25 通过） |
| T-06 尺寸归零 | 已完成（面板侧） | 属性面板拒绝空值/≤0；载入清洗侧按原样保留 |
| T-07 快照墓碑并集 | 已完成 | `stampRestoreCommit` 并回墓碑，selftest +5 |
| T-08 导出/打印口径 | 已完成 | 摘要与清单同源、交付守卫扩到 PNG/SVG/DXF/打印、表格编号/显示/节点上限，selftest +9 |
| T-09 镜像仿射 | 已完成 | `affineLinearSummary` 增反射轴，圆弧/扇形按 2φ−θ 映射、矩形换基点，selftest +18 |
| T-10 面板与渲染性能三片 | 已完成（第③片部分回退） | ①搜索走 `scheduleListsRefresh`：5000 对象逐键 22.8 → 0 ms；②勾选走 `refreshSelectionUI`：115.6 → 9.2 ms；③`lodSelectedSig` 索引缓存：10000 全选 2.8 → 1.0 ms；`measureText` LRU 实测慢 6.89% 且与既有证伪一致，**未采纳并回退**（证据见 [performance](../performance.md)§4.3） |
| T-11 断言质量 | 已完成 | 4 条恒真断言改写（`'X1'` 空对象选中 / `sceneStaticKey` 自比较 / `optMs>=0` / `rejects()` 缺正则自动真），`tab-lease` 初始值改为「冲突期 `saveSeq` 不推进 + `leasePendingSave=true`」；6 条负控均「删实现→红→还原」。perf：heap 峰值改取最大（51.01 MB，旧口径 24.04 MB）、计时仍取最小、新增 3 条同机相对判据；`mobile` 的 p95/FCP 迁至 `tests/perf/mobile.perf.mjs`，`perf-render` 功能 e2e 只留对象数/裁剪断言。selftest 4,665 → 4,667 |
| T-12 插件类型与导入器 | 已完成 | 插件类型不再写全局 `BUILTIN_TYPES`（只进当前工程，反转 4 条缺陷断言），导入器 ctx 补 `projectName`/`site`，调用期超时只终止本次调用 + toast。selftest 4,670、`plugin-sandbox` 25 passed、插件 API 31 键不变、`VERSION=351` |
| T-13 文档锚点门禁化 | 已完成 | `badge.mjs` 新增 5 类锚点（e2e 用例声明 222 / 体积余量 / i18n 覆盖率 55.04% / 缺口 8 / UI 17 / 待接入 150）；`check-gates` 场景 26–28 全红、基线 10/10；`release-checklist` 期望值改为命令取数 |
| T-14 定位最小专业闭环 | 完成（未提交） | 相机目录数据包 `plotpin-camera-catalog/v1`（格式 + JSON 导入 + 校验，不内置厂商数据）+ FOV 换算（焦距/传感器，缺失回落并标「估算」）+ DORI 四环（画布叠加，显式「距离示意，非合规审图」）+ 提案封面（矢量 PDF 显式选项，默认导出不变）+ 相机目录面板（空态/导入/逐条删除）；selftest 4,720 / 52 脚本；三片合计 dist +7,022 / +2,384 B（单片均 ≤3,000 / 1,200）；SW 368；i18n 55.9% / 缺口 8 / UI 硬编码 18 / 待接入 141 |

> 以上卡均已在工作树实现并重跑门禁（`npm run ci` exit 0，全量 e2e 221 通过 + 1 跳过），但**未提交**；`perf-browser` 全量基线未跑，不得写成「发布验证完成」。

## 2. 排序原则

| 优先级 | 判据 | 原因 |
|---|---|---|
| P0 | 数据丢失、只读边界被突破、广播/落盘遗漏、门禁假绿 | 这些缺陷会**静默**毁掉用户数据或让门禁给出错误结论 |
| P1 | 用户可见的数字不一致、性能退化、协作信任 | 影响可用性与对外可信度，但有绕行路径 |
| P2 | 断言质量、插件生态、定位功能 | 价值高但可延后，且部分需要外部数据/决策 |

每张卡的统一预算：**单片 raw ≤3,000 B、gzip ≤1,200 B**；超预算先停下报体积构成，不自行降级验收。纯门禁/文档卡不占产物体积。

## 3. P0 批次：先让「绿」可信（5 张卡）

### T-01 发布物重建与一致性收口

- **证据（T-01 当时读数，后续 T-08/T-09 已再次重建）**：`node scripts/build.mjs --check` 退出码 0，`dist/plotpin-standalone.html` 865,607 B / gzip 282,070 B / `f6f80207…`，二次构建同哈希；`dist/` 未被 git 跟踪（`git ls-files dist` 为空）。
- **改动**：删除 `dist/` 后重新 `node scripts/build.mjs`；确认 `dist/SHA256SUMS.txt` 与 `scripts/dist-manifest.json` 同步；二次构建哈希相同。
- **验收**：`node scripts/build.mjs --check` 退出码 0；连续两次构建 sha256 相同；`node scripts/check-sw.mjs` 仍绿。
- **不做什么**：不改 `scripts/lib/budget.mjs` 的任何上限；不改打包参数换体积。
- **回滚**：`dist/` 可再生，回滚即重新构建。

### T-02 圆/圆弧提交顺序（X-01）

- **证据**：`js/core/interaction.js:1025-1036` 在 `state.objects.push(o)`（`:1036`）之前调用 `commitChange()`（`:1029`、`:1034`），而 `commitChange` 内做 `stampObjects` / `forEach(z=i)` / `bumpZVersion` / `markDirty('object')`。
- **影响**：协作广播与快照不含新对象；对端丢对象；z 值按旧长度分配。
- **改动**：改为先 `push` 再 `commitChange()`；检查同一分支的圆弧模式是否共用同一段。
- **验收**：selftest 新增「提交时对象已在列表」「广播 payload 含新 id」「z 值覆盖新对象」三条断言；`node scripts/check.mjs --selftest` 绿；断言数只增不减（`badge.mjs` 同步）。
- **状态（2026-11-30）**：已完成。工作树已改顺序（`interaction.js` 先 `push` 后 `commitChange`），并补 4 条回归断言（提交时对象已在列表 / 新 id 进广播载荷 / z 值覆盖新对象 / 圆弧分支同一出口）。
- **回滚**：单函数内调整顺序，`git revert` 即恢复。

### T-03 隐藏/卸载保存路径（X-02 / X-03）

- **证据**：`interaction.js:1671-1692` 的短路条件 `if(!pending && block==='')`；`saveBlockState()` 只返回 `'rescue'/'lease'/'ok'`（`persistence.js:944-948`），条件永不成立 → 每次 `pagehide`/`visibilitychange=hidden` 仍全量 `structuredClone`。同路径用未加守卫的 `idbPutCurrentAndProject`（`persistence.js:456-461`），不推进 `saveSeq`。
- **改动**：短路改为 `if(!pending && block==='ok') return false;`；卸载写改用受 `isStaleSnapshot` 守卫的入口并推进 `saveSeq/lastSavedSeq`；保留 `catch` 但上报可见失败。
- **验收**：打桩断言「无 pending 时不调用 `persistableState`」；双标签关闭顺序用例（旧现场不覆盖新现场）；`persistence` 相关 selftest 全绿；体积增量按卡记录。
- **状态（2026-11-30）**：工作树已实现；selftest 新增 3 条（卸载写走守卫、推进保存序号、有 pending 仍返回 true）；「无 pending 不克隆」与双标签顺序用例仍未补。
- **风险**：卸载路径改错会丢最后一次编辑——验收必须覆盖「有 pending 仍保存」。

### T-04 只读边界闭环（X-04 ～ X-08）

- **证据**：快照生成/删除（`snapshot-ui.js:59-67`、`:75-85`；`snapshot.js:110-139`）、删除产品目录（`catalog.js:66-70`，入口 `io-export.js:19`）、插件类型注册（`plugins.js:222-231/358-393`）、协作 `rules-apply` 入站（`collab.js:1003-1012`，`pushHistory(true)` 显式绕过只读）。
- **改动**：
  1. `createSnapshot` / `deleteSnapshot` / `deleteCatalog` / `installType` / `addType` / `removeType` 统一走 `guardWrite`；
  2. `rules-apply` 入站加只读判断、来源校验与首次确认，拒绝时不落盘、不广播；
  3. 插件类型不再写入全局 `BUILTIN_TYPES`（见 T-13，先在此处断链）。
- **验收**：e2e 增加 4 条拒绝断言（快照生成/快照删除/目录删除/规则入站）；只读下磁盘无变化；`read-only.spec.mjs` 通过数只增不减。
- **状态（2026-11-30）**：守卫已在工作树实现（`snapshot.js`、`snapshot-ui.js`、`catalog.js`、`collab.js`、`plugins.js`），selftest 新增 5 条 G5 拒绝断言；**e2e 4 条与「首次确认」未做**；`BUILTIN_TYPES` 污染未改。
- **副作用（待收口）**：新增 `L('生成快照')` 等 7 条提示文案未入字典，i18n 缺口 0→7（阈值 ≤10，仅余 3 条），覆盖率 55.28%→55.01%；补字典或复用既有键后再收口。
- **预算**：只读判断与拒绝分支很小，但 e2e 不计入产物体积；若 raw 增量超 3,000 B 立刻上报。

### T-05 门禁四连加固（G-01 ～ G-04 + X-12）

- **证据**：
  - `check-deletions.mjs:79-92` 只解析 `## `，而 `docs/deletions.md` 的真实删除记录是 `### `；
  - `scripts/lib/offline-scan.mjs:20-34` 三套正则只认字面 `https?://`，漏 `//cdn/x.js`；
  - `check.mjs:369-374` 的 `REQUIRED_HOOKS` 仍是正则字符串解析，无条数下限；
  - `bench.mjs:434` 在 `--brute` 下静默移除 `heapUsed` 门禁。
- **改动**：
  1. 删除账本支持 `###` 计入（或统一账本标记），保留六字段/日期/假删除三项校验；
  2. `offline-scan` 增加协议相对 URL 与 `url(...)`/`fetch` 变体；
  3. `REQUIRED_HOOKS` 改用 `vm` 读取真实数组并加条数下限；
  4. 移除 `heapUsed` 过滤，`--brute` 也必须过。
- **验收（必须负向样本）**：每条先构造「修前漏、修后抓」的真实写法，并在汇报中贴出修前/修后输出；`node scripts/check-gates.mjs` 绿；破坏场景数只增不减。
- **状态（2026-11-30）**：已完成。四条门禁均已在工作树改（`check-deletions` 认 `###` 块边界、`offline-scan` 认 `//`、`REQUIRED_HOOKS` 锚定声明行 + 8 条下限、`bench` 移除 heapUsed 过滤），并落成 `check-gates.mjs` 场景 21–24；全量 25/25 通过。
- **禁止**：只改规则让误报消失；放宽任何判定。

## 4. P1 批次：可见正确性与体感（5 张卡）

### T-06 平行四边形归零丢对象（X-09）

- **证据**：`props.js:728` 宽/高统一 `Math.max(0,Number(el.value)||0)`；`persistence.js:1762` 载入时 `width<=0||height<=0` 直接 `dropped++`。
- **改动**：属性面板对宽/高设下限（建议 0.05 m）或拒绝空值并提示；载入清洗对「参数化形状非法」改为保留并标注降级，不静默丢弃。
- **状态（2026-11-30）**：属性面板侧已在工作树实现（拒绝空值与 ≤0、恢复旧值并标 invalid，selftest +3）；载入清洗侧未改，`dropped` 行为保持原样。
- **验收**：round-trip selftest（清空/负数输入 → 不丢对象）；旧工程载入无新增 `dropped`；体积按卡记录。

### T-07 快照回滚墓碑并集（D-01）

- **证据**：`snapshot.js:164-173` + `persistence.js:327-343`：回滚用快照墓碑整体替换当前集合，`stampRestoreCommit` 只补 diff 的 removed。
- **影响**：「快照后创建又删除」的对象墓碑永久丢失，合并离线副本会复活。
- **改动**：`stampRestoreCommit` 对 `prev.tombstones` 做「目标不存在则并回」。
- **验收**：selftest 三条（快照后新增、快照后删除、合并复活负控）；不得改 schema。

### T-08 导出/打印口径统一（D-04 ～ D-08）

- **证据**：打印报告摘要用全量 `state.objects`、清单用 `reportObjects()`（`io-export.js:1182-1184,1210`）；`deliveryGuard` 只接 CSV/XLSX/模板/PDF（`:450,455,814,1197`）；表格「编号」「显示」列往返（`io-table.js:551-577`、`io-fields.js:44`）；节点坐标列不受 `SHAPE_POINTS_MAX` 限制（`io-table.js:405,497` + `persistence.js:1599`）。
- **改动**：摘要与清单同源；`deliveryGuard` 扩到 PNG/SVG/DXF/打印；「编号」列消费显式编号、「显示」列写 `o.visible`；表格导入对节点列做上限校验并提示。
- **验收**：打印报告同页数字与行数一致；往返 e2e（导出→编辑→回填）；8 类导出 golden 字节不变（除显式修复项）；体积按卡记录。
- **状态（2026-11-30）**：已完成。`exportPNG/SVG/DXF/print` 接入 `deliveryGuard`；报告摘要与清单统一走 `reportObjects()`（含分楼层汇总）；表格「编号」写回对象名、「显示」按图层可见性判定、节点列超 `APP_LIMITS.SHAPE_POINTS_MAX` 整行拒绝；selftest +9，table-batch/export-scope e2e 8 例通过，`npm run ci` exit 0。

### T-09 镜像仿射（X-10）

- **证据**：`geometry-transform.js:63-65,111-121,167`：`det<0` 时 `rotationDeg=atan2(d-b,a+e)=0`，ARC/SEC 的 `a0/a1` 只加 0。
- **改动**：`affineLinearSummary` 增加 `det<0` 分支（反射轴/方向）；ARC/SEC 按反射轴正确映射。判据分两档：**相似镜像（含纯翻转）给精确解**；**非相似 `det<0` 不硬拒绝**，按反射轴近似映射并显式标 `degraded` + 提示，保证任何情况下都不静默输出错向圆弧。
- **验收**：selftest 4 组（矩形/椭圆/圆弧/扇形镜像前后顶点与夹角）；相似镜像 `degraded` 为空、非相似标 `arc-affine`/`sector-affine` 且提示可见；矩形/椭圆 `det>0` 既有路径字节不变。
- **状态（2026-11-30）**：已完成，实现口径与上条一致（相似精确、非相似近似 + `degraded` + toast），**未做硬拒绝**。`affineLinearSummary` 增 `mirrorDeg`（极分解反射轴，纯相似反射退化为 ½atan2(b,a)）；ARC 按 `a0'=2φ−a1` 映射并保持张角、SEC 交换 a0/a1，矩形（无 shape）在 det<0 时换基点到对角；对象 `angle` 镜像为 `2φ−θ`；非相似 det<0 仍按反射轴映射并标 `arc-affine`/`sector-affine`，仿射校准结束提示降级数。selftest +18（4 组几何一致性 + 反射轴/降级/点位角度），det>0 路径未改；`npm run ci` exit 0。

### T-10 面板与渲染性能三片（X-11 + 已知热点）

- **证据**：`ui-panels.js:74` 搜索框 `input` 直连 `renderList`（绕过 `:199-204` 的 400 ms 合并）；`:231-233` 行勾选调 `refreshUI()`；`lodSelectedSig` 全选时每帧建 10k Map；`measureText` 无缓存。
- **改动（三片独立提交）**：① 搜索走 `scheduleListsRefresh`；② 勾选改 `refreshSelectionUI`；③ `measureText` LRU + `lodSelectedSig` 缓存。
- **验收**：每片给同机 before/after（真实 Chromium perf，不接受 Node 桩）；功能 e2e 全绿；每片 raw/gzip 实测并单独回滚。
- **状态（2026-11-30）**：已完成，第③片部分回退。三片各自单独改、单独 bump SW（347/348/349）并单独取 before/after；回退后最终 SW 350、raw 867,770 B / gzip 282,807 B（三片合计 raw +269 B / gzip +49 B，单片均远低于 3,000 / 1,200 B 预算）。
  - ① `ui-panels.js:74` → `scheduleListsRefresh`。真实 Chromium，5000 对象，12 次逐键 `input`：同步耗时 P50 **22.8 → 0 ms**（合计 230 → 0 ms）；防抖后 tbody 行数 1111 = `filteredObjects()` 期望值，清空后 5000，功能未变。
  - ② `ui-panels.js:232` → `refreshSelectionUI`。5000 全选下连点 8 个行勾选框：P50 **115.6 → 9.2 ms**，且每点后该行 `tr.selected` 与勾选态立即同步（`rowSync=true`）。
  - ③ `render.js` 新增帧级 `frameObjectIndex()`（键=对象数+`zVersion`，与 `hitOrderObjects` 同规则），`lodSelectedSig` 复用它：10000 对象全选 P50 **2.8 → 1.0 ms**。
  - ③ 的 `measureText` LRU **实现后回退**：同进程 A/B（缓存实现 vs 直通实现各 10 轮取中位数）标准夹具 5000 对象 **48.1 vs 45.0 ms（慢 6.89%）**、文字密集 3000 对象 26.8 vs 27.0 ms（−0.74%，噪声）；与 [performance](../performance.md)§4.3 的 2026-11-15 证伪结论方向一致，故不采纳。证据行与夹具说明已写入 performance.md §4.3，正当性不靠「审计提到过」而靠两次独立测量。
  - 遗留：`perf-browser` 全量基线（2000/5000/10000 + DPR2 门禁）本轮未跑；首帧/静态层重建差异均在抖动内，**未宣称提速**。临时探针文件（`tests/perf/t10-probe.perf.mjs`、`t10-mtext.perf.mjs`）已删除，不入库。

## 5. P2 批次：断言质量、生态与定位（4 张卡）

### T-11 断言质量（T-01 ～ T-07）

- **证据**：`selftest.mjs:5740-5741` 的 `'X1'` 恒真；`:5781-5782` 自比较；`:6178-6179` 等 `catch{ok}`；`:6017` `Date.now()>=0`；`browser-baseline.perf.mjs:202-236` 3 轮取最小 + 跨机硬编码；`perf-render.spec.mjs:128-144` 循环重绘判绿；`tab-lease.spec.mjs:22` 断言初始值。
- **改动**：逐条替换为可失败断言；性能断言迁出功能 e2e；perf 门禁改「同机 A/B + 绝对值双判据」。
- **验收**：每条恒真断言先给出「删掉实现能否变红」的负控；断言总数只增不减。
- **禁止**：用改测试的方式让既有失败通过。

### T-12 插件与类型边界（X-08 剩余）

- **证据**：`plugins.js:358-378` 的 `addType` 把插件类型写进全局 `BUILTIN_TYPES`（`persistence.js:1656` 以它做清洗基底）；导入器 `ctx` 缺 `projectName/site`；一次坏文件/超时即永久禁用整插件。
- **改动**：类型注册改为工程级命名空间；补齐导入器 ctx；超时只禁用本次调用并给可见提示。
- **验收**：selftest「插件类型不跨工程泄漏」；插件 e2e 仍绿；`check-plugin-api.mjs` 31 键不变。

### T-13 文档事实层门禁化

- **现状**：本轮已把 18 篇文档按 `dcdf8a3` 重写，事实集中在 [facts](../facts.md)。
- **改动**：把仍靠人工核对的计数（e2e 用例数、体积余量、i18n 三项）纳入 `badge.mjs` 锚点；`release-checklist.md` 的期望值改为「运行命令取数」。
- **验收**：新增锚点必须能失败（负向样本）；`check-discipline --strict` 保持 13/13；文档命令全解析。

### T-14 定位最小专业闭环（相机目录 + DORI 环 + 提案模板）

- **依据**：[定位报告](../../2026-11-30/positioning/outputs/plotpin-positioning-competitive-2026-11-30.md) §10：5 项专业差距里 3 项可补，且必须外置。
- **改动（三片，均不改 schema）**：
  1. 相机目录数据包：复用 `catalog.js` 的 schema/校验/2000 型号上限，定义可导入 JSON 形状；
  2. 真实 FOV：由焦距/传感器/分辨率换算，缺失时回落到类型级 `fov` 并显式标注「估算」；
  3. DORI 四环：复用 `doriMaxDistance` 与覆盖率渲染，画布上可读，UI 与文档显式声明「距离示意，不是合规审图」。
  4. 提案模板：复用 `pdf-vector` 文字层与标题栏，作为显式选项，默认导出逐字节不变。
- **验收**：3,000 B/片预算内；目录导入失败不污染现有目录；默认导出 sha256 不变；DORI 环不参与面积/覆盖率统计。
- **前置**：P0 全部收口；体积余量 ≥30,000 B；数据来源与授权方式先确认。

## 6. 明确不做（保持现状，避免被拉进错误战场）

- 3D 引擎、遮挡计算、日照/热成像。
- 自动布线/避障路径规划（保留「沿折线统计」的估算口径）。
- 账号体系、组织/权限/审批/审计、云端同步。
- 内置相机库/镜头库（只做外置数据包）。
- PDF 手写/OCR/密文/签章。
- 消防/疏散/结构等规范审图。
- 用构造样本补外部验证（真机、双设备、真实语料）。

## 7. 必须先停下拍板的事项

| 事项 | 现状/默认 | 需要先给出 |
|---|---|---|
| schema 版本或键布局变更 | 读 v1 / 写 v2 冻结 | 一次性迁移 + 双读兼容 + 回滚路径 |
| 放宽任何门禁阈值 | 禁止 | 旧值→新值、理由、连续实测、影响面 |
| 新增运行时依赖 | 零依赖是卖点 | 体积来源 + 离线可用性 + 供应链锁定 |
| 改导出字段/格式 | golden 逐字节锁定 | 差异说明 + 受影响格式 + 重建 golden 理由 |
| 删除/重构公共 API | 调用方签名兼容 | 影响面清单 + 契约与耦合基线更新 |
| 对外发布或推送 | 默认只允许本地提交 | 明确授权，按 [release-checklist](../release-checklist.md) 执行 |

### 7.1 拍板记录（2026-11-30）

统一口径：**schema 不改、不新增依赖、不放宽阈值、不扩公共 API、推送维持双远端**。以下 6 项按此口径定稿，后续实现不得越线；需要变更时重新走本节。

| # | 事项 | 结论 | 落地约束 |
|---|---|---|---|
| 1 | schema 版本/键布局 | **不改**。工程仍读写 `plotpin-project/v2`；T-14 相机目录使用独立键 `cameraCatalog:current` 与 `plotpin-camera-catalog/v1`，不并入工程 schema | 新增字段一律走独立键；未来若必须改，需一次性迁移 + 双读兼容 + 回滚路径，并在此表登记 |
| 2 | 门禁阈值 | **不放宽**。覆盖率 ≥40%、i18n 缺口 ≤10、UI 硬编码 ≤20、已字典待接入 ≤150、模板内 0、dist ≤880 KB / gzip ≤300 KB、断言只增不减 | 当前实测 i18n 55.9% / 8 / 18 / 141 / 0，dist 878,883 B / gzip 286,255 B，均在阈值内；不得为过卡下调任何数字 |
| 3 | 运行时依赖 | **不新增**。零依赖与离线可用继续作为硬约束；相机目录只收 JSON 数据包，不引入厂商 SDK、字体或远程服务 | 新能力优先用现有 canvas/PDF/IDB 设施；确需依赖时单独立项，给出体积、离线与供应链锁定方案 |
| 4 | 公共 API | **不扩**。`check-plugin-api` 维持 31 键；新增能力只作为 features 内部函数或数据包，不挂到公开面 | 不新增 `PlotPin.*` 键、不改既有签名；需要暴露时先补契约与耦合基线 |
| 5 | 推送 | **维持双远端**：Gitee `origin/main` 与 GitHub `github/main`；仓库既有分支模型不变 | 只 add 具体文件路径，禁止 `git add -A/.`；不提交 `backup/`、`2026-11-30/`、临时文件与凭据；`dist/` 未被跟踪，不提交；不建分支、不 stash、不 amend |
| 6 | 导出 golden | **默认路径逐字节锁定不变**；新能力只能用显式选项（如「附加提案封面页」）扩展，默认导出不重算 golden | 见下「导出 golden 具体做法」 |

#### 导出 golden：具体做法、代价与建议

- **做法**：保留现有默认导出（图纸页 + 清单页 + 选择/打印路径）的逐字节 golden；任何新导出形态做成显式选项，选项关闭时走原分支、页序/页码/入参不变。为选项新增独立 golden（仅勾选时生成），与默认 golden 分文件存放；golden 更新必须单独提交并在提交信息写明重建理由。本轮提案封面按此实现：不勾选时不调用 `renderProposalPage`，默认 golden 不动。
- **代价**：每多一种导出形态多一份 fixture 与一条对比用例；字体/PDF 版本或平台差异会导致跨机不稳定，需要固定环境与容差策略。若把封面纳入默认 golden，则每次文案或排版微调都要重建 golden，维护成本高。
- **建议**：默认 golden 保持现状并作为硬门禁；提案封面先只做「显式选项 + 人工验收」，等有真实用户使用再补独立 golden。**本轮不新增 golden、不改实现。**

#### 相机目录数据授权：具体做法、代价与建议

- **做法**：PlotPin 不内置任何厂商数据；只提供 `plotpin-camera-catalog/v1` 格式、导入通道与结构/数值校验（空目录、非法条目判红）。数据文件由用户自备并在本机导入；授权与来源说明随数据文件另附（同目录说明或来源链接），不写入数据包，避免改动 schema 或引入白名单外字段。PlotPin 只保证「结构合法」，不保证数据准确性与再分发权。
- **代价**：用户需自行收集、校对并承担授权责任；没有统一更新通道，版本与型号覆盖取决于使用方。若未来要内置或代管数据，需要法务确认再分发许可、建立数据版本与撤回机制，并重新评估体积与离线包结构。
- **建议**：维持「外置数据包 + 空目录判红」的最小闭环；在用户手册写明数据来源与授权责任。若确有内置需求，单独立项，不在 P2 范围内推进。**本轮不内置数据、不改实现。**

## 8. 批次收口条件

| 批次 | 收口条件 |
|---|---|
| P0 | T-01～T-05 全部落地；`build --check` 绿；新增负向样本逐一给出修前漏/修后抓；断言只增不减 |
| P1 | T-06～T-10 落地；打印/导出数字一致；镜像 4 组断言；性能三片各有 before/after 与独立回滚点 |
| P2 | T-11～T-14 按决策结果推进；恒真断言清零；文档锚点可失败；定位三片不超预算且默认导出不变 |

每批结束时跑一次全量：`npm run ci`、`npm run test:e2e`、`node scripts/perf-browser.mjs`（涉及渲染时），逐条记录退出码与通过/跳过数；跳过用例必须列名与原因。

## 9. 记录归属

- 当前缺陷/限制/未验证 → [known-issues](../known-issues.md)。
- 已修复一句话结论与编号 → [known-issues-archive](../known-issues-archive.md)。
- 数字快照与取数命令 → [facts](../facts.md)。
- 门禁阈值与破坏性验证 → [engineering](../engineering.md)、[testing](../testing.md)。
- 性能读数与采集口径 → [performance](../performance.md)。
- 人工验收步骤与历史结果 → [manual-acceptance](../manual-acceptance.md)。
