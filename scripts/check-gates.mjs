#!/usr/bin/env node
/* check-gates.mjs —— 门禁的牙齿：正面基线 + 25 种人为破坏，断言对应门禁会红
 *
 * 为什么需要它：门禁脚本本身也会假绿（只打印不比对、缺文件退 0、模板缺失空操作、把 --selftest 透传给
 * 只跑解析器自检的分支）。一条从未红过的判据，与没有判据的区别只在于它更贵。这里把「会红」这件事本身
 * 做成判据，并先要求未破坏副本上的同一批判据全绿——没有正面基线，"变红"可能只是环境坏了。
 *
 *   0. 正面基线（同一份未破坏副本）    → check.mjs --selftest / check-sw / check-plugin-api /
 *                                       check-ngm / badge --check / i18n-scan --check /
 *                                       build.mjs --check / check-deletions / check-discipline --strict /
 *                                       i18n-scan --json --check 必须全 0
 *   1. 渲染 P95 人为超标              → node scripts/bench.mjs          必须非 0
 *   2. dist 产物被篡改                → node scripts/build.mjs --check  必须非 0
 *   3. ngm.json 缺失                  → node scripts/check-ngm.mjs      必须非 0
 *   4. README 断言数模板被删除        → node scripts/badge.mjs --check  必须非 0
 *   5. selftest 人为失败              → node scripts/check.mjs --selftest 必须非 0
 *   6. 预缓存输入变更但 SW 版本未升    → node scripts/check-sw.mjs      必须非 0
 *   7. UI 模板内新增硬编码中文        → node scripts/i18n-scan.mjs --check 必须非 0
 *   8. PlotPin 新增未登记私有键       → node scripts/check.mjs --selftest 必须非 0（API 面真实判据）
 *   9. sw.js VERSION 回退             → node scripts/check-sw.mjs      必须非 0
 *  10. CSS 花括号未配平（@media 未闭合）→ node scripts/check.mjs --selftest 必须非 0
 *  11. 契约规则被清空                 → node scripts/check-contracts.mjs 必须非 0
 *  12. 输入变更未 bump 就执行 --update → node scripts/check-sw.mjs --update 必须非 0
 *  13. 样式引入远程资源（离线承诺破坏）→ node scripts/check.mjs --selftest 必须非 0
 *  14. state 绕过 replaceState 直接赋值  → node scripts/check.mjs           必须非 0
 *  15. core 新增未登记的 features 反向引用 → node scripts/check.mjs          必须非 0
 *  16. 新增未分类的 typeof 软调用           → node scripts/check.mjs          必须非 0
 *  17. 必需钩子缺少提供方（删 registerHook）→ node scripts/check.mjs          必须非 0
 *  18. CSP 内联脚本哈希与脚本体错位        → node scripts/build.mjs --check     必须非 0
 *  19. i18n 覆盖率跌破阈值（--json --check）→ node scripts/i18n-scan.mjs --json --check 必须非 0
 *  20. TURN 凭据脱敏被破坏（错误文案回带凭据）→ node scripts/selftest.mjs --filter=ICE-1 必须非 0
 *  21. 结构性删除写成 ### 功能级记录          → node scripts/check-deletions.mjs 必须非 0
 *  22. 协议相对远程资源（//cdn）               → node scripts/check.mjs 必须非 0
 *  23. REQUIRED_HOOKS 被缩成 1 条              → node scripts/check.mjs 必须非 0
 *  24. heapUsed 超限在 --brute 下被过滤        → node scripts/bench.mjs --brute 必须非 0
 *  25. 删除一条 selftest 断言                   → node scripts/badge.mjs --check 必须非 0
 *  26. 文档 e2e 用例数漂移                      → node scripts/badge.mjs --check 必须非 0
 *  27. 文档体积余量漂移                          → node scripts/badge.mjs --check 必须非 0
 *  28. 文档 i18n 缺口漂移                        → node scripts/badge.mjs --check 必须非 0
 *
 * 所有破坏只发生在系统临时目录的整仓副本里，仓库本身一个字节都不改。零第三方依赖。
 *
 * 用法：node scripts/check-gates.mjs [--only 1,3,18] [--skip-baseline]
 *   全量在本机约 4–5 分钟（其中 9 个场景各跑一次 selftest），超过 3 分钟时可用 --only 拆批；
 *   默认（不带参数）仍然是「基线 + 全部破坏样本」，拆批只影响单次跑哪些，不影响判据。
 */
import { cpSync, mkdtempSync, rmSync, readFileSync, writeFileSync, appendFileSync, unlinkSync, existsSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, sep } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

/* 整仓副本排除：版本库、构建产物、编辑器缓存、系统临时目录、只读审计产物 */
const SKIP_TOP = new Set(['.git', 'dist', 'node_modules', '.trae', '.screenshots',
  '.trae-html-share-packages', 'analysis', 'tmp', 'temp', 'coverage', 'audit-out', 'test-results']);

function copyRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'plotpin-gates-'));
  cpSync(root, dir, {
    recursive: true,
    filter: (src) => {
      const rel = relative(root, src);
      if (!rel) return true;
      const top = rel.split(sep)[0];
      return !SKIP_TOP.has(top);
    }
  });
  /* 副本不含 .git，但 check.mjs 的删除账本判据要读 `git ls-files`。
     建一个空索引并 stage 当前文件即可（不需要 commit），否则基线会因为「不是 git 仓库」而红。 */
  const git = (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  const init = git(['init', '-q']);
  if (init.status !== 0) throw new Error('临时仓库 git init 失败：' + tail(init));
  const add = git(['add', '-A']);
  if (add.status !== 0) throw new Error('临时仓库 git add 失败：' + tail(add));
  /* B-01：构建链需要构建期 devDependency（terser）。副本不复制 node_modules（会拖慢一个数量级），
     改用目录联接指回仓库；放在 git add 之后，避免把依赖树写进临时索引。 */
  const nm = join(root, 'node_modules');
  if (existsSync(nm)) symlinkSync(nm, join(dir, 'node_modules'), 'junction');
  return dir;
}

function run(dir, args) {
  return spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8' });
}

function tail(res, lines = 4) {
  const text = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
  return text.split('\n').slice(-lines).join('\n');
}

function textOf(res) {
  return `${res.stdout || ''}\n${res.stderr || ''}`;
}

/* 取第一条真正的失败行，证明红的确实是那条门禁，而不是别的步骤顺带失败 */
function reason(res) {
  const lines = textOf(res).split('\n');
  const hit = lines.find(l => l.includes('❌'))
    || lines.find(l => /FAILED|error|错误|不一致|超限|未递增|回退/.test(l));
  return hit ? `（${hit.trim().slice(0, 110)}）` : '';
}

const scenarios = [
  {
    name: 'bench P95 人为超标',
    expected: 'node scripts/bench.mjs 退出码非 0',
    args: ['scripts/bench.mjs'],
    expect: /P95|缓存帧/,
    sabotage(dir) {
      /* 在渲染入口注入 4ms 忙等：平均帧仍 < 8ms，只有 P95 会破 3ms 阈值——
         正是「偶发卡顿被平均帧掩盖」的形态。用沙箱内可用的 Date.now()（bench 的 vm 无 performance）。 */
      appendFileSync(join(dir, 'js', 'core', 'render.js'),
        '\n/* 门禁牙齿：人为注入渲染延迟 */\n'
        + '(function () { var d = drawScene; drawScene = function () {'
        + ' var t = Date.now(); while (Date.now() - t < 4) {}'
        + ' return d.apply(null, arguments); }; })();\n');
    }
  },
  {
    name: 'dist 产物被篡改',
    expected: 'node scripts/build.mjs --check 退出码非 0',
    args: ['scripts/build.mjs', '--check'],
    expect: /单文件打包校验未通过|哈希|不一致/,
    sabotage(dir) {
      const built = run(dir, ['scripts/build.mjs']);
      if (built.status !== 0) throw new Error('沙箱内基础构建失败：' + tail(built));
      appendFileSync(join(dir, 'dist', 'plotpin-standalone.html'), '\n<!-- 门禁牙齿：产物被篡改 -->\n');
    }
  },
  {
    name: 'ngm.json 缺失',
    expected: 'node scripts/check-ngm.mjs 退出码非 0',
    args: ['scripts/check-ngm.mjs'],
    expect: /ngm\.json|缺少/,
    sabotage(dir) {
      unlinkSync(join(dir, 'ngm.json'));
    }
  },
  {
    name: 'README 断言数模板缺失',
    expected: 'node scripts/badge.mjs --check 退出码非 0',
    args: ['scripts/badge.mjs', '--check'],
    expect: /断言数/,
    sabotage(dir) {
      const p = join(dir, 'README.md');
      const text = readFileSync(p, 'utf8');
      writeFileSync(p, text.replace(/selftest-\d+%20assertions/, 'selftest-unknown'));
    }
  },
  {
    name: 'selftest 人为失败（check --selftest 传导）',
    expected: 'node scripts/check.mjs --selftest 退出码非 0',
    args: ['scripts/check.mjs', '--selftest'],
    expect: /人为失败|自测失败/,
    sabotage(dir) {
      const p = join(dir, 'scripts', 'selftest.mjs');
      const text = readFileSync(p, 'utf8');
      writeFileSync(p, text.replace('/* ---------------- 结果汇总 ---------------- */',
        "eq('门禁牙齿-人为失败', 1, 2);\n\n/* ---------------- 结果汇总 ---------------- */"));
    }
  },
  {
    name: '预缓存输入变更但 SW 版本未递增',
    expected: 'node scripts/check-sw.mjs 退出码非 0',
    args: ['scripts/check-sw.mjs'],
    expect: /VERSION/,
    sabotage(dir) {
      /* 基线是仓库内提交的 scripts/sw-inputs.sha256，与 git 工作区状态无关：
         直接改一个预缓存输入，清单指纹就不再匹配。 */
      appendFileSync(join(dir, 'js', 'core', 'render.js'),
        '\n/* 门禁牙齿：预缓存输入变更但 VERSION 未递增 */\n');
    }
  },
  {
    name: 'UI 模板内新增硬编码中文',
    expected: 'node scripts/i18n-scan.mjs --check 退出码非 0',
    args: ['scripts/i18n-scan.mjs', '--check'],
    expect: /硬编码|模板内 UI 文案/,
    sabotage(dir) {
      appendFileSync(join(dir, 'js', 'features', 'ui-panels.js'),
        '\nconst __gateProbe = `<span>门禁探针硬编码</span>`;\n');
    }
  },
  {
    name: 'PlotPin 新增未登记私有键（API 面真实判据）',
    expected: 'node scripts/check.mjs --selftest 退出码非 0',
    args: ['scripts/check.mjs', '--selftest'],
    expect: /未守约|API|泄漏/,
    sabotage(dir) {
      /* 旧实现把 --selftest 透传给 check-plugin-api，只跑解析器自检就退出；这个场景证明
         check.mjs --selftest 现在会走真实的 PlotPin 顶层键 ↔ 契约清单比对。 */
      const p = join(dir, 'js', 'features', 'plugins.js');
      const text = readFileSync(p, 'utf8');
      const marker = 'const PlotPin = {';
      if (!text.includes(marker)) throw new Error('找不到 const PlotPin = {');
      writeFileSync(p, text.replace(marker, marker + '\n  __gatePrivateKey: 1,'));
    }
  },
  {
    name: 'sw.js VERSION 回退',
    expected: 'node scripts/check-sw.mjs 退出码非 0',
    args: ['scripts/check-sw.mjs'],
    expect: /VERSION 回退/,
    sabotage(dir) {
      const p = join(dir, 'sw.js');
      const text = readFileSync(p, 'utf8');
      const m = text.match(/const VERSION\s*=\s*'(\d+)'/);
      if (!m) throw new Error('sw.js 找不到 VERSION');
      writeFileSync(p, text.replace(m[0], `const VERSION = '${Math.max(0, Number(m[1]) - 1)}'`));
    }
  },
  {
    name: '契约规则被清空（空文件静默关闭）',
    expected: 'node scripts/check-contracts.mjs 退出码非 0',
    args: ['scripts/check-contracts.mjs'],
    expect: /契约 versionSources|契约 i18n|契约 headers|契约 enums/,
    sabotage(dir) {
      /* 契约文件既是判据来源又是被检查对象：把规则数组清空后，旧实现会输出
         「0 项核对，0 处违约」并退 0，等于门禁被合法地关掉。 */
      writeFileSync(join(dir, 'contracts', 'conventions.json'),
        JSON.stringify({ schemaVersion: 1, versionSources: [], i18n: null, headers: null, enums: [] }, null, 2));
    }
  },
  {
    name: '预缓存输入变更未 bump VERSION 就执行 --update',
    expected: 'node scripts/check-sw.mjs --update 退出码非 0',
    args: ['scripts/check-sw.mjs', '--update'],
    expect: /拒绝生成|VERSION 未递增/,
    sabotage(dir) {
      /* 旧实现只拒绝版本回退：改资产后直接 --update 会把新指纹写成基线，
         校验步骤再也看不到这次变更，等于绕过「输入变更必须 bump」。 */
      appendFileSync(join(dir, 'js', 'core', 'render.js'),
        '\n/* 门禁牙齿：输入变更未 bump 就刷新指纹 */\n');
    }
  },
  {
    name: 'CSS 花括号未配平（@media 未闭合）',
    expected: 'node scripts/check.mjs --selftest 退出码非 0',
    args: ['scripts/check.mjs', '--selftest'],
    expect: /CSS 结构未配平/,
    sabotage(dir) {
      /* CSS 语法不需要闭合也能被浏览器解析：未闭合的 @media 会把其后所有规则吞进媒体查询，
         页面照常加载、只是样式错位，node --check 与 e2e 都可能看不出来。 */
      appendFileSync(join(dir, 'css', 'style.css'), '\n@media print{\n');
    }
  },
  {
    name: '样式引入远程资源（离线承诺被破坏）',
    expected: 'node scripts/check.mjs --selftest 退出码非 0',
    args: ['scripts/check.mjs', '--selftest'],
    expect: /远程资源/,
    sabotage(dir) {
      /* 内联进单文件后仍会发起网络请求：只扫 index.html 的 src/href 看不出来 */
      appendFileSync(join(dir, 'css', 'style.css'), '\n.remote-probe{background:url(https://cdn.example.com/a.png)}\n');
    }
  },
  {
    name: 'state 绕过 replaceState 直接赋值',
    expected: 'node scripts/check.mjs 退出码非 0',
    args: ['scripts/check.mjs'],
    expect: /state 直接赋值只允许出现在 replaceState 内/,
    sabotage(dir) {
      /* 只改一行就能绕开统一入口的楼层别名/缓存失效/静态层重建，语法完全合法。
         旧门禁没有任何规则能看见它，只有新增的写入口扫描会红。 */
      appendFileSync(join(dir, 'js', 'features', 'io.js'),
        '\n/* 门禁牙齿：绕过统一入口直接替换 state */\nstate = state;\n');
    }
  },
  {
    name: 'core 新增未登记的 features 反向引用',
    expected: 'node scripts/check.mjs 退出码非 0',
    args: ['scripts/check.mjs'],
    expect: /跨层引用增加|未登记的跨层依赖/,
    sabotage(dir) {
      /* 语法完全合法、运行期也照常工作（features 先于事件加载完），只有计数门禁能看见它。
         已登记的同一符号也受次数约束，防止借用旧配额新增调用点。 */
      appendFileSync(join(dir, 'js', 'core', 'render.js'),
        '\n/* 门禁牙齿：core 直接调用 features */\nfunction __gateLayerProbe(){ toast("probe"); }\n');
    }
  },
  {
    name: '新增未分类的 typeof 软调用',
    expected: 'node scripts/check.mjs 退出码非 0',
    args: ['scripts/check.mjs'],
    expect: /未分类的软调用/,
    sabotage(dir) {
      /* 软调用缺失时静默跳过，是所有"功能在但没生效"类问题的源头；
         新增一处未登记探测必须红。 */
      appendFileSync(join(dir, 'js', 'core', 'snapshot.js'),
        '\n/* 门禁牙齿：未登记的软调用 */\nfunction __gateSoftProbe(){ if(typeof __gateUnregistered==="function") __gateUnregistered(); }\n');
    }
  },
  {
    name: '必需钩子缺少提供方',
    expected: 'node scripts/check.mjs 退出码非 0',
    args: ['scripts/check.mjs'],
    expect: /必需钩子未注册/,
    sabotage(dir) {
      /* 删掉协作提供方后，core 的 callHook 会静默变成 no-op——正是软调用时代的老毛病。
         注册表 + REQUIRED_HOOKS 必须让这种情况在门禁里红，而不是等到用户发现不同步。 */
      const p = join(dir, 'js', 'features', 'collab.js');
      writeFileSync(p, readFileSync(p, 'utf8')
        .replace("registerHook('collab.onLocalChange',collabOnLocalChange);", ''));
      /* 改 js 输入会连带触发 SW 指纹门禁；同步 bump 版本并刷新副本指纹清单，
         让唯一变红的原因就是钩子缺失，而不是 SW 门禁顺带失败。 */
      const sw = join(dir, 'sw.js');
      writeFileSync(sw, readFileSync(sw, 'utf8').replace(/const VERSION = '(\d+)'/, (m, v) => `const VERSION = '${Number(v) + 1}'`));
      const refresh = run(dir, ['scripts/check-sw.mjs', '--update']);
      if (refresh.status !== 0) throw new Error('副本 SW 指纹清单刷新失败：' + tail(refresh));
    }
  },
  {
    name: 'CSP 内联脚本哈希与脚本体错位（A1 负向）',
    expected: 'node scripts/build.mjs --check 退出码非 0',
    args: ['scripts/build.mjs', '--check'],
    expect: /CSP 哈希值与脚本体不匹配/,
    sabotage(dir) {
      /* 只改哈希值不改脚本体：条数仍然对得上，旧实现（只数条数）会判绿。
         这里把每个内联脚本哈希的首字符翻转，先在副本里构建出这份「错位产物」，
         再跑 --check，唯一变红的原因必须是哈希与脚本体不匹配。 */
      const p = join(dir, 'scripts', 'pack-core.mjs');
      const src = readFileSync(p, 'utf8');
      const needle = "cspHashes.push(createHash('sha256').update(text, 'utf8').digest('base64'));";
      if (!src.includes(needle)) throw new Error('pack-core.mjs 找不到 cspHashes.push 注入点');
      writeFileSync(p, src.replace(needle,
        "cspHashes.push((h => (h[0] === 'A' ? 'B' : 'A') + h.slice(1))(createHash('sha256').update(text, 'utf8').digest('base64')));"
        + ' /* 门禁牙齿：哈希首字符翻转 */'));
      const built = run(dir, ['scripts/build.mjs']);
      if (built.status !== 0) throw new Error('沙箱内基础构建失败：' + tail(built));
    }
  },
  {
    name: 'i18n 覆盖率跌破阈值（--json --check 不得静默通过）',
    expected: 'node scripts/i18n-scan.mjs --json --check 退出码非 0',
    args: ['scripts/i18n-scan.mjs', '--json', '--check'],
    expect: /覆盖率/,
    sabotage(dir) {
      /* 覆盖率会随字典化推进上升（本轮收口 45.78%），固定 220 条已不足以越线：
         先实测副本的 covered/total，再按 39% 目标动态算探针数（留 10 条余量）。
         core/render.js 不属于 UI 文件，不会连带触发 uiCopy 判据，红的只能是覆盖率。 */
      const probe = spawnSync(process.execPath, ['scripts/i18n-scan.mjs', '--json'], { cwd: dir, encoding: 'utf8' });
      let m = {};
      try { m = JSON.parse(probe.stdout); } catch (e) {}
      const total = (m.covered || 0) + (m.hardcoded || 0) + (m.missing || 0);
      const need = Math.max(220, Math.ceil((m.covered || 0) / 0.39 - total) + 10);
      const p = join(dir, 'js', 'core', 'render.js');
      let block = '\n/* 门禁牙齿：覆盖率回归探针（不属于 UI 文件，只影响覆盖率）；'
        + ' 文案放在模板 ${} 内，顺带验证 E4：词法器不能丢弃插值里的字符串，否则探针不被计数、本场景不会变红 */\n';
      for (let i = 0; i < need; i++)
        block += "var __gateCovProbe" + i + " = `x${'覆盖探针文案" + i + "'}y`;\n";
      appendFileSync(p, block);
      /* --json --check 的退出码修复（H-07）：旧实现只打印不置退出码，
         这条场景同时证明「JSON 模式下 fails 非空 → 退出码 1」。 */
    }
  },
  {
    name: 'TURN 凭据脱敏被破坏（错误/状态/诊断出口回带凭据）',
    /* E5：ICE-1 与 ICE-2 都要执行——ICE-2 的诊断文本零泄露断言同样必须被本场景覆盖。 */
    expected: 'node scripts/selftest.mjs --filter=ICE 退出码非 0',
    args: ['scripts/selftest.mjs', '--filter=ICE'],
    expect: /零泄露|脱敏/,
    sabotage(dir) {
      /* 安全红线：凭据只允许进 RTCPeerConnection 配置，不得进任何对外文案。
         这里把 collabIceRedact 的「替换为掩码」改成「拼回原文」——模拟
         「把 host 拼进错误提示时顺手带上 credential」的真实回归形态。
         未加零泄露断言时它不会被任何门禁发现；加了之后必须红。 */
      const p = join(dir, 'js', 'features', 'collab.js');
      const src = readFileSync(p, 'utf8');
      const needle = "if(sv.credential) s=s.split(sv.credential).join('***');";
      if (!src.includes(needle)) throw new Error('collab.js 找不到 collabIceRedact 凭据掩码注入点');
      writeFileSync(p, src.replace(needle,
        "if(sv.credential) s=s+' '+sv.credential; /* 门禁牙齿：把凭据拼回对外文案 */"));
    }
  },
  {
    name: '结构性删除写成 ### 功能级记录（账本漏检绕过）',
    expected: 'node scripts/check-deletions.mjs 退出码非 0',
    args: ['scripts/check-deletions.mjs'],
    expect: /功能级记录|受跟踪路径/,
    sabotage(dir) {
      /* 旧实现只解析 ##，把结构性删除写成 ### 就整条跳过六字段/日期/假删除三项校验。
         这里用真实受跟踪路径 js/core/ghost.js，证明漏检形态现在会被抓。 */
      appendFileSync(join(dir, 'docs', 'deletions.md'),
        '\n### 2026-11-30 · 门禁牙齿负向样本\n'
        + '- 删除：`js/core/ghost.js`\n- 日期：2026-11-30\n- 批准：无\n'
        + '- 为什么：门禁牙齿\n- 影响：无\n- 验证：无\n');
    }
  },
  {
    name: '协议相对远程资源（//cdn）绕过离线扫描',
    expected: 'node scripts/check.mjs 退出码非 0',
    args: ['scripts/check.mjs'],
    expect: /远程资源/,
    sabotage(dir) {
      /* 协议相对 URL 继承页面协议，同样会发网络请求；旧三套正则只认字面 https?://。 */
      appendFileSync(join(dir, 'css', 'style.css'), '\n.gate-probe{background:url(//cdn.example.com/gate.png)}\n');
    }
  },
  {
    name: 'REQUIRED_HOOKS 被缩成 1 条（无条数下限）',
    expected: 'node scripts/check.mjs 退出码非 0',
    args: ['scripts/check.mjs'],
    expect: /条目不足|必需钩子/,
    sabotage(dir) {
      /* 旧实现只对「解析为空」兜底：把数组缩成 1 条仍会逐条通过注册/调用检查，门禁恒绿。 */
      const p = join(dir, 'js', 'core', 'config.js');
      const src = readFileSync(p, 'utf8');
      const next = src.replace(/REQUIRED_HOOKS\s*=\s*Object\.freeze\(\[[\s\S]*?\]\)/,
        'REQUIRED_HOOKS = Object.freeze(["collab.onLocalChange"])');
      if (next === src) throw new Error('config.js 找不到 REQUIRED_HOOKS 声明');
      writeFileSync(p, next);
      /* 改 js 输入会连带触发 SW 指纹门禁；同步 bump 并刷新，让红的原因只剩钩子条数。 */
      const sw = join(dir, 'sw.js');
      writeFileSync(sw, readFileSync(sw, 'utf8').replace(/const VERSION = '(\d+)'/, (m, v) => `const VERSION = '${Number(v) + 1}'`));
      const refresh = run(dir, ['scripts/check-sw.mjs', '--update']);
      if (refresh.status !== 0) throw new Error('副本 SW 指纹清单刷新失败：' + tail(refresh));
    }
  },
  {
    name: 'heapUsed 超限在 --brute 下被静默过滤',
    expected: 'node scripts/bench.mjs --brute 退出码非 0',
    args: ['scripts/bench.mjs', '--brute'],
    expect: /heapUsed/,
    sabotage(dir) {
      /* 旧实现：带 --brute 时把 heapUsed 从 gateList 过滤掉，于是门禁被合法关闭。
         这里把实测值改成 999 MB；修后必须红。 */
      const p = join(dir, 'scripts', 'bench.mjs');
      const src = readFileSync(p, 'utf8');
      const needle = "{ name: 'heapUsed', value: out.heapUsedMB, limit: 64, op: '≤', unit: 'MB' }";
      if (!src.includes(needle)) throw new Error('bench.mjs 找不到 heapUsed 门禁行');
      writeFileSync(p, src.replace(needle, "{ name: 'heapUsed', value: 999, limit: 64, op: '≤', unit: 'MB' }"));
    }
  },
  {
    name: '删除一条 selftest 断言（断言数门禁必须变红）',
    expected: 'node scripts/badge.mjs --check 退出码非 0',
    args: ['scripts/badge.mjs', '--check'],
    expect: /断言数|不一致/,
    sabotage(dir) {
      /* E11：「断言数不得减少」原先只有等值校验，没有删除判据。
         这里删掉一条真实断言：selftest 计数下降而 README 未同步，badge --check 必须红。 */
      const p = join(dir, 'scripts', 'selftest.mjs');
      const src = readFileSync(p, 'utf8');
      const needle = "  eq('B-08-严格模式识别', plan.strict, true);\n";
      if (!src.includes(needle)) throw new Error('selftest.mjs 找不到可删除的断言锚点');
      writeFileSync(p, src.replace(needle, ''));
    }
  },
  {
    name: '文档 e2e 用例数漂移（T-13 新锚点必须能红）',
    expected: 'node scripts/badge.mjs --check 退出码非 0',
    args: ['scripts/badge.mjs', '--check'],
    expect: /e2e 用例/,
    sabotage(dir) {
      /* 旧实现的锚点只覆盖断言/分区/脚本/spec/步数；e2e 用例数靠人工核对。
         这里把声明数改成 999：修后 badge 必须红。 */
      const p = join(dir, 'docs', 'facts.md');
      const src = readFileSync(p, 'utf8');
      const next = src.replace(/\| e2e 用例 \| [\d,]+ 个声明/, '| e2e 用例 | 999 个声明');
      if (next === src) throw new Error('facts.md 找不到 e2e 用例声明锚点');
      writeFileSync(p, next);
    }
  },
  {
    name: '文档体积余量漂移（T-13 新锚点必须能红）',
    expected: 'node scripts/badge.mjs --check 退出码非 0',
    args: ['scripts/badge.mjs', '--check'],
    expect: /体积余量/,
    sabotage(dir) {
      const p = join(dir, 'docs', 'facts.md');
      const src = readFileSync(p, 'utf8');
      const next = src.replace(/\| 体积余量 \| raw [\d,]+ B \/ gzip ([\d,]+) B/, '| 体积余量 | raw 1 B / gzip $1 B');
      if (next === src) throw new Error('facts.md 找不到体积余量锚点');
      writeFileSync(p, next);
    }
  },
  {
    name: '文档 i18n 缺口漂移（T-13 新锚点必须能红）',
    expected: 'node scripts/badge.mjs --check 退出码非 0',
    args: ['scripts/badge.mjs', '--check'],
    expect: /i18n 缺口/,
    sabotage(dir) {
      const p = join(dir, 'docs', 'facts.md');
      const src = readFileSync(p, 'utf8');
      const next = src.replace(/缺口 ([\d,]+) \/ UI 硬编码 ([\d,]+)/, (m, gap, ui) => `缺口 ${Number(gap) + 1} / UI 硬编码 ${ui}`);
      if (next === src) throw new Error('facts.md 找不到 i18n 缺口锚点');
      writeFileSync(p, next);
    }
  }
];

/* 正面基线：同一份未破坏副本必须先全绿，否则「变红」没有意义 */
const BASELINE = [
  ['check.mjs --selftest（含契约 / 插件 API 真实判据）', ['scripts/check.mjs', '--selftest']],
  ['check-sw.mjs', ['scripts/check-sw.mjs']],
  ['check-plugin-api.mjs', ['scripts/check-plugin-api.mjs']],
  ['check-ngm.mjs', ['scripts/check-ngm.mjs']],
  ['badge.mjs --check', ['scripts/badge.mjs', '--check']],
  ['i18n-scan.mjs --check', ['scripts/i18n-scan.mjs', '--check']],
  ['build.mjs --check（含 CSP 哈希双向比对）', ['scripts/build.mjs', '--check']],
  ['check-deletions.mjs', ['scripts/check-deletions.mjs']],
  ['check-discipline.mjs --strict', ['scripts/check-discipline.mjs', '--strict']],
  ['i18n-scan.mjs --json --check', ['scripts/i18n-scan.mjs', '--json', '--check']]
];

/* 分批跑：--only 1,3,18 只跑指定序号的破坏样本（基线默认仍先跑，--skip-baseline 可跳过）。
   全量约 4–5 分钟，超时拆批只影响单次调用范围，不影响判定口径。 */
const onlyIdx = process.argv.findIndex(a => a === '--only' || a.startsWith('--only='));
let ONLY = null;
if (onlyIdx >= 0) {
  const arg = process.argv[onlyIdx];
  const raw = arg.startsWith('--only=') ? arg.slice('--only='.length) : (process.argv[onlyIdx + 1] || '');
  const ids = raw.split(',').map(s => Number(s.trim())).filter(n => n > 0);
  if (!ids.length) {
    console.error('--only 需要一个序号列表，例如：node scripts/check-gates.mjs --only 18,19');
    process.exit(2);
  }
  ONLY = new Set(ids);
}
const SKIP_BASELINE = process.argv.includes('--skip-baseline');

console.log(`门禁牙齿自测（正面基线 ${BASELINE.length} 条 + ${scenarios.length} 种人为破坏，均在临时副本中构造，不改动仓库）`);
const failures = [];
let tempDirs = [];
let ran = 0;
try {
  if (!SKIP_BASELINE) {
    const baselineDir = copyRepo();
    tempDirs.push(baselineDir);
    for (const [label, args] of BASELINE) {
      const res = run(baselineDir, args);
      const ok = res.status === 0;
      console.log(`  [基线] ${label} → 退出码 ${res.status} ${ok ? '✓' : '✗'}`);
      if (!ok) failures.push(`[基线] ${label}：未破坏副本必须通过，实际退出码 ${res.status}\n${tail(res)}`);
    }
  }

  for (let i = 0; i < scenarios.length; i++) {
    if (ONLY && !ONLY.has(i + 1)) continue;
    ran++;
    const sc = scenarios[i];
    const dir = copyRepo();
    tempDirs.push(dir);
    try {
      sc.sabotage(dir);
    } catch (e) {
      failures.push(`[${i + 1}/${scenarios.length}] ${sc.name}：构造破坏失败 —— ${e.message}`);
      continue;
    }
    const res = run(dir, sc.args);
    const red = res.status !== 0;
    const keywordHit = sc.expect.test(textOf(res));
    const passed = red && keywordHit;
    console.log(`  [${i + 1}/${scenarios.length}] ${sc.name} → 退出码 ${res.status}`
      + ` ${passed ? '✓' : '✗'}${red ? reason(res) : ''}${red && !keywordHit ? '（输出未命中关键字 ' + sc.expect + '）' : ''}`);
    if (!passed) {
      failures.push(`[${i + 1}/${scenarios.length}] ${sc.name}：期望「${sc.expected}」且输出命中 ${sc.expect}，`
        + `实际退出码 ${res.status}${red ? '' : '（未变红）'}\n${tail(res)}`);
    }
  }
} finally {
  for (const dir of tempDirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch (_) { /* 临时目录清理失败不影响结论 */ }
  }
}

if (failures.length) {
  console.error(`\n❌ 门禁牙齿自测失败：${failures.length} 项未达预期（含正面基线）`);
  failures.forEach(f => console.error('  - ' + f));
  process.exit(1);
}
console.log(`\n✅ 门禁牙齿自测通过：正面基线 ${SKIP_BASELINE ? '已跳过' : `${BASELINE.length}/${BASELINE.length} 全绿`}，`
  + `${ran}/${scenarios.length} 种人为破坏均被对应门禁以非 0 拦截且输出命中关键字${ONLY ? '（--only 子集）' : ''}`);
