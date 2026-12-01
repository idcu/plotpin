# @idcu/core-units

字节数与时长的人类可读格式化，零依赖。三个上游项目各有一份 `formatBytes`，位数与最大单位互不相同；本模块把差异收进**预设**，让"统一实现"不必改掉用户已经见过的文案。

## 入口

- ESM：`src/index.mjs`
- CJS：`src/index.cjs`（同一份 `src/core.js` 实现）
- 经典脚本：`src/core.js`（挂载 `globalThis.__idcuUnits`）

## API

| 函数 | 说明 |
|---|---|
| `formatBytes(n, options?)` | 字节数 → `'1.5 KB'` / `'1.00 MB'`；`options` 为预设名或覆盖项 |
| `formatDuration(ms, options?)` | 毫秒 → `'mm:ss'`；`{hours:true}` 且 ≥1 小时 → `'h:mm:ss'` |
| `BYTE_PRESETS` | `compact` / `precise` / `slim` 三种预设 |
| `pickByteOptions(options)` | 预设名 + 覆盖项合并成最终选项（调试用） |

### 字节预设

| 预设 | KB 位 | MB 位 | 最大单位 | 非有限值 | 来源 |
|---|---|---|---|---|---|
| `compact`（默认） | 0 | 1 | MB | `0 B` | qforge `Helpers.formatBytes` |
| `precise` | 1 | 2 | GB | `-` | plotpin `formatBytes` |
| `slim` | 1 | 1 | MB | `0 B` | pivoise `scripts/ir-gc.js` |

```js
import { formatBytes, formatDuration } from '@idcu/core-units';

formatBytes(1536);                  // '2 KB'    （compact：KB 不保留小数）
formatBytes(1536, 'precise');       // '1.5 KB'
formatBytes(1536, 'slim');          // '1.5 KB'
formatBytes(3.5 * 1024 ** 3);       // '3584.0 MB'（compact 不出现 GB）
formatBytes(3.5 * 1024 ** 3, 'precise'); // '3.50 GB'
formatBytes(NaN, 'precise');        // '-'
formatBytes(2048, { kbDigits: 3 }); // '2.000 KB'

formatDuration(61000);              // '01:01'
formatDuration(3661000, { hours: true }); // '1:01:01'
```

覆盖项：`{ preset, maxUnit: 'MB'|'GB', kbDigits, mbDigits, gbDigits, invalid }`。

## 边界语义（与上游一致，别改）

- `0` 与负数落在 `< 1024` 分支：`'0 B'` / `'-1 B'`（上游两个项目就是这么显示的）。
- 只有**非有限值**（`NaN`、`Infinity`、非数字字符串）才走 `invalid`。
- `maxUnit: 'MB'` 表示"再大也折成 MB"（`1024.0 MB`），不是"超过就截断"。
- `formatDuration` 负值与非数字按 `0` 处理；未开 `hours` 时 1 小时显示 `60:00`。

## 限制

- 不做本地化（中文单位、"万/亿"等），需要时由调用方包一层。
- 不处理 `KiB/MiB` 的 IEC 文案；一律 `KB/MB/GB`。
- 不做数字千分位与金额格式——那是 `@idcu/core-util` 的 `fmtNum` / `fmtMoney`。

来源（MIT）：qforge `js/utils/helpers.js`（`formatBytes` / `formatDuration`）；plotpin `js/features/ui-panels.js` 的 `formatBytes`；pivoise `scripts/ir-gc.js` 的 `formatBytes`。
