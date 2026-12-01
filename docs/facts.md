# 事实源（FACTS）

> **用途**：易变数字的唯一集中快照。正文只写“以命令输出为准”，不复制本表的旧值。
> **快照时间**：2026-11-30；已提交基线 `dcdf8a3` + 工作树未提交的 P0 修复。本表读数取**工作树实测**；需要对比历史值时，旧值只在行内注明，不得与工作树值混用。
> **规则**：本表每一行必须能在当前仓库复跑；数字变化后同批更新本表，禁止估算。标「未运行」的项不得改写成结果。

## 1. 构建产物

| 指标 | 2026-11-30 快照 | 取数命令 | 说明 |
|---|---|---|---|
| 源码重建 raw | 884,986 B（864.2 KB） | `node scripts/build.mjs --check`（输出「864.2 KB」「余量 16134 B」） | 54 段脚本内联为 1 个 HTML；terser `ecma:2020` + `unsafe`/`unsafe_arrows`/`pure_getters` + `passes:6` + 标记层去引号/省略可选闭合标签 + i18n 默认文案去重 + 空 title/aria-label/placeholder 删除 + `data-x*` 属性缩写；工具栏分组按钮运行时生成；长文案共享 `TX_*` 常量。`--check` 已绿（登记值与构建一致），并通过 G-06 结构哨兵 |
| 源码重建 gzip | 288,184 B（281.4 KB） | 同上（输出「288184 B」） | 预警线 290,816 B（284 KiB） |
| 体积上限 | raw 901,120 B（880 KiB）/ gzip 307,200 B（300 KiB） | `Select-String -Path scripts/lib/budget.mjs -Pattern 'MAX_BYTES'` | 唯一来源；`dist-manifest.json` 的 `maxBytes` / `gzipMaxBytes` 必须一致；2026-11-28 经两次明确授权调至当前值 |
| 体积余量 | raw 16,134 B / gzip 19,016 B | 上限 − 当前字节 | raw 余量 <8,000 B 警告、<6,000 B 强警告；gzip >284 KiB 预警 |
| `dist/` 实际产物 | 884,986 B / sha256 `47721ae3…` | `Get-ChildItem dist`；`dist/SHA256SUMS.txt` | 与源码重建一致，`build.mjs --check` 绿；`dist/` 未被 git 跟踪 |
| Service Worker 版本 | `VERSION=375` | `node scripts/check-sw.mjs` | 指纹清单 version=375，59 个预缓存输入一致 |

## 2. 测试与门禁

| 指标 | 2026-11-30 快照 | 取数命令 | 说明 |
|---|---|---|---|
| selftest 断言 | 4,730 通过 | `node scripts/badge.mjs --check`（内部实跑 selftest） | 断言数不得减少；变化后跑 `node scripts/badge.mjs` 写入 |
| selftest 分区 | 179 个 | `node scripts/selftest.mjs --list` | 输出 180 行（含 1 行标题） |
| 加载脚本 | 54 个（39 项目 + 12 vendor + 3 本地 ngm 包） | `node scripts/check.mjs` 输出「加载 54 个脚本」 | `js/` 下 38 个 `.js`，`ngm.local/` 下 3 个包入口 |
| 本地包测试 | 3 个包 / 54 项断言 | `node scripts/test-local.mjs` | `@local/core-lease` 23 项 + `@local/core-svg-sanitize` 20 项 + `@local/format-pdf-vector` 11 项；不计入 selftest 断言数 |
| e2e spec 文件 | 54 个 | `Get-ChildItem tests/e2e -Filter *.spec.mjs` | `tests/e2e/` 顶层另有 `helpers.mjs` + `toolbar.mjs` |
| e2e 用例 | 225 个声明（源码入口 224 通过 + 1 跳过，4.9m；dist 入口 218 通过 + 7 跳过，4.4m；2026-11-30 全量实跑） | `node scripts/e2e.mjs`；`$env:E2E_ENTRY='dist'; node scripts/e2e.mjs` | 源码入口跳过项：`tests/e2e/collab.spec.mjs:777`「离线 5 分钟真实浸泡」（`COLLAB_SOAK` 门控）；dist 入口另跳过 3 条 SW 用例（发行版无预缓存输入）与 3 条 file:// 用例 |
| 契约判据 | 11 项核对 / 0 违约 | `node scripts/check-contracts.mjs` | 规则删空即红 |
| 插件 API 面 | 31 键 / 31 条清单 / 0 泄漏 / 0 落空 / 0 运行时改写 | `node scripts/check-plugin-api.mjs` | API 1.1.0 / 8 项能力；契约描述漂移 0 处 |
| 耦合基线 | `coreToFeatures` 21 条（91 次）/ `commonToCore` 3 条（3 次）/ 软调用 13 条 | `node scripts/check.mjs`（9.2、9.4） | 按文件+符号+次数严格相等，只减不增 |
| 必需钩子 | 14 个提供方 / 14 个被调钩子 / 46 处调用 / 8 个必需 | `node scripts/check.mjs`（9.3） | 缺注册时 `assertHooksReady()` 启动即抛错 |
| 门禁牙齿 | 正面基线 10/10 + 人为破坏 28/28 | `node scripts/check-gates.mjs` | 只断言非 0 且命中目标关键字；i18n 探针数按当前覆盖率动态计算；场景 21～24 覆盖删除账本/协议相对 URL/REQUIRED_HOOKS/heapUsed |
| 方法论纪律 | 13/13（L4） | `node scripts/check-discipline.mjs --strict` | 124 条文档命令可解析；最大文档 `docs/modules.md` 52.9 KB / 224 行 |
| 删除账本 | 1 条记录 / 276 个受跟踪文件 / 0 违约 | `node scripts/check-deletions.mjs` | 结构性删除用 `##` 记录，功能级说明用 `###` |
| i18n 扫描 | 覆盖率 62.59% = 2,443 次出现 / 1,723 去重值（38 个文件）；缺口 0 / UI 硬编码 0 / 已字典待接入 8 / 模板内 0 | `node scripts/i18n-scan.mjs --check` 或 `--json` | 剩余 8 条为数据默认值与引导比较字面量（`catalog.js` 其他/台/产品目录文件名、`props.js` 场地默认名、`interaction.js` 内置文字类型名、`ui-shell.js` 语言前缀比较），不属 UI 文案；阈值 ≥40%、缺口 ≤10、UI ≤20、待接入 ≤150、模板内 =0；字典 PHRASES 1217 / TEMPLATES 146 / DICT.zh 256 键 |
| Node bench（桩） | 未运行 | `node scripts/bench.mjs` | Node 桩数据，不能替代浏览器性能结论 |
| 浏览器 perf 基线 | 未运行 | `node scripts/perf-browser.mjs` | 只有 Chromium 自动化证据；Firefox/WebKit 不算支持承诺 |

## 3. 代码与文档规模

| 指标 | 2026-11-30 快照 | 取数命令 | 说明 |
|---|---|---|---|
| `js/common` | 9 文件 / 3,200 行 | `Get-ChildItem js/common -Recurse -Filter *.js` | 零 DOM 算法、协议、适配器 |
| `js/core` | 14 文件 / 8,869 行 | 同上（`js/core`） | 状态、几何、渲染、交互、持久化、启动 |
| `js/features` | 16 文件 / 9,240 行 | 同上（`js/features`） | UI、导入导出、规则、协作、插件 |
| `js/**` 合计 | 39 文件 / 21,309 行 | 同上 | 不含 vendor 与本地包 |
| `scripts/` | 20 个 `.mjs` + `lib/` 5 个 + 4 个数据文件（共 29 项） | `Get-ChildItem scripts -Name` | `selftest.mjs` 单文件 11,984 行 |
| `tests/` | 79 个文件（其中 66 个 `.mjs`、54 个 spec、9 个 perf） | `Get-ChildItem tests -Recurse -File` | 含 fixtures 与 golden |
| `contracts/` | 4 份 / 218 行 | `Get-ChildItem contracts` | adapters / conventions / coupling / plugin-api |
| `ngm.local/` | 3 个包 / 726 行 | `Get-ChildItem ngm.local -Recurse -Filter *.js` | lease / svg-sanitize / pdf-vector |
| `index.html` | 381 行 / 54 个同步 `<script src>` / 0 内联脚本 | `node scripts/check.mjs` | `app.js` 最后加载 |
| `docs/` 根目录 Markdown | 16 篇 | `Get-ChildItem docs -Filter *.md` | 含本文件与 `assessment-2026-11-28-full-audit.md` 历史快照 |
| 递归 Markdown | 20 篇 | `Get-ChildItem docs -Recurse -Filter *.md` | 含 `docs/plans/` 4 篇 |
| 内置符号 | 37 个 / 6 分类 | `js/common/symbols.js` 头部注释与 `SYMBOL_CATEGORIES` | 视频监控 / 门禁 / 消防 / 网络 / 停车 / 其他 |
| 导出下拉项 | 17 项 | `index.html:27-45` | 核心格式 12 种 + 台账模板 / 报价 ×2 / 目录导出 / 删除目录 / 二维码标签 / 图框模板 |

## 4. Golden 基线

文件清单与字节以命令输出为准，不在此表复制：

```powershell
Get-ChildItem tests/golden | Select-Object Name, Length
```

selftest 对固定 golden 做逐字节或语义比对；PNG 使用 `.meta.json` 记录签名与宽高，不锁编码字节。

## 5. 当前发布相关状态

> **快照口径**：以下取数于 2026-12-01 工作树（HEAD `c16742c`，即 a11y 片提交后）。历史基线 `dcdf8a3` 的读数为 4,613 断言 / `VERSION=339` / 864,099 B；两份读数不可混用。

| 项 | 状态 | 证据 |
|---|---|---|
| `build.mjs --check` | 绿 | 登记值与构建一致：884,986 / 288,184 |
| `npm run ci` 全链路 | 绿（2026-12-01 实跑，exit 0） | 12 条命令串联；含 check --selftest / build --check / 正面基线 10 条 + 28 种门禁牙齿；e2e 全量与 perf-browser 不在 ci 内 |
| `check.mjs`（13 步） | 绿 | 39 项目脚本 + 3 本地包语法、契约 11 项、插件 API 31 键、钩子 14/14/46/8、SW 375 |
| `badge.mjs --check` | 绿 | 4,730 断言 / 179 分区 / 54 脚本 / 54 spec / 13 步 |
| `i18n-scan --check` | 绿 | 62.59% / 缺口 0 / UI 0 / 待接入 8 |
| `check-discipline --strict` | 绿 | 13/13 → L4 |
| `check-deletions` | 绿 | 1 条记录 / 276 文件 / 0 违约 |
| `test-local` | 绿 | 3 个包 / 54 项 |
| e2e / bench / perf-browser | 未运行（本批） | 最近 e2e 全量实跑为 2026-11-30：源码入口 224 通过 + 1 跳过，dist 入口 218 通过 + 7 跳过 |
| 根目录 `camera-*` 文件 | 禁止读取或修改 | 仓库红线 |

## 6. 维护约定

1. 新增/修改数量类指标时，只改本文件，并把其他文档里的具体数字替换为命令或指向本文件的链接。
2. 每行都必须有可复跑命令；无法复跑的历史值不写入本表。
3. 数字变化必须由同一次运行输出支撑；不同批次的数据不得拼在一张表里。
4. 断言数、分区数、加载脚本数、e2e spec 数、`check.mjs` 步数由 `badge.mjs` 自动校验，改文档时保持锚点句式。
