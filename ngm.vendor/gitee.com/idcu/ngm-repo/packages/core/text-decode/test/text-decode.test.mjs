import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import textDecodeDefault, { detectBom, decodeText, asU8, BOMS } from '../src/index.mjs';

const require = createRequire(import.meta.url);
const cjs = require('../src/index.cjs');

const u8 = (...xs) => new Uint8Array(xs);
const utf8 = (s) => new Uint8Array(Buffer.from(s, 'utf8'));

/* 假解码器：把"用了哪个编码、收到哪些字节"变成可断言的事实，不依赖运行时 ICU */
class FakeDecoder {
  constructor(label, opts) {
    this.label = String(label || '').toLowerCase();
    this.fatal = !!(opts && opts.fatal);
  }
  decode(bytes) {
    const list = Array.from(bytes);
    if (this.label === 'utf-8') {
      if (this.fatal) {
        for (const b of bytes) if (b > 0x7f) throw new TypeError('非法 UTF-8');
      }
      return 'utf8:' + list.join(',');
    }
    if (this.label === 'gbk') return 'gbk:' + list.join(',');
    throw new RangeError('不支持的编码：' + this.label);
  }
}

test('ESM / CJS 双入口结果一致', () => {
  const bytes = utf8('中文混合 ascii');
  assert.deepEqual(cjs.decodeText(bytes), decodeText(bytes));
  assert.deepEqual(cjs.detectBom(u8(0xEF, 0xBB, 0xBF, 0x41)), detectBom(u8(0xEF, 0xBB, 0xBF, 0x41)));
  assert.equal(textDecodeDefault.decodeText, decodeText);
  assert.equal(BOMS.length, 3);
});

test('detectBom 识别三种 BOM，其余返回 null', () => {
  assert.deepEqual(detectBom(u8(0xEF, 0xBB, 0xBF, 0x41)), { encoding: 'utf-8', length: 3 });
  assert.deepEqual(detectBom(u8(0xFF, 0xFE, 0x41, 0x00)), { encoding: 'utf-16le', length: 2 });
  assert.deepEqual(detectBom(u8(0xFE, 0xFF, 0x00, 0x41)), { encoding: 'utf-16be', length: 2 });
  assert.equal(detectBom(u8(0x41, 0x42)), null);
  assert.equal(detectBom(u8(0xEF, 0xBB)), null, '不完整 BOM 不算');
  assert.equal(detectBom(null), null);
});

test('UTF-8 BOM 被剥离，正文不变', () => {
  const body = utf8('姓名,工时');
  const withBom = new Uint8Array(3 + body.length);
  withBom.set([0xEF, 0xBB, 0xBF], 0);
  withBom.set(body, 3);
  const r = decodeText(withBom);
  assert.equal(r.text, '姓名,工时');
  assert.equal(r.encoding, 'utf-8');
  assert.equal(r.bom, 'utf-8');
  assert.equal(r.fallback, false);
});

test('UTF-16LE / BE BOM 走整段解码', () => {
  const le = u8(0xFF, 0xFE, 0x68, 0x00, 0x69, 0x00);
  const rLe = decodeText(le);
  assert.equal(rLe.text, 'hi');
  assert.equal(rLe.encoding, 'utf-16le');
  assert.equal(rLe.bom, 'utf-16le');
  assert.equal(rLe.fallback, true, '非 UTF-8 都算回落，由调用方决定是否提示');

  const be = u8(0xFE, 0xFF, 0x00, 0x68, 0x00, 0x69);
  const rBe = decodeText(be);
  assert.equal(rBe.text, 'hi');
  assert.equal(rBe.encoding, 'utf-16be');
});

test('合法 UTF-8 直接返回，不回落', () => {
  const r = decodeText(utf8('plain ascii text'), { TextDecoder: FakeDecoder });
  assert.equal(r.encoding, 'utf-8');
  assert.equal(r.fallback, false);
  assert.match(r.text, /^utf8:/);
});

test('非法 UTF-8：按候选顺序回落到 gbk', () => {
  const bytes = u8(0xB0, 0xA1, 0xB2, 0xE2);
  const r = decodeText(bytes, { TextDecoder: FakeDecoder });
  assert.equal(r.encoding, 'gbk');
  assert.equal(r.fallback, true);
  assert.equal(r.text, 'gbk:176,161,178,226');
  assert.equal(r.bom, '');
});

test('encodings: [] 时禁止回落，用非严格 UTF-8 兜底并标记回落', () => {
  const bytes = u8(0xB0, 0xA1);
  const r = decodeText(bytes, { TextDecoder: FakeDecoder, encodings: [] });
  assert.equal(r.encoding, 'utf-8');
  assert.equal(r.fallback, true);
  assert.equal(r.text, 'utf8:176,161');
});

test('候选编码不被运行时支持时继续下一个', () => {
  const bytes = u8(0xB0, 0xA1);
  const r = decodeText(bytes, { TextDecoder: FakeDecoder, encodings: ['big5', 'gbk'] });
  assert.equal(r.encoding, 'gbk');
  assert.equal(r.fallback, true);
});

test('asU8 接受 ArrayBuffer、带偏移视图与普通数组', () => {
  assert.deepEqual(Array.from(asU8(u8(1, 2, 3))), [1, 2, 3]);
  assert.deepEqual(Array.from(asU8(u8(1, 2, 3).buffer)), [1, 2, 3]);
  assert.deepEqual(Array.from(asU8([1, 2])), [1, 2]);
  assert.equal(asU8(null).length, 0);

  const backing = u8(0xFF, 0x41, 0x42, 0xFF);
  const view = new Uint8Array(backing.buffer, 1, 2);
  assert.equal(decodeText(view).text, 'AB', '必须尊重 byteOffset/byteLength');
});
