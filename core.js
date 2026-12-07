/* 医疗凭证PDF工具 - 核心算法（纯JS，不依赖浏览器，可单独测试）
 * 图像统一用 {w, h, data: Uint8ClampedArray(RGBA)} 表示
 */
(function (root) {
  'use strict';

  function newImg(w, h) { return { w, h, data: new Uint8ClampedArray(w * h * 4) }; }

  /* ---------- 缩放（面积平均，缩小用） ---------- */
  function resize(img, nw, nh) {
    nw = Math.max(1, Math.round(nw)); nh = Math.max(1, Math.round(nh));
    const out = newImg(nw, nh), s = img.data, d = out.data;
    const sx = img.w / nw, sy = img.h / nh;
    if (sx <= 1 && sy <= 1) { // 放大或等大：双线性
      for (let y = 0; y < nh; y++) {
        const fy = Math.min(img.h - 1, Math.max(0, (y + 0.5) * sy - 0.5));
        const y0 = Math.floor(fy), y1 = Math.min(img.h - 1, y0 + 1), wy = fy - y0;
        for (let x = 0; x < nw; x++) {
          const fx = Math.min(img.w - 1, Math.max(0, (x + 0.5) * sx - 0.5));
          const x0 = Math.floor(fx), x1 = Math.min(img.w - 1, x0 + 1), wx = fx - x0;
          const o = (y * nw + x) * 4;
          for (let c = 0; c < 4; c++) {
            const a = s[(y0 * img.w + x0) * 4 + c], b = s[(y0 * img.w + x1) * 4 + c];
            const e = s[(y1 * img.w + x0) * 4 + c], f = s[(y1 * img.w + x1) * 4 + c];
            d[o + c] = (a * (1 - wx) + b * wx) * (1 - wy) + (e * (1 - wx) + f * wx) * wy;
          }
        }
      }
      return out;
    }
    for (let y = 0; y < nh; y++) {
      const ya = Math.floor(y * sy), yb = Math.max(ya + 1, Math.min(img.h, Math.floor((y + 1) * sy)));
      for (let x = 0; x < nw; x++) {
        const xa = Math.floor(x * sx), xb = Math.max(xa + 1, Math.min(img.w, Math.floor((x + 1) * sx)));
        let r = 0, g = 0, b = 0, a = 0, n = 0;
        for (let yy = ya; yy < yb; yy++) {
          let p = (yy * img.w + xa) * 4;
          for (let xx = xa; xx < xb; xx++, p += 4) { r += s[p]; g += s[p + 1]; b += s[p + 2]; a += s[p + 3]; n++; }
        }
        const o = (y * nw + x) * 4;
        d[o] = r / n; d[o + 1] = g / n; d[o + 2] = b / n; d[o + 3] = a / n;
      }
    }
    return out;
  }

  /* ---------- 旋转（顺时针 0/90/180/270） ---------- */
  function rotate(img, deg) {
    deg = ((deg % 360) + 360) % 360;
    if (deg === 0) return { w: img.w, h: img.h, data: new Uint8ClampedArray(img.data) };
    const { w, h } = img, s = new Uint32Array(img.data.buffer, img.data.byteOffset, w * h);
    const nw = deg === 180 ? w : h, nh = deg === 180 ? h : w;
    const out = newImg(nw, nh), d = new Uint32Array(out.data.buffer);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let nx, ny;
      if (deg === 90) { nx = h - 1 - y; ny = x; }
      else if (deg === 180) { nx = w - 1 - x; ny = h - 1 - y; }
      else { nx = y; ny = w - 1 - x; }
      d[ny * nw + nx] = s[y * w + x];
    }
    return out;
  }

  /* ---------- 纸张检测 ---------- */
  function otsu(hist, total) {
    let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, best = 0, th = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t]; if (!wB) continue;
      const wF = total - wB; if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB, mF = (sum - sumB) / wF, v = wB * wF * (mB - mF) * (mB - mF);
      if (v > best) { best = v; th = t; }
    }
    // 归一化类间方差（0~1），用于判断前景/背景是否可分
    let mean = sum / total, varT = 0; for (let i = 0; i < 256; i++) varT += hist[i] * (i - mean) * (i - mean);
    return { th, sep: varT > 0 ? best / total / varT : 0 };
  }

  function boxBlur(src, w, h, r) {
    const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      let acc = 0; const row = y * w;
      for (let x = -r; x <= r; x++) acc += src[row + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = acc / (2 * r + 1);
        acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = acc / (2 * r + 1);
        acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
      }
    }
    return out;
  }

  function morph(mask, w, h, r, erode) {
    // 方形结构元素的腐蚀/膨胀（可分离）
    const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = erode ? 1 : 0;
      for (let k = -r; k <= r; k++) {
        const xx = x + k; const m = (xx < 0 || xx >= w) ? (erode ? 0 : 0) : mask[y * w + xx];
        if (erode) { if (!m) { v = 0; break; } } else if (m) { v = 1; break; }
      }
      tmp[y * w + x] = v;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = erode ? 1 : 0;
      for (let k = -r; k <= r; k++) {
        const yy = y + k; const m = (yy < 0 || yy >= h) ? 0 : tmp[yy * w + x];
        if (erode) { if (!m) { v = 0; break; } } else if (m) { v = 1; break; }
      }
      out[y * w + x] = v;
    }
    return out;
  }

  function components(mask, w, h) {
    const lab = new Int32Array(w * h), comps = [], stack = new Int32Array(w * h);
    let n = 0;
    for (let i = 0; i < w * h; i++) {
      if (!mask[i] || lab[i]) continue;
      n++; let sp = 0; stack[sp++] = i; lab[i] = n;
      let area = 0, sx = 0, sy = 0, minx = w, miny = h, maxx = 0, maxy = 0;
      while (sp) {
        const p = stack[--sp], x = p % w, y = (p - x) / w;
        area++; sx += x; sy += y;
        if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y;
        if (x > 0 && mask[p - 1] && !lab[p - 1]) { lab[p - 1] = n; stack[sp++] = p - 1; }
        if (x < w - 1 && mask[p + 1] && !lab[p + 1]) { lab[p + 1] = n; stack[sp++] = p + 1; }
        if (y > 0 && mask[p - w] && !lab[p - w]) { lab[p - w] = n; stack[sp++] = p - w; }
        if (y < h - 1 && mask[p + w] && !lab[p + w]) { lab[p + w] = n; stack[sp++] = p + w; }
      }
      comps.push({ id: n, area, cx: sx / area, cy: sy / area, minx, miny, maxx, maxy });
    }
    return { lab, comps };
  }

  function convexHull(pts) {
    pts = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [], upper = [];
    for (const p of pts) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); }
    for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
    upper.pop(); lower.pop();
    return lower.concat(upper);
  }

  function polyArea(q) { let a = 0; for (let i = 0; i < q.length; i++) { const p = q[i], n = q[(i + 1) % q.length]; a += p[0] * n[1] - n[0] * p[1]; } return Math.abs(a) / 2; }

  // 在凸包顶点上找面积最大的内接四边形（凸包点数有限，用逐步优化）
  function maxQuadOnHull(h) {
    const n = h.length; if (n < 4) return null;
    if (n === 4) return h.slice();
    let best = null, bestA = -1;
    const step = Math.max(1, Math.floor(n / 40));
    for (let i = 0; i < n; i += step) {
      let j = (i + 1) % n, k = (i + 2) % n, l = (i + 3) % n;
      // 旋转卡壳式局部优化
      for (let it = 0; it < 4 * n; it++) {
        let moved = false;
        const area = (a, b, c, d) => polyArea([h[a], h[b], h[c], h[d]]);
        let cur = area(i, j, k, l);
        const nj = (j + 1) % n; if (nj !== k && area(i, nj, k, l) > cur) { j = nj; cur = area(i, j, k, l); moved = true; }
        const nk = (k + 1) % n; if (nk !== l && area(i, j, nk, l) > cur) { k = nk; cur = area(i, j, k, l); moved = true; }
        const nl = (l + 1) % n; if (nl !== i && area(i, j, k, nl) > cur) { l = nl; cur = area(i, j, k, l); moved = true; }
        if (!moved) break;
      }
      const a = polyArea([h[i], h[j], h[k], h[l]]);
      if (a > bestA) { bestA = a; best = [h[i], h[j], h[k], h[l]]; }
    }
    return best;
  }

  function minAreaRect(h) {
    let best = null, bestA = Infinity;
    for (let i = 0; i < h.length; i++) {
      const p = h[i], q = h[(i + 1) % h.length];
      let ux = q[0] - p[0], uy = q[1] - p[1]; const L = Math.hypot(ux, uy); if (L < 1e-6) continue;
      ux /= L; uy /= L; const vx = -uy, vy = ux;
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (const r of h) { const a = r[0] * ux + r[1] * uy, b = r[0] * vx + r[1] * vy; if (a < a0) a0 = a; if (a > a1) a1 = a; if (b < b0) b0 = b; if (b > b1) b1 = b; }
      const A = (a1 - a0) * (b1 - b0);
      if (A < bestA) { bestA = A; best = [[a0, b0], [a1, b0], [a1, b1], [a0, b1]].map(([a, b]) => [a * ux + b * vx, a * uy + b * vy]); }
    }
    return best;
  }

  function orderQuad(q) {
    const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
    const s = q.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx)); // 顺时针（y向下）
    let k = 0, m = Infinity; s.forEach((p, i) => { if (p[0] + p[1] < m) { m = p[0] + p[1]; k = i; } });
    return [0, 1, 2, 3].map(i => s[(k + i) % 4]);
  }

  function quadIoU(q, compMask, w, h, compArea) {
    // 把四边形栅格化后与连通域比对
    let inter = 0, qa = 0;
    const edges = q.map((p, i) => [p, q[(i + 1) % 4]]);
    for (let y = 0; y < h; y++) {
      const yc = y + 0.5, xs = [];
      for (const [a, b] of edges) {
        if ((a[1] <= yc && b[1] > yc) || (b[1] <= yc && a[1] > yc)) xs.push(a[0] + (yc - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
      }
      if (xs.length < 2) continue; xs.sort((a, b) => a - b);
      const x0 = Math.max(0, Math.ceil(xs[0] - 0.5)), x1 = Math.min(w - 1, Math.floor(xs[xs.length - 1] - 0.5));
      for (let x = x0; x <= x1; x++) { qa++; if (compMask[y * w + x]) inter++; }
    }
    const uni = qa + compArea - inter;
    return { iou: uni ? inter / uni : 0, qa };
  }

  function angleOK(q) {
    for (let i = 0; i < 4; i++) {
      const a = q[(i + 3) % 4], b = q[i], c = q[(i + 1) % 4];
      const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
      const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) + 1e-9);
      const ang = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
      if (ang < 50 || ang > 130) return false;
    }
    return true;
  }

  /** 识别纸张四角。返回 {quad|null, note}；quad 为原图坐标，已向外留边 */
  function detectPaper(img) {
    const S = 640, sc = Math.min(1, S / Math.max(img.w, img.h));
    const sm = sc < 1 ? resize(img, img.w * sc, img.h * sc) : img;
    const w = sm.w, h = sm.h, N = w * h, d = sm.data;
    const f = Math.max(img.w / w, img.h / h);
    const sc2 = [img.w / w, img.h / h];
    const tries = [];
    // 两种“纸张度”特征：亮且不饱和；纯亮度
    // 纸张特征：①亮且不饱和 ②亮度 ③“不发黄/不带色”（白纸放在浅色、米色台面上时靠这个区分）
    const feats = [
      [(r, g, b) => { const mx = Math.max(r, g, b), mn = Math.min(r, g, b); return mx - 1.3 * (mx - mn); }, 2],
      [(r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b, 2],
      [(r, g, b) => { const mx = Math.max(r, g, b) + 1, mn = Math.min(r, g, b); const yel = ((r + g) / 2 - b) / mx * 255, sat = (mx - 1 - mn) / mx * 255; return 255 - Math.max(0, Math.min(255, yel * 3 + sat)); }, 3],
    ];
    for (let fi = 0; fi < feats.length; fi++) {
      const raw = new Float32Array(N), fn = feats[fi][0];
      for (let i = 0, p = 0; i < N; i++, p += 4) raw[i] = fn(d[p], d[p + 1], d[p + 2]);
      const bl = boxBlur(raw, w, h, feats[fi][1]);
      const hist = new Float64Array(256);
      for (let i = 0; i < N; i++) hist[Math.max(0, Math.min(255, bl[i] | 0))]++;
      const { th, sep } = otsu(hist, N);
      if (sep < (fi === 2 ? 0.35 : 0.45)) { tries.push({ note: '前景背景对比不足' }); continue; }
      let mask = new Uint8Array(N);
      for (let i = 0; i < N; i++) mask[i] = bl[i] > th ? 1 : 0;
      mask = morph(morph(mask, w, h, 2, true), w, h, 2, false);  // 开运算去噪
      mask = morph(morph(mask, w, h, 3, false), w, h, 3, true);  // 闭运算补字迹
      const { lab, comps } = components(mask, w, h);
      if (!comps.length) continue;
      // 选取：面积大、靠近中心
      let best = null, bs = -1;
      for (const c of comps) {
        if (c.area < N * 0.04) continue;
        const dc = Math.hypot(c.cx / w - 0.5, c.cy / h - 0.5) / 0.7071;
        const s = c.area * (1 - 0.6 * dc);
        if (s > bs) { bs = s; best = c; }
      }
      if (!best) { tries.push({ note: '未找到足够大的纸张区域' }); continue; }
      // 填洞：从边界泛洪非纸张像素
      const comp = new Uint8Array(N); for (let i = 0; i < N; i++) comp[i] = lab[i] === best.id ? 1 : 0;
      const reach = new Uint8Array(N), st = [];
      const push = (i) => { if (!comp[i] && !reach[i]) { reach[i] = 1; st.push(i); } };
      for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
      for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
      while (st.length) {
        const p = st.pop(), x = p % w, y = (p - x) / w;
        if (x > 0) push(p - 1); if (x < w - 1) push(p + 1); if (y > 0) push(p - w); if (y < h - 1) push(p + w);
      }
      let area = 0; for (let i = 0; i < N; i++) { if (!reach[i]) comp[i] = 1; area += comp[i]; }
      const frac = area / N;
      // 边界点 → 凸包
      const pts = [];
      for (let y = 0; y < h; y++) { let l = -1, r = -1; for (let x = 0; x < w; x++) if (comp[y * w + x]) { if (l < 0) l = x; r = x; } if (l >= 0) { pts.push([l, y], [r + 1, y], [l, y + 1], [r + 1, y + 1]); } }
      const hull = convexHull(pts);
      if (hull.length < 3) continue;
      let touch = 0;
      if (best.minx <= 1) touch++; if (best.miny <= 1) touch++; if (best.maxx >= w - 2) touch++; if (best.maxy >= h - 2) touch++;
      const cands = [];
      const mq = maxQuadOnHull(hull); if (mq) cands.push({ q: mq, kind: '四角' });
      const mr = minAreaRect(hull); if (mr) cands.push({ q: mr, kind: '外接矩形' });
      for (const c of cands) {
        const q = orderQuad(c.q);
        const { iou, qa } = quadIoU(q, comp, w, h, area);
        const inter = (qa + area) * iou / (1 + iou); // 由 IoU 反推交集
        c.q = q; c.iou = iou; c.qa = qa; c.cover = inter / area; c.ang = angleOK(q);
      }
      tries.push({ fi, frac, touch, cands, hullArea: polyArea(hull), area });
    }
    // 评估
    let pick = null, note = '未识别到纸张边缘，已保留整张图片';
    for (const t of tries) {
      if (!t.cands) { note = t.note || note; continue; }
      if (t.frac > 0.93 || (t.touch >= 3 && t.frac > 0.80)) { note = '纸张基本占满画面，保留整图'; continue; }
      if (t.frac < 0.05) continue;
      const solidity = t.area / Math.max(1, t.hullArea);
      if (solidity < 0.80) { note = '纸张轮廓不规则，保留整图'; continue; }
      for (const c of t.cands) {
        // 内接四边形贴合度高用四角；否则用外接矩形（宁可多留不裁内容）
        // 四角：必须贴合且几乎不漏纸（纸被画面边缘截断时通常不满足，改用外接矩形，宁可多留背景）
        const ok = c.ang && (c.kind === '四角' ? (c.iou > 0.93 && c.cover > 0.985) : (c.iou > 0.78 && c.cover > 0.995));
        if (!ok) continue;
        const score = c.iou + (c.kind === '四角' ? 0.02 : 0) + (t.fi === 0 ? 0.01 : 0);
        if (!pick || score > pick.score) pick = { score, q: c.q, kind: c.kind, iou: c.iou };
      }
    }
    if (!pick) return { quad: null, note };
    // 向外留边：对角线 0.8% + 2px（缩略图坐标）
    const cx = pick.q.reduce((s, p) => s + p[0], 0) / 4, cy = pick.q.reduce((s, p) => s + p[1], 0) / 4;
    const diag = Math.hypot(w, h), m = diag * 0.008 + 2;
    const quad = pick.q.map(([x, y]) => {
      const dx = x - cx, dy = y - cy, L = Math.hypot(dx, dy) || 1;
      let nx = x + dx / L * m, ny = y + dy / L * m;
      nx = Math.max(0, Math.min(w, nx)); ny = Math.max(0, Math.min(h, ny));
      return [nx * sc2[0], ny * sc2[1]];
    });
    return { quad, note: '已识别纸张边缘（' + pick.kind + '）', iou: pick.iou, scale: f };
  }

  /* ---------- 透视校正 ---------- */
  function solve8(A, b) { // 高斯消元
    const n = 8, M = A.map((r, i) => r.concat([b[i]]));
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      [M[c], M[p]] = [M[p], M[c]];
      if (Math.abs(M[c][c]) < 1e-12) return null;
      for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
    }
    return M.map((r, i) => r[n] / r[i]);
  }
  function homography(src, dst) { // dst->src 映射所需：给定 dst 点求 src
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = dst[i], [u, v] = src[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    return solve8(A, b);
  }
  function quadOutSize(q) {
    const L = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    return [Math.round(Math.max(L(q[0], q[1]), L(q[3], q[2]))), Math.round(Math.max(L(q[0], q[3]), L(q[1], q[2])))];
  }
  function warp(img, quad, maxSide) {
    let [ow, oh] = quadOutSize(quad);
    if (maxSide && Math.max(ow, oh) > maxSide) { const k = maxSide / Math.max(ow, oh); ow = Math.round(ow * k); oh = Math.round(oh * k); }
    ow = Math.max(8, ow); oh = Math.max(8, oh);
    const H = homography(quad, [[0, 0], [ow, 0], [ow, oh], [0, oh]]);
    if (!H) return null;
    const out = newImg(ow, oh), s = img.data, d = out.data, W = img.w, Hh = img.h;
    for (let y = 0; y < oh; y++) {
      const yc = y + 0.5;
      for (let x = 0; x < ow; x++) {
        const xc = x + 0.5, den = H[6] * xc + H[7] * yc + 1;
        let u = (H[0] * xc + H[1] * yc + H[2]) / den - 0.5, v = (H[3] * xc + H[4] * yc + H[5]) / den - 0.5;
        if (u < 0) u = 0; if (v < 0) v = 0; if (u > W - 1) u = W - 1; if (v > Hh - 1) v = Hh - 1;
        const x0 = u | 0, y0 = v | 0, x1 = x0 + 1 < W ? x0 + 1 : x0, y1 = y0 + 1 < Hh ? y0 + 1 : y0, fx = u - x0, fy = v - y0;
        const p00 = (y0 * W + x0) * 4, p01 = (y0 * W + x1) * 4, p10 = (y1 * W + x0) * 4, p11 = (y1 * W + x1) * 4, o = (y * ow + x) * 4;
        for (let c = 0; c < 3; c++) d[o + c] = (s[p00 + c] * (1 - fx) + s[p01 + c] * fx) * (1 - fy) + (s[p10 + c] * (1 - fx) + s[p11 + c] * fx) * fy;
        d[o + 3] = 255;
      }
    }
    return out;
  }

  /* ---------- 适度画质优化（不改颜色比例，只提亮与轻微锐化） ---------- */
  function enhance(img) {
    const { w, h, data: s } = img, N = w * h;
    const hist = new Uint32Array(256);
    for (let i = 0, p = 0; i < N; i++, p += 4) hist[(0.299 * s[p] + 0.587 * s[p + 1] + 0.114 * s[p + 2]) | 0]++;
    let acc = 0, p95 = 255; for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc > N * 0.05) { p95 = i; break; } }
    const gain = Math.max(1, Math.min(1.3, 242 / Math.max(1, p95)));
    const out = newImg(w, h), d = out.data;
    // 亮度增益（RGB同比例，红章颜色不变）
    for (let i = 0; i < N * 4; i += 4) { d[i] = s[i] * gain; d[i + 1] = s[i + 1] * gain; d[i + 2] = s[i + 2] * gain; d[i + 3] = 255; }
    // 轻微锐化（亮度通道的反锐化掩模，强度0.35）
    const L = new Float32Array(N); for (let i = 0, p = 0; i < N; i++, p += 4) L[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
    const B = boxBlur(L, w, h, 1);
    for (let i = 0, p = 0; i < N; i++, p += 4) {
      const delta = 0.35 * (L[i] - B[i]);
      d[p] += delta; d[p + 1] += delta; d[p + 2] += delta;
    }
    return out;
  }

  /* ---------- PDF 生成（JPEG 直接嵌入，无重新编码） ---------- */
  function pageSizePt(w, h) {
    const short = 595.28; let pw, ph;
    if (w <= h) { pw = short; ph = short * h / w; } else { ph = short; pw = short * w / h; }
    const mx = Math.max(pw, ph); if (mx > 14400) { pw *= 14400 / mx; ph *= 14400 / mx; }
    return [+pw.toFixed(2), +ph.toFixed(2)];
  }
  function makePdf(pages, title) {
    const enc = (s) => { const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i) & 255; return a; };
    const parts = [], offs = []; let len = 0;
    const add = (u8) => { parts.push(u8); len += u8.length; };
    const addS = (s) => add(enc(s));
    addS('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    const n = pages.length, objCount = 3 + n * 3;
    const obj = (id, body) => { offs[id] = len; addS(id + ' 0 obj\n'); body(); addS('\nendobj\n'); };
    obj(1, () => addS('<< /Type /Catalog /Pages 2 0 R >>'));
    const kids = pages.map((_, i) => (4 + i * 3) + ' 0 R').join(' ');
    obj(2, () => addS('<< /Type /Pages /Count ' + n + ' /Kids [' + kids + '] >>'));
    obj(3, () => addS('<< /Producer (MedPDF offline tool) /Title (' + String(title || 'document').replace(/[^A-Za-z0-9_\-. ]/g, '') + ') >>'));
    pages.forEach((p, i) => {
      const pid = 4 + i * 3, cid = pid + 1, iid = pid + 2;
      const [pw, ph] = p.pt || pageSizePt(p.w, p.h);
      obj(pid, () => addS('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pw + ' ' + ph + '] /Resources << /XObject << /Im0 ' + iid + ' 0 R >> /ProcSet [/PDF /ImageC] >> /Contents ' + cid + ' 0 R >>'));
      const cs = 'q ' + pw + ' 0 0 ' + ph + ' 0 0 cm /Im0 Do Q';
      obj(cid, () => addS('<< /Length ' + cs.length + ' >>\nstream\n' + cs + '\nendstream'));
      obj(iid, () => { addS('<< /Type /XObject /Subtype /Image /Width ' + p.w + ' /Height ' + p.h + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + p.jpeg.length + ' >>\nstream\n'); add(p.jpeg); addS('\nendstream'); });
    });
    const xref = len;
    let x = 'xref\n0 ' + (objCount + 1) + '\n0000000000 65535 f \n';
    for (let i = 1; i <= objCount; i++) x += String(offs[i]).padStart(10, '0') + ' 00000 n \n';
    x += 'trailer\n<< /Size ' + (objCount + 1) + ' /Root 1 0 R /Info 3 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
    addS(x);
    const out = new Uint8Array(len); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  function pdfOverhead(nPages) { return makePdf(Array.from({ length: nPages }, () => ({ w: 1000, h: 1414, jpeg: new Uint8Array(0) }))).length; }
  /** 校验PDF：页数、每页图片尺寸 */
  function verifyPdf(u8) {
    let s = ''; const step = 1 << 16;
    for (let i = 0; i < u8.length; i += step) s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(u8.length, i + step)));
    const m = /\/Type \/Pages \/Count (\d+)/.exec(s);
    const pages = (s.match(/\/Type \/Page /g) || []).length;
    const ok = s.startsWith('%PDF-') && s.trimEnd().endsWith('%%EOF') && m && +m[1] === pages;
    return { ok: !!ok, pages, bytes: u8.length };
  }

  /* ---------- 精准压缩（循环搜索分辨率与质量） ---------- */
  const MP_LEVELS = [8, 6.5, 5.2, 4.3, 3.6, 3.0, 2.5, 2.1, 1.8, 1.55, 1.3, 1.1, 0.95, 0.8, 0.67, 0.56, 0.46, 0.38, 0.3];
  const READABLE_MP = 1.1; // 约等于 A4 每边 ~880×1250 像素，常规字号仍可辨认
  /**
   * pages: [{w,h}]；encode(i, w, h, q) => Promise<Uint8Array(JPEG)>
   * 返回 {pdf, quality, mp, warn, sizes}
   */
  async function compressToLimit(pages, limit, encode, onProgress, title) {
    const overhead = pdfOverhead(pages.length) + 64;
    const cache = new Map();
    const dims = (p, mp) => { const m = p.w * p.h / 1e6; if (m <= mp) return [p.w, p.h]; const k = Math.sqrt(mp / m); return [Math.max(16, Math.round(p.w * k)), Math.max(16, Math.round(p.h * k))]; };
    let passes = 0;
    async function pass(mp, q) {
      q = Math.round(q * 100) / 100;
      const key = mp + '|' + q;
      if (cache.has(key)) return cache.get(key);
      const jpegs = []; let total = overhead;
      for (let i = 0; i < pages.length; i++) {
        const [w, h] = dims(pages[i], mp);
        const j = await encode(i, w, h, q); jpegs.push({ jpeg: j, w, h }); total += j.length;
        onProgress && onProgress({ mp, q, page: i + 1, pages: pages.length, passes });
      }
      passes++;
      const r = { mp, q, total, jpegs }; cache.set(key, r); return r;
    }
    async function bestQ(mp, lo, hi) { // 在 [lo,hi] 内找能放下的最高质量
      let ok = null;
      const rlo = await pass(mp, lo); if (rlo.total > limit) return null; ok = rlo;
      const rhi = await pass(mp, hi); if (rhi.total <= limit) return rhi;
      while (hi - lo > 0.035) {
        const mid = (lo + hi) / 2, r = await pass(mp, mid);
        if (r.total <= limit) { ok = r; lo = mid; } else hi = mid;
      }
      return ok;
    }
    const maxMP = Math.max(...pages.map(p => p.w * p.h / 1e6));
    const levels = MP_LEVELS.filter(m => m < maxMP * 1.0001); levels.unshift(Math.min(maxMP, MP_LEVELS[0]));
    const uniq = [...new Set(levels.map(x => +x.toFixed(3)))];
    const Q0 = 0.55, QMAX = 0.9;
    let res = null, warn = '';
    // 阶段A：质量0.55起，分辨率从高到低（按实际大小跳级）
    let i = 0;
    while (i < uniq.length && uniq[i] >= READABLE_MP - 1e-9) {
      const r = await pass(uniq[i], Q0);
      if (r.total <= limit) { res = await bestQ(uniq[i], Q0, QMAX); break; }
      const want = uniq[i] * (limit - overhead) / (r.total - overhead) * 1.04;
      let j = i + 1; while (j < uniq.length && uniq[j] > want && uniq[j] >= READABLE_MP) j++;
      i = Math.max(i + 1, Math.min(j, uniq.length - 1));
      if (uniq[i] < READABLE_MP) break;
    }
    // 阶段B：保持可读分辨率，降低质量到0.38（仍保持可读分辨率）
    if (!res) {
      const mp = uniq.find(m => m <= READABLE_MP + 1e-9) || uniq[uniq.length - 1];
      res = await bestQ(mp, 0.38, Q0);
      if (res) warn = '为满足大小上限，图片质量已降低，请放大检查小字是否清楚';
    }
    // 阶段C：继续降低分辨率
    if (!res) {
      for (const mp of uniq.filter(m => m < READABLE_MP)) {
        res = await bestQ(mp, 0.3, 0.5);
        if (res) { warn = '页数较多或上限较小，清晰度明显下降，小字可能难以辨认，建议调高大小上限'; break; }
      }
    }
    if (!res) throw new Error('即使最大限度压缩也无法低于设定上限，请调高大小上限或减少页数');
    // 合成并按实际字节校验，超出则逐步降质量
    let pdf, cur = res, guard = 0;
    for (;;) {
      pdf = makePdf(cur.jpegs, title);
      if (pdf.length <= limit) break;
      if (++guard > 20 || cur.q <= 0.2) throw new Error('无法压缩到上限以内');
      cur = await pass(cur.mp, cur.q - 0.03);
    }
    return { pdf, quality: cur.q, mp: cur.mp, warn, passes, dims: cur.jpegs.map(j => [j.w, j.h]) };
  }

  /* ---------- 姓名、日期识别 ---------- */
  const NAME_KEYS = ['患者姓名', '病人姓名', '就诊人姓名', '就诊人', '姓名', '交款人', '缴款人', '付款人', '患者', '病人', '病员'];
  const NAME_STOP = ['性别', '性', '男', '女', '年龄', '岁', '科室', '科别', '门诊', '住院', '病历', '日期', '卡号', '民族', '身份', '职业', '单位', '电话', '地址', '诊断', '就诊', '费别', '医保', '编号', '床号', '号'];
  const DATE_KEYS = ['就诊日期', '就诊时间', '诊断证明日期', '诊断日期', '证明日期', '开具日期', '开具时间', '出具日期', '开单日期', '开立日期', '就医日期', '门诊日期', '日期', '时间'];
  const CJK = /[\u4e00-\u9fa5]/;
  function norm(t) {
    return String(t || '').replace(/\s+/g, '').replace(/[：﹕∶]/g, ':')
      .replace(/(?<=\d)[Oo〇]|[Oo〇](?=\d)/g, '0').replace(/(?<=\d)[lI|丨]|[lI|丨](?=\d)/g, '1')
      .replace(/[－—–]/g, '-').replace(/[／]/g, '/').replace(/[．。](?=\d)/g, '.');
  }
  function cutName(s) {
    let m = (s.match(/^[\u4e00-\u9fa5·]+/) || [''])[0];
    let cut = m.length;
    for (const w of NAME_STOP) { const k = m.indexOf(w, 2); if (k >= 2 && k < cut) cut = k; }
    m = m.slice(0, Math.min(cut, 4));
    return m.length >= 2 ? m : '';
  }
  const DATE_RE = /(20\d{2})\s*[年\-\/.]\s*(\d{1,2})\s*[月\-\/.]\s*(\d{1,2})\s*日?/g;
  function findDates(s) {
    const r = []; let m; DATE_RE.lastIndex = 0;
    while ((m = DATE_RE.exec(s))) {
      const y = +m[1], mo = +m[2], d = +m[3];
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) r.push({ y, m: mo, d, idx: m.index });
    }
    if (!r.length) { // 连写日期，如 20261207（前后不能紧挨其他数字）
      const R8 = /(?<!\d)(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)/g;
      while ((m = R8.exec(s))) r.push({ y: +m[1], m: +m[2], d: +m[3], idx: m.index });
    }
    return r;
  }
  function rightNeighbor(lines, L) {
    const [x0, y0, x1, y1] = L.box, hh = y1 - y0;
    let best = null, bd = Infinity;
    for (const o of lines) {
      if (o === L) continue;
      const [a0, b0, a1, b1] = o.box;
      const ov = Math.min(y1, b1) - Math.max(y0, b0);
      if (ov < 0.4 * Math.min(hh, b1 - b0)) continue;
      const dx = a0 - x1; if (dx < -hh * 0.5 || dx > hh * 12) continue;
      if (dx < bd) { bd = dx; best = o; }
    }
    return best;
  }
  /** lines: [{text, box:[x0,y0,x1,y1], conf}] 按阅读顺序 */
  function parseFields(lines) {
    const L = lines.map(l => ({ ...l, t: norm(l.text) }));
    const res = { name: '', nameHint: '', date: null, dateHint: '', dateCandidates: [] };
    // 姓名
    outer: for (const key of NAME_KEYS) {
      for (const l of L) {
        const k = l.t.indexOf(key); if (k < 0) continue;
        if ((key === '患者' || key === '病人' || key === '病员') && /(患者|病人|病员)(签字|签名|须知|自述|主诉|来源|类型|编号|ID|号)/.test(l.t)) continue;
        const rawAfter = l.t.slice(k + key.length);
        // “交款人统一社会信用代码”这类：非“姓名”类字段后面必须紧跟冒号
        if (!/姓名$/.test(key) && /^[\u4e00-\u9fa5]/.test(rawAfter)) continue;
        let after = rawAfter.replace(/^[:：\-]+/, '');
        let nm = cutName(after);
        let src = 'same';
        if (!nm && after.replace(/[^\u4e00-\u9fa5]/g, '').length === 0) {
          const nb = rightNeighbor(L, l); if (nb) { nm = cutName(nb.t.replace(/^[:：]+/, '')); src = 'right'; }
        }
        if (nm) { res.name = nm; res.nameHint = '识别自“' + key + '”' + (l.conf < 0.85 ? '（置信度偏低，请核对）' : ''); break outer; }
      }
    }
    // 日期
    for (const key of DATE_KEYS) {
      let found = null;
      for (const l of L) {
        const k = l.t.indexOf(key); if (k < 0) continue;
        let ds = findDates(l.t.slice(k + key.length));
        if (!ds.length) { const nb = rightNeighbor(L, l); if (nb) ds = findDates(nb.t); }
        if (ds.length) { found = ds[0]; break; }
      }
      if (found) { res.date = found; res.dateHint = '识别自“' + key + '”'; break; }
    }
    const all = []; for (const l of L) for (const d of findDates(l.t)) all.push(d);
    const keyOf = (d) => d.y + '-' + d.m + '-' + d.d;
    const uniq = [...new Map(all.map(d => [keyOf(d), d])).values()];
    res.dateCandidates = uniq.map(d => ({ y: d.y, m: d.m, d: d.d }));
    if (!res.date && uniq.length === 1) { res.date = uniq[0]; res.dateHint = '页面上只有这一个日期，请核对是否为就诊日期'; }
    else if (!res.date && uniq.length > 1) res.dateHint = '找到多个日期，请从候选中选择';
    else if (!res.date) res.dateHint = '未识别到日期，请手动填写';
    if (!res.name) res.nameHint = '未识别到姓名，请手动填写';
    if (res.date) res.date = { y: res.date.y, m: res.date.m, d: res.date.d };
    return res;
  }

  /* ---------- 姓名转拼音 ---------- */
  const COMPOUND = { '欧阳': 'OuYang', '司马': 'SiMa', '上官': 'ShangGuan', '诸葛': 'ZhuGe', '东方': 'DongFang', '皇甫': 'HuangFu', '尉迟': 'YuChi', '公孙': 'GongSun', '慕容': 'MuRong', '长孙': 'ZhangSun', '宇文': 'YuWen', '司徒': 'SiTu', '夏侯': 'XiaHou', '轩辕': 'XuanYuan', '令狐': 'LingHu', '端木': 'DuanMu', '澹台': 'TanTai', '万俟': 'MoQi', '单于': 'ChanYu', '呼延': 'HuYan', '南宫': 'NanGong', '西门': 'XiMen', '申屠': 'ShenTu', '独孤': 'DuGu', '百里': 'BaiLi', '钟离': 'ZhongLi', '闻人': 'WenRen', '赫连': 'HeLian', '太史': 'TaiShi', '公羊': 'GongYang' };
  const SURNAME = { '单': 'shan', '曾': 'zeng', '解': 'xie', '仇': 'qiu', '朴': 'piao', '查': 'zha', '区': 'ou', '乐': 'yue', '盖': 'ge', '缪': 'miao', '覃': 'qin', '翟': 'zhai', '种': 'chong', '秘': 'bi', '柏': 'bai', '薄': 'bo', '召': 'shao', '繁': 'po', '员': 'yun', '隗': 'wei', '宓': 'mi', '句': 'gou', '莘': 'shen', '华': 'hua', '任': 'ren', '沈': 'shen', '贾': 'jia', '那': 'na', '冼': 'xian', '尉': 'wei', '祭': 'zhai', '阚': 'kan', '谌': 'chen', '眭': 'sui', '车': 'che', '卜': 'bu', '过': 'guo', '都': 'du', '叶': 'ye', '乜': 'nie', '石': 'shi', '燕': 'yan', '藏': 'zang', '臧': 'zang', '粘': 'nian', '蕃': 'pi', '侯': 'hou', '殷': 'yin', '弗': 'fu', '么': 'yao', '折': 'she', '朝': 'chao', '曲': 'qu', '强': 'qiang', '降': 'jiang', '纪': 'ji', '宁': 'ning', '相': 'xiang', '谷': 'gu', '和': 'he', '舍': 'she', '吾': 'wu', '佘': 'she', '长': 'chang', '万': 'wan', '应': 'ying', '於': 'yu', '洗': 'xian', '蛾': 'yi' };
  const cap = (s) => s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : '';
  /** pyFn(str) => 每个汉字的无调拼音数组；polyFn(ch) => 该字所有读音数组（可选） */
  function nameToPinyin(name, pyFn, polyFn) {
    name = String(name || '').replace(/[^\u4e00-\u9fa5]/g, '');
    if (!name) return { py: '', poly: [] };
    const all = (pyFn(name) || []).map(s => cap(String(s).replace(/ü|v:/g, 'v')));
    let k = 0, head = '';
    if (COMPOUND[name.slice(0, 2)] && name.length > 2) { head = COMPOUND[name.slice(0, 2)]; k = 2; }
    else if (SURNAME[name[0]]) { head = cap(SURNAME[name[0]]); k = 1; }
    const out = head + all.slice(k).join('');
    const poly = [];
    if (polyFn) for (let i = k; i < name.length; i++) {
      const rs = [...new Set((polyFn(name[i]) || []).map(x => String(x).replace(/ü/g, 'v')))];
      if (rs.length > 1) poly.push(name[i] + '（' + rs.join('/') + '）');
    }
    return { py: out.replace(/[^A-Za-z]/g, ''), poly };
  }
  function makeFileName(py, date) {
    const p = String(py || '').replace(/[^A-Za-z0-9]/g, '') || 'Unnamed';
    const d = date ? String(date.m).padStart(2, '0') + String(date.d).padStart(2, '0') : '';
    return (d ? p + '_' + d : p) + '.pdf';
  }

  /* ---------- 方向打分（供OCR模块使用） ---------- */
  function textScore(results) {
    let s = 0, chars = 0;
    for (const r of results) {
      if (!r || r.conf < 0.45) continue;
      const t = r.text || '';
      let c = 0, a = 0; for (const ch of t) { if (CJK.test(ch)) c++; else if (/[0-9A-Za-z]/.test(ch)) a++; }
      s += (c + 0.3 * a) * r.conf * r.conf; chars += c;
    }
    return { score: s, chars };
  }

  const Core = { newImg, resize, rotate, detectPaper, warp, quadOutSize, orderQuad, enhance, makePdf, verifyPdf, pageSizePt, compressToLimit, parseFields, nameToPinyin, makeFileName, textScore, findDates, norm, cutName };
  if (typeof module !== 'undefined' && module.exports) module.exports = Core; else root.Core = Core;
})(typeof self !== 'undefined' ? self : this);
