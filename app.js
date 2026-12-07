/* 医疗凭证转PDF - 界面逻辑。所有图片只在本机内存里处理，不写入任何存储，关闭页面即清除 */
{
  const $ = (id) => document.getElementById(id);
  const MAX_BASE = 3000, MAX_FLAT = 2600;
  const items = []; let selId = null, uid = 0, busy = false;
  let fnameTouched = false, viewMode = 'proc', zoom = 0;
  const S = { name: '', date: null, py: '', poly: [] };

  /* ---------- 工具 ---------- */
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const cv = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const free = (c) => { if (c && c.getContext) { c.width = 1; c.height = 1; } };
  const toBlob = (c, q) => new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('图片编码失败')), 'image/jpeg', q));
  const fmtKB = (n) => (n / 1000).toFixed(1) + ' KB';
  function setProg(t) { $('prog').textContent = t || ''; }
  function setBar(f) { $('bar').firstElementChild.style.width = (f == null ? 0 : Math.round(f * 100)) + '%'; }

  async function decode(blob, name) {
    try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch (e) { }
    const tryImg = async (b) => { const u = URL.createObjectURL(b); try { const im = new Image(); im.src = u; await im.decode(); return im; } finally { setTimeout(() => URL.revokeObjectURL(u), 1000); } };
    try { return await tryImg(blob); } catch (e) { }
    if (/\.(heic|heif)$/i.test(name || '') || /hei[cf]/i.test(blob.type)) {
      await OCR.loadExtra('heic');
      const j = await self.heic2any({ blob, toType: 'image/jpeg', quality: 0.95 });
      return tryImg(Array.isArray(j) ? j[0] : j);
    }
    throw new Error('无法读取这张图片的格式');
  }
  const dimsOf = (im) => [im.width || im.naturalWidth, im.height || im.naturalHeight];
  const close = (im) => { if (im && im.close) im.close(); };

  // 原图（按EXIF方向摆正、最长边≤3000）——只缓存最近2张，省内存
  const baseCache = [];
  async function getBase(it) {
    const hit = baseCache.find(x => x.id === it.id); if (hit) return hit.c;
    const im = await decode(it.file, it.name), [w, h] = dimsOf(im), k = Math.min(1, MAX_BASE / Math.max(w, h));
    const c = cv(Math.round(w * k), Math.round(h * k)), g = c.getContext('2d');
    g.imageSmoothingQuality = 'high'; g.drawImage(im, 0, 0, c.width, c.height); close(im);
    it.bw = c.width; it.bh = c.height;
    baseCache.unshift({ id: it.id, c }); while (baseCache.length > 2) free(baseCache.pop().c);
    return c;
  }
  function imgDataOf(c) { const d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height); return { w: c.width, h: c.height, data: d.data }; }
  function canvasFromImg(img) { const c = cv(img.w, img.h); c.getContext('2d').putImageData(new ImageData(img.data, img.w, img.h), 0, 0); return c; }

  function drawRot(src, rot, w, h, target) {
    rot = ((rot % 360) + 360) % 360;
    const c = target || cv(w, h); if (target) { c.width = w; c.height = h; }
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.save();
    g.translate(w / 2, h / 2); g.rotate(rot * Math.PI / 180);
    const dw = rot % 180 ? h : w, dh = rot % 180 ? w : h;
    g.drawImage(src, -dw / 2, -dh / 2, dw, dh); g.restore(); return c;
  }
  const finalDims = (it) => it.rot % 180 ? [it.fh, it.fw] : [it.fw, it.fh];

  /* ---------- 处理流程 ---------- */
  async function autoQuad(base) {
    const k = Math.min(1, 900 / Math.max(base.width, base.height));
    const s = cv(Math.round(base.width * k), Math.round(base.height * k)); s.getContext('2d').drawImage(base, 0, 0, s.width, s.height);
    const r = Core.detectPaper(imgDataOf(s)); free(s);
    return { quad: r.quad ? r.quad.map(([x, y]) => [x / k, y / k]) : null, note: r.note };
  }
  async function buildFlat(it, base) {
    let img;
    if (it.quad) img = Core.warp(imgDataOf(base), it.quad, MAX_FLAT);
    else { const k = Math.min(1, MAX_FLAT / Math.max(base.width, base.height)); const c = cv(Math.round(base.width * k), Math.round(base.height * k)); c.getContext('2d').drawImage(base, 0, 0, c.width, c.height); img = imgDataOf(c); free(c); }
    if (it.enh) img = Core.enhance(img);
    const c = canvasFromImg(img);
    it.flat = await toBlob(c, 0.93); it.fw = c.width; it.fh = c.height;
    return c;
  }
  async function makeThumb(it, flatCanvas) {
    let src = flatCanvas, own = false;
    if (!src) { src = await decode(it.flat); own = true; }
    const [w, h] = finalDims(it), k = 160 / Math.max(w, h);
    const t = drawRot(src, it.rot, Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
    if (own) close(src);
    it.thumb = t.toDataURL('image/jpeg', 0.8); free(t);
  }

  async function processItem(it, opts) {
    opts = opts || {};
    it.state = 'work'; it.err = ''; render();
    try {
      const base = await getBase(it);
      if (opts.autoCrop !== false) { const a = await autoQuad(base); it.quad = a.quad; it.autoQuadV = a.quad; it.cropNote = a.note; }
      it.enh = $('optEnh').checked;
      const flat = await buildFlat(it, base);
      if (!it.rotManual && OCR.ready()) {
        const k = Math.min(1, 1400 / Math.max(flat.width, flat.height));
        const small = k < 1 ? drawRot(flat, 0, Math.round(flat.width * k), Math.round(flat.height * k)) : flat;
        const o = await OCR.orientation(small); if (small !== flat) free(small);
        it.rot = o.rot; it.rotLow = o.low; it.rotChecked = true;
      } else if (!it.rotManual) { it.rot = it.rot || 0; it.rotChecked = false; }
      await makeThumb(it, flat);
      if (opts.readFields) await readFields(it, flat);
      free(flat);
      it.state = 'done';
    } catch (e) { console.error(e); it.state = 'err'; it.err = e.message || String(e); }
    render(); if (it.id === selId) showView();
  }

  async function readFields(it, flat, fillOnly) {
    if (!OCR.ready()) { $('nameHint').textContent = '识别组件未就绪，请手动填写姓名和日期'; return; }
    let own = false;
    if (!flat) { flat = await decode(it.flat); own = true; }
    const [w, h] = finalDims(it), k = Math.min(1, 2000 / Math.max(w, h));
    const up = drawRot(flat, it.rot, Math.round(w * k), Math.round(h * k)); if (own) close(flat);
    const pageNo = items.indexOf(it) + 1;
    setProg(`正在识别第${pageNo}页的姓名和日期…`);
    const lines = await OCR.readAll(up); free(up);
    const f = Core.parseFields(lines);
    const src = pageNo > 1 ? `（第${pageNo}页）` : '';
    if (!fillOnly || !$('pname').value.trim()) { if (f.name) { $('pname').value = f.name; S.nameHint = f.nameHint + src; } else if (!fillOnly) S.nameHint = f.nameHint; }
    if (!fillOnly || !$('pdate').value) {
      if (f.date) { $('pdate').value = f.date.y + '-' + String(f.date.m).padStart(2, '0') + '-' + String(f.date.d).padStart(2, '0'); S.dateHint = f.dateHint + src; S.cands = f.dateCandidates; }
      else if (!fillOnly) { S.dateHint = f.dateHint; S.cands = f.dateCandidates; }
    }
    onNameDate();
    return f;
  }
  // 第1页没认出姓名或日期时，往后最多再找4页
  async function fillFromOtherPages() {
    for (let i = 1; i < Math.min(items.length, 5); i++) {
      if ($('pname').value.trim() && $('pdate').value) break;
      if (items[i].state === 'done') await readFields(items[i], null, true);
    }
  }

  function onNameDate() {
    const nm = $('pname').value.trim(), dv = $('pdate').value;
    const date = dv ? { m: +dv.slice(5, 7), d: +dv.slice(8, 10) } : null;
    let py = '', poly = [];
    if (nm) {
      if (/^[A-Za-z]+$/.test(nm)) py = nm;
      else if (self.pinyinPro) { const r = Core.nameToPinyin(nm, OCR.pinyinOf, OCR.polyOf); py = r.py; poly = r.poly; }
    }
    if (!fnameTouched) $('fname').value = (nm || date) ? Core.makeFileName(py || (nm ? '' : ''), date).replace(/\.pdf$/, '') : '';
    const hs = [];
    if (S.nameHint) hs.push(esc(S.nameHint));
    if (S.dateHint) hs.push(esc(S.dateHint));
    if (nm && !py) hs.push('<span class="w">拼音组件未加载，请把文件名中的姓名改成拼音</span>');
    if (poly.length) hs.push('<span class="w">含多音字：' + esc(poly.join('、')) + '，请核对文件名拼音</span>');
    $('nameHint').innerHTML = hs.join('；') || '处理第1张图片后自动识别姓名和日期';
    $('nameHint').className = 'hint' + (poly.length || /请|未/.test(hs.join('')) ? ' w' : '');
    const ch = (S.cands || []).length > 1 ? S.cands : [];
    $('dateChips').innerHTML = ch.map(c => `<button data-d="${c.y}-${String(c.m).padStart(2, '0')}-${String(c.d).padStart(2, '0')}">${c.y}年${c.m}月${c.d}日</button>`).join('');
  }

  async function runAll() {
    if (busy || !items.length) return;
    busy = true; lock();
    try {
      if (!OCR.ready()) { setProg('正在加载识别组件…'); try { await initOCR(); } catch (e) { } }
      for (let i = 0; i < items.length; i++) {
        setProg(`正在处理 ${i + 1}/${items.length}：裁边、校正、识别方向…`); setBar((i) / items.length);
        await processItem(items[i], { readFields: i === 0 });
      }
      if (OCR.ready()) await fillFromOtherPages();
      const low = items.filter(x => x.rotLow).length, err = items.filter(x => x.state === 'err').length;
      setProg(`处理完成${low ? `，${low} 页方向需要人工确认（标“请检查”）` : ''}${err ? `，${err} 页出错` : ''}。请逐页查看后生成PDF`);
    } finally { busy = false; setBar(null); lock(); }
  }

  /* ---------- 列表 ---------- */
  function addFiles(files) {
    const arr = [...files].filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|heic|heif|bmp|webp)$/i.test(f.name));
    if (!arr.length) return;
    for (const f of arr) items.push({ id: ++uid, file: f, name: f.name, state: 'new', rot: 0, rotManual: false, quad: null });
    render(); if (!selId) select(items[0].id);
    setProg(`已添加 ${arr.length} 张，共 ${items.length} 张。点“一键智能处理”`);
  }
  function stText(it) {
    const s = [];
    if (it.state === 'new') s.push('待处理' + (it.rotManual ? `（已手动旋转${it.rot}°，处理时保留）` : ''));
    if (it.state === 'work') s.push('<b>处理中…</b>');
    if (it.state === 'err') s.push('<span class="e">出错：' + esc(it.err) + '</span>');
    if (it.state === 'done') {
      s.push(it.reset ? '原图（未裁剪）' : (it.quad ? (it.manualCrop ? '已手动裁剪' : '<span class="g">已裁边</span>') : '未裁剪（' + esc(it.cropNote || '保留整图') + '）'));
      const r = it.rot ? `已旋转${it.rot}°` : '方向正常';
      if (it.rotManual) s.push('方向：' + r + '（手动）');
      else if (!it.rotChecked) s.push('<span class="w">方向未自动识别，请检查</span>');
      else if (it.rotLow) s.push('<span class="w">⚠ 方向不确定，请检查</span>');
      else s.push('<span class="g">方向：' + r + '</span>');
      if (it.flagged) s.push('<span class="e">复核：可能倒置</span>');
    }
    return s.join(' · ');
  }
  function render() {
    $('empty').classList.toggle('hide', items.length > 0);
    $('list').innerHTML = items.map((it, i) => `<li class="it${it.id === selId ? ' sel' : ''}" data-id="${it.id}" draggable="true">
      <div class="no">${i + 1}</div>
      <div class="th" style="${it.thumb ? `background-image:url(${it.thumb})` : ''}"></div>
      <div class="meta"><div class="st" title="${esc(it.name)}">${stText(it)}</div>
      <div class="ops"><button data-a="up" ${i === 0 ? 'disabled' : ''}>上移</button><button data-a="down" ${i === items.length - 1 ? 'disabled' : ''}>下移</button><button data-a="rl">↺</button><button data-a="rr">↻</button><button data-a="del">删除</button></div></div></li>`).join('');
    lock();
  }
  function lock() {
    $('btnRun').disabled = busy || !items.length; $('btnPdf').disabled = busy || !items.length;
    $('btnClear').disabled = busy; $('btnReread').disabled = busy || !items.length || items[0].state !== 'done';
  }
  function select(id) { selId = id; render(); showView(); if (window.innerWidth < 900) $('viewer').classList.add('open'); setTimeout(applyZoom, 50); }

  async function rotateItem(it, d) {
    it.rot = ((it.rot || 0) + d + 360) % 360; it.rotManual = true; it.flagged = false;
    try {
      if (!it.flat) { // 还没处理：先用原图生成预览，这样转动马上能看到
        const base = await getBase(it); const sq = it.quad; it.quad = null; it.enh = false;
        const f = await buildFlat(it, base); it.quad = sq; free(f);
      }
      await makeThumb(it);
    } catch (e) { console.error(e); setProg('旋转预览失败：' + (e.message || e)); }
    render(); if (it.id === selId) showView();
  }

  $('list').addEventListener('click', async (e) => {
    const li = e.target.closest('.it'); if (!li) return;
    const id = +li.dataset.id, i = items.findIndex(x => x.id === id), it = items[i], a = e.target.dataset.a;
    if (!a) return select(id);
    if (busy && a !== 'up' && a !== 'down') return;
    if (a === 'up' && i > 0) [items[i - 1], items[i]] = [items[i], items[i - 1]];
    if (a === 'down' && i < items.length - 1) [items[i + 1], items[i]] = [items[i], items[i + 1]];
    if (a === 'del') { items.splice(i, 1); if (selId === id) { selId = items[Math.min(i, items.length - 1)]?.id || null; showView(); } }
    if (a === 'rl') return rotateItem(it, -90);
    if (a === 'rr') return rotateItem(it, 90);
    render();
  });
  // 电脑上拖动排序
  let dragId = null;
  $('list').addEventListener('dragstart', (e) => { const li = e.target.closest('.it'); if (!li) return; dragId = +li.dataset.id; li.classList.add('drag'); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', 'x'); } catch (_) { } });
  $('list').addEventListener('dragover', (e) => { if (dragId == null) return; e.preventDefault(); document.querySelectorAll('.dropto').forEach(x => x.classList.remove('dropto')); const li = e.target.closest('.it'); if (li) li.classList.add('dropto'); });
  $('list').addEventListener('drop', (e) => {
    if (dragId == null) return; e.preventDefault(); e.stopPropagation();
    const li = e.target.closest('.it'); const from = items.findIndex(x => x.id === dragId);
    if (li && from >= 0) { const to = items.findIndex(x => x.id === +li.dataset.id); const [m] = items.splice(from, 1); items.splice(to, 0, m); }
    dragId = null; render();
  });
  $('list').addEventListener('dragend', () => { dragId = null; render(); });

  // 导入
  $('file').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  $('btnAdd').onclick = () => $('file').click();
  const dz = $('drop');
  window.addEventListener('dragover', (e) => { if (dragId != null) return; e.preventDefault(); dz.classList.add('over'); });
  window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) dz.classList.remove('over'); });
  window.addEventListener('drop', (e) => { if (dragId != null) return; e.preventDefault(); dz.classList.remove('over'); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });

  $('btnRun').onclick = runAll;
  $('btnClear').onclick = () => {
    if (!items.length) return;
    confirmBox('清空列表？', '只清除本页面里的图片，不会删除相册或电脑里的原图。', [['取消', null], ['清空', 'ok', 'pri']]).then(v => {
      if (v !== 'ok') return;
      items.length = 0; selId = null; baseCache.splice(0).forEach(x => free(x.c));
      $('pname').value = ''; $('pdate').value = ''; $('fname').value = ''; fnameTouched = false; S.cands = []; S.nameHint = S.dateHint = '';
      onNameDate(); render(); showView(); setProg('');
    });
  };
  $('btnReread').onclick = async () => { if (busy || !items[0] || !items[0].flat) return; busy = true; lock(); try { fnameTouched = false; await readFields(items[0]); await fillFromOtherPages(); setProg('已重新识别'); } finally { busy = false; lock(); } };

  /* ---------- 设置 ---------- */
  $('pname').addEventListener('input', onNameDate);
  $('pdate').addEventListener('change', onNameDate);
  $('fname').addEventListener('input', () => { fnameTouched = $('fname').value.trim() !== ''; const v = $('fname').value, c = v.replace(/[^A-Za-z0-9_]/g, ''); if (c !== v) $('fname').value = c; });
  $('dateChips').addEventListener('click', (e) => { const d = e.target.dataset.d; if (d) { $('pdate').value = d; onNameDate(); } });
  $('limitSel').addEventListener('change', () => $('customWrap').classList.toggle('hide', $('limitSel').value !== 'custom'));
  function limitBytes() {
    const v = $('limitSel').value;
    const kb = v === 'custom' ? Math.max(50, Math.floor(+$('limitCustom').value || 650)) : +v;
    return kb * 1000;
  }

  /* ---------- 预览与编辑 ---------- */
  let viewURL = null;
  async function showView() {
    const it = items.find(x => x.id === selId);
    $('cTools').classList.add('hide'); $('vTools').classList.remove('hide'); $('cropCv').classList.add('hide'); $('vImg').classList.remove('hide');
    if (viewURL) { URL.revokeObjectURL(viewURL); viewURL = null; }
    if (!it) { $('vImg').removeAttribute('src'); $('vTitle').textContent = '预览'; $('vInfo').textContent = ''; return; }
    const idx = items.indexOf(it) + 1;
    $('vTitle').textContent = `第 ${idx} 页`;
    $('vOrig').classList.toggle('on', viewMode === 'orig'); $('vProc').classList.toggle('on', viewMode === 'proc');
    const proc = viewMode === 'proc' && it.flat;
    let blob;
    if (proc) {
      const im = await decode(it.flat), [w, h] = finalDims(it);
      const c = drawRot(im, it.rot, w, h); close(im); blob = await toBlob(c, 0.9); free(c);
      $('vInfo').textContent = `处理后 ${w}×${h} 像素 · ${stText(it).replace(/<[^>]+>/g, '')}`;
    } else {
      blob = it.file;
      $('vInfo').textContent = (viewMode === 'proc' ? '尚未处理，显示原图 · ' : '原图 · ') + it.name + '（原文件不会被修改）';
      if (/\.(heic|heif)$/i.test(it.name)) { try { const b = await getBase(it); blob = await toBlob(b, 0.9); } catch (e) { } }
    }
    if (it.id !== selId) return;
    viewURL = URL.createObjectURL(blob); $('vImg').src = viewURL; $('vImg').onload = applyZoom;
  }
  function applyZoom() {
    const img = $('vImg'), st = $('stage'); if (!img.naturalWidth || st.clientWidth < 40) return;
    const fit = Math.min((st.clientWidth - 8) / img.naturalWidth, (st.clientHeight - 8) / img.naturalHeight);
    const z = zoom === 0 ? fit : fit * Math.pow(1.4, zoom);
    img.style.width = Math.round(img.naturalWidth * z) + 'px'; img.style.height = Math.round(img.naturalHeight * z) + 'px';
  }
  $('zIn').onclick = () => { zoom = Math.min(8, zoom + 1); applyZoom(); };
  $('zOut').onclick = () => { zoom = Math.max(-2, zoom - 1); applyZoom(); };
  $('zFit').onclick = () => { zoom = 0; applyZoom(); };
  window.addEventListener('resize', () => { applyZoom(); if (crop) drawCrop(); });
  $('vOrig').onclick = () => { viewMode = 'orig'; showView(); };
  $('vProc').onclick = () => { viewMode = 'proc'; showView(); };
  $('closeViewer').onclick = () => $('viewer').classList.remove('open');
  const cur = () => items.find(x => x.id === selId);
  $('rL').onclick = () => { const it = cur(); if (it && !busy) rotateItem(it, -90); };
  $('rR').onclick = () => { const it = cur(); if (it && !busy) rotateItem(it, 90); };
  $('r180').onclick = () => { const it = cur(); if (it && !busy) rotateItem(it, 180); };
  $('resetBtn').onclick = async () => {
    const it = cur(); if (!it || busy) return;
    busy = true; lock();
    try { const base = await getBase(it); it.quad = null; it.enh = false; it.reset = true; it.manualCrop = false; it.rot = 0; it.rotManual = true; const f = await buildFlat(it, base); await makeThumb(it, f); free(f); it.state = 'done'; }
    catch (e) { it.state = 'err'; it.err = e.message; }
    busy = false; render(); showView();
  };

  // 手动裁剪
  let crop = null;
  $('cropBtn').onclick = async () => {
    const it = cur(); if (!it || busy) return;
    const base = await getBase(it);
    if (!it.autoQuadV && !it.cropTried) { const a = await autoQuad(base); it.autoQuadV = a.quad; it.cropTried = true; }
    const q = (it.quad || it.autoQuadV || [[0, 0], [base.width, 0], [base.width, base.height], [0, base.height]]).map(p => p.slice());
    crop = { it, base, q, drag: -1 };
    $('vTools').classList.add('hide'); $('cTools').classList.remove('hide'); $('vImg').classList.add('hide'); $('cropCv').classList.remove('hide');
    drawCrop();
  };
  function drawCrop() {
    if (!crop) return;
    const st = $('stage'), c = $('cropCv'), b = crop.base;
    const k = Math.min((st.clientWidth - 30) / b.width, (st.clientHeight - 30) / b.height);
    crop.k = k; const pad = 14;
    c.width = Math.round(b.width * k + pad * 2); c.height = Math.round(b.height * k + pad * 2); crop.pad = pad;
    const g = c.getContext('2d'); g.fillStyle = '#2b3533'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(b, pad, pad, b.width * k, b.height * k);
    const P = crop.q.map(([x, y]) => [x * k + pad, y * k + pad]);
    g.fillStyle = 'rgba(0,0,0,.45)'; g.beginPath(); g.rect(0, 0, c.width, c.height); g.moveTo(...P[0]); for (let i = 3; i >= 0; i--) g.lineTo(...P[i]); g.closePath(); g.fill('evenodd');
    g.strokeStyle = '#3fe0c5'; g.lineWidth = 2; g.beginPath(); g.moveTo(...P[0]); P.slice(1).forEach(p => g.lineTo(...p)); g.closePath(); g.stroke();
    P.forEach(([x, y]) => { g.beginPath(); g.arc(x, y, 11, 0, 7); g.fillStyle = 'rgba(63,224,197,.35)'; g.fill(); g.lineWidth = 2.5; g.stroke(); });
  }
  const cvPos = (e) => { const r = $('cropCv').getBoundingClientRect(); return [(e.clientX - r.left) * $('cropCv').width / r.width, (e.clientY - r.top) * $('cropCv').height / r.height]; };
  $('cropCv').addEventListener('pointerdown', (e) => {
    if (!crop) return; const [x, y] = cvPos(e);
    let bi = -1, bd = 40; crop.q.forEach(([qx, qy], i) => { const d = Math.hypot(qx * crop.k + crop.pad - x, qy * crop.k + crop.pad - y); if (d < bd) { bd = d; bi = i; } });
    crop.drag = bi; if (bi >= 0) $('cropCv').setPointerCapture(e.pointerId);
  });
  $('cropCv').addEventListener('pointermove', (e) => {
    if (!crop || crop.drag < 0) return; const [x, y] = cvPos(e);
    crop.q[crop.drag] = [Math.max(0, Math.min(crop.base.width, (x - crop.pad) / crop.k)), Math.max(0, Math.min(crop.base.height, (y - crop.pad) / crop.k))]; drawCrop();
  });
  $('cropCv').addEventListener('pointerup', () => { if (crop) crop.drag = -1; });
  $('cAuto').onclick = async () => { if (!crop) return; const a = await autoQuad(crop.base); if (a.quad) { crop.q = a.quad; drawCrop(); } else setProg('自动识别失败：' + a.note); };
  $('cFull').onclick = () => { if (!crop) return; const b = crop.base; crop.q = [[0, 0], [b.width, 0], [b.width, b.height], [0, b.height]]; drawCrop(); };
  $('cCancel').onclick = () => { crop = null; showView(); };
  $('cApply').onclick = async () => {
    if (!crop || busy) return;
    const { it, base } = crop, raw = crop.q.map(p => p.slice()); crop = null;
    busy = true; lock(); setProg('正在应用裁剪…');
    try {
      const q = Core.orderQuad(raw);
      const full = q.every(([x, y]) => (x < 2 || x > base.width - 2) && (y < 2 || y > base.height - 2));
      it.quad = full ? null : q; it.manualCrop = !full; it.reset = false; it.enh = $('optEnh').checked;
      if (full) it.cropNote = '手动选择整张图';
      const f = await buildFlat(it, base); await makeThumb(it, f); free(f); it.state = 'done'; setProg('裁剪已应用');
    } catch (e) { it.state = 'err'; it.err = e.message; }
    busy = false; render(); showView();
  };

  /* ---------- 对话框 ---------- */
  function confirmBox(title, html, btns) {
    return new Promise(res => {
      $('sheet').innerHTML = `<h3>${esc(title)}</h3><div>${html}</div><div class="btns">${btns.map((b, i) => `<button data-i="${i}" class="${b[2] || ''}">${esc(b[0])}</button>`).join('')}</div>`;
      $('modal').classList.remove('hide');
      $('sheet').onclick = (e) => { const i = e.target.dataset.i; if (i == null) return; $('modal').classList.add('hide'); res(btns[+i][1]); };
    });
  }

  /* ---------- 生成 PDF ---------- */
  let lastPdf = null;
  $('btnPdf').onclick = async () => {
    if (busy || !items.length) return;
    if (items.some(x => x.state !== 'done')) {
      const v = await confirmBox('还有图片没处理', '有图片尚未处理或处理出错。先点“一键智能处理”，或直接按原图生成？', [['取消', null], ['先处理', 'run', 'pri'], ['未处理的按原图生成', 'raw']]);
      if (!v) return; if (v === 'run') return runAll();
    }
    let fname = $('fname').value.trim().replace(/[^A-Za-z0-9_]/g, '');
    if (!fname) {
      const v = await confirmBox('还没有文件名', '没有识别到姓名或日期。请在“文件名与大小”里填写患者姓名和就诊日期（或直接填文件名）。', [['去填写', 'fill', 'pri'], ['先用 Unnamed 生成', 'go']]);
      if (v !== 'go') { $('pname').focus(); $('settings').scrollIntoView({ behavior: 'smooth' }); return; }
      fname = 'Unnamed';
    }
    busy = true; lock();
    try {
      for (const it of items) if (it.state !== 'done') { setProg('处理原图：' + it.name); const b = await getBase(it); it.quad = null; it.enh = false; it.reset = true; const f = await buildFlat(it, b); await makeThumb(it, f); free(f); it.state = 'done'; }
      // 生成前复核方向
      if ($('optCheck').checked && OCR.ready()) {
        const bad = [];
        for (let i = 0; i < items.length; i++) {
          const it = items[i]; it.flagged = false; if (it.rotManual) continue;
          setProg(`复核文字方向 ${i + 1}/${items.length}…`); setBar(i / items.length);
          const im = await decode(it.flat), [w, h] = finalDims(it), k = Math.min(1, 1200 / Math.max(w, h));
          const c = drawRot(im, it.rot, Math.round(w * k), Math.round(h * k)); close(im);
          const o = await OCR.orientation(c, true); free(c);
          if (o.rot === 180 && !o.low) { it.flagged = true; bad.push(i + 1); }
        }
        setBar(null); render();
        if (bad.length) {
          const v = await confirmBox('有页面可能是倒的', `第 ${bad.join('、')} 页复核时像是上下颠倒。建议先在预览里看一眼。`, [['我去看看', null, 'pri'], ['把这些页翻转180°后生成', 'flip'], ['保持现状生成', 'keep']]);
          if (!v) { busy = false; lock(); const it = items[bad[0] - 1]; select(it.id); setProg(''); return; }
          if (v === 'flip') for (const n of bad) { const it = items[n - 1]; it.rot = (it.rot + 180) % 360; it.flagged = false; await makeThumb(it); }
          render();
        }
      }
      // 压缩
      const limit = limitBytes();
      const pages = items.map(it => { const [w, h] = finalDims(it); return { w, h }; });
      const tmp = cv(1, 1);
      const bmpCache = new Map();
      const encode = async (i, w, h, q) => {
        const it = items[i]; let im = bmpCache.get(i);
        if (!im) { im = await decode(it.flat); if (bmpCache.size >= 3) { const [k0, v0] = bmpCache.entries().next().value; close(v0); bmpCache.delete(k0); } bmpCache.set(i, im); }
        drawRot(im, it.rot, w, h, tmp);
        return new Uint8Array(await (await toBlob(tmp, q)).arrayBuffer());
      };
      let t0 = Date.now();
      const r = await Core.compressToLimit(pages, limit, encode, (p) => { if (Date.now() - t0 > 120) { t0 = Date.now(); setProg(`压缩中：第 ${p.passes + 1} 轮，质量 ${Math.round(p.q * 100)}，页 ${p.page}/${p.pages}`); } }, fname);
      bmpCache.forEach(close); free(tmp);
      const v = Core.verifyPdf(r.pdf);
      if (!v.ok || v.pages !== items.length || r.pdf.length > limit) throw new Error('PDF校验未通过（页数或大小不符），请重试');
      lastPdf = { bytes: r.pdf, name: fname + '.pdf' };
      setProg('');
      showResult(r, v, limit);
    } catch (e) { console.error(e); setProg(''); confirmBox('生成失败', esc(e.message || String(e)), [['知道了', null, 'pri']]); }
    finally { busy = false; setBar(null); lock(); }
  };

  function showResult(r, v, limit) {
    const file = new File([lastPdf.bytes], lastPdf.name, { type: 'application/pdf' });
    const canShare = navigator.canShare && navigator.canShare({ files: [file] });
    const canPick = 'showSaveFilePicker' in window;
    const dims = r.dims[0] ? r.dims.map(d => d[0] + '×' + d[1]) : [];
    const html = `<dl class="kv"><dt>文件名</dt><dd class="fname">${esc(lastPdf.name)}</dd>
      <dt>大小</dt><dd>${v.bytes.toLocaleString()} 字节（${fmtKB(v.bytes)}，上限 ${fmtKB(limit)}）</dd>
      <dt>页数</dt><dd>${v.pages} 页（与列表顺序一致）</dd>
      <dt>画质</dt><dd>JPEG 质量 ${Math.round(r.quality * 100)}，每页约 ${r.mp >= 1 ? r.mp.toFixed(1) : r.mp.toFixed(2)} 百万像素（第1页 ${dims[0] || ''}）</dd></dl>
      ${r.warn ? `<div class="warnbox">${esc(r.warn)}</div>` : ''}`;
    $('sheet').innerHTML = `<h3>PDF 已生成</h3>${html}<div class="btns">
      ${canShare ? '<button data-a="share" class="pri">分享 / 存到“文件”</button>' : ''}
      ${canPick ? `<button data-a="pick" class="${canShare ? '' : 'pri'}">保存到电脑上的文件夹…</button>` : ''}
      <button data-a="dl" class="${canShare || canPick ? '' : 'pri'}">下载</button>
      <button data-a="view">打开预览</button><button data-a="close" class="ghost">关闭</button></div>
      <div class="hint" id="saveHint"></div>`;
    $('modal').classList.remove('hide');
    $('sheet').onclick = async (e) => {
      const a = e.target.dataset.a; if (!a) return;
      const hint = (t) => { $('saveHint').textContent = t; };
      try {
        if (a === 'close') $('modal').classList.add('hide');
        if (a === 'share') { await navigator.share({ files: [file], title: lastPdf.name }); hint('已调出分享'); }
        if (a === 'pick') {
          const h = await window.showSaveFilePicker({ id: 'medpdf', suggestedName: lastPdf.name, types: [{ description: 'PDF', accept: { 'application/pdf': ['.pdf'] } }] });
          const w = await h.createWritable(); await w.write(lastPdf.bytes); await w.close();
          const f2 = await h.getFile(); hint(`已保存：${f2.name}（${f2.size.toLocaleString()} 字节）。下次会默认打开同一个文件夹`);
        }
        if (a === 'dl') { const u = URL.createObjectURL(file); const l = document.createElement('a'); l.href = u; l.download = lastPdf.name; document.body.appendChild(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000); hint('已下载到浏览器的“下载”文件夹（iPhone：文件 App › 下载项）'); }
        if (a === 'view') { const u = URL.createObjectURL(file); window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 120000); }
      } catch (err) { if (err && err.name !== 'AbortError') hint('操作未完成：' + err.message); }
    };
  }

  /* ---------- 识别组件与离线 ---------- */
  function initOCR() {
    $('net').className = 'pill'; $('net').textContent = '加载识别组件…';
    return OCR.init((f) => { setBar(f < 1 ? f : null); $('net').textContent = f < 1 ? `下载识别组件 ${Math.round(f * 100)}%` : '识别组件就绪'; })
      .then(async () => {
        const st = await OCR.cachedState();
        $('net').className = 'pill ok'; $('net').textContent = st.all ? '✓ 可离线使用' : '识别组件就绪';
        onNameDate();
        items.forEach(it => { if (it.state === 'done' && !it.rotChecked && !it.rotManual) it.state = 'new'; }); render();
      })
      .catch((e) => {
        setBar(null); $('net').className = 'pill bad'; $('net').textContent = '识别组件未加载';
        setProg('识别组件加载失败：' + e.message + '（仍可裁边、手动旋转和生成PDF）');
        throw e;
      });
  }
  initOCR().catch(() => { });
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { });
  window.addEventListener('beforeunload', (e) => { if (items.length) { e.preventDefault(); e.returnValue = ''; } });
  render(); onNameDate();
}
