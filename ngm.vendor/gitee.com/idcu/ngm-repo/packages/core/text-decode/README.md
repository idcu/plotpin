# @idcu/core-text-decode

字节 → 文本：BOM 探测 + UTF-8 / UTF-16 / GBK 回落，零依赖。把"到底用了哪种编码、是不是回落来的"变成返回值，而不是日志里的一句猜测。

## 入口

- ESM：`src/index.mjs`
- CJS：`src/index.cjs`（同一份 `src/core.js` 实现）
- 经典脚本：`src/core.js`（挂载 `globalThis.__idcuTextDecode`）

## API

| 函数 | 说明 |
|---|---|
| `decodeText(bytes, options?)` | → `{text, encoding, fallback, bom}` |
| `detectBom(bytes)` | 头部 BOM → `{encoding, length}`；无则 `null` |
| `asU8(bytes)` | `Uint8Array` / `ArrayBuffer` / 带偏移视图 / 普通数组 → `Uint8Array` |
| `BOMS` | 支持的三条 BOM（UTF-8 / UTF-16LE / UTF-16BE） |

```js
import { decodeText, detectBom } from '@idcu/core-text-decode';

decodeText(csvBytes);            // { text: '姓名,工时', encoding: 'utf-8', fallback: false, bom: 'utf-8' }
decodeText(gbkBytes);            // { text: '姓名,工时', encoding: 'gbk', fallback: true, bom: '' }
decodeText(bytes, { encodings: [] });  // 禁止回落：走非严格 UTF-8，fallback 仍为 true
detectBom(bytes);                // { encoding: 'utf-16le', length: 2 }
```

## 判定顺序

1. **BOM 优先**：UTF-8 BOM 剥离 3 字节后按 UTF-8 解；UTF-16LE/BE 的 BOM 整段交给 `TextDecoder`（它会自己吞掉 BOM）。
2. 无 BOM：用 `fatal: true` 严格试 UTF-8，成功即 `fallback: false`。
3. 失败：按 `options.encodings`（默认 `['gbk']`）逐个试，取第一个可用者，标记 `fallback: true`。
4. 全部失败：用非严格 UTF-8 兜底出文本（替换字符），仍标记 `fallback: true`。

`fallback: true` 的语义是"这不是 UTF-8，可能已经解错了"——**由调用方决定提示、拒绝还是继续**，本模块不替你决定。

## 平台能力注入

默认取 `globalThis.TextDecoder`。需要固定行为（测试、受限运行时、无 ICU 环境）时：

```js
decodeText(bytes, { TextDecoder: MyDecoder });
```

`MyDecoder` 是构造器形状（`new TextDecoder(label, { fatal })`）。两者都缺失时抛明确错误，而不是静默返回空串。

## 限制

- 不做编码**猜测**（没有 chardet 统计），只做 BOM + 严格 UTF-8 + 候选列表。乱码风险由 `fallback` 标记暴露给上层。
- 不支持 UTF-32、EBCDIC 等；需要时通过 `encodings` 传入运行时支持的标签。
- 不处理流式/分块解码，一次性输入整段字节。

来源（MIT）：qforge `js/utils/helpers.js` 的 `decodeText`（判定顺序、返回值形状与 GBK 回落语义不变）；plotpin `js/common/pdf-read.js` 里同款 BOM/GBK 判定。
