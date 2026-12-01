import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import unitsDefault, { KB, MB, GB, BYTE_PRESETS, formatBytes, formatDuration } from '../src/index.mjs';

const require = createRequire(import.meta.url);
const cjs = require('../src/index.cjs');

test('ESM / CJS 双入口结果一致', () => {
  for (const n of [0, 1, 512, 1024, 1536, MB, 5 * MB + 123, GB * 2]) {
    assert.equal(cjs.formatBytes(n), formatBytes(n));
    assert.equal(cjs.formatBytes(n, 'precise'), formatBytes(n, 'precise'));
  }
  assert.equal(cjs.formatDuration(61000), formatDuration(61000));
  assert.equal(unitsDefault.formatBytes, formatBytes);
  assert.equal(KB, 1024);
  assert.equal(MB, 1024 * 1024);
  assert.equal(GB, 1024 * 1024 * 1024);
});

test('compact 预设复刻 qforge Helpers.formatBytes', () => {
  assert.equal(formatBytes(0, 'compact'), '0 B');
  assert.equal(formatBytes(999, 'compact'), '999 B');
  assert.equal(formatBytes(1536, 'compact'), '2 KB', 'KB 不保留小数');
  assert.equal(formatBytes(MB, 'compact'), '1.0 MB');
  assert.equal(formatBytes(GB, 'compact'), '1024.0 MB', 'maxUnit=MB 时不出现 GB');
  assert.equal(formatBytes(NaN, 'compact'), '0 B', 'qforge 对非有限值按 0 处理');
});

test('precise 预设复刻 plotpin formatBytes', () => {
  assert.equal(formatBytes(1536, 'precise'), '1.5 KB');
  assert.equal(formatBytes(MB, 'precise'), '1.00 MB');
  assert.equal(formatBytes(GB * 1.5, 'precise'), '1.50 GB');
  assert.equal(formatBytes(NaN, 'precise'), '-');
  assert.equal(formatBytes(-1, 'precise'), '-1 B', '负数落在 <1024 分支（沿用上游）');
});

test('slim 预设复刻 pivoise ir-gc.js formatBytes', () => {
  assert.equal(formatBytes(0, 'slim'), '0 B');
  assert.equal(formatBytes(1536, 'slim'), '1.5 KB');
  assert.equal(formatBytes(MB * 2, 'slim'), '2.0 MB');
  assert.equal(formatBytes(GB, 'slim'), '1024.0 MB');
});

test('默认预设与显式覆盖', () => {
  assert.equal(formatBytes(1536), formatBytes(1536, 'compact'));
  assert.equal(formatBytes(1536, { preset: 'precise', kbDigits: 0 }), '2 KB');
  assert.equal(formatBytes(1536, { maxUnit: 'GB', kbDigits: 3 }), '1.500 KB');
  assert.equal(formatBytes(NaN, { invalid: '未知' }), '未知');
  assert.equal(formatBytes('2048'), '2 KB', '字符串入参按数字解析');
  assert.ok(BYTE_PRESETS.compact && BYTE_PRESETS.precise && BYTE_PRESETS.slim);
});

test('阈值边界：1023/1024 与 MB/GB 交界', () => {
  assert.equal(formatBytes(1023, 'precise'), '1023 B');
  assert.equal(formatBytes(1024, 'precise'), '1.0 KB');
  assert.equal(formatBytes(MB - 1, 'precise'), '1024.0 KB');
  assert.equal(formatBytes(MB, 'precise'), '1.00 MB');
  assert.equal(formatBytes(GB, 'precise'), '1.00 GB');
});

test('formatDuration 默认 mm:ss', () => {
  assert.equal(formatDuration(0), '00:00');
  assert.equal(formatDuration(1000), '00:01');
  assert.equal(formatDuration(61000), '01:01');
  assert.equal(formatDuration(59 * 60000), '59:00');
  assert.equal(formatDuration(3600000), '60:00', '未开 hours 时不出现小时位');
  assert.equal(formatDuration(-5), '00:00');
  assert.equal(formatDuration(null), '00:00');
});

test('formatDuration 开启 hours 后带小时位', () => {
  assert.equal(formatDuration(3600000, { hours: true }), '1:00:00');
  assert.equal(formatDuration(3661000, { hours: true }), '1:01:01');
  assert.equal(formatDuration(61000, { hours: true }), '01:01', '不足 1 小时仍用 mm:ss');
  assert.equal(formatDuration(59 * 60000, { hours: true }), '59:00');
});
