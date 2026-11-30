# 架构（ARCHITECTURE）

> **读者**：要改代码、加功能或做重构的开发者。
> **回答**：系统怎么启动、分几层、真实依赖往哪走、状态与渲染如何协作、扩展点与安全边界在哪。
> **不回答**：功能怎么用（见 [user-guide](user-guide.md)）、逐文件接口（见 [modules](modules.md)）、持久化细节（见 [DATA-MODEL](DATA-MODEL.md)）、门禁命令（见 [control-plane](control-plane.md)）。
> **事实边界**：代码基线 `dcdf8a3`，核对日期 2026-11-30。规模、耦合、门禁类数字取自本轮实测事实源（[facts-source](../2026-11-30/work/docs-rewrite/facts-source.md)），未运行 e2e / bench / perf 的结论在此一律标「未运行验证」。

## 1. 运行形态与启动链

PlotPin 是**无构建单页应用**：`index.html`（379 行、无内联脚本）用 **51 个同步 `<script src>`** 顺序加载 **10 个 vendor 模块 + 3 个本地 ngm 包 + 38 个项目脚本**，共享同一个全局词法作用域；不使用 ES Module、打包器或运行时依赖。

**加载顺序就是依赖顺序**，`js/core/app.js` 永远是最后一个（`index.html:376`）：

```
vendor（10）+ ngm.local（3）：core/lease、core/svg-sanitize、format/pdf-vector
  → js/common（9）：dxf / pdf / pdf-read / pdf-vector / i18n / content-assets / merge / qr / symbols
  → js/core（14）：config → model → geometry* → viewport / persistence / snapshot / tab-lease / ghost / render / interaction
  → js/features（15）：props / ui-panels / ui-shell / io / snapshot-ui / io-* / catalog / parking / collab / plugins / rules / comments
  → js/core/app.js（最后）
```

`node scripts/check.mjs` 第 3 步保证「`js/` 下每个脚本都被 `index.html` 引用」，第 9 步保证目录只允许 `common/core/features` 且**加载顺序按层非递减**、9.1 保证状态只有一个整体写入口。

### 1.1 启动链（[app.js](../js/core/app.js)）

1. `assertHooksReady()` 放在 IIFE 第一行：必需钩子缺注册直接抛错，**不进入后续初始化**（app.js:5）。
2. `detectRuntimeCapabilities()` 探测 IndexedDB / Service Worker / Blob（persistence.js:687-708）。
3. `loadSavedProject()` 在四类候选间择优（见 [DATA-MODEL](DATA-MODEL.md)§6），内部以 `replaceState(...,{quiet:true})` 换现场；app.js 只消费返回值。
4. `showLoadAuditBanner(loaded)` 显示加载审计；`onLeaseConflict(...)` + `acquireEditorLease()` 注册同工程多标签编辑租约（app.js:9-12）。
5. 仅「没有已保存工程」时才 `applyLocalSettings()` 兜底本机设置；随后 `catalogLoad()` 载产品目录。
6. `I18N.setLang/apply` → `refreshI18nRuntimeText()` → `afterStateLoaded(...)` → `resizeCanvas()` → 首次进入时 `fitView()`（app.js:19-24）。
7. 首次启动引导、IndexedDB 降级提示；**仅 http/https 注册 Service Worker**（app.js:32-56），`file://` 双击本身即离线。

发行版由 `node scripts/build.mjs` 把入口、脚本、样式内联成单个 HTML，`--check` 会重新构建并逐字节比对。**当前 `build.mjs --check` 绿**（`dist/` 871,861 B / gzip 283,871 B，二次构建同哈希），读法与处置见 [control-plane](control-plane.md)§1.4。SW 缓存版本 `VERSION='359'`，预缓存输入 56 条，由 `node scripts/check-sw.mjs` 守护。

## 2. 分层与真实依赖方向

| 层 | 目录（文件/行数） | 职责 | 名义允许依赖 |
|---|---|---|---|
| 本地包 | `ngm.local/`（3 包） | 尚未上游的 UMD 包：`@local/core-lease`、`@local/core-svg-sanitize`、`@local/format-pdf-vector` | 自身 + vendor |
| 公共层 | `js/common/`（9 / 3,180） | 零 DOM、可纯函数测试的算法/协议/适配：内容寻址资产、DXF、i18n、离线合并、PDF 读写、二维码、符号库 | 同层 + vendor + 本地包 |
| 核心层 | `js/core/`（14 / 8,700） | 常量与类型、运行时状态、几何、坐标变换、渲染、交互、持久化、快照、租约、启动 | common + 同层 |
| 特性层 | `js/features/`（15 / 8,985） | 面向用户的功能与面板：导入导出、工程库、报价、规则、插件、协作、快照 UI、属性、外壳、停车、评论 | common + core（少量同层回调） |
| 启动 | `js/core/app.js` | 组装启动顺序 | 全部 |
| 工程脚本 | `scripts/`（20 + lib 4 = 24 个 `.mjs`） | 构建、门禁、自测、e2e、基准；不进入浏览器运行时 | Node 内置 |

`js/**` 合计 **39 个文件 / 21,039 行**（Node `split(/\r?\n/)`，含空行）。**名义方向** `common → core → features → app`，但真实依赖是**双向存量**，靠契约钉住而不是宣称已经干净。

### 2.1 耦合基线（`contracts/coupling.json`，本轮实测）

| 项 | 数量 | 口径与说明 |
|---|---|---|
| `core → features` | **21 条 / 91 次** | 历史反向调用（core 直接读 features 的全局函数，如 `toast`、`switchTab`、`refreshSelectionUI`）。只减不增 |
| `common → core` | **3 条 / 3 次** | `merge.js` 读 `SETTINGS_KEYS`、`TITLE_BLOCK_FIELDS`；`qr.js` 调 `ensureVendor`。已知违规 |
| 软调用 `typeof X==='function'` | **13 条** | 分类：`required 5 / optional 5 / host 2 / param 1`，每条登记类别与次数 |
| 依赖钩子 | **8 个必需 / 13 个提供方 / 13 个被调钩子 / 44 处调用点** | `registerHook ↔ callHook` 一一配对 |

**门禁怎么查**：`check.mjs` 第 9 步拆成四条子判据——9.1 扫描 `state = ...` 直赋值只放行 `model.js:14` 声明与 `replaceState()` 体内；9.2 按 `文件+符号+次数`**严格相等**核对跨层引用；9.3 校验钩子配对与 `REQUIRED_HOOKS` 全部注册；9.4 要求每条软调用登记分类与次数（只减不增）。

**为什么用次数而不是行号**：行号随注释、空行、格式化漂移，基线一改就全员重录，最后只能不断放宽；`文件+符号+次数` 只在真的新增/删除一处跨层调用时变化，能稳定回答「这次有没有加重耦合」。改基线只能先减代码，不能借用旧配额。

**仍然不能声称「依赖方向完全受控」**：9.2～9.4 只统计全仓唯一的顶层声明与调用，跳过同文件局部同名、对象字面量键、1–2 字符标识符与 `globalThis[…]` 动态访问；9.1 也不扫字段级 `state.x = ...`。软调用里 `required` 类仍是真实依赖，只是被登记而非被消除。

### 2.2 显式依赖钩子：起不来比悄悄不保存好

`HOOKS / REQUIRED_HOOKS / registerHook / callHook / hookReady / assertHooksReady` 全部定义在 [config.js](../js/core/config.js)（config.js:130-153），不新增文件、不改加载顺序。

- `REQUIRED_HOOKS` 固定 8 项（config.js:131-134）：`collab.onLocalChange`、`collab.broadcastFloor`、`collab.pendingCandidates`、`collab.pendingStorageKeys`、`ui.refresh`、`ui.renderProps`、`ui.staleWriteBanner`、`ui.toast`。
- 缺注册时 `assertHooksReady()` 抛错并列出缺失项，启动即失败。这是**有意的失败模式**：协作广播或保存横幅缺提供方时，旧实现会静默 no-op，表现为「能画、能导出，但改动不同步 / 保存失败不提示」。
- 可选特性用 `hookReady(id)` 判断「未启用」，不要用 `typeof` 猜「是不是忘了注册」；重复注册或注册非函数直接抛错。

## 3. 一次编辑的数据流

```
pointer / keyboard
  → interaction.js：世界坐标、捕捉、草稿、命令分发
  → 调用方先 pushHistory()（拖拽在 pointerdown 压栈，或首次越过 2px 阈值补压）
  → 修改 state（对象 / 场地 / 底图 / 楼层）
  → commitChange / commitObjectEdit（persistence.js:351/362）
      → stampObjects / touchFloor（写楼层 updatedAt）
      → state.meta.updatedAt = nowISO()
      → z 重排 + bumpZVersion
      → markDirty(kind)（persistence.js:234）
          → coverageResult=null、invalidateStatic()
          → scheduleSave()（450ms 防抖）
          → requestRender()（rAF）
          → 按 kind 刷新 UI（list / layers / stats / props）
          → collabOnLocalChange()（按 kind 决定是否广播）
  → render.js：静态层按签名缓存，动态层每帧重绘
  → runSave()：IndexedDB 主写 + localStorage 兜底 + 可选工程库副本
```

`MARK_DIRTY_PROFILES` 定义六种提交粒度：`object`（全量刷新 + 广播）、`objectEdit`（只刷清单/图层/统计 + 广播）、`clear`（全量刷新、不广播）、`restore`（不刷 UI、广播）、`floor`（不刷 UI、不广播）、`settings`（全量刷新 + 广播）。

**顺序不变量**：任何「先提交后改 state」的写法都会让广播与快照缺内容（见 §12 X-01）。提交前必须保证对象已在 `state.objects` 里。

## 4. 状态模型（细节见 DATA-MODEL）

- 唯一可编辑状态是 [model.js](../js/core/model.js) 的全局 `let state`（model.js:14）；历史栈是独立的 `let history={past:[],future:[]}`（model.js:26），不塞进 `state`。
- **唯一整体替换入口是 `replaceState(next, opts)`**（persistence.js:826）：函数内完成 `state=next`、`resetActiveLayer()`、`syncActiveFloor()`，再由 `afterStateLoaded()` 统一做瞬态清理、叠放缓存失效、静态层重建、取景基准复位、UI 刷新与底图加载。调用方不再逐个记得这些步骤。
  - `opts.quiet` 只用于启动装载（`loadSavedProject` → persistence.js:1175）：只换现场，不触碰 DOM / 底图，调用方稍后自行触发 UI。
  - 绕过入口会直接触发门禁 9.1 变红。
- `state` 顶层字段：`schema / meta / settings / rules / viewport / background / site / layers / objectTypes / objects / floors / activeFloorId / tombstones`。
- **活动楼层提升**：当前楼层的 `background / site / objects / viewport` 始终在 `state` 顶层；非活动楼层存在 `state.floors[i]`；`syncActiveFloor()`（persistence.js:807）先回写、再装载目标楼层。任何工程级遍历必须用 `projectObjectLists(state)`，不能只扫 `state.objects`。
- `schema` 固定 `offline-drawing-annotation/v2`（config.js:6），**读 v1、写 v2，不得改版本号**。
- `settings` 键白名单由 `createInitialState().settings` 派生（`SETTINGS_KEYS`，model.js:208），持久化与启动合并共用同一份清单。

## 5. 坐标系与变换

- **世界坐标**：米，Y 轴向上；负坐标合法。
- **屏幕坐标**：CSS 像素，Y 轴向下，左上角原点。画布按 `devicePixelRatio` 放大后统一 `setTransform(dpr,0,0,dpr,0,0)`，绘制函数只处理 CSS 像素。
- 映射（[viewport.js](../js/core/viewport.js)）：

```
w2s(p) = [panX + (p.x - frame.minX) * zoom, panY + (frame.maxY - p.y) * zoom]
s2w(p) = [(p.x - panX) / zoom + frame.minX, frame.maxY - (p.y - panY) / zoom]
```

`zoom` 是「每米多少屏幕像素」，上下限来自 `APP_LIMITS.ZOOM_MIN/ZOOM_MAX`（0.02 / 200）。

- **取景框**：`computeWorldFrame()` 取「图片四角轴对齐包围盒 ∪ 可见场地包围盒」，都没有时回退 100×70；结果缓存在 `_frameRef`。**场地几何或场地图层可见性变化后必须 `syncFramePan()` / `resetFrameRef()`**，否则坐标映射与导出裁切沿用旧框。
- **图片像素 → 世界**：`bgPixelToWorld()` 翻转 Y；校准点对经 `solveImageAffine()` 求 2×3 仿射——2 点走闭式相似解，≥3 点做两轴最小二乘（可含非等比缩放与切变）；点重合或共线报错。
- **整体变换**：`applyWorldTransform(M, opts)` 默认 `{objects:true, site:false, background:true}`；场地默认不迁移，需要时必须显式 `site:true`。返回摘要含 `degraded`。
- **形状随仿射迁移**：`affineShapeTransform()` 是对象与场地共用实现，内部用 `affineLinearSummary()` 做 2×2 SVD/极分解。圆/椭圆按精确主轴；平行四边形重算宽/高/倾角；扇形仅正向相似精确，其余按面积保真近似并返回 `degraded:'sector-affine'`。无 `shape` 的普通 `kind:'rect'` 走另一条路径，切变分量被忽略（旋转矩形无法表示切变，属已知降级）。**镜像（det<0）的朝向换算有已知缺陷，见 §12 与 [known-issues](known-issues.md)**。
- **图片自身变换**：只支持 2×3 仿射（平移/绕点旋转/等比缩放/切变）；四角自由透视需要 3×3 单应，超出当前数据结构，不提供。

## 6. 双槽位：图片底图 + 矢量场地

| 槽 | 字段 | 形态 | 约束 |
|---|---|---|---|
| 图片底图 | `state.background` | `kind:'empty'\|'image'`，含 `assetId / width / height / metersPerPixel / transform` | 栅格图，可为空；`dataUrl` 只在旧档/导入/IDB 不可用时出现，保存前资产化 |
| 矢量场地 | `state.site` | `type` + 形状字段 + `id/name/layerId/visible/locked/annot/style/updatedAt`，无 `typeId` | 不进 `objects`，不占 O 编号、不占 CSV/XLSX 行 |

- 每层最多 1 图 + 1 场地；非活动楼层放在 `floors[i].background / site`。
- 新工程默认带一个 100×70 矩形场地（`defaultSiteShape()`）；「无场地」只出现在清空、导入旧档或手动删除后。清空楼层会把 `site` 置 `null`，撤销前必须已 `pushHistory()`。
- 旧档迁移 `migrateBackgroundAndSite`（persistence.js:1578）：已有 `site` 就分别清洗；`background.kind==='image'` 保留图片并 `site=null`；其他旧背景迁入 `site`、`background` 置空图。
- 渲染顺序固定：图片 → 场地 → 网格 → 覆盖率 → 场地标注 → 坐标轴 → 业务对象 → 交互层。
- 导出：JSON 双槽；PNG/PDF 走同一渲染顺序；SVG 输出图片与场地两层并补节点/段长/半径/面积周长；DXF 场地输出到独立 `SITE` 图层的 `LWPOLYLINE`；CSV/XLSX 不增加场地行。

## 7. 历史栈与撤销语义

- `history={past:[],future:[]}`，深度上限 `APP_LIMITS.HISTORY_MAX=20`（persistence.js:169 是唯一截断点）。
- 快照不是整份深拷贝：`snapshotHistoryState(src,prev)` 与上一帧比较，未变化的对象/数组按引用共享，只重新分配变化的容器；字符串（照片 base64）天然共享。`materializeHistoryState()` 只复制容器。
- **`pushHistory()` 不会自动发生在每次状态修改里**：对象拖拽在 `pointerdown` 压栈，或首次越过 2px 阈值补压，结束时内容未变则弹出空快照。输入提交、批量操作、清空楼层前仍需显式调用。漏调用导致「改了撤销不回去」，重复调用产生冗余中间帧。
- `pushHistory()` 清空 `future`；`undo()/redo()` 恢复后走 `markDirty('restore')`。
- **撤销/重做/快照回滚 = 一次新编辑**：`stampRestoreCommit(prev)`（persistence.js:304）复用 `diffSnapshots` 对比恢复前后现场——目标中消失的对象/楼层写墓碑，恢复或变化的对象单调打点（严格晚于已有墓碑），场地/底图/楼层元数据变化推进对应楼层时间，最后推进 `meta.updatedAt`。否则协作 LWW 会忽略撤销，或让刚撤销的删除被旧墓碑再次删掉。
- 校准使用独立的 `calibUndoStack`，不进入工程历史；确认后才落为一次工程变更。
- 协作合并落地也走历史栈：`mergeProjectJSON()` 默认「有变化就 pushHistory」；实时通道**一次连接内最多写一条远端历史**——首条真正覆盖本地内容时传 `{history:'overwrite'}`，之后传 `{history:false}`。

## 8. 渲染管线与静态层缓存

[render.js](../js/core/render.js) 的 `drawScene()` 有两条路径：

- **交互路径**（`opt.interactive===true` 且 `markerScale` 为 `undefined` 或 `1`）：静态层画到离屏 canvas，动态层画到主 canvas。
- **直接路径**（导出/打印/离屏合成）：不读缓存，按同一顺序全量重绘，保证产物与旧行为一致。

静态层：底图、场地、网格、覆盖率、场地标注、坐标轴、全部可见对象（排除正在改形的对象）。
动态层：拖拽中的对象、差异叠加、草稿、校准、参考线、选择框、橡皮筋、光标、追踪线、场地/图片手柄、节点焦点、拖拽 HUD、捕捉标记、选择装饰。

关键不变量：

- **选择集不进入缓存签名**：选中对象保留在静态位图里，动态层只叠加虚线框/手柄；悬停同理。
- `staticDragIds()` 返回逐帧改形的对象；拖拽开始与结束各重建一次静态层，选中/悬停为零次。
- 场地手柄与底图手柄拖拽（`staticDragScene()`）不重建静态层：位图按 `zoom` 整体搬移，手柄与场地/底图由动态层逐帧绘制。
- 画布点选/框选只走 `refreshSelectionUI()`（`renderProps()` + `syncListSelection()`），不重建 `tbody`——10k 对象下重建列表约 240ms（文件自注），不能进点选热路径。
- 拖拽期对象索引 `dragObjectIndex(drag)` 在 pointerdown 建一次 `Map` 挂在 `drag.index`，pointermove 复用。
- 缓存签名两级：`sceneStaticContentKey()` 只含「画什么」；实际键在 `drawScene` 里再拼 `zoom`（拖场地/底图时）或 `zoom|panX|panY`。
- 纯平移帧走位图搬移（`panScrollDelta()` / `scrollStaticLayer()`）；浮点平移与缩放变化整层重建（10k 对象下这是已知最坏路径）。
- `invalidateStatic()` 只做 `staticRev++` 与清空 key；对象增删改、载入/撤销/重做、切楼层、覆盖率重算都必须调用。
- **对象编辑后的局部补绘**（`patchStaticObjects`）：对每个受影响 id 取**旧 `staticBounds` ∪ 新 `objectSnapBounds`** 求补绘矩形（`patchUnionRect`，96 px pad、60% 面积阈值），`clip`/`clearRect` 恒等于该矩形；重绘范围再按 pad 外扩（`applyPatchRect`），避免邻居标签被清掉一块。旧包围盒缺失或对象已删除时返回 false，调用方整层重建；拖拽期 `drag` 非空直接整层重建。
- 可见性剔除用 `visibleWorldRect()`（外扩 48 CSS px）；裁剪预筛用 `objectSnapBounds()` 的保守 AABB（只允许偏大）。标签 LOD 只在交互帧生效（`APP_LIMITS.LABEL_LOD_*`）。
- 差异叠加只在 `interactive` 时绘制，不进入导出。
- **SVG/DXF 不走 canvas 管线**：SVG 由 `io-export` 直接拼节点，DXF 由 `dxf.js` 生成实体；三条路径共享几何源（`outlineOf`、`siteBounds`、符号 `path`），实现各自独立。**改几何必须同时验证 canvas、SVG、DXF 三类产物。**

## 9. 持久化与协作概览

键位、写入链、迁移、资产 GC、快照与合并规则见 [DATA-MODEL](DATA-MODEL.md)。这里只列架构级事实：

- 主存是 IndexedDB `offline_drawing_annotation`（v2，`projects` + `assets` 两个 store）；localStorage 只做草稿兜底、本机设置、救援副本与协作待发。**不是** `plotpin` 数据库（旧报告中的键名已过时）。
- 保存是 450ms 防抖 + 串行写链（`saveSeq / lastSavedSeq / saveChain`）；失败按 `quota / idb / io` 分类，瞬时错误按 `[1000,3000,9000]` ms 重试三次。
- 加载按四类候选（IDB `current`、LS 草稿、救援副本、协作待发）审计后择优；损坏候选转救援副本，**不用空工程覆盖用户数据**。
- 协作是纯点对点：同机多标签 `BroadcastChannel`（前缀 `plotpin-collab-`），跨设备 WebRTC DataChannel，邀请串 `PLOTPIN-COLLAB:1:...` 手工交换。
- 合并是纯函数 `mergeProjectData(currentRaw, incomingRaw, base?)`：对象按 id 并集，冲突按 `updatedAt` 较新者胜，同刻用稳定 JSON 字典序兜底；删除靠墓碑传播；楼层、场地、图层、类型各有独立规则；返回 `{project, stats, config, overwrites}`。

## 10. 扩展点

### 10.1 插件沙箱

[plugins.js](../js/features/plugins.js) 提供两条路径：

1. **受信任同源路径**：页面内 `<script>` 直接调 `PlotPin.register*`，拥有完整页面权限，**不做沙箱**，只给已审查的自有插件。
2. **Worker 沙箱路径（推荐）**：`PlotPin.loadPlugin({id, apiVersion, capabilities, code})`。

沙箱约束（代码可证）：

- API 版本 `1.1.0`；只接受主版本 1、次版本不高于宿主；不兼容时返回可读原因，不创建 Worker。
- `capabilities` 白名单 **8 项**：`state:read / state:write / annotate / types / icons / export / import / rules`；未声明能力在 RPC 层拒绝。`rules` 只表示声明意图，沙箱内没有注册规则的 RPC 入口。
- 对外 API 面 **31 个契约键**，由 `contracts/plugin-api.json` 锁定，`node scripts/check-plugin-api.mjs` 双向比对运行时 `PlotPin` 键集合（泄漏数与落空数必须为 0）。
- Worker 启动时先捕获 `postMessage / addEventListener / setTimeout` 绑定，再从全局删除 `fetch / indexedDB / XMLHttpRequest / WebSocket / EventSource / importScripts / caches / localStorage / sessionStorage / navigator / location / self / Worker / BroadcastChannel / MessageChannel …` 等入口。
- **单次调用/初始化超时 2000ms**，超时由主线程 `terminate()`；异常不影响主工程。`getState` 有每分钟 60 次与 16MB 序列化上限，`addObjects` 每分钟 30 次。
- 清单 schema `plotpin.plugin/v1`，上限 192KB（UTF-8）；代码上限 64KB。

**未验证**：沙箱「未声明 `state:read` 时只收到空 `input`」是静态核对，运行期用例未覆盖；超时/异常会**永久禁用插件**本会话，属已知行为而非设计目标（见 [known-issues](known-issues.md)）。

### 10.2 规则

`js/features/rules.js` 维护 `RULE_REGISTRY`，内建三条：对象重叠、最小间距、越界。规则只做几何关系检查，**不是消防/规范审图，不内置任何规范数值**；违规上限 5000 条。配置存于 `state.rules` 随工程保存；自定义规则只能由受信任同源路径或插件能力注册。

### 10.3 符号库

`js/common/symbols.js` 内置 **37 个 24×24 线性图元、6 个分类**。画布、SVG、PNG/PDF 共用同一 `path` 源；DXF 用 `symbolPolylinesInWorld()` 做折线近似。自有 SVG 导入走 `@local/core-svg-sanitize` 的白名单解析，上限：64KB / 200 元素 / 深度 16 / 200 条 path / 单 path 5000 字符，只保留几何路径与 viewBox。

## 11. 协作与安全边界

### 11.1 协作现状

- 同机多标签：`BroadcastChannel`，同源即可加入；不同工程靠消息里的 `pid` 隔离（双方都有 `pid` 且不一致时丢弃并计数），草稿/空 `projectId` 不跨工程放行。
- 跨设备：WebRTC DataChannel，**无信令服务器**；双方手工交换邀请串，SDP 用 base64。DataChannel 有 DTLS 传输加密，但**没有对端身份认证**：拿到邀请串的人就能加入。
- 在线表：每个对端记 `lastSeen`，watchdog 每 15s 发 `ping`，45s 无入站活动移出；`bye` / `stopAll` / `onclose` 同步清理。
- 分片：48,000 字符一片，单条载荷上限 8MB；入站分片 30s TTL、64 键、单缓冲 8MB、跨缓冲 16MB，超限按插入顺序淘汰最旧分片。
- 断线补发：传输不可用时把最新整工程快照写入 localStorage 待发队列（单条上限 2MB），恢复后先 `collabFlushPending()` 再握手与全量快照。重连退避上限 5 分钟。
- 楼层操作 `floor-add / floor-delete / floor-clear` 广播整份可持久化工程，接收端仍走 `mergeProjectJSON()`，不另写合并逻辑。
- 冲突可见性：合并胜负仍是 LWW；`overwrites` 只读报告「谁的改动被盖住」；会话级内容基线 `o:<floorId>:<id>` / `s:<floorId>` 只有两侧收敛才推进；冲突账本 `plotpin.collab.conflicts.v1.<projectId>`（20 批次 / 200 条 / 64 KB / 7 天）只在本机，不进工程 JSON、导出或协作载荷。
- 明确不做：不做字段级合并、不自动保留双方副本、不做画布冲突标记、多对端并发无法归因到具体某人、整层删除只有记录。

### 11.2 安全边界（如实）

| 项 | 现状 | 证据 / 限制 |
|---|---|---|
| 网络 | CSP `default-src 'self' file:; script-src 'self' file:; connect-src 'self' file:; object-src 'none'; base-uri 'none'; form-action 'none'`（`style-src` 含 `'unsafe-inline'`、`worker-src 'self' blob:`） | `index.html:15`；门禁扫描入口/CSS/JS 的远程引用 |
| 离线 | 无远程资源；SW 仅 http/https 注册；`file://` 直接运行 | `check.mjs` 第 4 步（`scripts/lib/offline-scan.mjs`） |
| HTML 转义 | 面板/弹窗统一走 `esc()`（`xmlEscape` 与它同一实现）；`modalBody`/`safeHTML` 模板为可选项 | 仍有遗漏插值未转义：`o.subtype`（`ui-panels.js:215`）、`data-toggle-visible="${o.id}"`（`:220`）、`data-layer-*="${l.id}"`（`:470`），属待修项 |
| 表格公式注入 | 导出 CSV/TSV/XLSX 前统一 `formulaGuard`（加前导单引号），导入 `formulaUnguard` 还原，唯一实现在 `io-fields.js` | `io-table.js`、`io-export.js` 共用同一份 |
| SVG / 符号导入 | `@local/core-svg-sanitize` 白名单解析 + 上限（§10.3），禁止 `script`、事件属性与外部引用 | `ngm.local/core/svg-sanitize/src/core.js` |
| 协作认证 | **无**。无账号、无密钥交换、无审计；靠邀请串分发 | 产品取舍，不是遗漏；见 known-issues |
| 插件隔离 | Worker + 能力白名单 + 删网络/存储/通信全局 + 2s 超时 | 不是浏览器进程级隔离；受信任同源路径拥有页面权限 |
| 数据持久性 | 四类候选加载、救援副本、保存失败可见、租约防多标签覆盖 | `persistence.js`、`tab-lease.js` |
| 浏览器 | **当前可复跑证据只有 Chromium**；Firefox/WebKit/Safari 未复跑 | `playwright.config.mjs` 默认 `chromium` |

**不要把「局域网临时协作」写成「安全协作」**：无认证、无授权、无审计，只适合可信网络内的临时交换。

## 12. 2026-11-30 审计确认的架构级缺陷

> 状态基准：2026-11-30 工作树，未提交；`build --check` 仍红；本轮未跑 e2e/基准。

本轮只读审计（基线 `dcdf8a3`）在架构层面确认以下 4 条（代码路径可证，未做双标签/双端复现）。工作树已对其中的写入顺序、卸载写、只读入口落地代码改动，**均未提交**；`BUILTIN_TYPES` 污染未收口。完整清单、分级与修法见 [known-issues](known-issues.md)，排期见 [plans/next-phase-2026-11](plans/next-phase-2026-11.md)§3。

| ID | 位置（基线 → 工作树） | 现象 | 架构层影响 | 状态 |
|---|---|---|---|---|
| **X-01** | [interaction.js](../js/core/interaction.js)`:1025-1036` → `:1036-1038` | 基线：新建圆/圆弧先 `commitChange()` 后 `state.objects.push(o)`。工作树 `finishDraft()` 已改为**先入列再 `commitChange(label)`** | 基线破坏 §3「先改 state 再提交」的不变量：`stampObjects`、`z` 重排、`bumpZVersion`、`markDirty('object')` 全部作用于不含新对象的状态 → 广播与快照缺对象、对端丢对象、`z` 残留旧长度 | 工作树已实现（未提交）；**缺回归断言**（selftest 无「提交时对象已在列表/广播含新 id」的用例） |
| **X-02** | [interaction.js](../js/core/interaction.js)`:1671-1692` + [persistence.js](../js/core/persistence.js)`:944-948` → `interaction.js:1672-1675` | 基线短路条件 `if(!pending&&block==='')` 永不成立（`saveBlockState()` 只返回 `'rescue'/'lease'/'ok'`）；工作树改为 `block==='ok'` | 基线在页面隐藏关键路径上无条件 `persistableState()` 全量 `structuredClone`（10k 对象约 6MB/60ms 量级） | 工作树已实现（未提交）；**已加断言（3 条，R-05/T-B）** |
| **X-04** | [collab.js](../js/features/collab.js)`:1003-1012` → `:1007` | 基线收到 `rules-apply` 即 `pushHistory(true)`（绕过只读）→ `state.rules=next` → `markDirty('clear')`；工作树在入口 `isReadOnly()` 时记录错误并 return | 协作信任模型没有边界：任一进入频道或拿到邀请串的对端可静默关闭全部规则并落盘；与 §11「无认证」叠加后是实际攻击面 | 工作树已实现（未提交）；**缺回归断言** |
| **X-08** | [plugins.js](../js/features/plugins.js)`:222-231`/`:358-378`/`:389-393` → `:224`/`:361`/`:383` | 基线 `installType/addType/removeType` 直接改 `state.objectTypes`，无 `guardWrite`、无 `pushHistory`；工作树三个入口均加 `guardWrite(...)`，但 `addType` 仍把插件类型写进全局 `BUILTIN_TYPES` | 扩展点曾越过两条核心约束：写入不经只读守卫、不可撤销；且以 `BUILTIN_TYPES` 为清洗基底（persistence.js:1656）会把插件类型带进**之后打开的每个工程**，形成跨工程泄漏 | 只读入口已实现（未提交）；**已加断言（2 条，G5）**；**`BUILTIN_TYPES` 类型污染未修** |

同一批审计里与分层/渲染相关、不列入上表的：**工作树已实现（未提交）**——X-03 随 X-02 一并改（同一 T-B 批次，卸载写改走 `idbPutCurrentAndProjectGuarded`，已加断言 3 条，详见 [DATA-MODEL](DATA-MODEL.md)§13）、X-05/X-06/X-07 加 `guardWrite`（已加断言 5 条，G5）、X-09 尺寸字段正数校验（已加断言 3 条）；**未修**：X-10 镜像仿射、X-11 面板刷新绕过合并、R-01 局部补绘把 LOD 隐藏标签画回位图——均只在 [known-issues](known-issues.md) 登记，无回归断言。

## 13. 唯一源与改动检查

| 概念 | 唯一源 | 不要另起实现 |
|---|---|---|
| 资源上限 / 深度 / 阈值 | `APP_LIMITS`（[config.js](../js/core/config.js)） | 魔法数字 |
| 世界取景框 | `computeWorldFrame()`（viewport.js） | 各模块自行求包围盒 |
| 场地几何/手柄/面积 | `geometry-site.js` 的 `siteDomainOf / siteBounds / siteHandleList / siteAreaPerimeter` | 重复几何 |
| 对象轮廓 | `geometry.js` 的 `outlineOf` | 各导出各算 |
| 对象索引 | `model.js` 的 `objectIndexById` | 每次 `find` |
| 导出字段 | `io-fields.js` 的 `EXPORT_FIELD_DEFS` | 各格式自行拼字段 |
| 公式防护 | `io-fields.js` 的 `formulaGuard / formulaUnguard` | 各导出各写一份 |
| vendor 取用 | `config.js` 的 `ensureVendor` | 直接读全局 vendor |
| 提交协议 | `persistence.js` 的 `commitChange / commitObjectEdit / markDirty` | 散落调用保存/重绘 |
| 依赖钩子 | `config.js` 的 `REQUIRED_HOOKS` + `contracts/coupling.json` | 直接跨层互调 |
| 插件 API 面 | `contracts/plugin-api.json` | 文档手写清单 |
| 工程 schema | `config.js` 的 `SCHEMA` | 各模块自行判断版本 |

改动前先确认改的是状态模型（看 [DATA-MODEL](DATA-MODEL.md)）、渲染（§8）、持久化（[DATA-MODEL](DATA-MODEL.md)）还是门禁（[control-plane](control-plane.md)）；改完至少跑：

```bash
node scripts/check.mjs --selftest
node scripts/build.mjs --check
```

涉及 `js/**` 或 `index.html` 还要升 SW 版本并跑 `node scripts/check-sw.mjs --update`。注意 `build.mjs --check` **目前是红的**（dist 落后源码），先按 [control-plane](control-plane.md)§2.3 判断这是「产物过期」而不是「代码坏了」。
