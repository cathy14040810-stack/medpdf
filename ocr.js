/* 本地OCR模块：PaddleOCR PP-OCRv4（ONNX）+ onnxruntime-web，全部在本机浏览器里运行，不上传图片
 * 首次加载从开源CDN下载模型（多镜像自动切换），之后存入浏览器缓存，可断网使用
 */
(function () {
  'use strict';
  const ASSETS = {
    ortjs: ['onnxruntime-web', '1.17.3', 'dist/ort.wasm.min.js', 0.15],
    ortwasm: ['onnxruntime-web', '1.17.3', 'dist/ort-wasm-simd.wasm', 10.5],
    det: ['@gutenye/ocr-models', '1.4.2', 'assets/ch_PP-OCRv4_det_infer.onnx', 4.7],
    rec: ['@gutenye/ocr-models', '1.4.2', 'assets/ch_PP-OCRv4_rec_infer.onnx', 10.8],
    keys: ['@gutenye/ocr-models', '1.4.2', 'assets/ppocr_keys_v1.txt', 0.03],
    pinyin: ['pinyin-pro', '3.29.5', 'dist/index.js', 0.33],
  };
  const EXTRA = { heic: ['heic2any', '0.0.4', 'dist/heic2any.min.js', 1.3] };
  const CACHE = 'medpdf-assets-v1';
  const mirrors = (p, v, f) => [
    'https://registry.npmmirror.com/' + p + '/' + v + '/files/' + f,
    'https://fastly.jsdelivr.net/npm/' + p + '@' + v + '/' + f,
    'https://cdn.jsdelivr.net/npm/' + p + '@' + v + '/' + f,
    'https://unpkg.com/' + p + '@' + v + '/' + f,
  ];
  const canon = (a) => 'https://medpdf.cache/' + a[0] + '@' + a[1] + '/' + a[2];

  async function openCache() { try { return 'caches' in self ? await caches.open(CACHE) : null; } catch (e) { return null; } }

  async function readWithProgress(resp, onBytes) {
    if (!resp.body || !resp.body.getReader) { const b = new Uint8Array(await resp.arrayBuffer()); onBytes(b.length); return b; }
    const rd = resp.body.getReader(), chunks = []; let n = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; chunks.push(value); n += value.length; onBytes(n); }
    const out = new Uint8Array(n); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; } return out;
  }

  async function getAsset(key, onBytes) {
    const a = ASSETS[key] || EXTRA[key], cache = await openCache();
    if (cache) { const hit = await cache.match(canon(a)); if (hit) { const b = new Uint8Array(await hit.arrayBuffer()); onBytes && onBytes(b.length, true); return b; } }
    let lastErr;
    for (const url of mirrors(a[0], a[1], a[2])) {
      try {
        const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 15000);
        const r = await fetch(url, { signal: ctl.signal, cache: 'no-store' }); clearTimeout(t);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const b = await readWithProgress(r, (n) => onBytes && onBytes(n, false));
        if (b.length < 1000 && key !== 'keys') throw new Error('文件不完整');
        if (cache) { try { await cache.put(canon(a), new Response(b, { headers: { 'content-type': 'application/octet-stream' } })); } catch (e) { } }
        return b;
      } catch (e) { lastErr = e; }
    }
    throw new Error('下载识别组件失败（' + key + '）：' + (lastErr && lastErr.message) + '。请联网后重试一次，之后即可离线使用');
  }

  function loadScriptBytes(bytes) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' }));
      const s = document.createElement('script'); s.src = url; s.onload = () => res(); s.onerror = () => rej(new Error('脚本加载失败'));
      document.head.appendChild(s);
    });
  }

  async function cachedState() {
    const cache = await openCache(); if (!cache) return { all: false, supported: false };
    let n = 0; for (const k in ASSETS) if (await cache.match(canon(ASSETS[k]))) n++;
    return { all: n === Object.keys(ASSETS).length, n, total: Object.keys(ASSETS).length, supported: true };
  }

  let readyP = null, det = null, rec = null, chars = null;
  function init(onProgress) {
    if (readyP) return readyP;
    readyP = (async () => {
      const total = Object.values(ASSETS).reduce((s, a) => s + a[3], 0) * 1e6;
      const got = {}; const prog = (k) => (n) => { got[k] = n; const s = Object.values(got).reduce((a, b) => a + b, 0); onProgress && onProgress(Math.min(0.99, s / total)); };
      const [ortjs, ortwasm, detB, recB, keysB, pyB] = await Promise.all(['ortjs', 'ortwasm', 'det', 'rec', 'keys', 'pinyin'].map(k => getAsset(k, prog(k))));
      if (!self.ort) await loadScriptBytes(ortjs);
      if (!self.pinyinPro) { try { await loadScriptBytes(pyB); } catch (e) { } }
      const ort = self.ort;
      const wasmUrl = URL.createObjectURL(new Blob([ortwasm], { type: 'application/wasm' }));
      ort.env.wasm.numThreads = 1; ort.env.wasm.simd = true; ort.env.wasm.proxy = false;
      ort.env.wasm.wasmPaths = { 'ort-wasm-simd.wasm': wasmUrl, 'ort-wasm.wasm': wasmUrl, 'ort-wasm-simd-threaded.wasm': wasmUrl, 'ort-wasm-threaded.wasm': wasmUrl };
      const opt = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
      det = await ort.InferenceSession.create(detB, opt);
      rec = await ort.InferenceSession.create(recB, opt);
      const txt = new TextDecoder().decode(keysB).replace(/\r/g, '').split('\n');
      if (txt[txt.length - 1] === '') txt.pop();
      chars = ['#blank#'].concat(txt, [' ']);
      onProgress && onProgress(1);
      return true;
    })();
    readyP.catch(() => { readyP = null; });
    return readyP;
  }

  // 串行执行，避免同时调用同一个模型
  let q = Promise.resolve();
  const serial = (fn) => { const p = q.then(fn, fn); q = p.catch(() => { }); return p; };
  const tick = () => new Promise(r => setTimeout(r, 0));

  function canvasOf(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  function rotCanvas(src, deg) {
    deg = ((deg % 360) + 360) % 360; if (!deg) return src;
    const sw = src.width, sh = src.height, c = canvasOf(deg === 180 ? sw : sh, deg === 180 ? sh : sw), g = c.getContext('2d');
    g.translate(c.width / 2, c.height / 2); g.rotate(deg * Math.PI / 180); g.drawImage(src, -sw / 2, -sh / 2); return c;
  }

  /* 文字检测（DB），返回原图坐标的轴对齐框 */
  async function detect(src, limit) {
    const W = src.width, H = src.height, k = Math.min(1, limit / Math.max(W, H));
    const w = Math.max(32, Math.round(W * k / 32) * 32), h = Math.max(32, Math.round(H * k / 32) * 32);
    const c = canvasOf(w, h), g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, w, h);
    const px = g.getImageData(0, 0, w, h).data, N = w * h, t = new Float32Array(3 * N);
    const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
    for (let i = 0, p = 0; i < N; i++, p += 4) { // BGR 顺序
      t[i] = (px[p + 2] / 255 - mean[0]) / std[0];
      t[N + i] = (px[p + 1] / 255 - mean[1]) / std[1];
      t[2 * N + i] = (px[p] / 255 - mean[2]) / std[2];
    }
    const out = await det.run({ [det.inputNames[0]]: new ort.Tensor('float32', t, [1, 3, h, w]) });
    const prob = out[det.outputNames[0]].data;
    const mask = new Uint8Array(N); for (let i = 0; i < N; i++) mask[i] = prob[i] > 0.3 ? 1 : 0;
    const lab = new Int32Array(N), st = new Int32Array(N), boxes = [];
    let id = 0;
    for (let i = 0; i < N; i++) {
      if (!mask[i] || lab[i]) continue;
      id++; let sp = 0; st[sp++] = i; lab[i] = id;
      let x0 = w, y0 = h, x1 = 0, y1 = 0, n = 0, ps = 0;
      while (sp) {
        const p = st[--sp], x = p % w, y = (p - x) / w; n++; ps += prob[p];
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && mask[p - 1] && !lab[p - 1]) { lab[p - 1] = id; st[sp++] = p - 1; }
        if (x < w - 1 && mask[p + 1] && !lab[p + 1]) { lab[p + 1] = id; st[sp++] = p + 1; }
        if (y > 0 && mask[p - w] && !lab[p - w]) { lab[p - w] = id; st[sp++] = p - w; }
        if (y < h - 1 && mask[p + w] && !lab[p + w]) { lab[p + w] = id; st[sp++] = p + w; }
      }
      if (n < 6 || ps / n < 0.5) continue;
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1; if (Math.min(bw, bh) < 3) continue;
      const d = bw * bh * 1.6 / (2 * (bw + bh));
      const sx = W / w, sy = H / h;
      boxes.push([Math.max(0, (x0 - d) * sx), Math.max(0, (y0 - d) * sy), Math.min(W, (x1 + 1 + d) * sx), Math.min(H, (y1 + 1 + d) * sy)]);
    }
    return boxes;
  }

  /* 单行文字识别（CRNN/SVTR），输入为已经横向的文字行画布 */
  async function recognize(line) {
    const H = 48, W = Math.max(16, Math.min(1600, Math.ceil(H * line.width / Math.max(1, line.height))));
    const c = canvasOf(W, H), g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high'; g.drawImage(line, 0, 0, W, H);
    const px = g.getImageData(0, 0, W, H).data, N = W * H, t = new Float32Array(3 * N);
    for (let i = 0, p = 0; i < N; i++, p += 4) { t[i] = px[p + 2] / 127.5 - 1; t[N + i] = px[p + 1] / 127.5 - 1; t[2 * N + i] = px[p] / 127.5 - 1; }
    const out = await rec.run({ [rec.inputNames[0]]: new ort.Tensor('float32', t, [1, 3, H, W]) });
    const o = out[rec.outputNames[0]], [, T, C] = o.dims, d = o.data;
    let text = '', last = -1, sc = 0, n = 0;
    for (let i = 0; i < T; i++) {
      let mi = 0, mv = -1; const b = i * C;
      for (let j = 0; j < C; j++) if (d[b + j] > mv) { mv = d[b + j]; mi = j; }
      if (mi !== 0 && mi !== last && mi < chars.length) { text += chars[mi]; sc += mv; n++; }
      last = mi;
    }
    return { text, conf: n ? sc / n : 0 };
  }

  function crop(src, b) {
    const w = Math.max(1, Math.round(b[2] - b[0])), h = Math.max(1, Math.round(b[3] - b[1]));
    const c = canvasOf(w, h); c.getContext('2d').drawImage(src, b[0], b[1], w, h, 0, 0, w, h); return c;
  }

  /**
   * 判断文字方向。src: 画布（已裁边）。返回 {rot: 需顺时针旋转的角度, conf: 0~1, low: 是否需要人工检查, chars}
   * only180=true 时只比较 0° 和 180°（用于生成前复核）
   */
  function orientation(src, only180) {
    return serial(async () => {
      const boxes = await detect(src, 960);
      await tick();
      let horiz = 0, vert = 0;
      const el = boxes.map(b => { const w = b[2] - b[0], h = b[3] - b[1]; return { b, w, h, L: Math.max(w, h), hor: w >= 1.5 * h, ver: h >= 1.5 * w }; });
      for (const e of el) { if (e.hor) horiz += e.L; else if (e.ver) vert += e.L; }
      const axisH = horiz >= vert;
      const pick = (hor) => el.filter(e => hor ? e.hor : e.ver).sort((a, b) => b.L - a.L).slice(0, 14);
      async function evalRot(deg, list) {
        const res = [];
        for (const e of list) { res.push(await recognize(rotCanvas(crop(src, e.b), deg))); }
        await tick();
        return Object.assign(Core.textScore(res), { deg, sample: res.map(r => r.text).join(' ').slice(0, 40) });
      }
      let cands;
      if (only180) cands = [await evalRot(0, pick(true).length ? pick(true) : pick(false)), await evalRot(180, pick(true).length ? pick(true) : pick(false))];
      else {
        const lst = pick(axisH);
        cands = axisH ? [await evalRot(0, lst), await evalRot(180, lst)] : [await evalRot(90, lst), await evalRot(270, lst)];
        const top = Math.max(cands[0].chars, cands[1].chars);
        if (top < 6) { // 文字太少，另一个轴也试一下
          const l2 = pick(!axisH);
          if (l2.length) cands.push(...(axisH ? [await evalRot(90, l2), await evalRot(270, l2)] : [await evalRot(0, l2), await evalRot(180, l2)]));
        }
      }
      cands.sort((a, b) => b.score - a.score);
      const best = cands[0], second = cands[1] || { score: 0 };
      const margin = best.score > 0 ? (best.score - second.score) / best.score : 0;
      return { rot: best.deg, conf: margin, low: best.chars < 6 || margin < 0.3, chars: best.chars, boxes: boxes.length };
    });
  }

  /** 全文识别（用于提取姓名/日期），src 为已转正的画布 */
  function readAll(src, maxLines) {
    return serial(async () => {
      const boxes = await detect(src, 1600);
      const lines = [];
      const bs = boxes.filter(b => (b[2] - b[0]) >= (b[3] - b[1]) * 0.8).sort((a, b) => (a[1] - b[1]) || (a[0] - b[0])).slice(0, maxLines || 150);
      for (let i = 0; i < bs.length; i++) {
        const r = await recognize(crop(src, bs[i]));
        if (r.text) lines.push({ text: r.text, conf: r.conf, box: bs[i] });
        if (i % 8 === 7) await tick();
      }
      // 阅读顺序：按行分组再从左到右
      lines.sort((a, b) => { const ha = a.box[3] - a.box[1]; return Math.abs(a.box[1] - b.box[1]) < ha * 0.5 ? a.box[0] - b.box[0] : a.box[1] - b.box[1]; });
      return lines;
    });
  }

  function pinyinOf(str) {
    if (!self.pinyinPro) return null;
    return self.pinyinPro.pinyin(str, { toneType: 'none', type: 'array', surname: 'head', v: true });
  }
  function polyOf(ch) {
    if (!self.pinyinPro || !self.pinyinPro.polyphonic) return [];
    try { const r = self.pinyinPro.polyphonic(ch, { toneType: 'none', type: 'array', v: true }); return (r && r[0]) || []; } catch (e) { return []; }
  }

  async function loadExtra(key) { if (key === 'heic' && self.heic2any) return; await loadScriptBytes(await getAsset(key)); }

  self.OCR = { init, loadExtra, orientation, readAll, cachedState, pinyinOf, polyOf, rotCanvas, ready: () => !!det };
})();
