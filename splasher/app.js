// Splasher: color stays on the person (or their skin), the rest turns gray.
// Everything runs in this page. The photo is never uploaded.
import { FilesetResolver, ImageSegmenter } from './vendor/tasks-vision/vision_bundle.mjs';

const MODEL = 'vendor/selfie_multiclass_256x256.tflite';
const WASM = 'vendor/tasks-vision/wasm';
const MAX_SIDE = 4096;   // largest photo we render (phone canvas limits)
const MASK_SIDE = 1024;  // the mask is worked out at this size, then scaled up
// Model classes: 0 background, 1 hair, 2 body skin, 3 face skin, 4 clothes, 5 other
const KEEP = { person: [1, 2, 3, 4, 5], skin: [2, 3] };

const $ = (id) => document.getElementById(id);
const view = $('view'), ctx = view.getContext('2d'), stage = $('stage');
let segmenter, photo, grayPhoto, masks, job = 0, fileName = 'photo';
let work;  // the result at full size: the splash, then your brush strokes
let savedStroke;  // the last brush stroke in the photo you saved
let strokes = [], current = null, finger = null, hover = null, pan = null, pinch = null, comparing = false;
let scale = 1, fitScale = 1, tx = 0, ty = 0;
const pointers = new Map();

const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const status = (text) => { $('status').textContent = text; };
const mode = () => document.querySelector('input[name=mode]:checked').value;
const brush = () => document.querySelector('input[name=brush]:checked').value;
const dpr = () => window.devicePixelRatio || 1;
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r)));

function loadSegmenter() {
  segmenter ??= (async () => {
    const files = await FilesetResolver.forVisionTasks(WASM);
    const make = (delegate) => ImageSegmenter.createFromOptions(files, {
      baseOptions: { modelAssetPath: MODEL, delegate },
      canvas: document.createElement('canvas'),
      runningMode: 'IMAGE', outputConfidenceMasks: true, outputCategoryMask: false,
    });
    // The processor path gives the same result on every device. One photo does not need the GPU.
    return make('CPU');
  })().catch((e) => { segmenter = undefined; throw e; });
  return segmenter;
}

// Turn "how likely is this pixel to be kept" into a soft-edged alpha mask.
// Mean of each pixel's (2r+1) square, using running sums.
function boxMean(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  const pass = (from, to, lines, len, step, stride) => {
    for (let l = 0; l < lines; l++) {
      const at = (i) => from[l * stride + Math.min(len - 1, Math.max(0, i)) * step];
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += at(i);
      for (let i = 0; i < len; i++) { to[l * stride + i * step] = sum / (2 * r + 1); sum += at(i + r + 1) - at(i - r); }
    }
  };
  pass(src, tmp, h, w, 1, w);
  pass(tmp, out, w, h, w, 1);
  return out;
}

// Color "guided filter" (He et al.): move the mask's edges onto the edges you can see in the photo,
// so shaded skin near a boundary keeps its color.
function followEdges(p, rgba, w, h, r = 8, eps = 1e-3) {
  const n = w * h, mean = (a) => boxMean(a, w, h, r);
  const I = [0, 1, 2].map((c) => Float32Array.from({ length: n }, (_, i) => rgba[i * 4 + c] / 255));
  const times = (a, b) => a.map((v, i) => v * b[i]);
  const mI = I.map(mean), mp = mean(p);
  const cov = I.map((c, k) => { const m = mean(times(c, p)); return m.map((v, i) => v - mI[k][i] * mp[i]); });
  const [rr, rg, rb, gg, gb, bb] = [[0, 0], [0, 1], [0, 2], [1, 1], [1, 2], [2, 2]].map(([x, y]) => {
    const m = mean(times(I[x], I[y]));
    return m.map((v, i) => v - mI[x][i] * mI[y][i] + (x === y ? eps : 0));
  });
  const a = [new Float32Array(n), new Float32Array(n), new Float32Array(n)], b = new Float32Array(n);
  for (let i = 0; i < n; i++) {  // solve the 3x3 system for each pixel
    const A = gg[i] * bb[i] - gb[i] * gb[i], B = gb[i] * rb[i] - rg[i] * bb[i], C = rg[i] * gb[i] - gg[i] * rb[i];
    const D = rr[i] * bb[i] - rb[i] * rb[i], E = rg[i] * rb[i] - rr[i] * gb[i], F = rr[i] * gg[i] - rg[i] * rg[i];
    const det = rr[i] * A + rg[i] * B + rb[i] * C, x = cov[0][i], y = cov[1][i], z = cov[2][i];
    a[0][i] = (A * x + B * y + C * z) / det;
    a[1][i] = (B * x + D * y + E * z) / det;
    a[2][i] = (C * x + E * y + F * z) / det;
    b[i] = mp[i] - a[0][i] * mI[0][i] - a[1][i] * mI[1][i] - a[2][i] * mI[2][i];
  }
  const ma = a.map(mean), mb = mean(b);
  return mb.map((v, i) => Math.min(1, Math.max(0, v + ma[0][i] * I[0][i] + ma[1][i] * I[1][i] + ma[2][i] * I[2][i])));
}

// Drop faint islands: keep only patches that touch a pixel the model was sure about.
function dropStrays(a, sure, w, h) {
  const seen = new Uint8Array(w * h), todo = [];
  const visit = (i) => { if (!seen[i] && a[i] > 0) { seen[i] = 1; todo.push(i); } };
  for (let i = 0; i < a.length; i++) if (sure[i] > 0.8) visit(i);
  while (todo.length) {
    const i = todo.pop(), x = i % w;
    if (x > 0) visit(i - 1);
    if (x < w - 1) visit(i + 1);
    if (i >= w) visit(i - w);
    if (i < w * (h - 1)) visit(i + w);
  }
  for (let i = 0; i < a.length; i++) if (!seen[i]) a[i] = 0;
}

function makeMask(conf, classes, w, h, guide) {
  const a = new Float32Array(w * h);
  for (const c of classes) for (let i = 0; i < a.length; i++) a[i] += conf[c][i];
  const sure = guide && a.slice();
  if (guide) a.set(followEdges(a, guide, w, h));
  for (let i = 0; i < a.length; i++) {
    const t = Math.min(1, Math.max(0, (a[i] - 0.3) / 0.4));
    a[i] = t * t * (3 - 2 * t);
  }
  if (guide) dropStrays(a, sure, w, h);
  const out = canvas(w, h), img = new ImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {  // 3x3 feather
    let sum = 0, n = 0;
    for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++)
      for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) { sum += a[v * w + u]; n++; }
    img.data[(y * w + x) * 4 + 3] = Math.round((sum / n) * 255);
  }
  out.getContext('2d').putImageData(img, 0, 0);
  return out;
}

function makeGray(source) {
  const out = canvas(source.width, source.height), g = out.getContext('2d', { willReadFrequently: true });
  g.drawImage(source, 0, 0);
  const img = g.getImageData(0, 0, out.width, out.height), d = img.data;
  for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
  g.putImageData(img, 0, 0);
  return out;
}

/* ---------- the result: splash first, then brush strokes in the order you made them ---------- */
function paintStroke(g, s, from = 0) {
  if (s.type === 'snap') { g.drawImage(s.paint, s.x, s.y, s.w, s.h); return; }
  // The brush paints with pixels from the color original or the gray copy, lined up with the photo.
  const paint = g.createPattern(s.type === 'color' ? photo : grayPhoto, 'no-repeat');
  g.fillStyle = g.strokeStyle = paint;
  g.lineCap = g.lineJoin = 'round';
  g.lineWidth = 2 * s.r;
  g.beginPath();
  if (s.pts.length === 1) { g.arc(s.pts[0][0], s.pts[0][1], s.r, 0, 7); g.fill(); return; }
  for (const [x, y] of s.pts.slice(Math.max(0, from - 1))) g.lineTo(x, y);
  g.stroke();
}

// Rebuild the result from scratch: after a mode change, an undo, or a cancelled stroke.
function render() {
  if (!masks) return;
  const color = canvas(work.width, work.height), c = color.getContext('2d');
  c.drawImage(photo, 0, 0);
  c.globalCompositeOperation = 'destination-in';
  c.drawImage(masks[mode()], 0, 0, work.width, work.height);
  const g = work.getContext('2d');
  g.drawImage(grayPhoto, 0, 0);
  g.drawImage(color, 0, 0);
  for (const s of strokes) paintStroke(g, s);
  view.dataset.mode = mode();
  view.dataset.strokes = strokes.length;
  $('undo').disabled = !strokes.length;
  // Something to recalculate: brush strokes made since the last time.
  $('snap').disabled = !strokes.length || strokes[strokes.length - 1].type === 'snap';
  draw();
}

/* ---------- recalculate: pull the brushed outline onto the edges in the photo ---------- */
// Which pixels are in color right now (model plus brush), for one rectangle of the photo at scale k.
function colorMask(x, y, w, h, k) {
  const out = canvas(Math.round(w * k), Math.round(h * k)), g = out.getContext('2d', { willReadFrequently: true });
  g.setTransform(out.width / w, 0, 0, out.height / h, -x * out.width / w, -y * out.height / h);
  g.drawImage(masks[mode()], 0, 0, work.width, work.height);
  for (const s of strokes) {
    if (s.type === 'snap') {
      g.globalCompositeOperation = 'destination-out'; g.drawImage(s.area, s.x, s.y, s.w, s.h);
      g.globalCompositeOperation = 'lighter'; g.drawImage(s.keep, s.x, s.y, s.w, s.h);
    } else {
      g.globalCompositeOperation = s.type === 'color' ? 'source-over' : 'destination-out';
      brushPath(g, s, s.r, '#000');
    }
    g.globalCompositeOperation = 'source-over';
  }
  return out;
}

function brushPath(g, s, r, style) {
  g.fillStyle = g.strokeStyle = style;
  g.lineCap = g.lineJoin = 'round';
  g.lineWidth = 2 * r;
  g.beginPath();
  if (s.pts.length === 1) { g.arc(s.pts[0][0], s.pts[0][1], r, 0, 7); g.fill(); return; }
  for (const [x, y] of s.pts) g.lineTo(x, y);
  g.stroke();
}

// How strong the photo's edge is at each pixel, 0 to 255.
function edgeStrength(rgba, w, h) {
  const n = w * h, out = new Uint8Array(n);
  const soft = [0, 1, 2].map((c) => boxMean(Float32Array.from({ length: n }, (_, i) => rgba[i * 4 + c]), w, h, 2));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, l = x ? i - 1 : i, r = x < w - 1 ? i + 1 : i, u = y ? i - w : i, d = y < h - 1 ? i + w : i;
    let sum = 0;
    for (const c of soft) sum += (c[r] - c[l]) ** 2 + (c[d] - c[u]) ** 2;
    out[i] = Math.min(255, 1.5 * Math.sqrt(sum));
  }
  return out;
}

// Re-decide a band of pixels along the outline, only near the new strokes. The two sides grow into
// the band from what is certain, taking the flattest pixels first, so they meet on the photo's edges.
// Where there is no edge to find, they meet on a smoothed version of your own line.
function snapEdges() {
  let first = strokes.length;
  while (first && strokes[first - 1].type !== 'snap') first--;
  const fresh = strokes.slice(first);
  if (!fresh.length) return false;
  const radii = fresh.map((s) => s.r).sort((a, b) => a - b), r = radii[radii.length >> 1];
  const reach = Math.max(6, Math.min(r * 0.7, Math.max(work.width, work.height) / 40));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of fresh) for (const [px, py] of s.pts) {
    x0 = Math.min(x0, px - s.r); y0 = Math.min(y0, py - s.r); x1 = Math.max(x1, px + s.r); y1 = Math.max(y1, py + s.r);
  }
  const pad = reach * 2;
  x0 = Math.max(0, Math.floor(x0 - pad)); y0 = Math.max(0, Math.floor(y0 - pad));
  x1 = Math.min(work.width, Math.ceil(x1 + pad)); y1 = Math.min(work.height, Math.ceil(y1 + pad));
  const bw = x1 - x0, bh = y1 - y0;
  if (bw < 4 || bh < 4) return false;
  const k = Math.min(1, Math.sqrt(1.5e6 / (bw * bh)));  // enough detail, without stalling a phone
  const mask = colorMask(x0, y0, bw, bh, k), w = mask.width, h = mask.height, n = w * h;
  const rect = () => {
    const c = canvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
    g.setTransform(w / bw, 0, 0, h / bh, -x0 * w / bw, -y0 * h / bh);
    return [c, g];
  };
  const alpha = mask.getContext('2d').getImageData(0, 0, w, h).data;
  const was = Uint8Array.from({ length: n }, (_, i) => (alpha[i * 4 + 3] > 127 ? 1 : 0));
  const [, near] = rect();
  for (const s of fresh) brushPath(near, s, s.r + reach, '#000');
  const nearData = near.getImageData(0, 0, w, h).data;
  const band = Math.max(3, Math.round(reach * k));

  const around = (i, fn) => {
    const x = i % w;
    if (x > 0) fn(i - 1);
    if (x < w - 1) fn(i + 1);
    if (i >= w) fn(i - w);
    if (i < n - w) fn(i + w);
  };
  // Distance from the current outline; pixels within the band are up for grabs.
  const open = new Uint8Array(n);
  let front = [];
  for (let i = 0; i < n; i++) around(i, (j) => { if (was[j] !== was[i] && !open[i] && nearData[i * 4 + 3] > 127) { open[i] = 1; front.push(i); } });
  for (let step = 1; step < band && front.length; step++) {
    const next = [];
    for (const i of front) around(i, (j) => { if (!open[j] && nearData[j * 4 + 3] > 127) { open[j] = 1; next.push(j); } });
    front = next;
  }

  const [, pic] = rect();
  pic.drawImage(photo, 0, 0);
  const edge = edgeStrength(pic.getImageData(0, 0, w, h).data, w, h);
  const rs = Math.max(2, band >> 1);
  const smooth = boxMean(boxMean(Float32Array.from(was), w, h, rs), w, h, rs);
  const label = Int8Array.from({ length: n }, (_, i) => (open[i] ? -1 : was[i]));
  const queue = Array.from({ length: 280 }, () => []);
  let level = 0;
  const offer = (j, side) => {
    if (label[j] !== -1) return;
    const cost = Math.min(279, Math.round(edge[j] + 24 * (side ? 1 - smooth[j] : smooth[j])));
    queue[cost].push(j * 2 + side);
    if (cost < level) level = cost;
  };
  for (let i = 0; i < n; i++) if (label[i] !== -1) around(i, (j) => offer(j, label[i]));
  while (level < queue.length) {
    const item = queue[level].pop();
    if (item === undefined) { level++; continue; }
    const j = item >> 1, side = item & 1;
    if (label[j] !== -1) continue;
    label[j] = side;
    around(j, (m) => offer(m, side));
  }

  // Soften by a pixel, then keep the change as one step that Undo can take back.
  const soft = boxMean(Float32Array.from({ length: n }, (_, i) => (label[i] === -1 ? was[i] : label[i])), w, h, 1);
  const area = new ImageData(w, h), keep = new ImageData(w, h);
  const touched = Uint8Array.from(open);
  for (let i = 0; i < n; i++) if (open[i]) around(i, (j) => { touched[j] = 1; });
  for (let i = 0; i < n; i++) {
    if (!touched[i]) continue;
    area.data[i * 4 + 3] = 255;
    keep.data[i * 4 + 3] = Math.round(soft[i] * 255);
  }
  const put = (data) => { const c = canvas(w, h); c.getContext('2d').putImageData(data, 0, 0); return c; };
  const step = { type: 'snap', x: x0, y: y0, w: bw, h: bh, r, pts: [], area: put(area), keep: put(keep) };
  // What that rectangle should now look like: color where kept, gray elsewhere.
  const color = canvas(bw, bh), c = color.getContext('2d');
  c.drawImage(photo, -x0, -y0);
  c.globalCompositeOperation = 'destination-in';
  c.drawImage(step.keep, 0, 0, bw, bh);
  step.paint = canvas(bw, bh);
  const p = step.paint.getContext('2d');
  p.drawImage(grayPhoto, -x0, -y0);
  p.drawImage(color, 0, 0);
  p.globalCompositeOperation = 'destination-in';
  p.drawImage(step.area, 0, 0, bw, bh);
  strokes.push(step);
  return true;
}

/* ---------- the screen: zoom, pan, brush outline and magnifier ---------- */
function draw() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, view.width, view.height);
  if (!work) return;
  ctx.setTransform(scale, 0, 0, scale, tx, ty);
  ctx.drawImage(comparing ? photo : work, 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (comparing || brush() === 'off') return;
  if (hover) ring(hover[0], hover[1], Number($('size').value) / 2 * dpr());
  if (current && finger) magnify();
}

function ring(x, y, r) {
  for (const [color, width] of [['#000', 3], ['#fff', 1.5]]) {
    ctx.strokeStyle = color; ctx.lineWidth = width * dpr(); ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.stroke();
  }
}

// A magnified view of what is under your finger, in a top corner it isn't covering.
function magnify() {
  const d = dpr(), zoom = 2, edge = 10 * d;
  const R = Math.min(64 * d, view.width / 4, view.height / 4);
  const [px, py] = finger;
  const busyCorner = px < 2 * R + edge + 40 * d && py < 2 * R + edge + 60 * d;
  const cx = busyCorner ? view.width - edge - R : edge + R, cy = edge + R, half = R / zoom;
  const bit = canvas(Math.ceil(2 * half), Math.ceil(2 * half));
  bit.getContext('2d').drawImage(view, px - half, py - half, 2 * half, 2 * half, 0, 0, 2 * half, 2 * half);
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.clip();
  ctx.fillStyle = '#0d0e11'; ctx.fillRect(cx - R, cy - R, 2 * R, 2 * R);
  ctx.drawImage(bit, 0, 0, 2 * half, 2 * half, cx - R, cy - R, 2 * R, 2 * R);
  ring(cx, cy, Number($('size').value) / 2 * d * zoom);
  ctx.restore();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * d; ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.stroke();
}

function fit() {
  if (!work) return;
  fitScale = Math.min(view.width / work.width, view.height / work.height);
  scale = fitScale;
  tx = (view.width - work.width * scale) / 2; ty = (view.height - work.height * scale) / 2;
  draw();
}

function resize() {
  const r = stage.getBoundingClientRect();
  const w = Math.round(r.width * dpr()), h = Math.round(r.height * dpr());
  if (w === view.width && h === view.height) return;
  view.width = w; view.height = h;
  fit();
}

function zoomAt(x, y, factor) {
  const next = Math.min(Math.max(scale * factor, fitScale * 0.5), Math.max(fitScale * 12, 4));
  tx = x - (x - tx) * next / scale; ty = y - (y - ty) * next / scale; scale = next;
}

async function open(file) {
  if (!file) return;
  const mine = ++job;
  status('Opening your photo...');
  let bitmap;
  try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { status('This browser cannot open that file. Try a JPEG or PNG.'); return; }
  if (mine !== job) return;
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const source = canvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  const s = source.getContext('2d');
  s.fillStyle = '#fff';  // transparent PNGs get a white backing
  s.fillRect(0, 0, source.width, source.height);
  s.drawImage(bitmap, 0, 0, source.width, source.height);
  bitmap.close();

  // Show the photo while the model works.
  masks = undefined; photo = source;
  work = canvas(source.width, source.height);
  work.getContext('2d').drawImage(source, 0, 0);
  strokes = []; current = null; pointers.clear(); pan = pinch = null;
  $('brush-off').checked = true; brushChanged();
  delete view.dataset.mode;
  $('undo').disabled = $('snap').disabled = true;
  view.hidden = $('tools').hidden = $('openbtn').hidden = $('help').hidden = $('reset').hidden = false;
  $('empty').hidden = true;
  $('save').disabled = $('compare').disabled = true;
  status('Finding the person (the first time loads about 21 MB)...');
  view.width = view.height = 0;
  resize();
  await nextFrame();

  try {
    const model = await loadSegmenter();
    if (mine !== job) return;
    const k = Math.min(1, MASK_SIDE / Math.max(source.width, source.height));
    const small = canvas(Math.round(source.width * k), Math.round(source.height * k));
    small.getContext('2d').drawImage(source, 0, 0, small.width, small.height);
    const result = model.segment(small);
    const found = result.confidenceMasks;
    const { width: w, height: h } = found[0];
    const conf = found.map((m) => m.getAsFloat32Array().slice());
    result.close();
    let person = 0;
    for (let i = 0; i < w * h; i++) if (conf[0][i] < 0.5) person++;
    const pixels = small.getContext('2d').getImageData(0, 0, small.width, small.height).data;
    masks = { person: makeMask(conf, KEEP.person, w, h), skin: makeMask(conf, KEEP.skin, w, h, pixels) };
    grayPhoto = makeGray(source);
    fileName = file.name.replace(/\.[^.]*$/, '') || 'photo';
    render();
    $('save').disabled = $('compare').disabled = false;
    status(person < w * h * 0.01 ? 'I could not find a person in this photo.' : '');
  } catch (e) {
    console.error(e);
    if (mine === job) status('Something went wrong loading the model. Check your connection and open the photo again.');
  }
}

$('file').addEventListener('change', (e) => { open(e.target.files[0]); e.target.value = ''; });
document.querySelectorAll('input[name=mode]').forEach((r) => r.addEventListener('change', render));
addEventListener('dragover', (e) => { e.preventDefault(); $('stage').classList.add('drop'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('stage').classList.remove('drop'); });
addEventListener('drop', (e) => { e.preventDefault(); $('stage').classList.remove('drop'); open(e.dataTransfer.files[0]); });

/* ---------- brush ---------- */
function brushChanged() {
  const on = brush() !== 'off';
  $('size').disabled = !on;
  view.classList.toggle('painting', on);
  hover = null;
  draw();
}
document.querySelectorAll('input[name=brush]').forEach((r) => r.addEventListener('change', brushChanged));
// The size is remembered on this device. Storage can be blocked, so never depend on it.
try { const v = Number(localStorage.getItem('splash-size')); if (v) $('size').value = v; } catch {}
$('size').addEventListener('input', () => {
  try { localStorage.setItem('splash-size', $('size').value); } catch {}
  hover = [view.width / 2, view.height / 2]; draw();
});
$('size').addEventListener('change', () => { hover = null; draw(); });

const pos = (e) => { const r = view.getBoundingClientRect(), d = view.width / r.width; return [(e.clientX - r.left) * d, (e.clientY - r.top) * d]; };
const toImage = (p) => [(p[0] - tx) / scale, (p[1] - ty) / scale];
const spread = () => {
  const [a, b] = [...pointers.values()];
  return { d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, m: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
};

// One finger paints (or moves the photo when the brush is off). Two fingers zoom and move.
view.addEventListener('pointerdown', (e) => {
  if (!work) return;
  e.preventDefault();
  try { view.setPointerCapture(e.pointerId); } catch {}
  const p = pos(e);
  pointers.set(e.pointerId, p);
  if (pointers.size === 2) {
    pinch = spread(); pan = null; hover = null;
    if (current) { current = null; render(); }  // the first finger was the start of a pinch, not a stroke
    draw();
    return;
  }
  if (pointers.size > 2) return;
  if (brush() === 'off' || e.button === 1 || e.button === 2) { pan = p; return; }
  if (!masks || comparing) return;
  current = { type: brush(), r: Number($('size').value) / 2 * dpr() / scale, pts: [toImage(p)] };
  finger = e.pointerType === 'mouse' ? null : p;
  paintStroke(work.getContext('2d'), current);
  draw();
});
view.addEventListener('pointermove', (e) => {
  if (!work) return;
  const p = pos(e);
  hover = e.pointerType === 'mouse' ? p : null;
  if (!pointers.has(e.pointerId)) { if (hover) draw(); return; }
  pointers.set(e.pointerId, p);
  if (pointers.size >= 2 && pinch) {
    const next = spread();
    tx += next.m[0] - pinch.m[0]; ty += next.m[1] - pinch.m[1];
    zoomAt(next.m[0], next.m[1], next.d / pinch.d);
    pinch = next;
  } else if (pan) {
    tx += p[0] - pan[0]; ty += p[1] - pan[1]; pan = p;
  } else if (current) {
    current.pts.push(toImage(p));
    if (finger) finger = p;
    paintStroke(work.getContext('2d'), current, current.pts.length - 1);
  }
  draw();
});
function end(e) {
  if (!pointers.delete(e.pointerId)) return;
  if (pointers.size < 2) pinch = null;
  pan = null;
  if (current) {
    const s = current;
    current = null;
    // Keep only strokes that touched the picture.
    const hit = s.pts.some(([x, y]) => x > -s.r && y > -s.r && x < work.width + s.r && y < work.height + s.r);
    if (e.type !== 'pointercancel' && hit) strokes.push(s);
    render();
  } else draw();
}
view.addEventListener('pointerup', end);
view.addEventListener('pointercancel', end);
view.addEventListener('pointerleave', () => { hover = null; draw(); });
view.addEventListener('contextmenu', (e) => e.preventDefault());
view.addEventListener('wheel', (e) => {
  if (!work) return;
  e.preventDefault();
  const p = pos(e);
  zoomAt(p[0], p[1], Math.exp(-e.deltaY * 0.0015));
  draw();
}, { passive: false });
new ResizeObserver(resize).observe(stage);

// Hold ? to see what the buttons are, the same as in the photo eraser.
function names(on) {
  document.querySelectorAll('.tipname').forEach((t) => t.remove());
  if (!on) return;
  for (const el of document.querySelectorAll('[data-label]')) {
    const r = el.getBoundingClientRect();
    if (!r.width) continue; // not on screen
    if (el.htmlFor && $(el.htmlFor).checked) continue; // the active mode already shows its name
    const t = document.createElement('div');
    t.className = 'tipname';
    t.textContent = el.dataset.label;
    document.body.appendChild(t);
    const w = t.offsetWidth, below = el.closest('header');
    t.style.left = `${Math.min(Math.max(r.left + r.width / 2 - w / 2, 4), innerWidth - w - 4)}px`;
    t.style.top = `${below ? r.bottom + 4 : r.top - t.offsetHeight + 4}px`;
  }
}
$('help').addEventListener('pointerdown', () => names(true));
$('help').addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
for (const type of ['pointerup', 'pointerleave', 'pointercancel', 'blur']) $('help').addEventListener(type, () => names(false));
$('help').addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') names(true); });
$('help').addEventListener('keyup', () => names(false));
$('help').addEventListener('contextmenu', (e) => e.preventDefault());

/* ---------- reset: back to the start screen ---------- */
$('reset').addEventListener('click', () => {
  if (!work) return;
  if (strokes.length && strokes[strokes.length - 1] !== savedStroke && !confirm('Discard your unsaved touch-ups and start over?')) return;
  job++;  // a photo still being worked on is dropped
  photo = grayPhoto = masks = work = savedStroke = undefined;
  strokes = []; current = finger = hover = pan = pinch = null; comparing = false; fileName = 'photo';
  pointers.clear();
  $('person').checked = $('brush-off').checked = true; brushChanged();
  delete view.dataset.mode;
  view.hidden = $('tools').hidden = $('openbtn').hidden = $('help').hidden = $('reset').hidden = true;
  $('empty').hidden = false;
  names(false); status(''); draw();
});

$('undo').addEventListener('click', () => { strokes.pop(); render(); });
$('fit').addEventListener('click', fit);
$('snap').addEventListener('click', async () => {
  if (!masks || current || $('snap').disabled) return;
  const mine = job;
  $('snap').disabled = true;
  status('Snapping your brush edges to the photo...');
  await nextFrame();
  if (mine !== job) return;
  try {
    const done = snapEdges();
    render();
    status(done ? 'Edges recalculated. Undo to go back.' : '');
  } catch (e) {
    console.error(e);
    render();
    status('Could not recalculate those edges.');
  }
});

const compare = $('compare');
const showOriginal = (on) => { comparing = on; draw(); };
compare.addEventListener('pointerdown', (e) => { compare.setPointerCapture(e.pointerId); showOriginal(true); });
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) compare.addEventListener(type, () => showOriginal(false));
compare.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); showOriginal(true); } });
compare.addEventListener('keyup', () => showOriginal(false));
compare.addEventListener('contextmenu', (e) => e.preventDefault());

// Keep the source name and effect, but give each download its own UTC time and page token.
// The time advances even if two saves happen in one millisecond or the clock goes back.
const downloadPageToken = Array.from(crypto.getRandomValues(new Uint8Array(4)),
  byte => byte.toString(16).padStart(2, '0')).join('');
let lastDownloadMillis = 0;
function downloadName(name) {
  lastDownloadMillis = Math.max(Date.now(), lastDownloadMillis + 1);
  const stamp = new Date(lastDownloadMillis).toISOString().replace(/[-:.]/g, '');
  const dot = name.lastIndexOf('.');
  return `${name.slice(0, dot)}-${stamp}-${downloadPageToken}${name.slice(dot)}`;
}

$('save').addEventListener('click', () => {
  const name = downloadName(`${fileName}-${mode()}-splash.jpg`);
  work.toBlob((blob) => {
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
    link.click();
    savedStroke = strokes[strokes.length - 1];
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }, 'image/jpeg', 0.93);
});
