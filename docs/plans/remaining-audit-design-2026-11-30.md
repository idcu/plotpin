# 剩余审计项设计（G-06 / D-10 / G-05 后半）

> 状态：**已实现**（G-05 `29b6d53`、G-06 `7ca158e`、D-10 见同批提交）。对应 `2026-11-30/outputs/full-audit-2026-11-30.md`。
> 约束：不新增依赖、不改 schema、不放宽阈值、不扩公共 API。每项落地时单独提交、单独回滚。
>
> 落地偏差（实施时以代码为准，写在这里避免文档与代码不符）：
> - G-06 的方案 B 第 1 条「逐段入口标记」不可实现：`pack-core` 为省约 700 B 已删除每段来源标记，
>   且 terser 会内联单次调用函数（实测 1,005 个顶层函数中 29 个在产物中消失），按标记/函数名追踪会稳定假红。
>   改为「产物形状 + 适配层保留名 + 诊断码字面量 + 脚本体/源脚本体比例 + 与上次登记的字节数漂移」，
>   局限写在 `scripts/lib/bundle-guard.mjs` 文件头。
> - G-06 第 4 条体积护栏取「偏离 >8% 告警、缩水 >20% 判红（`--allow-size-drop` 可显式放行）」：
>   涨 8% 是正常开发，硬红会阻塞发布且没有替代出口。
> - G-05 的账本文件名是 `scripts/ngm-vendor-digest-history.json`（不是本文写的 `vendor-digest-history.json`）。
> - D-10 首次安装预缓存失败时用状态标记（`degraded=true` 落盘 + 常驻横幅）代替「缓存名加 `-degraded`」：
>   缓存名参与 `check-sw` 与 e2e 的版本解析，改名收益为零而牵连面大。
> - D-10 运行时回填用独立缓存 `plotpin-v<VERSION>-rt`：LRU 淘汰因此不会挤掉预缓存的发行文件。

## 1. G-06 打包产物完整性判据

**问题**：`scripts/pack-core.mjs` 使用 terser `unsafe` / `pure_getters` / `passes:6` 压缩 48 段脚本，产物只有 SHA-256 与体积检查；压缩器语义错误、拼接截断或模块漏接时，SHA 只能证明「字节稳定」，不能证明「行为仍对」。

**方案：结构哨兵（B）+ 双入口差分（A），均零依赖。**

### B. 构建内即时哨兵（毫秒级，推荐先做）

`build.mjs` 完成内联/压缩后，对 bundle 文本做结构断言，失败即中止构建、不写 `dist/`：

1. **模块完整性**：源码 48 段脚本的入口标记（`__PLOTPIN_MODULE_<n>__` 或现有分段注释）在产物中各出现 1 次；缺失/重复即红。
2. **全局面完整性**：`contracts/adapters.json` 的 `keeps` 名称在 bundle 中的赋值形态存在（复用 G-05 的「剥注释后匹配」实现）；`check-plugin-api` 的 31 个键仍可从 bundle 静态提取。
3. **错误码字面量**：`config.js` / `camera-catalog.js` 的错误判据码（如 `items empty`、`sensor 0.5-200`）在 bundle 中各出现 ≥1 次，防止 terser 折叠导致提示丢失。
4. **体积/熵护栏**：raw 与 gzip 落在「上次构建 ±8%」内；bundle 中不得出现 `undefinedundefined`、连续 2 KB 无分号等截断特征。

成本：约 80 行脚本，构建 +<50 ms；不改产物、不加运行时依赖。能抓住截断、漏接、模块重复，抓不住「函数返回错值」。

### A. 双入口纯函数差分（CI 级，推荐二期）

在现有 e2e 的源码入口与 dist 入口各执行同一组**纯函数探针**，比对：

- 数值：`doriMaxDistance(4000,90,125)`、`coverageGridPlan` 的 `cell/nx/ny`；
- 字符串：`DSV.quoteCell` 对 `=1+1`、含引号/换行的转义结果；
- 边界/异常：非法参数返回 0 或抛错类型；
- 固定 20 例，结果序列化后逐项 `eq`。

实现：新增 `tests/e2e/build-parity.spec.mjs`，用 `E2E_ENTRY=dist` 复用现有 dist 入口；不修改公共 API，只调用已暴露的全局函数。成本：1 个 spec、约 120 行，CI +10 s。

**局限与建议**：A 只覆盖被调用函数；B 只覆盖结构。两者都不宣称「压缩器绝对正确」。建议先落 B（构建即红），再按需落 A。不引入 sourcemap 校验（会新增产物与体积）。

## 2. D-10 Service Worker 离线契约

**问题**：`sw.js` 预缓存失败只 `return` 不阻止接管；离线未命中的非导航请求返回 503 HTML；网络优先对任意同源 GET 无淘汰回填。

**契约（v1，待拍板）**：

| 场景 | 现行 | 目标契约 |
|---|---|---|
| install 预缓存失败 | 静默继续 activate | `waitUntil(Promise.allSettled)`：任一失败 → 不 `skipWaiting`、不 activate，旧 SW 继续服务；首次安装无旧 SW 时允许部分成功，但缓存名加 `-degraded` 标记，导航仍走网络 |
| 非导航未命中（`script/style/image/font`） | 503 HTML | 返回 `Response.error()`（网络错误），绝不返回 HTML；调用方按资源失败处理 |
| 同源 GET 网络优先 | 回填任意成功响应 | 仅 `response.ok && type==='basic'` 回填；按 `CACHE_MAX_ENTRIES=80` LRU 淘汰（时间戳存 `x-cached-at` 或独立索引） |
| 导航请求 | 网络优先 + 回填 | cache-first + 后台更新；离线回退 `index.html` 缓存；未命中返回离线页而非 503 |
| 版本 | VERSION 递增 | 不变：`sw-inputs.sha256` 与 VERSION 同步门禁保留 |

**验收**：离线 e2e 三条——断网后导航可开、图片未命中得到 `Response.error` 而非 HTML、连续加载 100 个资源后缓存条目 ≤80。成本：`sw.js` 约 +60 行、e2e +3 用例；无依赖、不改 schema。

**待拍板点**：首次安装预缓存失败时「降级可用」还是「完全不接管」。建议降级可用，避免新用户首访因单个资源 404 永远拿不到 SW。

## 3. G-05 后半：vendor digest 重写留痕

**问题**：`node scripts/check-ngm.mjs --update-vendor-digest` 可按当前 vendor 字节一键重写摘要，重写本身无记录，无法区分「正常升级」与「绕过校验」。

**方案：重写必须留可追溯记录（零依赖）**

1. 新增参数 `--reason "<说明>"`，缺省拒绝重写；reason 写入 `scripts/vendor-digest-history.json` 追加条目：
   `{at, head, reason, modules:{path:sha256}, toolVersion}`；文件只追加、不覆盖。
2. `--check` 增加两项：历史最后一条的 `modules` 必须与当前 digest 清单逐项一致；`head` 必须是当前 `git rev-parse HEAD` 或其后代（重写后需单独提交）。
3. 重写后自动 `git add` 清单与历史文件，但**不自动提交**；CI 中检测到 `--update` 参数直接失败（只允许本地终端运行）。
4. 可选加固：`--check` 要求历史条目签名（`sha256(JSON.stringify(entry)+prevHash)`）形成链，改历史任何一条都会断链。

成本：`check-ngm.mjs` +40 行、新增 1 个 JSON 账本；无依赖、不改 vendor 字节。验收：负控——不传 `--reason` 重写必须失败；手改历史条目后 `--check` 断链红。

## 4. 实施顺序建议

1. G-05 留痕（最小、纯门禁，先落）；
2. G-06 结构哨兵 B（构建即红）；
3. D-10 SW 契约（按上表逐条 + e2e）；
4. G-06 双入口差分 A（二期）。

每项完成后单独提交并记录回滚点；阈值与公共 API 不变。
