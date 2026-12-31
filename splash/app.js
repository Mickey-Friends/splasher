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
const view = $('view'), ctx = view.getContext('2d');
let segmenter, photo, grayPhoto, masks, job = 0, fileName = 'photo';

const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const status = (text) => { $('status').textContent = text; };
const mode = () => document.querySelector('input[name=mode]:checked').value;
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
function makeMask(conf, classes, w, h, lo, hi) {
  const a = new Float32Array(w * h);
  for (const c of classes) for (let i = 0; i < a.length; i++) a[i] += conf[c][i];
  for (let i = 0; i < a.length; i++) {
    const t = Math.min(1, Math.max(0, (a[i] - lo) / (hi - lo)));
    a[i] = t * t * (3 - 2 * t);
  }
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

function render(original = false) {
  if (!masks) return;
  ctx.clearRect(0, 0, view.width, view.height);
  if (original) { ctx.drawImage(photo, 0, 0); return; }
  const color = canvas(view.width, view.height), c = color.getContext('2d');
  c.drawImage(photo, 0, 0);
  c.globalCompositeOperation = 'destination-in';
  c.drawImage(masks[mode()], 0, 0, view.width, view.height);
  ctx.drawImage(grayPhoto, 0, 0);
  ctx.drawImage(color, 0, 0);
  view.dataset.mode = mode();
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
  view.width = source.width; view.height = source.height;
  ctx.drawImage(source, 0, 0);
  delete view.dataset.mode;
  view.hidden = $('tools').hidden = $('openbtn').hidden = false;
  $('empty').hidden = true;
  $('save').disabled = $('compare').disabled = true;
  status('Finding the person (the first time loads about 21 MB)...');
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
    // Skin sits right against clothing, so its edge is pulled in a little to avoid a colored rim.
    masks = { person: makeMask(conf, KEEP.person, w, h, 0.3, 0.7), skin: makeMask(conf, KEEP.skin, w, h, 0.55, 0.9) };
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
document.querySelectorAll('input[name=mode]').forEach((r) => r.addEventListener('change', () => render()));
addEventListener('dragover', (e) => { e.preventDefault(); $('stage').classList.add('drop'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('stage').classList.remove('drop'); });
addEventListener('drop', (e) => { e.preventDefault(); $('stage').classList.remove('drop'); open(e.dataTransfer.files[0]); });

const compare = $('compare');
compare.addEventListener('pointerdown', (e) => { compare.setPointerCapture(e.pointerId); render(true); });
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) compare.addEventListener(type, () => render());
compare.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); render(true); } });
compare.addEventListener('keyup', () => render());
compare.addEventListener('contextmenu', (e) => e.preventDefault());

$('save').addEventListener('click', () => {
  render();
  const name = `${fileName}-${mode()}-splash.jpg`;
  view.toBlob((blob) => {
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }, 'image/jpeg', 0.93);
});
