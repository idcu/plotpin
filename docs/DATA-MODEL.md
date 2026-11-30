# 数据模型与持久化（DATA-MODEL）

> **读者**：要改状态结构、存档、迁移、合并、导入导出或协作同步的开发者。
> **回答**：状态长什么样、存在哪、怎么写、怎么读、怎么迁移、怎么合并、哪些兼容性不能破、当前有哪些已知数据风险。
> **不回答**：画面怎么画（见 [ARCHITECTURE](ARCHITECTURE.md)§8）、逐文件接口（见 [modules](modules.md)）、门禁命令（见 [control-plane](control-plane.md)）。
> **事实边界**：代码基线 `dcdf8a3`，核对日期 2026-11-30。数字取自本轮实测事实源（[facts-source](../2026-11-30/work/docs-rewrite/facts-source.md)）；所有缺陷条目均为静态审计结论，**未运行验证**。

## 1. 状态总览

唯一可编辑状态是 [model.js](../js/core/model.js) 的全局 `state`（model.js:14）；撤销栈是独立的 `history`（model.js:26），不放进 `state`。

**整体替换只走 `replaceState(next, opts)`**（[persistence.js](../js/core/persistence.js):826）：载入工程、撤销/重做、切换楼层、快照回滚、协作合并、导入 JSON 等「换现场」操作都调用它。入口承担：赋值、活动层重新别名（`syncActiveFloor`）、`resetActiveLayer()`，再由 `afterStateLoaded()` 完成叠放缓存/静态层失效、取景基准复位、瞬态清理、`refreshUI()` 与底图加载。

- `quiet:true` 只有一处实际调用链：启动装载（`loadSavedProject`，persistence.js:1175），只换内存现场，调用方随后自行触发 UI。
- 门禁 `check.mjs` 9.1 扫描 `state = ...` 直接赋值；只允许 `model.js:14` 的 `let state` 声明与 `replaceState()` 函数体（`persistence.js:827`）。
- **字段级整体替换不受 9.1 约束**（如 `state.objects = filter(...)`），必须由调用方自觉补 `syncActiveFloor()` / `commitChange()` / `scheduleSave()`。

```js
state = {
  schema: 'offline-drawing-annotation/v2',
  meta: { id, projectId, name, createdAt, updatedAt, titleBlock },
  settings: { /* 白名单键，见 createInitialState().settings */ },
  rules: { version, scope, overlap:{enabled,tolerance}, spacing:{enabled,types}, bounds:{enabled,tolerance} },
  viewport: { zoom, panX, panY },              // 活动楼层视口
  background: { kind:'empty'|'image', ... },   // 活动楼层图片槽
  site: { id, name, type, ...形状, layerId, visible, locked, annot, style, updatedAt } | null,
  layers: [{ id, name, visible, locked, color? }],
  objectTypes: [{ id, name, prefix, builtin, defaultStyle, ... }],
  objects: [ /* 活动楼层对象 */ ],
  floors: [{ id, name, updatedAt, background?, site?, viewport?, objects? }],
  activeFloorId,
  tombstones: [{ id, kind:'object'|'floor'|'layer'|'type', deletedAt }]
}
```

### 1.1 活动楼层提升

- 活动楼层的 `background / site / objects / viewport` 始终在 `state` 顶层；`persistableState()` 会删除 `floors[i]` 中活动层的重复字段（persistence.js:676）。
- 非活动楼层的数据完整存在 `floors[i]`。
- 切换楼层：`syncActiveFloor()`（persistence.js:807）先回写当前层 → 装载目标层到顶层 → `activeFloorId` 更新，并 `clearCoverageResult()` / `invalidateStatic()` / `resetFrameRef()`。
- **任何工程级遍历都必须用 `projectObjectLists(state)`**，不能只扫 `state.objects`，否则非活动楼层会被静默漏掉。
- 别名不变量只校验 `objects`（`assertActiveFloorAlias`），`background/site/viewport` 的别名失配检测不到；这是已知盲区。

### 1.2 对象

对象是 `{ id, kind, name, typeId, layerId, updatedAt, createdAt, ... }`。`kind` 固定六类：`point / rect / line / text / dimension / arc`（`AUDIT_KINDS`，persistence.js:1067）。形状细节：

- 区域形状用 `kind:'rect'` + `shape`，`shape.type` 取 `rect / circle / ellipse / sector / parallelogram`（字面量唯一源在 config.js 的 `CIR/ELL/SEC/PARA`）。
- 线段/多段线用 `kind:'line'` + `points`（`closed` 控制闭合）。
- 文本用 `kind:'text'` + `x/y/text/rotation/height`。
- 尺寸标注用 `kind:'dimension'` + `points/subtype`（`distance / angle / area / leader / ruler`）。
- 圆弧用 `kind:'arc'` + `shape:{type:'arc', r, a0, a1}`：描边几何，无面积、不参与覆盖率。
- **多边形状**：`shape.type==='polygon'`，顶点存世界坐标；面积/周长/命中/标签中心/捕捉包围盒都按点集处理。旋转手柄对 polygon 无定义；`sanitizeAreaShape` 不接受 polygon，因此只能来自异常或外部写入。

编号 `name`（如 `O0001`）由编号作用域分配；导入时重名走重编号，不覆盖现有对象。

### 1.3 双槽位：`background` 与 `site`

| 槽 | 允许内容 | 关键约束 |
|---|---|---|
| `background` | `kind:'empty'` 或 `kind:'image'` + `assetId/width/height/metersPerPixel/origin/calibrated/transform` | 栅格图；`dataUrl` 只在旧档/导入/IDB 不可用时出现，保存前尽量资产化 |
| `site` | 矢量场地：`type` + 形状字段 + `id/name/layerId/visible/locked/annot/style/updatedAt` | 不进 `objects`，不占 O 编号、不占 CSV/XLSX 行 |

- 每层最多 1 图 + 1 场地；新工程默认 100×70 矩形场地。
- 旧档迁移 `migrateBackgroundAndSite`（persistence.js:1578）：有 `site` 按新档清洗；否则 `background.kind==='image'` 保留图片、`site=null`；其他旧背景迁入 `site`，`background` 置空图。

### 1.4 图层、类型、规则、设置

- `layers`：内置 `layer.default` 不可删；删除图层调用 `migrateRefsAndDelete('layer', from, to)`（persistence.js:754）把全楼层引用迁走并写墓碑。
- `objectTypes`：内置类型的 `builtin` 标记不参与合并删除；删除类型同样迁移引用并写墓碑。清洗基底是 `BUILTIN_TYPES`（config.js:168）。
- `rules`：工程级配置，随工程保存；内建三条规则，不含规范数值。
- `settings`：`SETTINGS_KEYS` 由 `createInitialState().settings` 派生（model.js:208），`meta` 白名单是 `META_KEYS`（model.js:210）；`sanitizeSettings()` 只读自有键，挡住 `__proto__` 等原型键。

## 2. Schema 与兼容底线

- 当前 `SCHEMA='offline-drawing-annotation/v2'`、`SCHEMA_V1='.../v1'`，`SCHEMA_READABLE` 同时接受两者（config.js:6-11）。**读 v1、写 v2。**
- **不得改 schema 版本号**。v1 读取时迁移为 v2，下一次保存写回 v2；迁移不丢数据。
- 键布局变化必须一次性迁移 + 双读兼容；禁止「只写新键、不读旧键」。
- 迁移入口是 `buildProject(p)`（persistence.js:1311）：清洗 → 迁移 → 返回新状态；`migrateProject(p)` 只是「迁移并替换 `state`」的便捷包装，**全仓无调用方**。需要失败回滚的路径必须用 `buildProject`。
- 迁移/清洗会输出 `lastSanitizeReport`（重复 id、重命名、丢弃、截断）并追加到加载审计，不允许静默丢对象。

## 3. 存储拓扑

### 3.1 IndexedDB

| 项 | 值 | 说明 |
|---|---|---|
| 数据库 | `offline_drawing_annotation`（`DB_NAME`） | 不是 `plotpin`（旧报告键名已过时） |
| 版本 | `2`（`DB_VERSION`） | 升级时补建缺失 store |
| `projects` store | 工程记录 | 键：`current`（自动保存）、`proj:<id>`（工程库）、`snap:<pid>:<sid>`（版本快照）、`snapidx:<pid>`（快照索引） |
| `assets` store | 内容寻址资产 | 键由 `assetId`（内容哈希）生成，由 `ContentAssets` 管理 |

工程记录就是 `persistableState()` 的结果；快照记录是 `{meta, data}` 外壳，资产引用在 `data` 里。`current` 与 `proj:<pid>` 在**同一事务**内写入，避免半写（`idbPutCurrentAndProject`，persistence.js:456）。

### 3.2 localStorage

| 键 | 用途 | 失败/上限行为 |
|---|---|---|
| `offline-drawing-annotation.project`（`LS_KEY`） | 自动保存兜底草稿 | IDB 不可用或写失败时保留；失败静默返回 `false` |
| `offline-drawing-annotation.settings`（`SETTINGS_KEY`） | 本机设置 | 与工程设置同一白名单 |
| `plotpin.rescue.draft`（`RESCUE_KEY`） | 救援副本 `{v:1,at,snapshot}` | 损坏候选原样保留供导出；救援模式只写此键，绝不覆盖原记录 |
| `plotpin.collab.pending` / `plotpin.collab.pending.v2.<pid>` / `…v1.bak` / `__nopid__` | 协作断线待发快照 | 单条上限 2MB；恢复后先 flush 再握手 |
| `plotpin.collab.channel` / `plotpin.collab.ice.v1` | 协作频道名 / 中继配置（明文） | 仅本机，不进工程 JSON |
| `plotpin.collab.conflicts.v1.<projectId>` | 冲突账本 | 20 批次 / 200 条 / 64 KB / 7 天 |
| `plotpin.comments.v1.<owner>` | 评论线程 | 200 条 / 单条 2,000 字；不进工程 JSON |

### 3.3 资产（内容哈希）

- 内容寻址：同一字节内容 → 同一 `assetId`；底图与设备照片共用资产库。
- 保存前 `ensureProjectBackgroundAssets()` / `ensureObjectPhotoAssets()` 把内嵌 `dataUrl` 转成 `assetId`；IDB 不可用时保留 `dataUrl` 照常运行。
- 单张资产上限 `APP_LIMITS.ASSET_MAX_BYTES = 16 MB`；超过上限的照片不进资产库，`persistableState()` 会在**副本上**剥离 `props.photoDataUrl`，实时状态仍保留供当前会话查看（persistence.js:681）。
- 底图导入后超过 `BG_MAX_EDGE=3000` 会降采样，超过 `BG_RECOMPRESS_LIMIT=6MB` 的透明图转 JPEG(q=0.85)。

## 4. 写入链

```
状态修改
  → markDirty(kind)                    // 清覆盖率、invalidateStatic、按 kind 刷 UI、协作广播
  → scheduleSave()                     // 450ms 防抖；救援/租约模式直接暂停
  → runSave() → saveChain 串行（saveSeq=++）
      → ensureProjectBackgroundAssets(state)
      → snapshot = persistableState()
          syncActiveFloor() → structuredClone(state)（失败退回 deepClone）
          scrubBackgroundForSave()           // dataUrl/超限照片只在副本上剥离
          删除活动楼层在 floors[] 中的重复字段
      → if(seq < lastSavedSeq) return false  // 过期写直接丢弃
      → idbPutCurrentAndProjectGuarded(snapshot, projectId)
          // 同事务内比较 meta.updatedAt → stale：不覆盖，写 LS 草稿并提示
      → localStorage.setItem(SETTINGS_KEY, …)
      → lastSavedSeq = saveSeq（成功后才推进）
```

- **串行化与新鲜度**：`saveSeq / lastSavedSeq / saveChain`（persistence.js:1002）保证同一时刻只有一条写链；`isStaleSnapshot()`（persistence.js:465）只在同一 `projectId`（或都未绑定）之间比较，跨工程不互相阻断。
- **失败分类**：`classifySaveError()`（persistence.js:976）分 `quota / idb / io`。`quota` 不重试、直接给导出/清理入口；`io` 按 `SAVE_RETRY_MS=[1000,3000,9000]` 重试三次；最终失败写 `saveHealth` 并弹横幅（`ui.staleWriteBanner` / 保存失败横幅）。
- 切工程前 `flushPendingSave()` 强制落盘旧现场；失败则取消切换。
- 卸载/隐藏页面前 `flushBeforeUnload()` 尽力落盘（`pagehide` + `visibilitychange→hidden`）。
- **`persistableState()` 是唯一序列化入口**（persistence.js:667）：不要在别处拼工程对象。

## 5. 保存闸门（三个入口共用）

`saveBlockState()`（persistence.js:944）返回三种状态，供 `scheduleSave` / `flushPendingSave` / `flushBeforeUnload` 共用：

| 返回 | 含义 | 行为 |
|---|---|---|
| `'rescue'` | 救援模式（原记录审计为 error） | 只写 `plotpin.rescue.draft`，绝不写 `current` / `LS_KEY` |
| `'lease'` | 同工程另一标签页在编辑 | 置 `leasePendingSave=true`，暂停自动保存；claim 或冲突解除后 `resumeLeasePendingSave()` 补发 |
| `'ok'` | 正常 | 走 450ms 防抖写入 |

租约由 [tab-lease.js](../js/core/tab-lease.js) 适配 `@local/core-lease`；未绑定草稿用 `D:<meta.id>` 作为归组键，避免两个不同草稿因 `projectId` 都是空串而互锁。

## 6. 读取链

`loadSavedProject()`（persistence.js:1125）收集最多四类候选：

1. IndexedDB `current`；
2. localStorage 草稿 `LS_KEY`；
3. 救援副本 `RESCUE_KEY`；
4. 协作待发快照（`collab.pendingCandidates` 钩子）。

规则：

- 每个候选先 `auditProject()`：schema 不可读 / JSON 损坏 / 结构非法为 `error`；楼层空、活动层无效、id 重复、未知图层、资产缺失、场地损坏为 `warn`。
- 只在「可读 + schema 兼容」的候选里按 `meta.updatedAt`（`projectFreshness`）选最新；时间相同优先 IndexedDB。
- 采用较新的本地草稿时**不删除** IndexedDB 原记录，避免「选新反而丢旧」。
- 损坏候选原样转为救援副本，由横幅提供导出入口；**绝不用空工程覆盖用户数据**。
- 选中后 `buildProject()` 清洗 → `replaceState(...,{quiet:true})` → `ensureBackgroundAsset()` 把内嵌底图资产化。
- 无 pid 的协作待发记录只与无 pid 草稿同权；存在任何带 pid 的候选时不参选。
- 已知弱点：IDB 读取异常被吞成「没有已保存工程」（persistence.js:1131-1134），用户可能误点导入覆盖旧记录。

## 7. 迁移与清洗（`buildProject` 固定顺序，不要跳步）

1. `createInitialState()` 作为基线；
2. `meta` 归一，补 `titleBlock` 默认模板（旧档 `enabled:false`，不改变既有导出）；
3. `sanitizeSettings()` 白名单；
4. `sanitizeLayers()`；
5. `migrateBackgroundAndSite()` 拆双槽；
6. `sanitizeViewport()`、`mergeTypes()`；
7. 建立 `nameSeed` 编号作用域（当前工程 + 待导入工程的全部编号），避免导入万级对象时 O(N²)；
8. `sanitizeObjects()`（persistence.js:1726）：重复 id / 重名 / 缺失字段 / 超限点与 props 统一修正并计数；**平行四边形，以及无合法 shape 的矩形，若 `width<=0||height<=0` 会被直接丢弃并计入 `audit.dropped`**（persistence.js:1759-1769）；
9. `sanitizeTombstones()`（persistence.js:1414）；
10. 楼层逐层清洗；活动层数据取顶层；
11. 回填 `schema:SCHEMA`，返回新状态。

兼容规则：

- v1 可读，读后写回 v2；**不升 schema 版本号**。
- 楼层 `updatedAt` 缺失写空串（LWW 最旧），未来/非法时间归一为空串。
- 楼层重名只告警不改名，避免静默改数据。
- `meta.updatedAt` **不做时间戳归一**（只走 `META_KEYS` 白名单拷贝）：导入 JSON 里带未来时间戳会永久压过其它候选并恒居工程库首位。
- 对象自定义属性上限 `PROPS_KEYS_MAX=64` / `PROPS_VALUE_MAX=256`；折线/多边形顶点上限 `SHAPE_POINTS_MAX=10000`；超限在载入时截断并计数。

## 8. 墓碑与合并（离线与协作共用）

`mergeProjectData(currentRaw, incomingRaw, base?)`（[merge.js](../js/common/merge.js):112）是纯函数，返回 `{project, stats, config, overwrites}`；无 DOM、无 IO。

### 8.1 对象

- 按 `id` 取并集；冲突按 `updatedAt` 较新者胜；同一时间戳用稳定 JSON 字典序兜底，保证结果确定。
- 删除用墓碑传播：删除时间**不早于**对象更新时间即生效（平局删除胜）；删除时间早于对象更新时间时墓碑失效，较新编辑可让对象复活。

### 8.2 楼层

- 按 `id` 合并；新增楼层追加。
- 楼层最后写入时间 = `max(楼层 updatedAt, 场地 updatedAt, 该层全部对象 updatedAt)`；场地单独编辑只写 `site.updatedAt`，必须纳入判定。
- 楼层墓碑晚于最后写入时整层删除；否则墓碑失效。至少保留一层，不产出空工程。

### 8.3 图层 / 类型 / 场地

- 图层、对象类型按 id 取并集，**本地优先**；墓碑直接删除定义（内置类型与 `layer.default` 除外）。
- 悬空引用由调用方的 `buildProject()` / `migrateProject()` 统一迁移，合并函数本身不重复实现清洗。
- 场地：本地优先；远端独有且本地缺失时补缺；删除/清空用墓碑与 `siteDeleted/siteCleared` 统计。

### 8.4 统计、覆盖报告与会话基线

- `stats` 固定 11 个键：`added / updated / deleted / conflicts / floorsAdded / floorMetaUpdated / floorsDeleted / siteDeleted / siteCleared / layersDeleted / typesDeleted`（merge.js:115）。
- `overwrites` 只读报告，不参与 `pick`：`local` = 本端被覆盖（有损失），`remote` = 本端胜出、对端版本未采纳。明细 `items` 最多 200 条，`truncated` 记超出条数。
- `nextBase` 是下一轮基线：键 `o:<floorId>:<id>` / `s:<floorId>`，值为内容签名（不含 `updatedAt`/`z`）。**只有本轮收敛才推进**；本端胜出时保持旧基线，避免下次真丢改动被当成「已同步」。
- 无基线（`known=false`）时只记「本端被覆盖」，且仅在远端时间严格更新时才宣称损失。
- 时间戳夹取：入站 `updatedAt/deletedAt` 无法解析或晚于本机 `now+5s` 视为异常置空（LWW 必输给本地），返回 `clockClamped` 计数。
- 合并前后都跑 `assertProjectWithinLimits()`：两侧各自未超限，并集仍可能超限。
- **配置差异报告**：`config` 统计「本地优先导致远端配置未采纳（`kept`）」与「远端独有已补缺（`adopted`）」，最多 40 条明细；空报告不写入 `stats`，报告生成失败只降级为 `config.error`，不阻断合并。报告只增加可见性，**不代表远端配置已生效**。

## 9. 版本快照

- 键空间：`snap:<projectId>:<snapshotId>`，索引 `snapidx:<projectId>`；与草稿、工程库隔离。
- 只保存可序列化工程数据；底图/照片只存 `assetId / photoId` 引用，不复制 base64。
- 上限：**每工程 20 条 / 16 MB**（`SNAPSHOT_MAX_PER_PROJECT` / `SNAPSHOT_MAX_BYTES_PER_PROJECT`，config.js:79-80）；超出淘汰最旧，单条超限仍保留。
- 快照资产保活：GC 必须解包 `{meta,data}` 再收集引用，否则快照回滚时底图/照片会失效。
- 差异对比按对象 id 跨楼层匹配，分类为新增/删除/属性修改/移动/换楼层/类型变更；忽略 `id / z / createdAt / updatedAt / photoDataUrl`。
- 回滚 `restoreSnapshotById()`（snapshot.js:153）：`pushHistory()` → `buildProject(rec.data)` → `replaceState` → `stampRestoreCommit(prev)` → `markDirty('restore')`。

## 10. 资产 GC

`pruneBgAssets()`（persistence.js:111）的唯一判据是「任一命名空间仍引用就保留」：

- 内存：`state`、`history.past/future` 每一帧、`clipboard`、`drag.originals`；
- IndexedDB：`current`、每个 `proj:<id>`、每个 `snap:<pid>:<sid>`（解包 `data`）；
- localStorage：草稿、救援副本、协作待发（含旧单键/备份/分片）。

任何扫描失败（IDB 不可用、本地副本解析失败、单键读取失败）都**整体放弃回收**并 toast 提示，宁可晚回收也不误删。撤销/删除快照后延迟（800ms / 1500ms）触发的 GC 只有一个全局定时器，连续操作会把回收无限推迟——已知行为。

## 11. 导入 / 导出字段口径

- **JSON**：导出的就是 `persistableState()` 结构；导入走 `buildProject()`，与加载同一套清洗/迁移。schema 不符明确拒绝。
- **CSV/XLSX**：对象表；不新增场地行、不占 O 编号；字段定义唯一源是 `io-fields.js` 的 `EXPORT_FIELD_DEFS`。公式注入防护 `formulaGuard/formulaUnguard` 也只在 `io-fields.js` 实现一份。
- **DXF**：对象实体；场地输出到独立 `SITE` 图层的 `LWPOLYLINE`。
- **SVG**：直接拼节点，包含图片与场地两层，以及节点/段长/半径/面积周长。
- **PNG/PDF**：走 canvas 渲染同一顺序；PDF 默认位图 + 清单，矢量 PDF 是显式选项，>300 标签自动降 150 DPI。
- **导出下拉共 17 项**（`index.html:27-45`）：12 种核心格式（JSON / PNG / SVG / PDF / PDF（矢量）/ DXF / DXF（保真）/ CSV / TSV / XLSX / 二维码标签 / 图框模板）+ 5 个辅助动作（台账模板 / 报价 CSV / 报价 XLSX / 导出目录 / 删除目录）。
- 导入上限统一走 `importLimitErrors()`（config.js:92）：文件 32MB、文本 32MB 字符、表格 20,000 行、实体 100,000、对象 100,000、图片 4,000 万像素。异常结构不覆盖当前工程。

## 12. 无 schema 变更的会话级功能

下列功能**不写 `state`、不改 `SCHEMA`、不改 `DB_VERSION` 与键布局**；其中的输入只存在于弹窗会话内，刷新即失，属预期：

| 功能 | 存储/来源 | 边界 |
|---|---|---|
| 带宽/存储估算 | 会话内输入 + `bwEst()` 纯函数 | 不进工程记录、撤销栈、协作载荷、JSON 导出 |
| 布线/线缆统计 | 读取当前楼层 `line`/`point` 已有几何 + `wireStats()` | 不新增对象类型、不新增导出产物 |
| 本地只读 | `persistence.js` 模块变量 `readOnly`（会话级） | **不是权限位**：只锁本端写入入口，对端仍可改本工程；不写 `localStorage`，刷新后可编辑 |
| 评论/批注 | `localStorage['plotpin.comments.v1.<owner>']`，锚点 `objectId+floorId` | 不参与合并、不进协作载荷、不导出 JSON；删除对象后评论保留为孤儿 |
| 台账模板 | `io-export.js` 的 `TPL_BUILTIN` 常量表 | 只读、不可覆盖；弹窗里改列只作用于本次导出 |
| 幽灵层 / 图纸参照版 | 会话内存（`ghost.js`） | 不进工程、不进撤销栈 |

## 13. 已知数据风险（2026-11-30 审计，**均未运行验证**）

> 状态基准：2026-11-30 工作树，未提交；`build --check` 仍红；本轮未跑 e2e/基准。
> 代码路径可证，未做双标签/双设备复现。分级、修法与排期见 [known-issues](known-issues.md) 与 [plans/next-phase-2026-11](plans/next-phase-2026-11.md)。

| ID | 位置（基线 → 工作树） | 现象 | 数据后果 | 状态 |
|---|---|---|---|---|
| **X-01** | [interaction.js](../js/core/interaction.js)`:1025-1036` → `:1036-1038` | 基线在 `commitChange()` 之后才 `state.objects.push(o)`；工作树已改为先入列再 `commitChange(label)` | 广播与快照不含新对象，对端丢对象；`z` 重排残留旧长度 | 工作树已实现（未提交）；**缺回归断言** |
| **X-03** | [interaction.js](../js/core/interaction.js)`:1690-1706` + [persistence.js](../js/core/persistence.js)`:456-461` | 基线卸载路径用未加守卫的 `idbPutCurrentAndProject`、不推进 `saveSeq/lastSavedSeq`、失败被 `.catch(()=>{})` 静默；工作树改为 `++saveSeq` → `idbPutCurrentAndProjectGuarded` → 推进 `lastSavedSeq`，失败写 `saveHealth` | 双标签先后关闭时旧现场可覆盖新现场；最后一次保存失败无任何提示 | 工作树已实现（未提交）；**已加断言（3 条，R-05/T-B）** |
| **X-09** | [props.js](../js/features/props.js)`:728-739` + [persistence.js](../js/core/persistence.js)`:1759-1769` | 基线宽/高统一 `Math.max(0,Number(el.value)||0)`，清空或先输 `-` 得到 0；工作树改为 `v>0` 才写入，否则恢复旧值并 `markFieldInvalid` | 平行四边形宽/高归零 → 自动保存 → **下次打开该对象被静默丢弃**（仅审计计数） | 工作树已实现（未提交）；**已加断言（3 条）** |
| **D-01** | [snapshot.js](../js/core/snapshot.js)`:164-173` + [persistence.js](../js/core/persistence.js)`:304-349` | 快照回滚把 `state.tombstones` 整体替换成快照当时的集合；`stampRestoreCommit` 只对 diff 中 `removed` 的项补墓碑 | 「快照生成之后创建、之后又被删除」的对象墓碑永久丢失 → 与仍持有该对象的离线副本合并时**已删对象复活** | 未修 |
| **D-02** | [persistence.js](../js/core/persistence.js)`:1032-1034` | `localStorage.setItem(SETTINGS_KEY,…)` 夹在 IDB 成功之后、`lastSavedSeq` 推进之前，抛错落入同一个 `catch` 被归为 `quota` | **IDB 已写成功**却报「保存失败：存储空间不足」，`lastSavedSeq` 不推进、不再重试，用户被误导以为工程没存 | 未修 |
| **D-03** | [persistence.js](../js/core/persistence.js)`:562-576` + `:1024-1031` | `flushPendingSave` 只把「抛错」当失败；`saveOnce` 的 stale 分支返回 `false` **不抛错** | 切工程前旧工程最后一次编辑没进 IDB，只留 LS 兜底；下次择优优先更新时间的 IDB 记录 → 典型「静默丢最后一次编辑」 | 未修 |

同批审计中与本文件相关、但未列入上表的隐患：`meta.updatedAt` 不做时间戳归一（§7）、IDB 读取异常被吞成「无已保存工程」（§6）、资产 GC 全局定时器被连续撤销无限推迟（§10）、快照相关路径 6 处空 `catch`（可能让快照「凭空少一条」或留下孤儿记录）。其中 X-05/X-06（快照生成/删除）与 X-07（产品目录删除）已在工作树加 `guardWrite` 并有 5 条 G5 断言，但**空 `catch` 与孤儿记录清理仍未改**。

## 14. 不能破的兼容底线

1. 不改 `schema` 版本号；v1 必须继续可读。
2. 键布局变化必须一次性迁移 + 双读兼容。
3. 活动楼层提升结构不变：顶层是活动层，`floors[]` 存非活动层。
4. `persistableState()` 是唯一序列化入口；新增字段必须同步清洗、迁移、导出与合并。
5. 资产 GC 必须覆盖所有命名空间；扫描不全就放弃回收。
6. 墓碑不能被「按时间截断」淘汰；只能按保留窗口（`TOMBSTONE_RETENTION_DAYS=730`）或硬上限（`TOMBSTONE_MAX=100000`）淘汰。
7. 合并结果必须确定：同一输入得到同一输出，冲突有稳定兜底。
8. 配置类字段仍本地优先；差异报告只增加可见性，不改变结果。
9. 修改任何影响像素的字段，必须同步静态层缓存签名（见 [ARCHITECTURE](ARCHITECTURE.md)§8）。
10. 新增导出字段必须走 `EXPORT_FIELD_DEFS`，并验证 canvas / SVG / DXF / CSV 四类产物。
