/* pdf-read.js —— PDF 读取：容器解析委托 @idcu/format-pdf，内容流→绘图对象/底图语义留在本项目
 * 能力：
 *  - 对象/xref 扫描、FlateDecode 解压（浏览器 DecompressionStream，zlib/deflate-raw 双兜底）
 *  - 内容流算子：m/l/c/v/y/re/h/S/f/b/q/cm + 文本 BT..ET（Tj/TJ/Tm/Td/Tf）
 *  - 内嵌图像：DCTDecode 直接取 JPEG；FlateDecode 原始像素重组为 PNG（RGB/灰度，PNG 预测器）
 * 文本编码：BOM（UTF-8/UTF-16LE/BE）→ 严格 UTF-8 → GBK 严格解码；解不开的按条计数并跳过（不再整段丢中文）
 *   BOM/UTF-8 判定委托 @idcu/core-text-decode（encodings:[] 关掉它的宽松回落），
 *   GBK 仍用 fatal:true 严格解，保住「解不开返回 null 让调用方计 textErrors」的语义。
 * 不支持：嵌入字体 ToUnicode/CID 字形映射、CMYK/LZW、压缩对象流（CAD 打印 PDF 通常不涉及）
 * 坐标：PDF 点（1/72 英寸，Y 向上），输出已按 MediaBox 左下角归零，与内部世界坐标朝向一致 */
(function (global) {
  'use strict';

const __pdf=globalThis.__idcuPdf;
if(!__pdf) throw new Error('pdf-read.js：缺少 @idcu/format-pdf，请检查 index.html 脚本顺序');
const __textDecode=globalThis.__idcuTextDecode;
if(!__textDecode) throw new Error('pdf-read.js：缺少 @idcu/core-text-decode，请检查 index.html 脚本顺序');
const PT_TO_METER=__pdf.PT_TO_METER;
/* 读取上限：防止畸形/超大 PDF 与解压炸弹耗尽内存（测试可传入更小的 opt） */
const PDF_LIMITS=__pdf.PDF_LIMITS;

function binaryToBytes(s){ return __pdf.binaryToBytes(s); }

/* ---------------- Flate 解压（zlib 头优先，失败退 deflate-raw 去头） ---------------- */
/** 流式累计读取：一旦超过上限立即 cancel 并报错，避免「先完整展开再报错」（解压炸弹）。
 *  导出供自测用：可用无限流断言拉取块数，证明不是读完才判断。 */
async function readStreamCapped(stream, limit){
  const reader=stream.getReader();
  const chunks=[]; let total=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done) break;
      if(!value||!value.byteLength) continue;
      total+=value.byteLength;
      if(total>limit){
        try{ await reader.cancel(); }catch(_){}
        throw new Error('PDF 内嵌流解压后超过 '+(limit/1048576)+'MB 上限，疑似解压炸弹');
      }
      chunks.push(value);
    }
  }finally{
    try{ reader.releaseLock(); }catch(_){}
  }
  const out=new Uint8Array(total); let off=0;
  for(const c of chunks){ out.set(c,off); off+=c.byteLength; }
  return out;
}
async function inflate(bytes,opt){
  if(typeof DecompressionStream==='undefined') throw new Error('当前浏览器不支持 DecompressionStream，无法读取该 PDF');
  const limit=(opt&&Number(opt.maxInflateBytes)>0)?Number(opt.maxInflateBytes):PDF_LIMITS.maxInflateBytes;
  /* 压缩体积本身已超上限：不可能解出更小的可用结果，先拒再进解压器 */
  if(bytes.length>limit) throw new Error('PDF 内嵌流压缩体积超过 '+(limit/1048576)+'MB 上限，疑似解压炸弹');
  const tryStream=(data,format)=>
    readStreamCapped(new Blob([data]).stream().pipeThrough(new DecompressionStream(format)),limit);
  try{ return await tryStream(bytes,'deflate'); }catch(e){
    /* 超限是结论，不是编码不匹配：不再退 deflate-raw 重试，避免二次展开 */
    if(/解压炸弹|超过/.test(String(e&&e.message))) throw e;
    const raw=bytes.subarray(2,bytes.length-4);   /* 去 zlib 头与 adler32 */
    return tryStream(raw,'deflate-raw');
  }
}

/* ---------------- 字典小工具（委托模块） ---------------- */
function dictName(dict,name){ return __pdf.dictName(dict,name); }
function dictNumber(dict,name){ return __pdf.dictNumber(dict,name); }
/* /Name 后可能是直接字典，也可能是间接引用；数组同理。这里取内容字符串（内联）或解析引用 */
function dictRawBlock(dict,name){ return __pdf.dictRawBlock(dict,name); }

/* ---------------- 内容流词法分析 ---------------- */
function tokenizeContent(str){ return __pdf.tokenizeContent(str); }
/* 2x3 仿射矩阵 */
function mulCTM(m,cm){
  const [a,b,c,d,e,f]=m,[A,B,C,D,E,F]=cm;
  return [a*A+c*B, b*A+d*B, a*C+c*D, b*C+d*D, a*E+c*F+e, b*E+d*F+f];
}
const ID=[1,0,0,1,0,0];
function applyCTM(m,p){ return [m[0]*p[0]+m[2]*p[1]+m[4], m[1]*p[0]+m[3]*p[1]+m[5]]; }

/** PDF 字符串字节 → Unicode：BOM 优先，其次严格 UTF-8，最后 GBK 严格解码；解不开返回 null（由调用方计数并跳过）
 *  encodings:[] 让公共模块在 UTF-8 失败时不做宽松回落，从而把「解不开」的判断权留在这里：
 *  fallback=true 且无 BOM 就说明既不是 BOM 也不是合法 UTF-8，交给 GBK 严格解，失败才 null。 */
function decodePdfText(raw){
  if(!raw) return '';
  const b=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++) b[i]=raw.charCodeAt(i)&0xff;
  const r=__textDecode.decodeText(b,{encodings:[]});
  if(!r.fallback) return r.text;
  if(r.bom) return r.text;                                  /* UTF-16LE/BE：BOM 已定码 */
  try{ return new TextDecoder('gbk',{fatal:true}).decode(b); }
  catch(_){ return null; }
}
function looksLikeCidGarbage(s){
  if(!s) return true;
  let bad=0;
  for(let i=0;i<s.length;i++){
    const c=s.charCodeAt(i);
    if((c<32&&s[i]!=='\n'&&s[i]!=='\t'&&s[i]!=='\r')||c===0xFFFD) bad++;
  }
  /* 控制字符/替换字符超过 10% 才判为不可解码；中文不再因 ASCII 占比低被误杀 */
  return bad/s.length>0.1;
}

function interpretContent(str){
  const toks=tokenizeContent(str);
  const paths=[];
  const stack=[];
  const ctmStack=[];
  const textCTMs=[];            /* 每个 BT 块的当前 CTM（与 collectTJ 的块序一一对应） */
  let m=ID;
  let sub=null;                 /* {pts:[],closed:false} */
  let cur=null;
  let badOps=0;                 /* E2：参数缺失/非有限值的算子计数，跳过但不产 NaN 坐标 */
  const tx=p=>applyCTM(m,p);
  const begin=x=>{ if(!sub) sub={pts:[x],closed:false}; };
  const line=x=>{ if(sub) sub.pts.push(x); };
  const finish=(filled)=>{
    if(sub && sub.pts.length>=2){ paths.push({points:sub.pts,closed:!!(filled||sub.closed),filled:!!filled}); }
    sub=null;
  };
  for(let i=0;i<toks.length;i++){
    const tk=toks[i];
    if(tk.t!=='op'){ stack.push(tk); continue; }
    const op=tk.v, nums=()=>{ const a=[]; let k=stack.length;
      while(k>0 && stack[k-1].t==='num'){ a.unshift(stack[k-1].v); k--; } stack.length=k; return a; };
    /* E2：参数个数不足或含非有限值 → 整条算子跳过并计数，绝不让 NaN 进入坐标 */
    const take=(n)=>{ const a=nums(); if(a.length<n||a.some(v=>!Number.isFinite(v))){ badOps++; return null; } return a; };
    if(op==='q'){ ctmStack.push(m); }
    else if(op==='Q'){ m=ctmStack.pop()||ID; }
    else if(op==='cm'){ const a=take(6); if(a) m=mulCTM(m,a); }
    else if(op==='BT'){ textCTMs.push(m.slice()); }
    else if(op==='m'){ const a=take(2); finish(false); cur=a?tx(a):null; if(cur) begin(cur); }
    else if(op==='l'){ const a=take(2); if(a) line(tx(a)); }
    else if(op==='c'||op==='v'||op==='y'){
      const a=take(op==='c'?6:4); if(!a) continue; let P1,P2,P3;
      /* N-09：控制点先变换到设备空间，插值全程不再与原始用户坐标混用 */
      if(op==='c'){ P1=tx([a[0],a[1]]); P2=tx([a[2],a[3]]); P3=tx([a[4],a[5]]); }
      else if(op==='v'){ P1=cur; P2=tx([a[0],a[1]]); P3=tx([a[2],a[3]]); }
      else { P1=tx([a[0],a[1]]); P2=P1; P3=tx([a[2],a[3]]); }
      if(!sub||!cur) continue;
      const N=8;
      for(let k=1;k<=N;k++){
        const t=k/N, u=1-t;
        const x=u*u*u*cur[0]+3*u*u*t*P1[0]+3*u*t*t*P2[0]+t*t*t*P3[0];
        const y=u*u*u*cur[1]+3*u*u*t*P1[1]+3*u*t*t*P2[1]+t*t*t*P3[1];
        line([x,y]);
      }
      cur=P3;
    }
    else if(op==='re'){ const a=take(4); if(!a) continue; finish(false); const [x,y,w,h]=a;
      const q=[[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
      sub={pts:q.map(tx),closed:true}; cur=tx([x,y]); }
    else if(op==='h'){ if(sub){ sub.closed=true; cur=sub.pts[0]; } }
    else if(op==='S'||op==='s'){ finish(false); }
    else if(op==='f'||op==='F'||op==='f*'||op==='B'||op==='B*'||op==='b'||op==='b*'){ finish(true); }
    else if(op==='n'){ sub=null; }
    /* BT..ET 文本在 collectTJ 中单独扫描，主循环不处理栈上字符串 */
  }
  const tj=collectTJ(str,textCTMs);
  const texts=tj.texts;
  /* 去重近重复文本（Tj 与 TJ 可能提取到同一串） */
  const seen=new Set(); const finalTexts=[];
  for(const t of texts){
    const key=t.text+'@'+t.x.toFixed(1)+','+t.y.toFixed(1);
    if(seen.has(key)) continue; seen.add(key); finalTexts.push(t);
  }
  /* 合并过近的重复点（不同子路径拼接处的浮点缝隙） */
  const finalPaths=paths.map(p=>{
    const out=[p.points[0]];
    for(let k=1;k<p.points.length;k++){
      const q=p.points[k], last=out[out.length-1];
      if(Math.hypot(q[0]-last[0],q[1]-last[1])>0.01) out.push(q);
    }
    return {points:out,closed:p.closed,filled:p.filled};
  }).filter(p=>p.points.length>=2);
  return {paths:finalPaths,texts:finalTexts,undecoded:tj.undecoded,badOps:badOps+tj.badOps};
}
/* BT..ET 区间提取 Tj/TJ 文本（定位取最近 Tm/Td；N-09：文本原点再乘 BT 时的 CTM） */
function collectTJ(content,ctms){
  const out=[]; let undecoded=0; let badOps=0;
  const re2=/BT([\s\S]*?)ET/g; let mm, bi=0;
  while((mm=re2.exec(content))){
    const body=mm[1];
    const ctm=ctms&&ctms[bi]?ctms[bi]:ID; bi++;
    let mat=ID, fs=1, dx=0, dy=0;
    const tmM=body.match(/([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+Tm/);
    if(tmM){ const m6=tmM.slice(1,7).map(Number);
      /* E2：Tm 任一分量非有限 → 整块跳过并计数，避免 NaN 坐标写进 state */
      if(m6.some(v=>!Number.isFinite(v))){ badOps++; continue; }
      mat=m6; }
    const fsM=body.match(/\/[A-Za-z0-9_+\-.]+\s+([-\d.]+)\s+Tf/);
    if(fsM){ const v=parseFloat(fsM[1]); if(Number.isFinite(v)&&v>0) fs=v; }
    /* Td/TD 为相对换行/定位，累积到当前文本原点；TD 带前导 -a*h 行距项，简单按后两数处理 */
    let tdm; const tdRe=/(-?[\d.]+)\s+(-?[\d.]+)\s+T[dD]/g;
    while((tdm=tdRe.exec(body))){ dx+=parseFloat(tdm[1]); dy+=parseFloat(tdm[2]); }
    if(!Number.isFinite(dx)||!Number.isFinite(dy)){ badOps++; continue; }
    const parts=[]; let gone=0;
    const strRe=/\(((?:[^()\\]|\\.)*)\)\s*Tj|\[([\s\S]*?)\]\s*TJ/g;
    let sm;
    while((sm=strRe.exec(body))){
      let raw='';
      if(sm[1]!==undefined) raw=unescapePdfString(sm[1]);
      else {
        const inner=sm[2];
        const r3=/\(((?:[^()\\]|\\.)*)\)/g;
          let qm;
          while((qm=r3.exec(inner))) raw+=unescapePdfString(qm[1]);
      }
      const dec=decodePdfText(raw);
      if(dec===null) gone++;
      else parts.push(dec);
    }
    const text=parts.join('').replace(/\s+/g,' ').trim();
    if(text&&!looksLikeCidGarbage(text)){
      const pos=applyCTM(ctm,[mat[4]+dx,mat[5]+dy]);
      if(!Number.isFinite(pos[0])||!Number.isFinite(pos[1])){ badOps++; continue; }
      out.push({x:pos[0],y:pos[1],size:fs,text});
    }
    if(gone||(text&&looksLikeCidGarbage(text))) undecoded++;
  }
  return {texts:out,undecoded,badOps};
}
function unescapePdfString(s){
  return s.replace(/\\([()\\])/g,'$1').replace(/\\n/g,'\n').replace(/\\r/g,'\r').replace(/\\t/g,'\t');
}

/* ---------------- Flate 栅格 → PNG ---------------- */
function paeth(a,b,c){ const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c); return pa<=pb&&pa<=pc?a:pb<=pc?b:c; }
function unfilterPngPredictors(raw,w,h,colors){
  const bpp=colors, rowLen=w*colors, stride=rowLen+1;
  const out=new Uint8Array(h*rowLen);
  const prior=new Uint8Array(rowLen);
  for(let r=0;r<h;r++){
    const off=r*stride, type=raw[off], row=raw.subarray(off+1,off+1+rowLen);
    const cur=new Uint8Array(rowLen);
    for(let i=0;i<rowLen;i++){
      const x=row[i]||0, left=i>=bpp?cur[i-bpp]:0, up=prior[i]||0, ul=i>=bpp?prior[i-bpp]:0;
      let v=x;
      if(type===1) v=x+left;
      else if(type===2) v=x+up;
      else if(type===3) v=x+((left+up)>>1);
      else if(type===4) v=x+paeth(left,up,ul);
      cur[i]=v&0xff;
    }
    cur.forEach((v,i)=>out[r*rowLen+i]=v);
    prior.set(cur);
  }
  return out;
}
/** C1：PNG 的 IDAT 必须是 zlib 流（header + deflate + adler32）。
 *  这里用 stored block 包装：不压缩但字节完全合法，同步、无外部依赖，避免把裸 filter+pixel 写进 IDAT。 */
function zlibStore(raw){
  const blocks=Math.max(1,Math.ceil(raw.length/65535));
  const out=new Uint8Array(2+blocks*5+raw.length+4);
  out[0]=0x78; out[1]=0x01;                 /* CMF/FLG：deflate, 32K window, 无字典 */
  let off=2;
  for(let i=0;i<blocks;i++){
    const start=i*65535, len=Math.min(65535,raw.length-start);
    out[off++]=i===blocks-1?1:0;             /* BFINAL + BTYPE=00（stored） */
    out[off++]=len&0xff; out[off++]=(len>>8)&0xff;
    const nlen=(~len)&0xffff;
    out[off++]=nlen&0xff; out[off++]=(nlen>>8)&0xff;
    out.set(raw.subarray(start,start+len),off); off+=len;
  }
  let a=1,b=0;
  for(let i=0;i<raw.length;i++){ a=(a+raw[i])%65521; b=(b+a)%65521; }
  const ad=((b<<16)|a)>>>0;
  out[off++]=ad>>>24; out[off++]=(ad>>>16)&0xff; out[off++]=(ad>>>8)&0xff; out[off++]=ad&0xff;
  return out;
}
function buildPng(w,h,rgb){
  const u8=(s)=>{const a=new Uint8Array(s.length);for(let i=0;i<s.length;i++)a[i]=s.charCodeAt(i)&0xff;return a;};
  const chunk=(type,data)=>{
    const len=new Uint8Array(4); new DataView(len.buffer).setUint32(0,data.length);
    const head=u8(type);
    const crcInput=new Uint8Array(head.length+data.length); crcInput.set(head); crcInput.set(data,head.length);
    const crc=new Uint8Array(4); new DataView(crc.buffer).setUint32(0,global.Zip.crc32(crcInput));
    const all=new Uint8Array(4+head.length+data.length+4);
    all.set(len); all.set(head,4); all.set(data,4+head.length); all.set(crc,4+head.length+data.length);
    return all;
  };
  const sig=u8('\x89PNG\r\n\x1a\n');
  const ihdr=new Uint8Array(13);
  const dv=new DataView(ihdr.buffer);
  dv.setUint32(0,w); dv.setUint32(4,h); ihdr[8]=8; ihdr[9]=2;  /* 8bit RGB */
  /* IDAT：每行前加 filter 0 字节 */
  const withFilter=new Uint8Array(h*(w*3+1));
  for(let r=0;r<h;r++){
    withFilter[r*(w*3+1)]=0;
    withFilter.set(rgb.subarray(r*w*3,(r+1)*w*3),r*(w*3+1)+1);
  }
  let pos=0; const parts=[sig,chunk('IHDR',ihdr),chunk('IDAT',zlibStore(withFilter)),chunk('IEND',new Uint8Array(0))];
  const total=parts.reduce((s,p)=>s+p.length,0);
  const png=new Uint8Array(total);
  parts.forEach(p=>{ png.set(p,pos); pos+=p.length; });
  return png;
}

/* ---------------- 页序 / 多页落点 ---------------- */
/** 按文档页树顺序展开页面对象号：/Catalog → /Pages → /Kids 递归。
 *  容器层按对象编号扫描页对象，编号≠页序；此处在适配层恢复真实页序（不改 vendor）。 */
function pageTreeOrder(objects){
  const byNum=new Map();
  for(const [num,o] of objects||[]) byNum.set(num,o);
  let catalog=null;
  for(const [,o] of objects||[]){ if(/\/Type\s*\/Catalog/.test(o.dict)){ catalog=o; break; } }
  const out=[], seen=new Set();
  const walkRef=(num,depth)=>{
    if(depth>64||seen.has(num)) return;
    const o=byNum.get(num); if(!o) return;
    seen.add(num);
    if(/\/Type\s*\/Page(?!s)/.test(o.dict)){ out.push(num); return; }
    const kids=(o.dict.match(/\/Kids\s*\[([\s\S]*?)\]/)||[])[1];
    if(!kids) return;
    for(const m of kids.matchAll(/(\d+)\s+\d+\s*R/g)) walkRef(+m[1],depth+1);
  };
  const ref=catalog&&(catalog.dict.match(/\/Pages\s+(\d+)\s+\d+\s*R/)||[])[1];
  if(ref) walkRef(+ref,0);
  return out;
}
function pagesInDocumentOrder(parsed){
  const order=pageTreeOrder(parsed.objects);
  if(!order.length) return parsed.pages.slice();
  const byNum=new Map(parsed.pages.map(p=>[p.num,p]));
  const out=order.filter(n=>byNum.has(n)).map(n=>byNum.get(n));
  /* 损坏文件兜底：页树未覆盖但可解析的页面追加在末尾，避免静默丢内容 */
  parsed.pages.forEach(p=>{ if(!order.includes(p.num)) out.push(p); });
  return out;
}
/** 解析直接引用对象号：`/Name 12 0 R` → 12 */
function dictRefNum(dict,name){
  const m=(dict||'').match(new RegExp('/'+name+'\\s+(\\d+)\\s+\\d+\\s*R'));
  return m?+m[1]:0;
}
/** 取页面资源字典：内联优先，其次间接引用，再向 /Parent 继承（最多 4 层） */
function pageResourcesDict(dict,objects,depth){
  let res=dictRawBlock(dict,'Resources');
  if(!res){
    const n=dictRefNum(dict,'Resources');
    const o=n?objects.get(n):null;
    if(o) res=o.dict;
  }
  if(!res&&(depth||0)<4){
    const pn=dictRefNum(dict,'Parent');
    const po=pn?objects.get(pn):null;
    if(po) return pageResourcesDict(po.dict||'',objects,(depth||0)+1);
  }
  return res||'';
}
/** 该页实际绘制的图像对象号：/Resources → /XObject 名称映射，且内容流出现 `/Name Do` */
function pageImageNums(page,objects){
  const res=pageResourcesDict(page.dict||'',objects,0);
  if(!res) return [];
  let xo=dictRawBlock(res,'XObject');
  if(!xo){
    const n=dictRefNum(res,'XObject');
    const o=n?objects.get(n):null;
    if(o) xo=o.dict;
  }
  if(!xo) return [];
  const out=[];
  for(const m of xo.matchAll(/\/([^\s/<>\[\]()]+)\s+(\d+)\s+\d+\s*R/g)){
    const num=+m[2];
    const o=objects.get(num);
    if(!o||!/\/Subtype\s*\/Image/.test(o.dict)) continue;
    const name=m[1].replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    if(new RegExp('/'+name+'\\s+Do\\b').test(page.contentText||'')) out.push(num);
  }
  return out;
}
/**
 * 多页落点规划：按文档页序沿 +X 依次排布，页间留 gap（默认最大页宽的 8%）。
 * 返回 [{pageNo,width,height,x,y,sourceOrigin}]，x/y 为页面在「整套图纸」中的 PDF 点偏移。
 * 旧行为把所有页归零到各自 MediaBox 后叠在同一原点，导入后跨页几何互相覆盖；此函数给每页独立原点。
 */
function layoutPdfPages(pages,opt){
  const arr=Array.isArray(pages)?pages.filter(Boolean):[];
  if(!arr.length) return [];
  const o=opt||{};
  const gapRatio=Number.isFinite(Number(o.gapRatio))?Math.max(0,Number(o.gapRatio)):0.08;
  const maxW=arr.reduce((m,p)=>Math.max(m,Number(p.width)||0),0);
  const gap=Number.isFinite(Number(o.gap))?Math.max(0,Number(o.gap)):maxW*gapRatio;
  let x=0;
  return arr.map((p,i)=>{
    const r={pageNo:i+1,width:Number(p.width)||0,height:Number(p.height)||0,x,y:0,
      sourceOrigin:Array.isArray(p.origin)?[p.origin[0],p.origin[1]]:[0,0]};
    x+=r.width+gap;
    return r;
  });
}

/* ---------------- 主入口 ---------------- */
async function parsePdf(input,opt){
  /* 容器层（对象树/页面/内容流原文）由 @idcu/format-pdf 解析；这里只做绘图语义转换 */
  const parsed=await __pdf.parse(input,{inflate,limits:opt});
  const merged={paths:[],texts:[],images:[],textErrors:0,badOps:0};
  const pages=[];
  let firstBox=null;
  pagesInDocumentOrder(parsed).forEach((page,i)=>{
    const box=page.mediaBox;
    if(!firstBox) firstBox={w:box.width,h:box.height};
    const interp=interpretContent(page.contentText);
    const paths=interp.paths.map(p=>({
      points:p.points.map(q=>[q[0]-box.x,q[1]-box.y]),closed:p.closed,filled:p.filled}));
    const texts=interp.texts.map(t=>({x:t.x-box.x,y:t.y-box.y,size:t.size,text:t.text}));
    pages.push({pageNo:i+1,num:page.num,width:box.width,height:box.height,
      origin:[box.x,box.y],paths,texts,textErrors:interp.undecoded,badOps:interp.badOps,imageNums:pageImageNums(page,parsed.objects)});
    paths.forEach(p=>merged.paths.push(p));
    texts.forEach(t=>merged.texts.push(t));
    merged.textErrors+=interp.undecoded;
    merged.badOps+=interp.badOps;
  });
  /* 内嵌图像（每页资源）：收集 /Subtype /Image 对象，选最大者。
     C2：单图上限之外再加总预算（张数/像素/输出字节），超限只跳过并计数，不整体失败。 */
  const IMG_BUDGET={count:200,pixels:32*1024*1024,bytes:64*1024*1024};
  const images=[]; let imageErrors=0, imageSkipped=0, imagePixels=0, imageBytes=0;
  for(const [num,o] of parsed.objects){
    if(!/\/Subtype\s*\/Image/.test(o.dict)||o.data===null) continue;
    const w=dictNumber(o.dict,'Width'), h=dictNumber(o.dict,'Height');
    if(!Number.isFinite(w)||!Number.isFinite(h)||!w||!h) continue;
    const px=w*h;
    if(images.length+imageSkipped>=IMG_BUDGET.count||!(px>0)||imagePixels+px>IMG_BUDGET.pixels){ imageSkipped++; continue; }
    const filters=o.dict.match(/\/Filter\s*\[([^\]]*)\]/);
    const f=dictName(o.dict,'Filter');
    const isJpeg=(f==='DCTDecode')||(filters&&/DCTDecode/.test(filters[1]));
    const isFlate=(f==='FlateDecode')||(filters&&/FlateDecode/.test(filters[1]));
    try{
      if(isJpeg){
        const b=binaryToBytes(o.data);
        if(b[0]===0xFF&&b[1]===0xD8){
          if(imageBytes+b.length>IMG_BUDGET.bytes){ imageSkipped++; continue; }
          imagePixels+=px; imageBytes+=b.length;
          images.push({num,mime:'image/jpeg',bytes:b,width:w,height:h});
        } else imageErrors++;
      }else if(isFlate){
        const cs=dictName(o.dict,'ColorSpace');
        const bpc=dictNumber(o.dict,'BitsPerComponent')||8;
        /* 先按声明的像素尺寸估算解压后体积，明显不可能的流不进解压器 */
        const isGray=cs==='DeviceGray'||/DeviceGray/.test(o.dict);
        const comp=/DeviceCMYK/.test(o.dict)?4:(isGray?1:3);
        if(w*h*comp*(bpc/8)>PDF_LIMITS.maxInflateBytes)
          throw new Error('PDF 内嵌图像声明尺寸 '+w+'×'+h+' 超过 '+(PDF_LIMITS.maxInflateBytes/1048576)+'MB 上限');
        const decoded=await inflate(binaryToBytes(o.data));
        let rgb=null;
        if(bpc===8 && (cs==='DeviceRGB'||/DeviceRGB/.test(o.dict))){
          const dp=dictRawBlock(o.dict,'DecodeParms');
          const predictor=dp?(dictNumber(dp,'Predictor')||1):1;
          rgb=predictor>=10?unfilterPngPredictors(decoded,w,h,3):(()=>{ /* 无预测器：行可能带/不带前缀 */
            if(decoded.length===h*(w*3+1)) return unfilterPngPredictors(decoded,w,h,3);
            return decoded.subarray(0,h*w*3);
          })();
        }else if(bpc===8 && (cs==='DeviceGray'||/DeviceGray/.test(o.dict))){
          const dp=dictRawBlock(o.dict,'DecodeParms');
          const predictor=dp?(dictNumber(dp,'Predictor')||1):1;
          let gray=predictor>=10?unfilterPngPredictors(decoded,w,h,1):decoded.subarray(0,h*w);
          rgb=new Uint8Array(h*w*3);
          for(let i=0;i<w*h;i++){ rgb[i*3]=gray[i];rgb[i*3+1]=gray[i];rgb[i*3+2]=gray[i]; }
        }
        if(rgb&&rgb.length>=h*w*3){
          const png=buildPng(w,h,rgb);
          if(imageBytes+png.length>IMG_BUDGET.bytes){ imageSkipped++; continue; }
          imagePixels+=px; imageBytes+=png.length;
          images.push({num,mime:'image/png',bytes:png,width:w,height:h});
        }
      }
    }catch(e){ imageErrors++; /* E2：解码失败计数，由导入报告如实提示 */ }
  }
  images.sort((a,b)=>b.width*b.height-a.width*a.height);
  return {pageWidth:firstBox?.w||0,pageHeight:firstBox?.h||0,
    pageCount:pages.length,pages,
    paths:merged.paths,texts:merged.texts,textErrors:merged.textErrors,badOps:merged.badOps,
    imageErrors,imageSkipped,images,
    unitMeter:PT_TO_METER};
}

global.PdfRead={ parsePdf, layoutPdfPages, PT_TO_METER, tokenizeContent, looksLikeCidGarbage, inflate, readStreamCapped, LIMITS: PDF_LIMITS };
})(typeof window !== 'undefined' ? window : globalThis);
