# 发布门禁清单（本地为准）

> **读者**：要发布/合并到 `main`、并需要一条可执行、可复核的逐条清单的维护者。
> **回答**：发布前跑什么、每条命令怎么取数、数字对不上怎么办、产物怎么验、出问题怎么回滚。
> **不回答**：门禁实现见 [engineering](engineering.md)，测试分层见 [testing](testing.md)，性能阈值见 [performance](performance.md)，人工验收见 [manual-acceptance](manual-acceptance.md)。
> **取数原则**：本文**不再硬编码任何期望数字**。每条都写成「运行命令 → 读哪一行 → 与什么比对」。数字以现场输出与 [facts](facts.md) 为准；照抄过期期望值会把自己误判成红。
> **基线**：代码基线 `dcdf8a3`，核对日期 2026-11-30。**本轮已运行 `npm run ci`（exit 0）与源码入口全量 e2e；dist 入口 e2e 与 perf-browser 全量未跑。**
> **状态基准：2026-11-30 工作树，未提交。** 工作树含 P0/P1 修复与 P2 的 T-11/T-12；`npm run ci` 实跑 exit 0，全量 e2e 已跑（跳过项逐条列因），perf-browser 只跑了局部样本。

## 0. 当前已知状态（先读，避免误判）

| 项 | 状态 |
|---|---|
| `node scripts/build.mjs --check` | **以命令取数**：exit 0 即绿；字节 / gzip / sha256 读 `node scripts/size-report.mjs` 与 `scripts/dist-manifest.json`，不在本文写死 |
| `npm run ci` | **以命令取数**：`npm run ci` exit 0 + 输出末行「门禁牙齿自测通过」；未跑时必须写「未运行」 |
| 其余离线门禁 | 逐条跑 `node scripts/check.mjs`、`badge.mjs --check`、`i18n-scan.mjs --check`、`check-discipline.mjs --strict`、`check-deletions.mjs`、`test-local.mjs`，读数以各自末行为准 |
| `selftest` | `node scripts/selftest.mjs` 末行「N 通过 / M 失败 / 加载 K 个脚本」，与 `node scripts/badge.mjs --check` 打印一致 |
| `SW VERSION` | `node scripts/check-sw.mjs` 打印 `VERSION=<n>` 与预缓存输入条数；清单指纹以该命令为唯一判据 |
| `check.mjs --selftest` | `node scripts/check.mjs --selftest` exit 0，断言数以该命令末行为准 |
| e2e（双入口）/ perf-browser | `node scripts/e2e.mjs` 打印 `passed / failed / skipped`；跳过项逐条列名与原因。perf 读数见 `node scripts/perf-browser.mjs` 输出 |
| GitHub Actions | **最后核查 2026-11-15**（`ci.yml` 的 `test` job 已转绿；两个 `e2e` job 一绿一红，红的为 `perf-render.spec.mjs` 像素采样，本地同 spec 全绿，原因未定位）。**不作出厂门禁**，不作为「已验证」证据 |

**结论**：`dist/` 与 `scripts/dist-manifest.json` 已按当前源码重建同步，`build.mjs --check` 绿；发布前仍须在发布环境重跑构建与 `npm run ci`，不得直接引用本机读数作为出厂结论。

## 1. 发布前必跑（逐条取数）

按顺序执行。每行「读什么」写的是判读方法，不是固定数字。

| # | 命令 | 读什么 / 通过条件 |
|---|---|---|
| 0 | `git status -sb` 与 `git log --oneline -1` | 工作区无意外未提交改动；**记下基线 SHA**，稍后与 `facts.md` 的基线行比对；`dist/` 不在版本控制内 |
| 1 | `node scripts/build.mjs` | **前置步骤**：重建 `dist/plotpin-standalone.html` 并刷新 `scripts/dist-manifest.json`；记下打印的 bytes / gzipBytes / sha256 |
| 2 | `node scripts/build.mjs --check` | exit 0；**二次构建同哈希**（确定性）；体积 ≤ 901,120 B、gzip ≤ 307,200 B；打印的字节/哈希与第 1 条一致。**当前绿，见 §0** |
| 3 | `node scripts/size-report.mjs` | 打印 raw / gzip / 余量；必须与第 1/2 条**同一次构建**的数字一致；余量低于 8,000 B（raw）时不得带新功能发布 |
| 4 | `node scripts/check.mjs --selftest` | exit 0；**13 步全绿**；末行断言总数与 README 三处锚点一致；记下「N 通过 / M 失败 / 加载 K 个脚本」 |
| 5 | `node scripts/check-ngm.mjs` | `0 error(s)`；vendor ↔ `ngm.json` ↔ `ngm.lock` 三角对账通过 |
| 6 | `node scripts/test-local.mjs` | 3 个本地包全通过；记下 `54` 项这个总分是否仍等于「各包之和」 |
| 7 | `node scripts/check-sw.mjs` | 打印 `VERSION=<n>` 与预缓存输入条数；清单指纹与 `scripts/sw-inputs.sha256` 一致。**改过预缓存输入时必须先 bump `VERSION` 再 `node scripts/check-sw.mjs --update`**，未 bump 时 `--update` 会拒绝写入 |
| 8 | `node scripts/check-contracts.mjs` | `contracts: N 项核对，0 处违约` |
| 9 | `node scripts/check-plugin-api.mjs` | 打印键数 / 清单条数 / 0 泄漏 / 0 落空；API 版本与能力列表与契约同源 |
| 10 | `node scripts/i18n-scan.mjs --check` | 覆盖率 ≥40%、缺口 ≤10、UI 硬编码 ≤20、已字典待接入 ≤150、模板内 =0；**记下当前覆盖率分子/分母与四个存量数**（它们只允许下降或持平） |
| 11 | `node scripts/check-discipline.mjs --strict` | `13/13 → L4`，exit 0；打印的文档篇数与最大文档体积（≤60 KB / ≤600 行） |
| 12 | `node scripts/check-deletions.mjs` | exit 0；`docs/deletions.md` 字段齐全，记录路径不在 `git ls-files` 中。注意：脚本当前只解析 `## ` 级标题，真实记录多为 `###`（见 [engineering](engineering.md)§4.1），**必须人工目视一遍新增记录** |
| 13 | `node scripts/bench.mjs` | 14 条 Node 阈值全部不越线；打印主机信息与 3 轮读数。**不要带 `--brute`**（会摘掉 `heapUsed` 门禁） |
| 14 | `node scripts/check-gates.mjs` | 正面基线全 ✓ + 破坏样本全 ✓（条数以该命令打印的 `N/N` 为准，随增补变化）；全量约 5–8 分钟，超时可用 `--only 1,18` 分批。缺 `node_modules/terser` 时会以「基线失败」误导报错，先确认依赖 |
| 15 | `node scripts/badge.mjs --check` | exit 0；断言 / 分区 / 加载脚本 / e2e spec / e2e 用例 / `check.mjs` 步数 / 体积余量 / i18n 覆盖与缺口，全部锚点等于实测（以该命令打印为准） |
| 16 | `npm run ci` | **全 12 条命令串联**；只有第 2 条转绿后这条才可能整体 exit 0。**当前不具备全绿条件** |
| 17 | `node scripts/e2e.mjs`（源码入口 4173） | 全量 e2e exit 0；记下 `passed / failed / skipped`。跳过项必须能逐条说清原因（`COLLAB_SOAK`、`pdftotext`），**跳过 ≠ 通过** |
| 18 | `$env:E2E_ENTRY='dist'; $env:E2E_PORT='4174'; node scripts/e2e.mjs`（dist 入口） | **双入口必须都跑**。dist 入口除 SW 相关外应与源码入口同集合；跳过数应等于「源码跳过 + `sw.spec` 1 + `sw-atomic.spec` 2」。跑完 `Remove-Item Env:E2E_ENTRY, Env:E2E_PORT` 清理变量 |
| 19 | `$env:COLLAB_SOAK='1'; node scripts/e2e.mjs tests/e2e/collab.spec.mjs` | 协作浸泡用例**单独执行**（默认被条件跳过）；exit 0 后才算这条被覆盖。跑完清理环境变量 |
| 20 | `npm run ci:full`（可选，等价于第 16 + 17 条） | 一次性覆盖「离线门禁 + 源码入口 e2e」；仍不含 dist 入口与 perf |

第 4/5/8/9/12/15 条**已并入 `npm run ci`**，单列只是失败时用来定位；不要因为它们单独绿就跳过第 16 条。

## 2. 产物复核（必须手工做一次）

| # | 检查 | 方法 |
|---|---|---|
| 1 | **sha256 复核** | `Get-FileHash dist/plotpin-standalone.html -Algorithm SHA256`，与 `scripts/dist-manifest.json` 的 `sha256`、第 1 条构建打印值**三者一致** |
| 2 | 字节/gzip 复核 | 文件长度等于 manifest `bytes`；`[IO.Compression.GZipStream]` 或 `node -e` 复算等于 manifest `gzipBytes`（gzip 会随 zlib 版本微差，允许小幅波动但不得越 307,200） |
| 3 | **CSP 只 1 条 sha256** | 产物 `<meta http-equiv="Content-Security-Policy">` 里 `sha256-…` 恰好 1 条，`script-src` 不含 `'unsafe-inline'` |
| 4 | 无外链残留 | 产物内不含 `src="http`、`href="http`、`url(http`、`src="//`、`url(//`（协议相对形式是当前门禁的盲区，必须人工 grep） |
| 5 | 双击可用 | `file://` 打开产物：能建点位/区域、导出 PDF 与 CSV、无控制台报错；SW 不注册属预期（单文件版无 SW） |
| 6 | 源码入口对照 | 用 `node scripts/serve.mjs` 起源码入口，功能正常且 SW 已激活（`sw.js` 的 `VERSION` 与第 7 条一致） |

## 3. 按改动类型追加

| 改动 | 追加命令 | 通过条件 |
|---|---|---|
| `js/**`、`css/**`、`index.html` | 先 `node scripts/build.mjs`，再 `node scripts/check-sw.mjs --update`（若属预缓存输入，**先 bump `VERSION`**），再跑 §1 第 16 条 | `build --check` 绿；CSP 哈希由脚本重算；SW 清单与输入一致 |
| `contracts/**`、`js/features/plugins.js` | `node scripts/check-contracts.mjs --selftest` + `node scripts/check-plugin-api.mjs --selftest` | 断言四类漂移/顶层键解析仍成立；契约与代码双向一致 |
| `scripts/**`（门禁本身） | `node scripts/check-gates.mjs` | 破坏样本全红（条数以打印为准）；新增判据必须自带一个负例 |
| 渲染 / 历史栈 / 覆盖率 / 规则 | `node scripts/bench.mjs`；渲染再跑 `node scripts/perf-browser.mjs` | Node 14 条不越线；浏览器四组 GATES 全过（宿主空闲时才有意义，读数口径见 [performance](performance.md)） |
| 导出 / 打印 / 图框 | 人工打开产物核对（PDF 页数/页序、CSV/XLSX 可打开、DXF 在 CAD 中可读、文字层可选中） | 见 [manual-acceptance](manual-acceptance.md)；此项**不可用自动化替代** |
| 文档 | `node scripts/check-discipline.mjs --strict` + `node scripts/badge.mjs --check` | 13/13；计数锚点一致；单文档 ≤60 KB / ≤600 行 |
| 跨浏览器声明 | `node scripts/e2e.mjs --browser=firefox …`（5 条核心，见 [testing](testing.md)§3.4） | **非门禁证据**：只能引用实际跑过的 5 条与逐条读数；其余用例未验证；缺二进制退 **2**，跳过 ≠ 通过 |

## 4. 失败处理与回滚

### 4.1 红了不发

- 不得放宽阈值、删除断言、跳过用例、重启 `dist` 来「转绿」；先修因，再复跑整条清单。
- **跳过 ≠ 通过**：`scripts/e2e.mjs` 缺 Playwright 或浏览器二进制时退 **2**（不是 0），必须补依赖重跑。
- **数字对不上也不发**：退出码 0 但产物字节、断言数、gzip、余量与现场记录不符时，先确认是否同一次提交内的合法变化；确属合法变化就把新基线同批写进 [facts](facts.md)，不要「看到不一样就改文档」。
- 记录方式：发布说明里贴每条命令的**退出码 + 关键数字**（至少 §1 的 1、2、4、7、10、16、17、18 条），不要只贴结论句。

### 4.2 回滚步骤（按影响面从小到大）

| 情形 | 处置 |
|---|---|
| 只是 `dist/` 陈旧 / 构建异常 | `git checkout -- scripts/dist-manifest.json`（若被改写）→ `node scripts/build.mjs` 重建 → `node scripts/build.mjs --check` 复核。`dist/` 未被跟踪，删掉重生成即可，**不需要回滚 git 历史** |
| SW 指纹与 `VERSION` 失配 | 不要用 `check-sw --update` 硬刷；先 `git checkout -- scripts/sw-inputs.sha256 sw.js` 回到提交态，确认是「输入变更漏 bump」还是「版本回退」，修好后重新 bump + `--update` |
| 某条门禁因本次改动变红但功能正确 | 在**本地新提交**里修正实现或补齐文档；禁止 `--amend` 覆盖已推送提交，禁止 `--no-verify` 跳过钩子 |
| 已推送 `main` 且线上坏 | 优先 **revert 一个新提交**（`git revert <sha>`），再用正常流程重推；**不使用 `--force`**，不改写历史 |
| 线上是旧产物 / CDN 缓存 | 先看 Pages 构建状态与 `commit`（§5.4）；状态 `built` 且 `commit` 是目标 SHA 就是缓存，等 `max-age` 或强刷，**不要重推** |
| 需要暂时停用线上能力 | 不做「删文件式」下线；用 revert 提交把入口恢复到最后一次已验证状态 |

## 5. GitHub Pages 发布（线上站点 https://idcu.github.io/plotpin/）

线上是 `main` 根目录的 legacy Pages 构建（`build_type: legacy`、`source: {branch: main, path: /}`、根目录有 `.nojekyll`），**推 `main` 即自动发布**（可能本机推，也可能 Gitee 推送镜像代推，见 §5.6），不需要 gh-pages 分支、不需要 Pages workflow、不需要手工上传。

### 5.1 前置条件（逐条取数）

| 项 | 检查命令 | 通过条件 |
|---|---|---|
| gh 已登录 | `gh auth status` | exit 0；scope 含 `repo`、`workflow` |
| `github` remote | `git remote -v` | 存在 `github https://github.com/idcu/plotpin.git (fetch/push)` |
| `origin` 仍是 Gitee | `git remote -v` | `origin git@gitee.com:idcu/plotpin.git (fetch/push)`，未被替换 |
| 工作区干净 | `git status -sb` | 无未提交改动；`dist/` 不在版本控制内 |
| Actions 现状 | `gh api repos/idcu/plotpin/actions/runs --jq '.workflow_runs[0] | {name,status,conclusion,head_sha}'` | 只作参考：**最后核查 2026-11-15，不作出厂门禁**；红/绿都不能替代 §1 的本地清单 |

缺 `github` remote 时补：`git remote add github https://github.com/idcu/plotpin.git`（只加 remote，不改 `origin`）。

### 5.2 发布命令

```powershell
git fetch github
git log --oneline HEAD..github/main   # 远端领先本地？应为空
git log --oneline github/main..HEAD   # 本地领先远端的提交，即本次要发布的范围
git -c credential.helper= -c credential.helper="!gh auth git-credential" push github main
```

- 带 `-c credential.helper=...` 是为了用 gh keyring 里的 token 完成 https 认证，避免全局 Git Credential Manager 弹窗卡住；`-c` 只作用于这一条命令，**不写 `.git/config`、不动全局配置**。
- 不使用 `--force`、不 amend、不 push 标签。
- 返回 **`Everything up-to-date`**（exit 0）说明远端 `main` 已是该 SHA——常见原因是 Gitee 镜像先行同步（§5.6），**不是失败**；以 `git rev-parse HEAD github/main` 与 §5.4 的 Pages `commit` 为准，不为「有输出」造空提交。

### 5.3 无新提交时（no-op）

先 `git fetch github`，比对 `git rev-parse HEAD github/main`：

- 两个 SHA 相同 → 如实记录「无新提交可发布」，不推送、不造空提交、不改写历史，直接做 §5.4 复核。
- 本地领先 → 按 §5.2 推送；远端领先 → 停止，先查明来源再决定，不 force。

### 5.4 发布后验证

| # | 检查 | 通过条件 |
|---|---|---|
| 1 | `Invoke-WebRequest https://idcu.github.io/plotpin/` | HTTP 200；页面为源码入口 `index.html`，标题「图钉 PlotPin · 离线图纸标注工具」 |
| 2 | 线上 `sw.js` 的 `VERSION` | 与本地 `node scripts/check-sw.mjs` 打印值一致（**不要写死数字**）；不一致说明本次推送尚未生效，不是本地数字错 |
| 3 | 关键文件哈希 | 逐一下载 `index.html`、`sw.js`、`js/core/persistence.js` 与本地同名文件比 sha256，应全部一致 |
| 4 | 本次改动文件哈希（只改文档时必做） | 本次改动的文件线上哈希应等于本地；否则说明构建仍是上一版 |
| 5 | `gh api repos/idcu/plotpin/pages/builds/latest` | `status: "built"`、`commit` 等于本次推送的 SHA、`error.message` 为 null；`duration` 单位是毫秒 |
| 6 | `gh api repos/idcu/plotpin/pages` | `status: "built"`、`build_type: "legacy"`、`source.branch: "main"`、`source.path: "/"` |

注意：`builds/latest` 在新构建排队期间可能仍返回**上一个**构建（旧 `commit`）。等 `commit` 变成目标 SHA 再看 `status`，不要看到旧构建就判失败。

### 5.5 生效时间与失败处理

- 推送后通常 **20～40 秒**生效；CDN 另有 `Cache-Control: max-age=600`，刚推送时可能读到旧缓存，用 `?v=<sha>` 或 `-Headers @{'Cache-Control'='no-cache'}` 复读；优先看 `ETag`/`Last-Modified`，再看文件哈希。
- 只改文档时页面内容与 `sw.js` `VERSION` 可能本就不变，用第 4 行的「本次改动文件哈希」证明新构建已上线，不要因「页面看起来没变」判失败。
- 超过 2 分钟仍是旧版本：先查构建状态——`status` 非 `built` 或 `error.message` 非空按错误信息修；已 `built` 且 `commit` 正确则是 CDN 缓存，等 `max-age` 或强刷，不要重推/force。
- 构建失败不回滚 git 历史：修好内容后按 §4.2 正常提交再推（不 force、不 amend）。
- `git push github` 连不上（`Failed to connect to github.com port 443`，exit 128）：先用 `gh api repos/idcu/plotpin/commits/main --jq .sha` 查远端是否已有该 SHA（可能已被镜像同步）；已有就不再推，直接做 §5.4；没有才排查网络，不要 force 或换协议绕过。

### 5.6 与 Gitee 的关系

- 两个远端各有自己的 `main` 指针，但**不要假设「互不影响」**：2026-11-13 实测到外部同步。
- **判定（置信度 0.9）**：Gitee 仓库的「推送镜像（push mirror）」使用 huyuyue 的 GitHub 凭据，每次 push 后自动推 `github.com/idcu/plotpin`。依据：Gitee 推送后 GitHub 秒级出现同一 SHA（≈4 s / ≈5 s / ≈12–14 s 三例）；三次 push 的 actor 全为 `huyuyue`；GitHub 侧 hooks 0、keys 0、非镜像仓库、workflow 无 `git push`；本机无 `insteadOf`/自定义 hooks。
- **未核实**：Gitee 后台镜像配置与 token 名称/权限（需登录 Gitee，本机无凭据）；`gh api repos/idcu/plotpin/commits/main` 可能滞后约 1 分钟，判断以 Actions run 的 `head_sha` 或 Pages 构建的 `commit` 交叉确认。
- **可写 `main` 的主体（均需知情）**：`huyuyue`（admin，唯一 collaborator）、`idcu` 组织 owner、组织安装的 `trae-ai-cn` GitHub App（`repository_selection=all`，含 `contents:write`、`workflows:write`）、镜像所用 huyuyue token（由同步现象推断，权限未核实）。
- 每次发布前**必须**用 `gh api repos/idcu/plotpin/commits/main --jq .sha` 或 `git fetch github` + `git rev-parse` 实测，再决定推不推；不假设顺序、不假设「必须推两次」。
- Gitee 仍按原流程 `git push origin main`；需要显式更新 GitHub 时按 §5.2 推送（可能 no-op 或因网络 exit 128，属正常）。
- 只推其中一边都可能造成两边版本不一致，发布说明里要写明两边各自停在哪个 SHA。

## 6. 发布说明模板（贴这些，不要只贴结论）

```text
基线：<40 位 SHA>（git log -1）
构建：node scripts/build.mjs → bytes=<N> gzip=<N> sha256=<H>
自检：build --check exit=<0|1>；二次构建同哈希=<是|否>
断言：check.mjs --selftest exit=<0|1>，<N> 通过 / <M> 失败 / 加载 <K> 个脚本
SW：VERSION=<n>，预缓存输入 <N> 个，与 sw-inputs.sha256 <一致|不一致>
i18n：覆盖率 <x.xx>% = <a>/<b>，缺口 <n>，UI 硬编码 <n>，待接入 <n>
文档：check-discipline <13>/13 → L4；最大文档 <KB>/<行>
性能：bench 14 条 <全过|越线项 n>；perf-browser <未运行|四组读数>
e2e：源码入口 <p>/<f>/<s>，dist 入口 <p>/<f>/<s>，soak <p>/<f>；跳过原因 <逐条>
产物：sha256 <H> 与 manifest <一致|不一致>；CSP sha256 条数=<n>；外链残留=<无|有>
门禁自检：check-gates 基线 10/10 + 破坏 21/21
已知红项 / 未运行项：<逐条列出，不得省略>
发布范围：<本地 SHA> → <GitHub main SHA>；Gitee main 停在 <SHA>
```

**未运行的就是未运行**：本轮（2026-11-30）的发布说明里，e2e、bench、perf-browser、`npm run ci` 全链都必须写「未运行」；`build --check` 已随 T-01 转绿，但不得据此推断其余门禁通过；把未跑写成通过、把红写成绿，比不发布更严重。
