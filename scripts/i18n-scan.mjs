/**
 * i18n-scan.mjs —— 中英文案覆盖率可复跑扫描器（B-14 / D-11）
 *
 * 口径（实测，非估算）：
 * 1) 只扫 js/**\/*.js 的字符串字面量（单引号 / 双引号 / 模板串），**按出现次数计数**：
 *    同一句中文在 N 个位置出现就计 N 次；注释、标识符与 i18n 字典文件本身不计入。
 *    （按值去重会让「一处翻译、多处硬编码」被合并成一条，覆盖率虚高。）
 * 2) 「走翻译入口」= 字面量是 L(...) / I18N.p(...) / I18N.fmt(...) 的第一个实参，
 *    或直接作为 toast / commitChange / openModal / showConfirm / collabNotifyThrottled 的
 *    文案实参（这些 UI sink 在运行时统一调用 L()）。包裹判定**逐次**进行，不做「同值取或」。
 * 3) 「硬编码中文」= 含 CJK 的字面量中，未被上述入口包裹的部分（按出现次数）。
 * 4) 「已字典化」= 走翻译入口的中文 key 且存在于 I18N.phrases 或 I18N.templates；
 *    「缺口」= 走入口但字典未收录（英文界面会回退中文）。含 `${...}` 的复合模板串是
 *    句子拼接壳（内部片段已走 L()），不是可登记的整句 key，不计为缺口。
 * 5) 覆盖率 = 已字典化 / (已字典化 + 缺口 + 硬编码)，分母全部为出现次数。
 * 6) 模板内中文（D-15）：含 `${...}` 的模板串按静态片段拆分，HTML 标签只取文本节点
 *    以及 title / aria-label / placeholder / alt 的属性值；这些片段与普通字面量一样
 *    进入覆盖率分母。UI 文件里「模板内、未走翻译入口、不在显式白名单」的片段由
 *    `templateCopy` 单独计数，门槛为 0（新增硬编码中文会被立即拦截）。
 *    白名单 `TEMPLATE_ALLOW` 只允许语言选项的母语自称「中文」（`English` 为英文 UI 的母语名，
 *    切换目标语言必须能被使用者自识别），不是批量豁免旧文案的入口。模板是否走翻译入口
 *    按整条模板串的包裹状态继承到它的静态片段，避免把已翻译的复合句误判为硬编码。
 *
 * D-11「UI 文案硬编码 ≤20」的可复算定义（与体积预算互斥后的口径修正，见
 * CHANGELOG.internal.md 与 docs/testing.md）：
 * - UI 文件 = js/core/app.js、js/core/interaction.js、js/features/*.js；
 * - 适配器/格式模块 io-import.js、io-export.js、io-table.js、io-fields.js、
 *   plugins.js、rules.js 的文案属于数据标签/诊断信息，按计划风险条款单列统计并豁免；
 * - 排除 HTML/CSS 标记模板（含 `<`、`>` 或换行）与含 `${...}` 的复合模板壳（不是文案字面量）；
 * - 只统计「未字典化」的 UI 文案；已在字典但尚未接入 L() 的条目单列为 `uiInDict`。
 * 门槛（--check）：总覆盖率 ≥40%、缺口 ≤10、UI 文案硬编码 ≤20、模板内 UI 文案 0。
 *
 * 用法：node scripts/i18n-scan.mjs [--json|--check]
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import vm from 'node:vm';
import { walkFiles } from './lib/fs-utils.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const HAN = /[\u4e00-\u9fff]/;
const ADAPTER_FILES = new Set([
  'js/features/io-import.js',
  'js/features/io-export.js',
  'js/features/io-table.js',
  'js/features/io-fields.js',
  'js/features/plugins.js',
  'js/features/rules.js'
]);

/** 正则字面量允许出现的粗略判据：前一个非空白字符是运算符/分隔符，而不是标识符或右括号。 */
function regexAllowed(prev) {
  if (!prev) return true;
  return /[([{,;:!&|?+\-*%^~<>=]/.test(prev);
}
/**
 * 逐字符扫描：跳过注释与正则字面量，收集字符串/模板字面量与其起始偏移。
 * E4：模板 `${...}` 内的字符串递归扫描并单独计数（旧实现直接丢弃，硬编码可绕过）；
 *     正则字面量按词法跳过，`/["']/` 不再被误当成字符串起点。
 */
function literalsOf(src) {
  const out = [];
  function scan(startAt, stopAtBrace, depth) {
    let i = startAt;
    let state = 'code';
    let prev = '';
    while (i < src.length) {
      const ch = src[i];
      const nx = src[i + 1];
      if (state === 'line') {
        if (ch === '\n') state = 'code';
        i++;
        continue;
      }
      if (state === 'block') {
        if (ch === '*' && nx === '/') { state = 'code'; i += 2; continue; }
        i++;
        continue;
      }
      if (ch === '/' && nx === '/') { state = 'line'; i += 2; continue; }
      if (ch === '/' && nx === '*') { state = 'block'; i += 2; continue; }
      if (ch === '\'' || ch === '"') {
        const quote = ch;
        const start = i;
        i++;
        let value = '';
        while (i < src.length) {
          const c = src[i];
          if (c === '\\') { value += c + (src[i + 1] || ''); i += 2; continue; }
          if (c === quote) { i++; break; }
          value += c;
          i++;
        }
        out.push({ value, start, template: false });
        prev = '"';
        continue;
      }
      if (ch === '`') {
        const start = i;
        i++;
        let value = '';
        while (i < src.length) {
          const c = src[i];
          if (c === '\\') { value += c + (src[i + 1] || ''); i += 2; continue; }
          if (c === '`') { i++; break; }
          if (c === '$' && src[i + 1] === '{') {
            value += '${...}';
            i = scan(i + 2, true, depth + 1);
            continue;
          }
          value += c;
          i++;
        }
        out.push({ value, start, template: true });
        prev = '`';
        continue;
      }
      if (ch === '/' && depth < 50 && regexAllowed(prev)) {
        /* 正则：跳过字符类内的 `/`，末尾 flags 一并跳过 */
        let j = i + 1, inClass = false, closed = false;
        while (j < src.length) {
          const c = src[j];
          if (c === '\\') { j += 2; continue; }
          if (c === '[') inClass = true;
          else if (c === ']') inClass = false;
          else if (c === '/' && !inClass) { closed = true; break; }
          else if (c === '\n') break;
          j++;
        }
        if (closed) {
          j++;
          while (/[a-z]/i.test(src[j] || '')) j++;
          i = j;
          prev = '/';
          continue;
        }
      }
      if (ch === '}' && stopAtBrace) return i + 1;
      if (!/\s/.test(ch)) prev = ch;
      i++;
    }
    return i;
  }
  scan(0, false, 0);
  return out;
}

/** 跳到字符串字面量结尾（i 指向引号之后） */
function skipQuoted(raw, i, quote) {
  i++;
  while (i < raw.length) {
    if (raw[i] === '\\') { i += 2; continue; }
    if (raw[i] === quote) return i + 1;
    i++;
  }
  return i;
}

/** 跳到嵌套模板串结尾（i 指向反引号之后） */
function skipNestedTemplate(raw, i) {
  i++;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '\\') { i += 2; continue; }
    if (ch === '`') return i + 1;
    if (ch === '$' && raw[i + 1] === '{') { i = skipTemplateExpr(raw, i + 2); continue; }
    i++;
  }
  return i;
}

/** 跳过 `${ ... }` 表达式（i 指向 `{` 之后），正确处理嵌套字符串/模板/注释/大括号 */
function skipTemplateExpr(raw, i) {
  let depth = 1;
  while (i < raw.length && depth) {
    const ch = raw[i];
    if (ch === '\'' || ch === '"') { i = skipQuoted(raw, i, ch); continue; }
    if (ch === '`') { i = skipNestedTemplate(raw, i); continue; }
    if (ch === '/' && raw[i + 1] === '/') { while (i < raw.length && raw[i] !== '\n') i++; continue; }
    if (ch === '/' && raw[i + 1] === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    i++;
  }
  return i;
}

/** 把模板串拆成静态片段（丢弃 `${...}` 内容） */
function templateSegments(raw) {
  const out = [];
  let cur = '';
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '\\') { cur += ch + (raw[i + 1] || ''); i += 2; continue; }
    if (ch === '$' && raw[i + 1] === '{') {
      if (cur) out.push(cur);
      cur = '';
      i = skipTemplateExpr(raw, i + 2);
      continue;
    }
    cur += ch;
    i++;
  }
  if (cur) out.push(cur);
  return out;
}

/** 从静态片段取出可见文案：文本节点 + title/aria-label/placeholder/alt 属性值（单双引号都认） */
function templateTexts(seg) {
  const out = [];
  for (const m of seg.matchAll(/(?:title|aria-label|placeholder|alt)=(?:"([^"]*)"|'([^']*)')/g)) {
    const t = (m[1] ?? m[2] ?? '').trim();
    if (HAN.test(t)) out.push(t);
  }
  const text = seg
    .replace(/[a-zA-Z-]+=(?:"[^"]*"|'[^']*')/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/<[^>]*$/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/^[<>]+|[<>]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (HAN.test(text)) out.push(text);
  return out;
}
/** G-02：`\uXXXX` 中文按真实字符参与 HAN 判定与字典查找，避免转义绕过扫描。 */
const unescapeUnicode = s => String(s).replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

const TRANSLATED_CALL = /(?:\bL|\bI18N\.p|\bI18N\.t|\bI18N\.fmt|\bI18N\.tpl|\btoast|\bcommitChange|\bopenModal|\bshowConfirm|\bcollabNotifyThrottled)\s*\(\s*$/;
const SINK_HEAD = /(?:\bL|\bI18N\.p|\bI18N\.t|\bI18N\.fmt|\btoast|\bcommitChange|\bopenModal|\bshowConfirm|\bcollabNotifyThrottled)\s*$/;
/** 找到包住 pos 的最内层未闭合左括号（遇到语句边界就放弃）。 */
function enclosingParen(src, pos, limit = 200) {
  let depth = 0;
  for (let i = pos - 1; i >= 0 && pos - 1 - i < limit; i--) {
    const ch = src[i];
    if (ch === ')') depth++;
    else if (ch === '(') {
      if (!depth) return i;
      depth--;
    } else if (ch === ';' || ch === '{' || ch === '}') break;
  }
  return -1;
}
/** toast(x?'已交付':'已取消交付')、commitChange(all?'…':'…') 的分支同样进入 L()：
    只有“字面量直接位于 sink 调用的实参内、且前面出现过 ?”才算包裹，避免把字符串拼接片段误判为已翻译。 */
function wrappedInSinkTernary(src, pos) {
  const open = enclosingParen(src, pos);
  if (open < 0 || !SINK_HEAD.test(src.slice(Math.max(0, open - 40), open))) return false;
  return /\?[^?]*$/.test(src.slice(open + 1, pos));
}
const files = walkFiles(join(root, 'js'), { ext: '.js' }).filter(f => !f.endsWith(join('js', 'common', 'i18n.js')));
/* 逐次记录，不按值合并：同一句在几处出现就记几条，wrapped 也只对当次出现生效。 */
const occurrences = [];
for (const f of files) {
  const src = readFileSync(f, 'utf8');
  const rel = relative(root, f).replace(/\\/g, '/');
  for (const lit of literalsOf(src)) {
    const val = unescapeUnicode(lit.value);
    if (!HAN.test(val)) continue;
    const pre = src.slice(Math.max(0, lit.start - 40), lit.start);
    const wrapped = TRANSLATED_CALL.test(pre) || wrappedInSinkTernary(src, lit.start);
    /* 含 ${...} 的模板串：不把整个壳当作一条文案，改按其静态片段逐段统计 */
    if (val.includes('${')) {
      for (const seg of templateSegments(val)) {
        for (const text of templateTexts(seg)) {
          occurrences.push({ value: text, wrapped, template: true, file: rel });
        }
      }
      continue;
    }
    /* 静态 HTML 模板串 / 普通字符串里的标记片段：只取文本节点与可读属性，
       避免「<b>删除</b>」这类含 < > 的字面量被 markup 过滤掉（G-02）。 */
    if (/[<>]/.test(val)) {
      for (const text of templateTexts(val)) {
        occurrences.push({ value: text, wrapped, template: lit.template, file: rel });
      }
      continue;
    }
    occurrences.push({ value: val, wrapped, template: false, file: rel });
  }
}

/* 运行时读取字典条目数（不靠正则数 JSON） */
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(readFileSync(join(root, 'js', 'common', 'i18n.js'), 'utf8'), sandbox);
const I18N = sandbox.I18N;
const phrases = Object.keys(I18N.phrases || {});
const templates = Object.keys(I18N.templates || {});
const dictZh = Object.keys((I18N.dict && I18N.dict.zh) || {});
const inDict = value => (I18N.phrases && I18N.phrases[value] !== undefined) || (I18N.templates && I18N.templates[value] !== undefined);

const all = occurrences;
const wrapped = all.filter(r => r.wrapped);
const hardcoded = all.filter(r => !r.wrapped);
const composite = value => value.includes('${');
const markup = value => /[<>\n]/.test(value);
const covered = wrapped.filter(r => inDict(r.value));
const missing = wrapped.filter(r => !inDict(r.value) && !composite(r.value));
const hardcodedCovered = hardcoded.filter(r => inDict(r.value));
const hardcodedUncovered = hardcoded.filter(r => !inDict(r.value));
const isUiFile = f => f === 'js/core/app.js' || f === 'js/core/interaction.js'
  || (f.startsWith('js/features/') && !ADAPTER_FILES.has(f));
const uiRecord = r => isUiFile(r.file);
/* 语言选项按母语自称展示；这是唯一允许的模板内文案，新增条目必须走字典而不是白名单 */
const TEMPLATE_ALLOW = new Set(['中文']);
const allowedTemplate = r => r.template && TEMPLATE_ALLOW.has(r.value);
const uiCopyAll = hardcodedUncovered.filter(r => uiRecord(r) && !markup(r.value) && !composite(r.value));
const templateCopy = uiCopyAll.filter(r => r.template && !TEMPLATE_ALLOW.has(r.value));
const templateAllowed = uiCopyAll.filter(allowedTemplate);
const uiCopy = uiCopyAll.filter(r => !allowedTemplate(r));
const uiInDict = hardcodedCovered.filter(r => uiRecord(r) && !markup(r.value) && !composite(r.value));
const total = covered.length + missing.length + hardcoded.length;
const uiByFile = {};
for (const r of uiCopy) {
  uiByFile[r.file] = (uiByFile[r.file] || 0) + 1;
}
const hardcodedByFile = Object.entries(hardcoded.reduce((acc, r) => {
  acc[r.file] = (acc[r.file] || 0) + 1;
  return acc;
}, {})).sort((a, b) => b[1] - a[1]);
/** 展示用去重：同一句只列一次，但仍带上全部出现文件，便于定位重复副本 */
const uniqueByValue = list => {
  const m = new Map();
  for (const r of list) {
    const rec = m.get(r.value) || { text: r.value, files: new Set() };
    rec.files.add(r.file);
    m.set(r.value, rec);
  }
  return Array.from(m.values()).map(r => ({ text: r.text, files: Array.from(r.files) }));
};

const report = {
  files: files.length,
  occurrences: all.length,
  uniqueValues: new Set(all.map(r => r.value)).size,
  wrapped: wrapped.length,
  hardcoded: hardcoded.length,
  hardcodedInDict: hardcodedCovered.length,
  hardcodedUncovered: hardcodedUncovered.length,
  covered: covered.length,
  missing: missing.length,
  uiCopy: uiCopy.length,
  templateCopy: templateCopy.length,
  templateAllowed: [...new Set(templateAllowed.map(r => r.value))],
  uiInDict: uiInDict.length,
  uiByFile: Object.entries(uiByFile).sort((a, b) => b[1] - a[1]),
  phrases: phrases.length,
  templates: templates.length,
  dictZh: dictZh.length,
  coveragePct: total ? Math.round((covered.length / total) * 10000) / 100 : 0,
  hardcodedTop: uniqueByValue(hardcoded).slice(0, 30),
  uiCopyTop: uniqueByValue(uiCopy).slice(0, 50),
  uiInDictTop: uniqueByValue(uiInDict).slice(0, 200),
  missingTop: uniqueByValue(missing).slice(0, 30),
  missingByValue: Object.entries(missing.reduce((acc, r) => {
    acc[r.value] = (acc[r.value] || 0) + 1;
    return acc;
  }, {})).sort((a, b) => b[1] - a[1]),
  hardcodedInDictTop: uniqueByValue(hardcodedCovered).slice(0, 300),
  hardcodedByFile
};

/* uiInDict：已字典化但硬编码在 UI 里的出现次数（棘轮）。旧口径按值去重 + wrapped 取或会把它藏起来，
   这里冻结当前存量；只允许下降，修一处改小一次，禁止上调。 */
/* E4：词法器修复后开始统计模板 `${}` 内的字面量，暴露出 props/parking/catalog 里
   「先定义中文标签表、使用时才 L(标签)」的既有存量（150 处）。这是一次性真实基线校正，
   不是放宽标准：缺口、UI 硬编码、模板内文案三条阈值不变，uiInDict 此后只降不升。 */
const LIMITS = { coverage: 40, missing: 10, uiCopy: 20, uiInDict: 150 };
const fails = [];
if (report.coveragePct < LIMITS.coverage) fails.push(`覆盖率 ${report.coveragePct}% < ${LIMITS.coverage}%`);
if (report.missing > LIMITS.missing) fails.push(`缺口 ${report.missing} > ${LIMITS.missing}`);
if (report.uiCopy > LIMITS.uiCopy) fails.push(`UI 文案硬编码 ${report.uiCopy} > ${LIMITS.uiCopy}`);
if (report.uiInDict > LIMITS.uiInDict) fails.push(`已字典化但未接入 L() 的 UI 文案 ${report.uiInDict} > ${LIMITS.uiInDict}（禁止重复硬编码）`);
if (report.templateCopy > 0) fails.push(`模板内 UI 文案 ${report.templateCopy} > 0（新增硬编码模板中文必须接入 L() 或字典）`);

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ ...report, limits: LIMITS, ok: fails.length === 0, fails }, null, 2));
} else {
  console.log(`i18n 扫描（${report.files} 个业务脚本，字典文件除外）`);
  console.log(`字面量出现次数：${report.occurrences}（去重值 ${report.uniqueValues}；覆盖率按出现次数计）`);
  console.log(`走翻译入口：${report.wrapped}（已字典化 ${report.covered} / 缺口 ${report.missing}）`);
  console.log(`未走翻译入口的硬编码中文：${report.hardcoded}（其中未字典化 ${report.hardcodedUncovered}）`);
  console.log(`UI 文案硬编码：${report.uiCopy}（已字典待接入 ${report.uiInDict}）`);
  console.log(`模板内 UI 文案：${report.templateCopy}（白名单 ${report.templateAllowed.length}${report.templateAllowed.length ? '：' + report.templateAllowed.join('、') : ''}）`);
  report.uiByFile.forEach(([f, n]) => console.log(`  - ${f}: ${n}`));
  console.log(`字典：PHRASES ${report.phrases} 条 / TEMPLATES ${report.templates} 条 / DICT.zh ${report.dictZh} 键`);
  console.log(`覆盖率：${report.coveragePct}%（口径见文件头）`);
  if (report.hardcodedTop.length) {
    console.log('硬编码样例：');
    report.hardcodedTop.slice(0, 10).forEach(r => console.log(`  - ${r.text}  (${r.files.join(', ')})`));
  }
}

/* 门禁判定必须放在 --json 分支之外：旧实现把它嵌在 else 里，导致
   `i18n-scan.mjs --json --check` 即使 fails 非空也退 0（静默通过）。 */
if (process.argv.includes('--check')) {
  if (fails.length) {
    /* JSON 模式下 stdout 只放报告，失败摘要走 stderr，避免污染机器可读输出 */
    if (process.argv.includes('--json')) console.error(`❌ i18n 门禁未通过：${fails.join('；')}`);
    else console.log(`❌ i18n 门禁未通过：${fails.join('；')}`);
    process.exitCode = 1;
  } else if (!process.argv.includes('--json')) {
    console.log(`✅ i18n 门禁通过：覆盖率 ${report.coveragePct}% ≥ ${LIMITS.coverage}%，缺口 ${report.missing} ≤ ${LIMITS.missing}，UI 文案硬编码 ${report.uiCopy} ≤ ${LIMITS.uiCopy}，已字典待接入 ${report.uiInDict} ≤ ${LIMITS.uiInDict}，模板内 UI 文案 ${report.templateCopy} = 0`);
  }
}
