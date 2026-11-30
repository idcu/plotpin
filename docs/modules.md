# 模块目录（MODULES）

> **读者**：要定位、修改或替换某个文件的开发者。
> **回答**：每个文件负责什么、对外暴露什么、依赖谁、被谁调用、必须守住什么、哪里容易踩坑。
> **不回答**：设计取舍见 [ARCHITECTURE](ARCHITECTURE.md)，数据与持久化见 [DATA-MODEL](DATA-MODEL.md)，功能边界见 [features](features.md)，取数见 [facts](facts.md)。
> **口径**：代码基线 `dcdf8a3`，核对日期 2026-11-30。规模：`js/**` 38 个文件 / 20,865 行（common 9 / core 14 / features 15）；浏览器加载 51 个 classic script（10 vendor + 3 本地包 + 38 项目，`js/core/app.js` 最后）；`scripts/` **20 个 `.mjs`** + `lib/` **4 个 `.mjs`** + **3 个数据文件**（`dist-manifest.json` / `ngm-vendor-digest.json` / `sw-inputs.sha256`）；`tests/` **77 个文件**（其中 53 个 `.spec.mjs`、8 个 perf）；`docs/` **18 篇**；`contracts/` 4 个 JSON；`ngm.local` 3 个本地包。
> **模块系统**：除插件与 `ngm.local` 本地包外没有模块系统，脚本按 `index.html` 顺序拼接，顶层 `function/const/let` 都是全局符号；下表的「接口」即这些全局符号。
> **耦合基线**（`contracts/coupling.json`，`check.mjs` 严格相等核对）：`core → features` 21 条 / 91 次；`common → core` 3 条 / 3 次；软调用 13 条。钩子：**8 个必需**（`REQUIRED_HOOKS`）、13 个提供方 id、13 个被调钩子、**44 处调用**。
> **状态基准**：2026-11-30 工作树，未提交；`build.mjs --check` 仍红；未跑 e2e。表内「工作树已实现（未提交）」只表示代码已改，未提交也未验证。

## 分层与加载顺序

| 顺序 | 层 | 目录 | 文件数 | 说明 |
|---|---:|---|---:|---|
| 0 | 本地包 | `ngm.local/` | 3 个直接加载 | 尚未上游的本地 ngm 包，UMD + 适配层；不写 `ngm.json` / `ngm.lock` |
| 1 | vendor | `ngm.vendor/` | 10 个直接加载 | `@idcu/*` 源码，挂 `__idcu*` 全局；只许经 `ensureVendor` 取用 |
| 2 | 公共 | `js/common/` | 9 | 零 DOM 的算法、协议、适配器 |
| 3 | 核心 | `js/core/` | 14 | 常量、状态、几何、渲染、交互、持久化 |
| 4 | 特性 | `js/features/` | 15 | UI 与业务流程 |
| 5 | 启动 | `js/core/app.js` | 1 | 最后加载，组装并启动 |

`scripts/check.mjs` 做三类静态核对：目录归属与入口顺序；`state = ...` 只出现在 `replaceState()` 内；按 `contracts/coupling.json` 严格相等核对 `core → features` / `common → core` 的「文件+符号+次数」，配对 8 个必需钩子并登记 13 条软调用。它不做完整类型分析：局部同名、对象键、1–2 字符标识符会被跳过，软调用仍是运行时依赖。

## js/common（9 个）

| 文件 | 职责 | 对外接口 | 依赖 → 被依赖 | 关键不变量 / 已知坑 |
|---|---|---|---|---|
| `content-assets.js` | 内容寻址资产：IndexedDB 存取、引用收集、孤儿清理 | `ContentAssets.idFor / dataUrlToBytes / bytesToDataUrl / collectAssetRefs / open`（返回 `put/get/putId/getId/removeId/allKeys/prune`） | 浏览器 IndexedDB → 持久化、导入、快照、导出 | `collectAssetRefs` 覆盖顶层与各楼层底图 `background.assetId`、对象 `props.photoId`；历史帧、剪贴板、拖拽原件、快照仍需调用方并集补充。`prune` 只删不在 `keepIds` 的键；失败必须整体放弃清理。单资产上限 `ASSET_MAX_BYTES`（16 MB）。 |
| `dxf.js` | DXF 文本解析/生成、版本与单位、补充实体、可导入性检查 | `Dxf.parseDxf / parse / inspect / supplementalEntities / scaleParsedEntities / unitLabel / unitFactor / VERSION_NAMES / CORE_TYPES / SUPPLEMENT_TYPES / UNITS` | 纯文本算法 → `io-import`、`io-export`、selftest | 解析有实体数与嵌套深度上限；AC1032 补充实体只做「可见性保留」，不保证完整语义；ARC/ELLIPSE/SPLINE/INSERT 统一展开为折线。未知单位返回 `unitFactor=1`，导入必须提示而不是静默按米处理。保真导出用字符串 `replace` 把 ELLIPSE/ARC 插到 `ENDSEC` 前。 |
| `i18n.js` | 中英文案、插值、运行时替换 | `I18N.t / p / fmt / setLang / apply / dict / phrases / templates / lang`；全局简写 `L` | 纯数据 → 全仓 UI | `L` 只做文本插值，**不转义 HTML**；插入 `innerHTML` 前必须过 `esc` / `xmlEscape`。缺键回退原文，可能把中文带到英文界面；`i18n-scan` 拦截新增硬编码。 |
| `merge.js` | 离线工程合并：对象/楼层/场地/图层/类型 LWW + 墓碑；配置差异报告 | `mergeProjectData(currentRaw, incomingRaw) → {project, stats, config}`、`mergeConfigText(stats)`；内部 `mergeFloorMeta / mergeFloorObjects / mergeObjectSig / mergeStable / mergePrunedList / mergeClampTimestamps` | 纯函数 → `mergeProjectJSON`、协作 | `A=当前`、`B=导入/远端`；对象签名忽略 `z`；不改入参。楼层墓碑 `deletedAt >= 两侧最后写入` 时整层删除，至少保留一层；内置类型与 `layer.default` 受保护，悬空引用留给 `migrateProject`。`config` 只报告「远端未采纳/已补缺」，不改变合并结果；空报告不挂 `stats.config`。时间戳过期/超前会被钳制。 |
| `pdf-read.js` | PDF 解析、页序恢复、逐页内嵌图映射（像素流） | `PdfRead.parsePdf / layoutPdfPages / PT_TO_METER / tokenizeContent / looksLikeCidGarbage / LIMITS` | vendor PDF 核心 + `Zip` → `io-import` | 文本按 UTF-16 BOM → GBK 严格 → ASCII 解码，解不开按 `textErrors` 计数；不解析 ToUnicode/CID 字形映射。导入默认只取第 1 页，用户显式选页范围时按页取用。`layoutPdfPages` 保留为通用工具但导入不再使用。 |
| `pdf-vector.js` | 本地包适配层：把 `@local/format-pdf-vector` 接回 `global.PdfVec` | `PdfVec.stream / docPages / fit / mapPt / path / image / flate / textBitmap` | `ngm.local/format/pdf-vector` → `io-export` 的矢量 PDF | 实现在 `ngm.local`，本文件只做全局接线；`check-ngm` 的 `localAdapters.keeps` 守 `global.PdfVec=` 与 `__localPdfVector`。`flate` 需要 `CompressionStream`。 |
| `pdf.js` | 将 vendor PDF 图像能力适配为 `global.Pdf` | `Pdf` | vendor `pdf-image` → `io-export` 的位图 PDF | 薄适配层，本身不含逻辑。`io-export` 经 `ensureVendor('Pdf')` 调用；PDF 默认导出是整页位图。 |
| `qr.js` | 二维码编码与 SVG 渲染（协作邀请、标签复用） | `Qr`（含 `MAX_BYTES`、`byteLength`） | 纯算法 → 协作、导出 | 容量按固定 Version 3-M，`MAX_BYTES=42`；超出时调用方必须改用可粘贴文本，禁止渲染不可扫描的假二维码。 |
| `symbols.js` | 内置 **37 个**线性符号（6 分类：视频监控/门禁/消防/网络/停车/其他）、分类与别名搜索、DXF 折线近似；SVG 清洗与符号包导入委托 `@local/core-svg-sanitize` | `SYMBOL_LIBRARY / SYMBOL_CATEGORIES / SYMBOL_LIMITS / parseSvgSymbol / buildSymbolIndex / searchSymbols / symbolPathsFor / symbolPolylinesInWorld / customSymbolsFromTypes / sanitizeSymbolBundle`；另 `normalizeSymbolPaths / normalizeSymbolViewBox / normalizeSymbolAliases / assertSafeSvg` | 纯函数 + SVG 解析 → 渲染、导出、类型面板 | 自有 SVG 上限 64 KB / 200 元素 / 深度 16 / 200 path / 单 path 5000 字符；禁止 `script`、事件属性、外部引用；path 必须以 `M/m` 起始。DXF 用 `symbolPolylinesInWorld` 折线降级，必须在导出报告说明。缺 `__localSvgSanitize` 时直接抛错（加载顺序硬依赖）。 |

## ngm.local（3 个本地包）

目录形状与 `ngm.vendor` 一致，但不写入 `ngm.json` / `ngm.lock` / `ngm-vendor-digest.json`，便于后续原样提升到上游。

| 包 | 入口 | 适配层 | 测试 | 说明 |
|---|---|---|---|---|
| `@local/core-lease` | `ngm.local/core/lease/src/core.js`（UMD，挂 `__localLease`） | `js/core/tab-lease.js` | `ngm.local/core/lease/test/lease.test.mjs`（23 项） | 同工程多标签编辑租约；BroadcastChannel/storage 降级，心跳 5 s、租约 15 s，`pagehide` 释放。 |
| `@local/core-svg-sanitize` | `ngm.local/core/svg-sanitize/src/core.js`（UMD，挂 `__localSvgSanitize`） | `js/common/symbols.js` | `ngm.local/core/svg-sanitize/test/svg-sanitize.test.mjs`（20 项） | 符号 SVG 安全清洗：路径白名单、viewBox/别名归一、脚本/事件/外链拦截、符号包 id 冲突改名；上限/分类/默认色由适配层注入。 |
| `@local/format-pdf-vector` | `ngm.local/format/pdf-vector/src/core.js`（UMD，挂 `__localPdfVector`） | `js/common/pdf-vector.js` | `ngm.local/format/pdf-vector/test/pdf-vector.test.mjs`（11 项） | 矢量 PDF 写入器；`flate` 需 `CompressionStream`，`textBitmap` 需 Canvas。 |

登记与校验：`scripts/check-ngm.mjs` 核对 manifest、`browser` 入口被 `index.html` 加载、adapter 顺序与 `contracts/adapters.json` 的 `localAdapters`；`scripts/test-local.mjs` 跑本地包测试（本轮实测 3 包共 54 项通过）；`npm run test` 与 `npm run ci` 均已接入。

## js/core（14 个）

| 文件 | 职责 | 对外接口 | 依赖 → 被依赖 | 关键不变量 / 已知坑 |
|---|---|---|---|---|
| `config.js` | Schema/存储名/资源上限、vendor 注册表、内置类型与图标白名单、层间依赖钩子 | `SCHEMA / SCHEMA_READABLE / LS_KEY / SETTINGS_KEY / DB_NAME / DB_VERSION / APP_LIMITS / DORI_LEVELS / ensureVendor / VENDOR_LABELS / TYPE_ICONS / BUILTIN_TYPES / normalizeIcon / importLimitErrors / importLimitMessage / HOOKS / REQUIRED_HOOKS / registerHook / callHook / hookReady / missingRequiredHooks / assertHooksReady` | 无 → 全仓 | 先于其他核心脚本加载。`APP_LIMITS` 是唯一阈值源，新增限制先加这里；`DORI_LEVELS` 改值等同改报告口径。`ensureVendor` 找不到模块时给明确中文错误，不允许静默 `undefined`。8 个必需钩子缺注册时 `assertHooksReady()` 在 `init()` 首行抛错，这是有意的启动失败。 |
| `model.js` | 全局状态、场地槽写入、内置类型、对象编号、注解开关、历史快照、标题栏/规则默认值 | `state / history / clipboard / draft / selectedIds / currentTool`；`createInitialState / uid / objectIndexById / objectNameScopeFor / beginObjectNameScope / withObjectNameScope / snapshotHistoryState / materializeHistoryState / baseObject / getType / layerOf / styleVal / annotOn / setAnnot / applyVectorSite / effectiveVisible / clampIconScale` | `config`、`geometry` → 几乎所有模块 | `state` 是单一可变源，直接赋值只允许出现在本文件与 `replaceState()` 内。整体替换走 `replaceState(next, opts)`，统一做活动层别名、缓存失效、静态层重建、取景复位与 UI/底图更新。`objectIndexById` 对重复 id 保留第一个；编号作用域必须 `try/finally` 恢复；历史快照按引用共享未变化容器，禁止就地修改。`applyVectorSite` 落在本文件（core 落笔不得反向依赖导入模块）。`effectiveVisible` 是「有效可见」唯一实现。 |
| `viewport.js` | 世界↔屏幕映射、取景框、缩放/平移、画布尺寸、指针换算 | `computeWorldFrame / worldFrame / worldDims / resetFrameRef / syncFramePan / view / w2s / s2w / resizeCanvas / scheduleResize / fitView / zoomAt / niceStep / gridDisplayStep / snapPoint / pointerWorld / pointerScreen / updateZoomLabel` | `model`、`geometry-site`、`geometry-transform` → 渲染、交互、导出 | 取景框缓存 `_frameRef` 只有两个写入口（`resetFrameRef` / `syncFramePan`）；场地/底图/图层可见性变化后不刷新会导致映射与导出裁切漂移。`zoom` 是「像素/米」而非倍率。`gridDisplayStep` 必须是 `gridSize` 的整数倍，`niceStep` 只用于比例尺。`computeWorldFrame` 依赖场地图层可见性。 |
| `geometry.js` | 二维几何、形状参数、轮廓、吸附/参考线、对齐分布、格式；多边形处理 | `__geo`（`add/sub/mul/dist/rotatePoint/polygonArea/polylineLength/...`）、`collectSnapCandidates / findOsnap / directionalSnap / shapeWorldPoints / outlineOf / shapeArea / shapePerimeter / objectLength / objectArea / translateObject / alignObjects / distributeObjects / convertAreaShape / vertexAngles / smoothPathPoints / arcThroughPoints / rectPoints / objectBounds / objectSnapBounds / fmt` | 纯函数 → 交互、渲染、属性、导出、规则 | `outlineOf` 是画布/SVG/DXF 的共同几何源，改动会改变导出顶点数，必须先建 golden。吸附优先级由 `OSNAP_PRIORITY` 统一，新增捕捉类型要同时补图例与 selftest。抽样段数三套并存：区域 `SHAPE_SEGMENTS=72` 固定、圆弧 `min(4096,…)`、场地圆/椭圆按半径 4× 无上限。`objectBounds` 不含 `phys`，规则与覆盖率含。 |
| `geometry-site.js` | 场地域/包围盒/节点/手柄/面积周长；图片手柄与仿射构造 | `siteDomainOf / siteBounds / siteBoundaryPoints / siteOutlinePoints / siteShapeCenter / siteAreaPerimeter / siteHandlesOf / siteHandleList / siteHandleDragTo / pickScreenHandle / resizeSiteByHandle / rectShapeFromCorners / circleShapeFrom / ellipseShapeFromCorners / sectorShapeFrom / polygonShapeFromPoints / siteDescriptionParts / hitPhysicalPoint / imageHandleList / affTranslate / affRotateAbout / affScaleAbout / affShearAlong / imageHandleDragTo / mppFromScale / scalePreset` | `geometry` → 渲染、交互、属性、导出、裁剪 | `siteBounds` 是场地唯一包围盒源；增删形状类型必须同时补 `siteDomainOf`、手柄、面积周长与导出。旧签名重载必须保留（selftest 直接断言）。场地优先：校准不自动迁移场地。圆/椭圆段数 `max(32, 4r)` **无上限**；`siteBounds` 的图片分支缺 `positiveNum` 守卫，缺字段时可得 `NaN`；多个手柄函数隐式读全局 `state.viewport.zoom`。 |
| `geometry-coverage.js` | 视场 footprint、DORI、栅格计划、栅格覆盖率、盲区矩形、布点优化 | `cameraFootprint / doriMaxDistance / camFovOf / doriRows / cameraPrefilterBox / pointInFootprint / regionPolygons / coverageGridPlan / analyzeCoverage / blindSpotRects / blindSpotRectArea / blindSpotArea / optimizeCameraPlacement` | `APP_LIMITS`、`geometry` → 面板、导出、规则 | 格数来自 `APP_LIMITS.COVERAGE_TARGET_CELLS`，**不能按视口实时分配**，否则缩放会改变覆盖率结果。隐藏图层/对象不计入。`cameraFootprint` 只读类型 `fov`，`camFovOf` 优先 `props.camFov` → DORI 与几何两套张角。优化器栅格下限 2000/默认 6000，与面板 18000 不同源；`maxAdd:0` 被 `||5` 吞掉。文件头注释仍写 v2，实现是 v3。 |
| `geometry-transform.js` | 图片像素↔世界、仿射求解/组合/求逆、世界整体变换与对象迁移 | `defaultImageTransform / imageTransformOf / bgPixelToWorld / bgWorldToPixel / imageCornerWorld / affApply / affMul / affInv / solveImageAffine / validImageTransform / imageWorldFrame / affineLinearSummary / affineEllipseImage / affineShapeTransform / migrateObjectsByAffine / siteShapeByAffine / applyWorldTransform` | `geometry`、`geometry-site` → 导入、交互、导出 | `applyWorldTransform` 默认 `site:false`，这是「场地不随图片校准迁移」的实现点。2×3 仿射无法表达四角透视。**镜像（det<0）被当旋转**：`rotationDeg` 得 0、ARC/SEC 的 `a0/a1` 不变，仅标 `degraded`。米/像素缺省值本文件 0.05、`:273` 与 `viewport.js` 0.1，多份不一致。 |
| `interaction.js` | 指针/触摸/键盘、工具切换、捕捉、草稿、校准、剪贴板、帮助面板、卸载前落盘 | `setTool / syncRail / openGroup / resolveWorldPoint / constrainWorldPoint / cycleOsnapMode / calibPrecheck / refreshCalibStatus / cancelActiveDrag / deleteSelected / duplicateSelected / copySelected / cutSelected / pasteClipboard / mirrorSelected / selectSimilar / invertSelection / toggleHidden / reorderSelected / keyboardRegion / escapeInterrupt / handleWindowBlur / flushBeforeUnload / openShortcutsHelp` | 状态、几何、渲染、持久化 → 启动 | `calibPrecheck` 是所有校准入口的唯一判定源，三处入口不得各写一套条件。拖拽必须在 `pointercancel / lostcapture / Esc` 走 `cancelActiveDrag`，否则残留并污染下一次历史。`sameSerializable` 忽略 `updatedAt`，用于拖拽起止比较。图片变换提交要 `syncFramePan()`。**已知坑见文末「审计标注的坑位」**（X-01 / X-02 / X-03）。 |
| `persistence.js` | 保存/恢复、迁移、**唯一状态替换入口**、楼层、资产回收、历史、墓碑、工程库、合并落盘 | `replaceState / pushHistory / undo / redo / markDirty / sanitizeReport / stampObject / stampObjects / stampRestoreCommit / commitChange / commitObjectEdit / scheduleSave / auditProject / buildProject / migrateProject / buildDemoProject / mergeProjectJSON / switchFloorData / markTombstone / sanitizeObjects / sanitizeSite / reachableBgAssetIds / isReadOnly / guardWrite / setReadOnly / applyReadOnlyUI` | `model`、`config`、`content-assets`、几何 → 启动、特性层 | `replaceState(next,{quiet})` 是唯一整体替换入口：赋值、活动层重别名、`bumpZVersion`、`invalidateStatic`、取景复位、瞬态清理、`ui.refresh` 钩子与底图加载都在入口内；`quiet` 只用于启动装载与纯迁移。`pushHistory()` 由调用方在变更前显式调用，只读时返回 `false` 且**不压栈**（调用方必须检查返回值）。`markDirty` 的 profile 决定「刷新 UI / 广播 / 入历史」。保存失败分类：配额不重试，瞬时错误 1/3/9 s 重试。`guardWrite` 是写入总闸；`applyReadOnlyUI` 只改文案与撤销/重做可用态，不 disabled 写控件。`undo/redo` 与快照回滚必须 `stampRestoreCommit(prev)`，否则协作 LWW 会忽略撤销或复活已删对象。`afterStateLoaded(fit=true)` 会 `revClear()` 清参照版（撤销/切层/回滚传 `false`）。 |
| `render.js` | Canvas 渲染、静态层缓存、覆盖率/标注/手柄/差异叠加、条带搬移与局部补绘 | `drawScene / requestRender / invalidateStatic / sceneStaticContentKey / ensureStaticLayer / visibleWorldRect / markSurfaceSize / surfaceCssSize / patchUnionRect / applyPatchRect / patchStaticObjects / scrollStaticLayer / hitObject / getHandles / handleAt / drawBackground / drawSite / drawCoverage / drawSiteAnnotations / drawObject / drawDimension / drawDiffOverlay / drawCalibration / labelLodAllows` | 状态、视口、几何、符号、i18n → 启动、交互、导出 | 静态层签名必须包含 `site`、底图 transform、settings、图层可见性、覆盖率摘要、`ghostSig`、`refSig`；漏字段留过期像素（现缺 `objectTypes` 与 `bgImageState`）。导出走 `interactive=false` 全量路径，不读缓存。局部补绘用「旧 `staticBounds` ∪ 新 `objectSnapBounds`」求并集，`pad` 外扩 96 px；补绘时未接管 `labelLodOn`，会把本应隐藏的标签画回位图。缩放与小数平移整层重建（10k 下最坏路径）。`sceneStaticKey` 是死代码（无调用点）。`measureText` 无缓存。 |
| `ghost.js` | 会话级幽灵参考层与图纸修订参照版：图片/PDF 首页光栅化、落位、静态层绘制；参照工程 JSON 载入、标定判定、按楼层垫底与 A/B 闪烁 | `ghostLayer / ghostSig / ghostPaint / ghostClear / ghostLoadFile / ghostRasterImage / ghostRasterPdf / ghostSet / refSig / revPaint / revCalibCheck / revLoad / revFile / revBlinkSet / revClear` | `pdf-read`、`viewport`、`render`、`snapshot` → 渲染静态层 + 差异叠加 | 幽灵图与参照版**只在运行时变量里**（`ghostLayer` / `rRef` / `rOp` / `rBl`），**禁止写入 state/JSON/协作/导出**；签名必须进静态键，否则改透明度/位置/闪烁相位会留残影。参照版只比图片底图三要素（mpp/宽高/是否仿射），mpp 相对差 ≤0.1% 视为一致，不自动对位。 |
| `snapshot.js` | 版本快照的序列化/存取/淘汰/差异分类/叠加数据 | `SNAPSHOT_PREFIX / snapshotKey / createSnapshot / getSnapshot / deleteSnapshot / listSnapshots / pruneSnapshots / restoreSnapshotById / snapshotProjectData / snapshotAssetRefs / diffSnapshots / diffOverlay / setDiffOverlay / diffCategoryOf / objectDiffFields` | `persistence`、`model` → 快照面板、导出 | 快照存 `assetId` 引用，不复制 base64。上限 20 条 / 16 MB，超出淘汰最旧且至少留 1 条。差异按对象 id 匹配，分类优先级：新增 > 删除 > 换楼层 > 类型变更 > 移动 > 属性修改；场景级追加场地/底图/楼层名/图层名/类型表结构；旧快照缺 `objectTypes` 时跳过类型表对比。回滚用快照墓碑整体替换当前集合，`stampRestoreCommit` 只补 diff 的 removed，可能丢墓碑（D-01）。`createSnapshot` / `deleteSnapshot` **工作树已实现（未提交）**加 `guardWrite`（X-05 / X-06，已加断言），仍无提交验证。 |
| `tab-lease.js` | 本地包适配层：把 `@local/core-lease` 接回旧全局常量、函数与 `leaseActive` | `acquireEditorLease / releaseEditorLease / leaseSaveBlocked / leaseStatus / onLeaseConflict / leaseCurProject / LEASE_TTL_MS / LEASE_HEARTBEAT_MS` | `ngm.local/core/lease`、`model`、持久化 → 启动、保存 | 实现在 `ngm.local`；租约归组键由 `leaseCurProject()` 决定：已绑定工程用 `meta.projectId`，未绑定草稿用 `D:<meta.id>`，不同草稿不互相锁死。冲突只暂缓保存、不丢内存编辑；claim 或冲突解除后由适配层补一次落盘。 |
| `app.js` | 启动编排：设置、恢复工程、首启引导、能力探测、SW、租约、卸载前落盘 | 无对外函数（`DOMContentLoaded` 执行） | 全部 | 必须最后加载。启动顺序改变会影响 `afterStateLoaded`、首启引导与 SW 注册；新增启动步骤要同步 selftest / e2e 的「加载 52 个脚本」断言。 |

## js/features（15 个）

| 文件 | 职责 | 对外接口 | 依赖 → 被依赖 | 关键不变量 / 已知坑 |
|---|---|---|---|---|
| `catalog.js` | 产品目录 schema 校验、IndexedDB 存储、版本指纹、JSON/CSV 导入导出 | `CATALOG_SCHEMA / currentCatalog / catalogValidate / catalogFromRows / catalogVersion / importCatalog / catalogLoad / deleteCatalog / exportCatalogJSON / roundMoney` | `idbGetKey/idbPutKey`、`toast/safeName/downloadBlob`、`formulaUnguard` → 报价、面板 | 导入必须**先校验后写库**，失败不得污染现有目录；厂商+型号唯一，型号上限 2000。目录版本用 FNV-1a 指纹，供报价快照追溯。CSV 仅在含厂商/型号/单价三列时识别。`deleteCatalog` **工作树已实现（未提交）**加 `guardWrite`（原无守卫），仍不过 `runExport` 错误出口，且与报价快照非原子。 |
| `camera-catalog.js` | T-14 片1：相机目录数据包（`plotpin-camera-catalog/v1`）的格式校验、IDB 存储、JSON 导入通道；**不内置任何厂商数据** | `CAMERA_CATALOG_SCHEMA / CAMERA_CATALOG_KEY / CAMERA_CATALOG_MAX / cameraCatalogValidate / importCameraCatalog / cameraCatalogLoad / cameraCatalogVersion`；判据码 `camFail` | `idbGetKey/idbPutKey`、`catalogVersion`、`toast`（复用既有字典键）→ `io-import` JSON 路由、`app.js` 启动载入 | 空目录、超 2000、缺厂商/型号、传感器越界、分辨率只给一边、焦距与视场角都缺、重复型号一律抛错且不落库；字段白名单重建（未登记字段剥离）。校验文案用「#N: 数据非法（<判据码>）」，避免新增未字典化中文文案。不新增 PlotPin 公共 API 键，无 UI 面板。 |
| `collab.js` | 同机 BroadcastChannel、跨设备 WebRTC、分片/去重/TTL、邀请串与二维码、冲突提示与账本、配置差异提示 | `collabStartLocal / collabSendObject / collabHandleMessage / collabOnLocalChange / collabInviteEncode / collabInviteDecode / collabQrFit / openCollabPanel`；常量 `COLLAB_CHUNK / COLLAB_INVITE_PREFIX / COLLAB_INBOUND_* / COLLAB_MAX_*` | `mergeProjectJSON`、`Qr`、持久化、`toast` → 面板、启动 | 分片 48,000 字符，入站 TTL 30 s、64 键 / 16 MB；SDP 只含 ASCII 用 base64。邀请串超出 QR 容量必须降级为文本。收到远端工程先合并再落盘；断线后按退避重连并补发（只留最新整工程快照，上限 2 MB）。配置差异经 `mergeConfigText()` 显示，报告异常不阻断合并。`rules-apply` 入站**工作树已实现（未提交）**加只读判断（X-04），仍无来源校验、无确认。 |
| `comments.js` | 本地批注：按对象记录正文/作者/时间；独立 localStorage，不进工程 JSON | `CPFX / CMAX / CTEXT / cAdd / cUp / cDel / cLd / cRender / cMv`；钩子 `comments.migrateOwner / comments.removeOwner`，只读联动 `ui.readOnlyChanged` | `ui-shell`（`showPrompt/showConfirm/toast`）、`persistence`（`guardWrite`） | 键 `plotpin.comments.v1.<projectId||meta.id>`，schema `{v:1,comments:[…]}`，**每工程 ≤200 条、单条 ≤2,000 字**。锚定对象被删后保留记录并标「对象已删除」，不静默清理；评论**不参与**协作同步与工程导出。新增/编辑/删除三处均有 `guardWrite`。加载期直接绑 DOM，元素缺失会让后续钩子注册不执行。 |
| `io.js` | 新建工程、工程库、楼层管理、导入入口、合并他人工程 | `openFloorManager / openProjectLibrary / BG_KIND_LABELS`；按钮绑定 `newBtn / clearFloorBtn / importBtn / projBtn / floorBtn` | `io-import`、持久化、`ui-shell` | 新建工程会重置 `state/history`，只能回收「任何命名空间都不再引用」的资产。清空楼层必须先 `pushHistory`（可整体撤销），不留幽灵数据。合并前置限额只算来件、不算并集，真正兜底在 `persistence.js` 的 `assertProjectWithinLimits`。 |
| `io-export.js` | 导出分发（17 项下拉）、标题栏/比例尺/图例、PDF 报告分页、SVG/DXF 生成、打印报告 | `runExport / downloadBlob / exportJSON / exportScope / isDelivered / deliveryGuard / exportDelimited / exportXlsx / exportPNG / exportSVG / exportDXF / exportPDF / exportPDFVector / pdfVectorPlan / exportQuote / exportLabelSheet / exportBlindSpotsGeoJson / titleBlockSpec / drawTitleBlockOnCanvas / exportTitleBlockSvg / buildSceneSvg / dxfEntitiesForExport / pdfPagePlan / reportObjects / openTemplateDialog` | `io-fields`、`dxf`、`pdf`、`pdf-vector`、`qr`、`symbols`、`render`、`content-assets` → 顶栏、报价、规则 | 所有导出必须复用 `guardFormula` 与 `EXPORT_FIELD_DEFS`，不得另起表头。标题栏/图例默认关闭，关闭时产物必须与旧 golden 字节一致。默认 `pdf` 是整页位图；`pdf-vector` 为显式选项（含 Type3 不可见文字层，图纸页与清单页都有）。DXF 符号折线降级。`deliveryGuard` 只覆盖 CSV/XLSX/模板/PDF，PNG/SVG/DXF/打印未接；打印报告摘要用全量计数、清单用 `reportObjects()`；分支用 if 链无 else 兜底，`kind` 未命中静默无反应；`downloadBlob` 固定 800 ms 回收 URL。 |
| `io-fields.js` | 导出字段描述表（唯一字段源）、CSV/TSV/XLSX 渲染、报价与盲区字段、带宽/布线估算 | `formulaGuard / formulaUnguard / EXPORT_FIELD_DEFS / TABLE_COLUMNS / LEDGER_FIELDS / buildExportRow / exportParamText / PDF_COLS / REPORT_LIST_COLS / xlsxExportTable / dimensionMeasure / QUOTE_FIELD_DEFS / quoteAggregate / quoteTable / quoteSignature / quoteSnapshotTable / quoteMetaTable / BLIND_SPOT_FIELDS / bwEst / wireStats / buildBlindSpotGeoJson` | `geometry`（角度/面积）→ 导出、表格、报价 | 字段表是 CSV/TSV/XLSX/PDF/SVG/DXF 的共同源，改字段名会同时改变所有产物。`formulaGuard` 对 `= + - @` 前缀防注入，导出格式不得绕过。XLSX 全部单元格 `inlineStr`（文本），数值列不能直接求和。带宽/布线系数是经验值。 |
| `io-import.js` | 图片/DXF/DWG/PDF/图片底图导入、单位与保真提示、PDF 多页预检与逐页落位 | `extOfFile / dsvRowsExceed / importJsonFile / handleImportFile / dwgVersionInfo / importDwgFile / pickConvertedFile / importDxfFile / applyDxfImport / backgroundScalePlan / prepareBackgroundBytes / applyImageBackground / importBackgroundFile / openSitePicker / parsePdfPageRange / pdfPagePlacements / pdfImportCapacity / pdfPageEntityCounts / importPdfPages / importPdfFile / assertXlsxColumnRefs` | `pdf-read`、`dxf`、`geometry-transform`、`model`、`ui-shell` | DWG 需外部转换器，缺转换器必须给明确原因而不是当作 DXF。DXF 保真度要列出「保留/降级/丢弃」。PDF 默认只导第 1 页且与旧版逐字节一致；多页必须先经预检显式选页范围，按页号升序横向并排、每页独立图层、底图只取所选第一页。导入失败必须事务化回滚。DXF 文本被解析两次（预检 + 应用）；PDF 内嵌图米/像素只用「页宽÷图像像素宽」推算。 |
| `io-table.js` | CSV/TSV/XLSX 表格预览、批量布点、条件批量替换 | `showTableImportPreview / applyTableImport / rowsToObjectsPlan / applyRowShape / applyLedgerCells / rowMatchesObject / checkRowGeom / parseNodeCoords / formatNodeCoords / tableBool / pickTableSheet / TABLE_OP_BY_LABEL / TABLE_MATCH_COLUMNS` | `io-fields`、`model`、几何、`ui-shell` | 严格模式整批事务化：任一行非法则整体失败，不允许半量写入。坐标/楼层/类型/编号解析规则必须与清单展示一致；布尔与数字解析不得用 `parseInt` 近似。新增行与更新行一样把「名称」写入 `o.text`。**坑**：新增行不消费「编号」列（D-01）；节点坐标列不受 1 万点限制（D-02）；空单元格无法清空既有字段；「显示」列写回对象 `visible`；替换行对全楼层全量扫描（O(行×对象)）。 |
| `parking.js` | 停车位规划：沿边布置、角度/间距、预览与落图 | `PARKING_LAYER / parkingLayout / parkingSite / parkingWarningText / parkingOptionsFromInputs / parkingPreviewHTML / openParkingPlanner / ensureParkingLayer / applyParkingLayout` | `geometry-site`、`model`、`render`、`ui-shell` | 自动创建 `PARKING_LAYER` 但不得覆盖同名业务图层；落图必须一次性 `commitChange`，不能逐位保存。**通道警告阈值 `<5` m**（文案写 5.5–6.0 m）、拒绝 `<2.5` m；同一控件同时绑 `input` 与 `change`，预览会算两遍。 |
| `plugins.js` | 插件 API、清单校验、本地插件库、类型/导出器/导入器/规则注册表、Worker 沙箱、插件面板 | `PlotPin`（**31 个契约键**）、`exportViaPlugin / importViaPlugin / syncExportOptions`；内部 `PLUGIN_API_VERSION / PLUGIN_CAPABILITIES / PLUGIN_LIB_KEY / loadPlugin / validatePluginManifest / enableSaved / deleteSaved` | `model`（类型/对象清洗）、`rules`、`io-export`、`ui-shell` → 启动、面板 | API 1.1.0，只接受主机兼容版本；能力 8 项白名单（`rules` 仅声明意图，沙箱内无注册入口）。沙箱 Worker 删除网络/存储/Worker/self 与 `BroadcastChannel`/`MessageChannel`/`MessagePort` 等入口，单次 2000 ms 超时并 `terminate`。清单 192 KB、代码 64 KB。本地库独立键 `plugins:library`（`plotpin.plugins/v1`，最多 20 条），只存清单与源码、**不存启用意图**；启用前重算 SHA-256（`[id,version,apiVersion,sortedCaps,code]`）比对，不符即拒绝且不建 Worker。**坑**：`installType/addType/removeType` 原无 `guardWrite`、无 `pushHistory`，`addType` 还写全局 `BUILTIN_TYPES`（X-08）；**工作树已实现（未提交）**加 `guardWrite`（只读断言之一），但**写入 `BUILTIN_TYPES` 的跨工程污染未修**；一次坏文件/超时即永久禁用整插件。 |
| `props.js` | 属性面板：单对象/多选、场地与图片属性、节点编辑、标注开关 | `renderProps / renderMultiProps / renderSiteProps / imagePropsHTML / renderNodeEditor / bindNodeEditorEvents / applyField / rotateSelected / renderAnnotToggles / renderSiteAnnotToggles` | `model`、几何、`persistence`、`ui-panels` | 所有写回必须走 `commitObjectEdit` 并先 `pushHistory`；批量标注开关复用单对象字段，不得新增平行状态。旋转/位移输入要保留数值宽度与 44 px 触控目标。**坑**：宽/高原为 `Math.max(0,Number(el.value)||0)`，平行四边形归零后载入会被清洗丢弃（X-09）；**工作树已实现（未提交）**改为拒绝空值与 ≤0、恢复旧值并标 `invalid`，已加断言（尺寸 3 条）；`props.camFov` 只被 DORI 读到，画布/覆盖率仍用类型 `fov`。 |
| `rules.js` | 几何规则检查：重叠/最小间距/越界、配置 UI、违规列表/定位/CSV | `RULE_REGISTRY / registerRule / unregisterRule / listRules / runRuleCheck / ruleOverlapCheck / ruleSpacingCheck / ruleBoundsCheck / ruleViolationsCsv / renderRuleConfig / ruleRunAndRender` | `model`、几何、`io-fields`、`ui-shell` → 面板、插件 | 只做几何检查，**不是规范审图**，阈值由用户填写。违规上限 5000；对象重叠要排除相邻贴合容差；越界区分完全/部分。配置存 `state.rules` 随工程保存，旧配置按 `RULE_CONFIG_VERSION` 归一。张角取类型 `fov`（与 DORI 不同源）。 |
| `snapshot-ui.js` | 快照面板、差异分类文案、叠加开关、回滚确认 | `DIFF_CATEGORY_LABELS / snapSizeText / snapTimeText / snapLabel / snapDiffFieldText / snapSelectOptions / openSnapshotManager / openSnapshotCompare` | `snapshot`、持久化、`ui-shell` → 面板 | 叠加只在当前楼层绘制，不参与静态缓存、不进入导出。回滚前必须二次确认并 `pushHistory`。**坑**：生成/删除按钮原只判 `bound`、核心函数无守卫（X-05 / X-06），**工作树已实现（未提交）**补 `guardWrite` 与按钮态；对比读取异常仍被空 catch 吞成「读取失败或已损坏」。 |
| `ui-panels.js` | 页签、对象清单、图层、类型、符号面板、统计、覆盖率入口、总刷新 | `switchTab / syncListSelection / refreshSelectionUI / listFilterState / filteredObjects / scheduleListsRefresh / renderList / renderLayers / renderTypes / renderSymbolPanel / renderStats / findIssues / refreshStorageUsage / runCoverageAnalysis / runPlacementOptimization / refreshUI / populateSelects`；钩子 `ui.refresh` | 状态、渲染、几何覆盖、符号、属性、规则 → 启动、全仓 | `refreshUI` 是提交后的统一刷新入口；新增面板状态要在此接入，否则撤销/切层后不刷新。选中态不能在刷新中丢失；`filteredObjects()` 是清单与「全选」的唯一过滤源。**坑**：`filterText` 的 `input` 直连 `renderList` 绕过 400 ms 合并刷新、行勾选调 `refreshUI` 而非 `refreshSelectionUI`（X-11）；`refreshUI` 内含 O(L×N) 图层计数与全量 `localStorage` 枚举；清单/图层行有未转义插值。 |
| `ui-shell.js` | 弹窗/toast/转义、i18n 运行时替换、首启引导、加载救援与保存失败横幅、示例工程、设置面板（含幽灵层与参照版控件）、带宽/布线弹窗 | `openModal / closeModal / showConfirm / showPrompt / toast / esc / xmlEscape / modalBody / safeHTML / showFirstRunGuide / openDemoProject / showLoadAuditBanner / showSaveFailureBanner / showLeaseConflictBanner / showStaleWriteBanner / refreshI18nRuntimeText / revInfoText / revInfoHTML / revInfoSync / openBandwidthEstimate / openWiringStats / bindPluginPanel`；钩子 `ui.toast` / `ui.staleWriteBanner` | `model`、持久化、i18n → 全仓 | `esc` 用于 HTML 文本/属性，`xmlEscape` 用于 SVG（当前两者同一实现，不可互换语义）。首启状态键 `plotpin:firstRunGuide:v1`，仅 completed 永久抑制、skip 下次仍展示。示例工程不得引用图片资产。参照版面板只改运行时变量，不写 `settings`、不进撤销栈。**坑**：设置「保存」忽略 `pushHistory()` 返回值（只读下仍改内存）；`openModal` 正文一律 `innerHTML`，安全模板只是可选项。 |

### 2026-11-30 审计标注的坑位

| ID | 文件:行号 | 现象 | 影响 / 修法方向 | 2026-11-30 工作树状态 |
|---|---|---|---|---|
| X-01 | `js/core/interaction.js:1025-1036` | 新建圆/圆弧先 `commitChange()`（`:1029`/`:1034`）后 `state.objects.push(o)`（`:1036`） | 协作广播与快照不含新对象、z 残留旧长度 → 改为 push → commit | **工作树已实现（未提交）**：改为先入列再提交；**缺回归断言** |
| X-02 | `js/core/interaction.js:1671-1692`（`flushBeforeUnload`，定义在 `:1667`） | 短路条件 `if(!pending&&block==='')` 与 `saveBlockState()` 只返回 `'rescue'/'lease'/'ok'`（`persistence.js:944-948`）矛盾，条件永不成立 | 每次 `pagehide`/`visibilitychange=hidden` 仍全量 `structuredClone` 整个工程 → 改判 `block==='ok'` | **未修** |
| X-03 | `js/core/interaction.js:1674-1692` + `js/core/persistence.js:456-461` | 卸载路径用未加守卫的写入口，绕过 `isStaleSnapshot` 与 `saveSeq`，`.catch(()=>{})` 静默 | 双标签关闭顺序不当可被旧现场覆盖 → 走 guarded 写并推进 `saveSeq` | **未修** |
| X-04 | `js/features/collab.js:1003-1012` | `rules-apply` 入站 `pushHistory(true)` 显式绕过只读 → `state.rules=next` → `markDirty('clear')`，无只读判断/无确认/无来源校验 | 任一进频道者可静默关闭全部规则并落盘 → 加只读判断 + 首次确认 | **工作树已实现（未提交）**：入站加 `isReadOnly`/`guardWrite`；已加断言（只读 5 条之一）；无 STUN/TURN 实测 |
| X-05 | `js/features/snapshot-ui.js:59-67`、`js/core/snapshot.js:110-130` | 只读态可生成快照，且 `pruneSnapshots` 达上限会删最旧 | 不可逆版本历史丢失 → `createSnapshot` 首行加 `guardWrite` | **工作树已实现（未提交）**：`createSnapshot` 加 `guardWrite`、按钮置灰；已加断言（只读 5 条之一） |
| X-06 | `js/features/snapshot-ui.js:75-85`、`js/core/snapshot.js:132-139` | 只读态可删除快照（按钮只判 `bound`，核心函数无守卫） | 绕过只读且不可撤销 | **工作树已实现（未提交）**：`deleteSnapshot` 加 `guardWrite`；已加断言（只读 5 条之一） |
| X-08 | `js/features/plugins.js:222-231`、`:358-378`、`:379-393` | `installType/addType/removeType` 改 `state.objectTypes` + `markDirty('settings')`，无 `guardWrite`/无 `pushHistory`；`addType` 写全局 `BUILTIN_TYPES` | 只读下改工程并广播且不可撤销；插件类型跨工程泄漏、工程膨胀 | **部分工作树已实现（未提交）**：三个入口已加 `guardWrite`，已加断言（只读 5 条之一）；**`BUILTIN_TYPES` 跨工程污染未修** |
| X-11 | `js/features/ui-panels.js:74`、`:231-233` | 搜索框逐键直连 `renderList`（绕过同文件 `:199-204` 的 400 ms 合并刷新）；行勾选调 `refreshUI()` | 万级对象每次击键/勾选重建整表（同文件注释给 240 ms/次） → 改 `scheduleListsRefresh()` / `refreshSelectionUI()` | **未修** |
| X-09 | `js/features/props.js:728`、`js/core/persistence.js:1762` | 宽/高把空值与 `-` 写成 0 → 载入清洗丢弃对象 | 清空输入框后对象下次打开消失 | **工作树已实现（未提交）**：拒绝空值与 ≤0、恢复旧值并标 `invalid`；已加断言（尺寸 3 条） |
| X-10 | `js/core/geometry-transform.js:63-65,111-121,167` | 镜像（det<0）被当旋转，ARC/SEC 起止角不变 | 镜像校准后圆弧/扇形朝向可能错 90°–180° | **未修** |

其余已审计但不在上表的项（`io-export.js` 的 `deliveryGuard`/打印报告口径、`check-deletions.mjs:79-92` 只认 `##`）见 [features](features.md)§16 与 [known-issues](known-issues.md)。**断言条数**：本节涉及的 8 条新增断言 = 只读 5 条（X-04/X-05/X-06/X-08 与目录删除）+ 尺寸 3 条（X-09）；均未跑 e2e，不作修复结论。

## scripts（24 个 `.mjs` + 3 个数据文件）

`scripts/*.mjs` **20 个** + `scripts/lib/*.mjs` **4 个** = 24 个 `.mjs`（共 16,677 行，其中 `selftest.mjs` 11,665 行）；另有 3 个数据文件：`dist-manifest.json` / `ngm-vendor-digest.json` / `sw-inputs.sha256`。

| 文件 | 作用 | 输入/输出 | 调用位置 |
|---|---|---|---|
| `check.mjs` | 零依赖工程质量门禁（13 步）：状态直赋值、耦合计数、钩子配对、软调用登记、契约/插件 API/SW/删除账本等 | 读仓库 → 退出码；`--selftest` 追加逻辑自测 | `npm run lint`、`npm run ci` |
| `selftest.mjs` | 逻辑层自测：179 分区 / 4,665 断言（取数基线，实测值以 `node scripts/selftest.mjs` 输出为准；见 [facts](facts.md)）；支持 `--filter`、`--selftest` | 读源码/构造状态 → PASS/FAIL | `check --selftest`、`npm test` |
| `bench.mjs` | 渲染与优化性能基准（Node 桩 + P95/heapUsed/静态重建阈值） | 2000 对象场景 → 指标与门禁 | `npm run bench`、`npm run ci` |
| `build.mjs` | 单文件 HTML 打包、体积上限、`--check` 字节比对、SHA256、写 `dist-manifest.json` | `index.html` → `plotpin-standalone.html` + manifest | `npm run build`、`npm run ci` |
| `check-gates.mjs` | 门禁的牙齿：先跑正面基线，再构造 25 种人为破坏并断言对应门禁变红；`--only` 分批 | 仓库副本 → 通过/失败 | `npm run gates`、`npm run ci` |
| `check-ngm.mjs` | vendor 接线自检：清单/锁/版本文件/模块存在性、消费方导出、vendor 字节 ↔ `ngm-vendor-digest.json`；同时核对 `ngm.local` manifest/入口/adapter；`--update-vendor-digest` 重写清单 | `ngm.json / ngm.lock / .ngm-version / ngm.vendor / ngm.local` → 报告 | `npm test`、`npm run ci` |
| `test-local.mjs` | 发现并运行 `ngm.local/**/test/*.test.mjs`（3 包 54 项） | `ngm.local/` → PASS/FAIL | `npm run test:local`、`npm run ci` |
| `check-contracts.mjs` | 契约判据：版本源、i18n 键、文件头、枚举与 `contracts/conventions.json` 一致；耦合计数基线 | 仓库 → 报告 | `npm run contracts`、`check.mjs` |
| `check-plugin-api.mjs` | 用词法器抽取 `PlotPin` 顶层键与 `contracts/plugin-api.json`（31 键）严格比对；无法静态确认时 fail-closed | 源码/契约 → 报告 | `npm run api`、`check.mjs` |
| `check-deletions.mjs` | 结构性删除账本：`docs/deletions.md` 与代码中删除标记一致（当前只解析 `##`，真实记录是 `###`） | 文档+代码 → 报告 | `check.mjs` |
| `check-sw.mjs` | SW 缓存版本门禁：预缓存输入内容指纹 ↔ `sw-inputs.sha256`；支持 `--update` | 工作树 + 清单 → 报告 | `check.mjs`、`npm run ci` |
| `badge.mjs` | 断言数注入/校验 README 三处锚点，并校验 facts/testing/engineering/modules 的计数锚点 | `selftest` → README/文档校验 | `npm run badge`、`check.mjs` |
| `i18n-scan.mjs` | 中英文案覆盖率扫描与 `--check` 基线；按**出现次数**逐次判定（不按唯一 value 去重） | `js/`、`index.html` → 报告 | `check.mjs`、`npm run ci` |
| `check-discipline.mjs` | 方法论自检看板（13 问；`--strict` 要求 L3/L4；第 11 问查单文档 ≤60 KB/≤600 行，第 13 问查命令可解析） | 仓库 + git → 看板 | `npm run discipline`、`npm run ci` |
| `e2e.mjs` | Playwright 入口；依赖缺失时以明确原因跳过 | 参数 → 浏览器测试 | `npm run test:e2e` |
| `perf-browser.mjs` | 真实 Chromium 性能基线入口（不在 `npm run ci` 路径） | 页面 → 基线数据 | `npm run perf:browser` |
| `serve.mjs` | 零依赖静态服务器；`E2E_ENTRY=dist` 时把 `/`、`/index.html` 映射到单文件发行版 | `HOST/PORT/E2E_PORT/E2E_ENTRY` → `127.0.0.1:4173` | 本地调试、e2e |
| `pack-core.mjs` | 单文件打包纯函数（便于自测） | 输入文件 → HTML 文本 | `build.mjs`、selftest |
| `minify-core.mjs` | 构建期无损压缩纯函数 | 文本 → 压缩文本 | `build.mjs`、selftest |
| `size-report.mjs` | 发行包体积组成/重复/死代码统计（基于 dist 分块实测；源文件潜在值仅参考） | `plotpin-standalone.html` → 报告 | 体积专项 |
| `lib/budget.mjs` | 体积预算单一来源：`MAX_BYTES` / gzip 阈值 / 余量分级预警 | 字节 + gzip → `ok/warn/error` | `build.mjs`、`size-report.mjs` |
| `lib/fs-utils.mjs` | 门禁共享工具：递归遍历（`ext/exts/skip/skipDir`）与 JSON 读取 | 目录 → 文件列表；文件 → 对象 | `check*.mjs`、`build.mjs`、`badge.mjs` |
| `lib/golden.mjs` | golden 写入闸门：`UPDATE_GOLDEN=1` 且 `ALLOW_GOLDEN=1` 且非 `CI` 三者同时满足才可写，写入时追加 `test-results/golden-change.log` | 环境变量 + 文件字节 → 写/拒 | `selftest.mjs`、`export-scope.spec.mjs` |
| `lib/offline-scan.mjs` | 离线自检扫描器（供 `check.mjs` 与 `pack-core.mjs` 复用）；三套正则**只匹配字面 `https?://`**，漏 `//cdn/…` | 文本 → 命中的远程引用列表 | `check.mjs`、`pack-core.mjs` |
| `dist-manifest.json` | 构建产物清单：入口、字节、gzip、sha256、上限（当前记源码重建值 871,861 / gzip 283,871） | `build.mjs` 写入 | README 体积口径、CI 比对 |
| `ngm-vendor-digest.json` | vendor 逐文件 sha256 清单 | `check-ngm.mjs` 读写 | `npm run check:ngm` |
| `sw-inputs.sha256` | SW 预缓存输入的指纹与 `version=340` | `check-sw.mjs --update` 写入 | `check-sw.mjs` |

## tests（78 个）

`tests/` 共 **78 个文件**、10,873 行 `.mjs`（`.mjs` 65 个）：53 个 e2e spec + 9 个 perf + 3 个 e2e 支撑 + 2 个夹具 + 11 个 golden。`node scripts/e2e.mjs` 当前只校验 Chromium 二进制；**2026-11-30 本轮未运行 e2e/bench/perf**（只读文档任务），最近一次全量为 2026-11-28。

### e2e 用例（53 个 spec）

| 文件 | 覆盖场景 |
|---|---|
| `batch-annot.spec.mjs` | 清单页批量标注显隐：三态主复选框 + 按标识类型逐项勾选（不适用类型不渲染）、SVG 同步 |
| `batch-layout.spec.mjs` | 清单页批次输入布局：数值框可读宽度、触控 44 px、桌面/移动与中英文不溢出 |
| `calibration-precheck.spec.mjs` | 校准前置状态机：入口禁用/原因/步骤指示与图片就绪后恢复；图片变换手柄回归 |
| `catalog.spec.mjs` | 目录 JSON/CSV 导入 → 型号绑定 → 跨楼层 BOM → CSV/XLSX 报价；报价快照与跨厂商重名 |
| `collab.spec.mjs` | 双标签建连/状态、消息层护栏、冲突回滚、离线重连、邀请串与二维码容量 |
| `comments.spec.mjs` | 本地批注：写入独立键、工程 JSON 不含正文、编辑/删除二次确认、只读禁用、锚点删除标注 |
| `coverage.spec.mjs` | 覆盖率口径 v3：缩放无关、隐藏图层不计入、面积同源与报告标注 |
| `csp.spec.mjs` | CSP 真实阻断：4 条注入路径 + 直接内联执行 |
| `curves-angles.spec.mjs` | 三点圆弧（含共线拒绝）、样条采样、折线/矩形/场地顶点角度标注 |
| `dxf-version.spec.mjs` | DXF 版本审计 + SOLID/3DFACE/LEADER/ATTRIB 补充解析（浏览器链路） |
| `export-scope.spec.mjs` | 台账全量 +「显示」列=有效可见；图纸类只含可见对象；草稿/校准不进 PNG/PDF |
| `file-dist.spec.mjs` | dist 的 `file://` 真实离线路径：探针 + 图片/PDF 底图、比例预设、点位与区域、PDF/CSV 导出 |
| `ghost.spec.mjs` | 幽灵参考层导入/透明度/清除；不进 state/JSON，清除后静态签名回原值 |
| `help-center.spec.mjs` | `?` 打开帮助中心三页签、页签切换、Esc 关闭后焦点回画布 |
| `history-increment.spec.mjs` | 20 条含照片历史的堆占用、撤销耗时、撤销语义与资产保活 |
| `history.spec.mjs` | 撤销/重做、新增楼层、删除当前楼层后刷新一致（落盘语义） |
| `hit-lock.spec.mjs` | 锁定对象不可选；命中按 z 序（视觉最上层优先） |
| `i18n-template.spec.mjs` | 英文界面整句插值生效；用户输入只作文本、不注入 DOM |
| `import-errors.spec.mjs` | 截断 PDF / 坏 XLSX / 超 32 MB / MIME 伪装均给可读错误，且对象数与撤销栈不被污染 |
| `interaction.spec.mjs` | 单击不落盘/不清覆盖率、拖拽 Esc 回滚、不留空撤销快照 |
| `layers.spec.mjs` | 图层行布局、当前图层决定归属、命名校验、默认层保护、按层选择、删层迁移场地引用 |
| `list-filters.spec.mjs` | 清单类别/类型/图层三项多选筛选、类型随类别联动、清空与组合 |
| `load-audit.spec.mjs` | 损坏草稿救援、IDB 降级备份恢复、双坏空工程横幅 |
| `mobile.spec.mjs` | 移动视口触控目标/安全区/基本操作 + 首屏与帧实测 |
| `onboarding.spec.mjs` | 首次启动引导、完成态持久化、示例工程无孤儿资产、Esc 跳过不抑制 |
| `pdf-dpi.spec.mjs` | PDF 图纸页 220 dpi 默认、300 dpi 封顶 3000 px，版式不变 |
| `pdf-multipage.spec.mjs` | 多页 PDF 默认只导第 1 页、页数与单页提示、底图入库；显式页范围横向并排 + 逐页图层 |
| `pdf-text-layer.spec.mjs` | 矢量 PDF 文字可提取（pdftotext 对比），抹掉 `/ToUnicode` 后退化；无 poppler 时条件跳过 |
| `pdf-vector-option.spec.mjs` | 矢量 PDF 为显式选项、文案口径、默认路径字节不变、清单页逐页 MediaBox |
| `perf-render.spec.mjs` | 真实 Chromium 渲染基线（2000 对象 / 1600×900）与局部补绘像素采样 |
| `persistence.spec.mjs` | IndexedDB v1→v2：迁移写回 v2、楼层补 `updatedAt`、资产回收命名空间 |
| `plugin-compat.spec.mjs` | 插件 API 兼容矩阵：1.0 装 1.1 通过、1.2/2.0/畸形拒绝、未知能力拒绝 |
| `plugin-manifest.spec.mjs` | 合法清单导入、导出器可用、面板可见、卸载后撤销注册 |
| `plugin-sandbox.spec.mjs` | 版本协商/能力白名单/恶意用例隔离：主版本不兼容不建 Worker、逃逸与死循环被阻断 |
| `project-copy.spec.mjs` | 工程副本一致性：卸载双写 current+proj、内层 `projectId` 以记录键为准、非法 id 拒绝 |
| `publish-state.spec.mjs` | 启动异步替换 settings 时「仅导出已交付」开关不被静默丢弃 |
| `read-only.spec.mjs` | 本地只读必须在本端写入入口前置拒绝（批量/属性/规则/合并入口不改 state） |
| `rev-compare.spec.mjs` | 参照版：三类差异上屏、不透明度改静态签名、闪烁开关、标定不一致提示、清除后无残留 |
| `rule-plugin.spec.mjs` | 受信任插件注册规则：来源可见、产出违规、注销后消失 |
| `rules.spec.mjs` | 重叠/越界/间距：改配置→重查→违规数变化、点击定位与 CSV |
| `save-failure.spec.mjs` | 配额错误不重试、横幅与手动导出可用、瞬时 IO 三次退避后停止 |
| `scale-preset.spec.mjs` | 图纸比例 + 扫描 DPI 直接换算 m/px，标定误差可见 |
| `smoke.spec.mjs` | 页面加载无脚本错误、CSP 生效、画布就绪、基础绘制与导出入口 |
| `snapshot.spec.mjs` | 快照：1000 对象生成耗时、照片只存引用、删除快照不影响工程、差异分类与叠加开关 |
| `sw-atomic.spec.mjs` | SW 更新原子性：预缓存 404 时新 SW 停在 waiting、旧缓存保留、STATUS 报失败项；全 200 则正常升级并删旧缓存 |
| `sw.spec.mjs` | SW 注册、缓存名带版本、旧缓存清理、断网仍可打开 |
| `symbols.spec.mjs` | 别名搜索、预览、放置与旋转/真实尺寸、恶意 SVG 拒绝、自有符号 JSON 往返 |
| `tab-lease.spec.mjs` | 同工程双标签冲突横幅、暂缓保存、确认租约与释放；未绑定草稿按 `meta.id` 归组 |
| `table-batch.spec.mjs` | 表格批量布点 + 条件批量替换，严格模式整批事务化 |
| `title-block.spec.mjs` | 配置标题栏 → 导出 SVG 回读文字 → PNG/PDF 同链路可用 |
| `ui-hardening.spec.mjs` | 清单类型色白名单转义；确认/输入弹窗非按钮关闭路径可返回 |
| `undo-coverage.spec.mjs` | 撤销覆盖 `markerScale` / 自定义属性增删 / 节点排序，一次编辑只退一步 |
| `world-transform.spec.mjs` | 改比例尺/仿射后对象、场地与底图不错位（世界变换统一入口） |

### 支撑文件（24 个）

- e2e 支撑 3：`e2e/helpers.mjs`（IndexedDB 预置、首启引导键、画布落点）、`e2e/toolbar.mjs`（工具按钮点击助手）、`e2e/helpers/scenes.mjs`（2000 对象场景）。
- 夹具 2：`fixtures/legacy-symbols.json`、`fixtures/sw-test.html`。
- golden 11：`fixed-pages.pdf`、`legacy-symbols.svg`、`plain-scene.svg`、`plain-scene.dxf`、`plain-scene.csv`、`plain-scene.tsv`、`plain-scene.xlsx`、`plain-scene.png.meta.json`、`symbol-scene.svg`、`symbol-scene.dxf`、`blindspots.geojson`。
- 性能 8：`perf/browser-baseline.perf.mjs`、`perf/f1-save.perf.mjs`、`perf/f2-render.perf.mjs`、`perf/f4-scale.perf.mjs`、`perf/fixture.mjs`、`perf/p2-perf.perf.mjs`、`perf/p2-render.perf.mjs`、`perf/speed.perf.mjs`。

> golden 只应随**有意的行为变更**更新；更新必须在同一批改动说明差异原因，禁止为了让用例变绿重写基线。53 + 25 = 78。

## 新增模块的登记规则

1. 放进正确层：零 DOM 放 `common`，状态/几何/渲染/持久化放 `core`，UI/业务流程放 `features`；尚未上游的通用能力放 `ngm.local/<domain>/<name>/`。
2. 在 `index.html` 对应位置插入 `<script>`（当前 51 个，新增后要同步 selftest / e2e 的计数断言）；本地包入口需排在自包 adapter 之前，由 `check-ngm` 核对。
3. 复用既有公共抽象（`APP_LIMITS`、`siteBounds`、`outlineOf`、`EXPORT_FIELD_DEFS`、`objectIndexById`、`ensureVendor`、`effectiveVisible`、`guardWrite`），不得复制第二份。
4. 在本文件补一行；若改变公共 API 或行为，同时在 [ARCHITECTURE](ARCHITECTURE.md) 与 `CHANGELOG.internal.md` 记录影响范围。
5. 修改 `js/**`、`ngm.local/**` 或 `index.html` 后同步递增 `sw.js` 的 `VERSION`，并运行：

```powershell
node scripts/check-sw.mjs --update
node scripts/check.mjs
```
