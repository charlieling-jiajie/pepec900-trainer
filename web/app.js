import CORPUS from './data/corpus.js?v=19';
import { compare } from './lib/diff.js?v=19';
import { asrEnv, transcribe } from './lib/asr.js?v=19';
import { track } from './lib/track.js?v=19';
import { logMel, trimSilence, cmvn, dtw, wordCosts, wordRangesBySyllable, scoreWords, overallCap } from './lib/dsp.js?v=19';

const ASSET_V = '?v=19';   // 换语料或换音色时递增，强制绕过浏览器缓存

const S = CORPUS.sentences;
const CH = CORPUS.meta.chapters;
const HINT = CORPUS.meta.hintText;
const LS_KEY = 'pepec900.v1';

/* ---------------- 状态 ---------------- */
const st = {
  filter: 'all',        // all | ch1..ch8 | g4 | g5 | wrong
  order: 'random',      // random | seq
  idx: null,
  rate: 1,
  recording: false,
  reveal: false,        // 是否显示原文
  showSpoken: false,    // 评分后显示「应读」与逐词高亮
  last: null,           // 上次评分结果
  gen: 0,               // 句子代次：异步评分/识别完成时校验，防结果串句
  starting: false,      // getUserMedia 进行中，防连点开两路流
  lastUser: null,
  lastSentence: null,
  db: load(),
};

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    return { rec: d.rec || {}, wrong: d.wrong || {}, seen: d.seen || [] };
  } catch { return { rec: {}, wrong: {}, seen: [] }; }
}
function save() { try { localStorage.setItem(LS_KEY, JSON.stringify(st.db)); } catch {} }

/* ---------------- DOM ---------------- */
const $ = (id) => document.getElementById(id);
const el = {
  warn: $('warn'), chapterBar: $('chapterBar'), modeBar: $('modeBar'),
  sid: $('sid'), chap: $('chap'), meta: $('meta'), text: $('text'),
  spoken: $('spoken'), hints: $('hints'),
  play: $('btnPlay'), rec: $('btnRec'), stop: $('btnStop'), speed: $('speedBox'),
  meter: $('meter'), wave: $('wave'), timer: $('timer'),
  result: $('result'), scoreVal: $('scoreVal'), scoreLabel: $('scoreLabel'),
  detail: $('detail'), verdict: $('verdict'),
  next: $('btnNext'), again: $('btnAgain'), pill: $('pillStat'),
  reveal: $('btnReveal'), textWrap: $('textWrap'), spokenWrap: $('spokenWrap'), placeholder: $('placeholder'),
  asrBtn: $('btnAsr'), asrStatus: $('asrStatus'), asrOut: $('asrOut'),
};

/* file:// 下 fetch 音频会被拦，给出提示 */
if (location.protocol === 'file:') {
  el.warn.classList.add('on');
  el.warn.innerHTML = '当前是本地文件方式打开，浏览器会阻止读取音频文件，<b>评分将不可用</b>。'
    + '请双击项目根目录的 <code>start.bat</code>（或运行 <code>python -m http.server 8080</code>）后访问 http://localhost:8080 。';
}

/* ---------------- 语料筛选 ---------------- */
function pool() {
  if (st.filter === 'all') return S;
  if (st.filter === 'wrong') return S.filter(s => st.db.wrong[s.id]);
  if (st.filter === 'g4') return S.filter(s => s.grade === 'ICAO4');   // 难度 2/3/4
  if (st.filter === 'g5') return S.filter(s => s.grade === 'ICAO5');   // 难度 5
  const c = Number(st.filter.slice(2));
  return S.filter(s => s.ch === c);
}

function pick() {
  const p = pool();
  if (!p.length) return null;
  if (st.order === 'seq') {
    const cur = st.idx ? p.findIndex(s => s.id === st.idx) : -1;
    return p[(cur + 1 + p.length) % p.length];
  }
  const recent = new Set(st.db.seen.slice(-18));
  const cand = p.filter(s => !recent.has(s.id));
  const use = cand.length ? cand : p;
  const w = use.map(s => {
    const r = st.db.rec[s.id];
    if (!r) return 4;
    if (r.last < 60) return 6;
    if (r.last < 82) return 3;
    return 1;
  });
  let x = Math.random() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < use.length; i++) { x -= w[i]; if (x <= 0) return use[i]; }
  return use[use.length - 1];
}

/* ---------------- 渲染 ---------------- */
function renderBar() {
  const n4 = S.filter(s => s.grade === 'ICAO4').length;
  const n5 = S.filter(s => s.grade === 'ICAO5').length;
  const items = [
    { k: 'all', t: `全部 ${S.length}` },
    { k: 'g4', t: `ICAO4（${n4}）` },
    { k: 'g5', t: `ICAO5（${n5}）` },
    ...CH.map(c => ({ k: 'ch' + c.id, t: `第${c.id}章` })),
    { k: 'wrong', t: '错句本' },
  ];
  el.chapterBar.innerHTML = items.map(it =>
    `<span class="chip ${st.filter === it.k ? 'on' : ''} ${it.k === 'wrong' ? 'ghost' : ''}" data-f="${it.k}">${it.t}</span>`
  ).join('');
  el.modeBar.innerHTML = [
    { k: 'random', t: '随机' }, { k: 'seq', t: '顺序' },
  ].map(it => `<span class="chip ${st.order === it.k ? 'on' : ''}" data-o="${it.k}">${it.t}</span>`).join('');

  el.chapterBar.querySelectorAll('[data-f]').forEach(n => n.onclick = () => {
    if (st.recording || st.starting) return;
    st.filter = n.dataset.f; renderBar(); next();
  });
  el.modeBar.querySelectorAll('[data-o]').forEach(n => n.onclick = () => {
    st.order = n.dataset.o; renderBar();
  });
}

function renderSentence(s) {
  st.gen++;
  st.idx = s.id;
  st.lastUser = null;
  st.lastSentence = null;
  el.asrOut.hidden = true;
  el.asrOut.innerHTML = '';
  refreshASRGate();
  st.db.seen.push(s.id);
  if (st.db.seen.length > 400) st.db.seen = st.db.seen.slice(-300);
  save();

  const c = CH.find(x => x.id === s.ch);
  el.sid.textContent = '#' + s.id;
  el.chap.textContent = `第${s.ch}章 · ${c ? c.name : ''} · ${s.grade || ''}`;
  const r = st.db.rec[s.id];
  el.meta.textContent = r ? `练过 ${r.n} 次 · 最好 ${r.best}` : '未练过';
  el.text.textContent = s.text;
  el.spoken.innerHTML = s.words.map((w, i) =>
    `<span class="w" data-i="${i}">${w}</span>`).join('');
  el.hints.innerHTML = s.hints.map(h => `<span class="hint">${HINT[h] || h}</span>`).join('');

  st.reveal = false;
  st.showSpoken = false;
  applyReveal();

  el.result.classList.remove('on');
  el.scoreVal.textContent = '—';
  el.verdict.textContent = '';
  el.detail.textContent = '';
  el.wave.width = el.wave.clientWidth; el.wave.height = el.meter.clientHeight || 56;
  drawIdle();
  updatePill();
}

function applyReveal() {
  el.textWrap.classList.toggle('hide', !st.reveal);
  el.spokenWrap.classList.toggle('hide', !(st.reveal || st.showSpoken));
  el.placeholder.classList.toggle('hide', st.reveal || st.showSpoken);
  el.reveal.textContent = st.reveal ? '隐藏原文' : '原文';
  el.reveal.classList.toggle('on', st.reveal);
}

function initWeChatGuide() {
  const wechat = /MicroMessenger/i.test(navigator.userAgent || '');
  const g = document.getElementById('wxGuide');
  if (!g) return;
  const close = document.getElementById('wxGuideClose');
  if (close) close.onclick = () => { g.hidden = true; };
  if (!wechat) return;
  g.hidden = false;
  const canRecord = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)
    && typeof window.MediaRecorder !== 'undefined';
  if (!canRecord) {
    // 微信内核不支持录音时，明确禁用，避免"点了没反应"
    if (el.rec) el.rec.disabled = true;
    if (el.again) el.again.disabled = true;
    el.warn.classList.add('on');
    el.warn.textContent = '当前微信内置浏览器不支持录音，请点右上角「···」→「在浏览器中打开」。';
  }
}

function refreshASRGate() {
  const env = asrEnv();
  if (!env.ok) {
    el.asrBtn.disabled = true;
    el.asrStatus.textContent = env.reason;
  } else {
    el.asrBtn.disabled = false;
    el.asrStatus.textContent = env.warn || '';
  }
}

function updatePill() {
  const n = Object.keys(st.db.rec).length;
  const w = Object.keys(st.db.wrong).length;
  el.pill.textContent = `已练 ${n} / 900 · 错句 ${w}`;
}

/* ---------------- 播放 ---------------- */
const audio = new Audio();
audio.preload = 'auto';
let playTimer = null;

function play() {
  if (st.recording) return;
  if (!st.idx) return;
  if (st.reveal) { st.reveal = false; applyReveal(); }   // 播放时不显示原文
  audio.src = `audio/${st.idx}.mp3${ASSET_V}`;
  audio.playbackRate = st.rate;
  audio.currentTime = 0;
  const p = audio.play();
  if (p) p.catch(() => {});
  el.play.classList.add('primary');
  clearInterval(playTimer);
  playTimer = setInterval(() => {
    if (audio.paused) { clearInterval(playTimer); drawIdle(); return; }
    drawProgress(audio.currentTime / (audio.duration || 1));
  }, 60);
}

el.play.onclick = play;
el.speed.querySelectorAll('button').forEach(b => b.onclick = () => {
  st.rate = Number(b.dataset.rate);
  el.speed.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
  if (!audio.paused) audio.playbackRate = st.rate;
});

/* ---------------- 波形显示 ---------------- */
const cvs = el.wave, ctx2d = cvs.getContext('2d');
function fitCanvas() {
  const dpr = window.devicePixelRatio || 1;
  const w = cvs.clientWidth || 600, h = cvs.clientHeight || 56;
  cvs.width = w * dpr; cvs.height = h * dpr;
  ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
}
function drawIdle() {
  fitCanvas();
  const w = cvs.clientWidth, h = cvs.clientHeight;
  ctx2d.clearRect(0, 0, w, h);
  ctx2d.strokeStyle = '#e3e8ef'; ctx2d.lineWidth = 1;
  ctx2d.beginPath(); ctx2d.moveTo(0, h / 2); ctx2d.lineTo(w, h / 2); ctx2d.stroke();
}
function drawProgress(p) {
  fitCanvas();
  const w = cvs.clientWidth, h = cvs.clientHeight;
  ctx2d.clearRect(0, 0, w, h);
  if (!isFinite(p)) return;
  ctx2d.fillStyle = '#e8eefb';
  ctx2d.fillRect(0, 0, w * Math.min(1, Math.max(0, p)), h);
  ctx2d.strokeStyle = '#1d4ed8'; ctx2d.lineWidth = 2;
  ctx2d.beginPath(); ctx2d.moveTo(0, h / 2); ctx2d.lineTo(w, h / 2); ctx2d.stroke();
}

/* ---------------- 录音 ---------------- */
let stream, mr, chunks = [], ac, analyser, srcNode, rafId, t0, recTimer, stopWatchdog, recFinalized;

async function ensureAC() {
  if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
  // iOS / 微信内核：AudioContext 必须在用户手势里 resume，否则会一直 suspended
  if (ac.state === 'suspended') { try { await ac.resume(); } catch {} }
  return ac;
}

// 页面任意一次触摸都预热音频上下文（iOS/微信的要求）
function armAudioUnlock() {
  const once = async () => { try { await ensureAC(); } catch {} };
  ['touchstart', 'pointerdown', 'click', 'keydown'].forEach(ev =>
    window.addEventListener(ev, once, { once: true, passive: true }));
}

/** 按平台优先级挑 MediaRecorder 的 mimeType */
function pickMime() {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const candidates = ios
    ? ['audio/mp4', 'audio/mp4;codecs=mp4a.40.2', 'video/mp4', 'audio/webm;codecs=opus', 'audio/webm']
    : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
  if (!window.MediaRecorder) return '';
  return candidates.find(m => { try { return MediaRecorder.isTypeSupported(m); } catch { return false; } }) || '';
}

let recGen = 0, recSentence = null;

async function startRec() {
  if (st.recording || st.starting) return;
  st.starting = true;
  el.rec.disabled = true; el.again.disabled = true;
  audio.pause();
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch (e) {
    st.starting = false;
    el.rec.disabled = false; el.again.disabled = false;
    el.warn.classList.add('on');
    el.warn.textContent = '无法访问麦克风：' + (e && e.message ? e.message : e) + '。请检查浏览器权限（需 https 或 localhost）。';
    return;
  }
  chunks = [];
  recGen = st.gen;
  recSentence = S.find(x => x.id === st.idx) || null;
  const mime = pickMime();
  try {
    const opts = { audioBitsPerSecond: 128000 };
    if (mime) opts.mimeType = mime;
    try { mr = new MediaRecorder(stream, opts); }
    catch { mr = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream); }
  } catch (e) {
    st.starting = false;
    el.rec.disabled = false; el.again.disabled = false;
    el.warn.classList.add('on');
    el.warn.textContent = '本机不支持录音：' + (e && e.message ? e.message : e) + '。请改用系统浏览器（Safari / Chrome）打开。';
    stream.getTracks().forEach(t => t.stop());
    return;
  }
  mr.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
  mr.onstop = onRecStop;

  try {
    const a = await ensureAC();
    srcNode = a.createMediaStreamSource(stream);
    analyser = a.createAnalyser();
    analyser.fftSize = 1024;
    srcNode.connect(analyser);
    recFinalized = false;
    mr.start(120);
  } catch (e) {
    st.starting = false;
    el.rec.disabled = false; el.again.disabled = false;
    stopStreamTracks();
    el.warn.classList.add('on');
    el.warn.textContent = '录音启动失败：' + (e && e.message ? e.message : e) + '。请改用系统浏览器（Safari / Chrome）打开。';
    return;
  }
  st.starting = false;
  st.recording = true;
  el.rec.classList.add('rec-on');
  el.rec.disabled = true; el.play.disabled = true;
  el.stop.disabled = false;
  el.meter.classList.add('on');
  fitCanvas();
  t0 = performance.now();
  el.timer.textContent = '0.0s';
  recTimer = setInterval(() => {
    const s = (performance.now() - t0) / 1000;
    el.timer.textContent = s.toFixed(1) + 's';
    if (s > 16) stopRec();
  }, 100);
  drawMeter();
}

function drawMeter() {
  if (!st.recording) return;
  const buf = new Uint8Array(analyser.frequencyBinCount);
  analyser.getByteTimeDomainData(buf);
  const w = cvs.clientWidth, h = cvs.clientHeight;
  ctx2d.clearRect(0, 0, w, h);
  ctx2d.strokeStyle = '#b91c1c'; ctx2d.lineWidth = 1.6;
  ctx2d.beginPath();
  const n = buf.length;
  for (let i = 0; i < n; i += 4) {
    const x = (i / n) * w;
    const y = h / 2 + ((buf[i] - 128) / 128) * (h / 2 - 4);
    i === 0 ? ctx2d.moveTo(x, y) : ctx2d.lineTo(x, y);
  }
  ctx2d.stroke();
  rafId = requestAnimationFrame(drawMeter);
}

function stopRec() {
  if (!st.recording) return;
  st.recording = false;
  clearInterval(recTimer);
  cancelAnimationFrame(rafId);
  el.rec.classList.remove('rec-on');
  el.rec.disabled = false; el.again.disabled = false; el.play.disabled = false; el.stop.disabled = true;
  try { if (mr && mr.state !== 'inactive') mr.stop(); } catch {}
  // iOS / X5 内核：onstop 可能不触发，3 秒后兜底走一次评分
  clearTimeout(stopWatchdog);
  stopWatchdog = setTimeout(() => { if (!recFinalized) onRecStop(); }, 3000);
}

function stopStreamTracks() {
  try { stream && stream.getTracks().forEach(t => t.stop()); } catch {}
}

async function onRecStop() {
  if (recFinalized) return;
  recFinalized = true;
  clearTimeout(stopWatchdog);
  // 必须等 MediaRecorder 把文件写完再停采集，否则 iOS 上 mp4 缺 moov 头，解码必失败
  setTimeout(stopStreamTracks, 50);

  const type = (mr && mr.mimeType) || (chunks[0] && chunks[0].type) || 'audio/webm';
  const blob = new Blob(chunks, { type });
  el.meter.classList.remove('on');
  if (blob.size < 2000) {
    st.lastUser = null; st.lastSentence = null;
    el.asrOut.hidden = true; el.asrOut.innerHTML = '';
    el.result.classList.add('on'); el.scoreVal.textContent = '—';
    el.verdict.textContent = '录音太短或没有采集到声音，请重录。';
    return;
  }
  el.result.classList.add('on');
  el.scoreVal.textContent = '…';
  el.verdict.textContent = '正在比对…';
  try {
    await score(blob, recSentence, recGen);
  } catch (e) {
    el.scoreVal.textContent = '—';
    el.verdict.textContent = describeError(e);
    console.error(e);
  }
}

/** 把解码/评分错误翻译成人话 */
function describeError(e) {
  const msg = (e && e.message) ? e.message : String(e);
  if (/decode|Encoding|Unable/i.test(msg)) {
    return '录音文件无法解码（浏览器录制格式问题）。请重录一次；若仍失败，改用 Safari 或 Chrome 打开。';
  }
  return '比对失败：' + msg;
}

/* ---------------- 音频解码 ---------------- */
const refCache = new Map();

async function decodeTo16k(arrayBuffer) {
  // 用 OfflineAudioContext 解码：它不依赖运行状态，不会因 iOS/微信里
  // AudioContext 处于 suspended 而卡死（这是"录音后无评分"的另一诱因）
  let decCtx;
  try {
    decCtx = new OfflineAudioContext(1, 1, 16000);
  } catch {
    decCtx = await ensureAC();
  }
  let buf;
  try {
    buf = await decCtx.decodeAudioData(arrayBuffer.slice(0));
  } catch (err) {
    // 旧版 Safari 的 decodeAudioData 只认回调形式，重试一次
    buf = await new Promise((res, rej) => {
      try {
        decCtx.decodeAudioData(arrayBuffer.slice(0), res, rej);
      } catch (e2) { rej(err || e2); }
    });
  }
  if (!buf || !buf.length) throw new Error('录音文件无法解码');
  if (Math.abs(buf.sampleRate - 16000) < 1 && buf.numberOfChannels === 1) {
    return buf.getChannelData(0).slice();
  }
  const len = Math.max(1, Math.ceil(buf.duration * 16000));
  const off = new OfflineAudioContext(1, len, 16000);
  const s = off.createBufferSource();
  s.buffer = buf; s.connect(off.destination); s.start();
  const out = await off.startRendering();
  return out.getChannelData(0).slice();
}

const REF_CACHE_MAX = 12;   // 手机内存有限：只留最近 12 句解码结果
async function refSamples(id) {
  if (refCache.has(id)) {
    const v = refCache.get(id);
    refCache.delete(id); refCache.set(id, v);   // LRU 触摸
    return v;
  }
  const r = await fetch(`audio/${id}.mp3${ASSET_V}`);
  if (!r.ok) throw new Error('缺少参考音 ' + id + '.mp3');
  const samples = await decodeTo16k(await r.arrayBuffer());
  refCache.set(id, samples);
  while (refCache.size > REF_CACHE_MAX) refCache.delete(refCache.keys().next().value);
  return samples;
}

/* ---------------- 评分 ---------------- */
function feats(samples) {
  if (!samples || samples.length < 4000) throw new Error('录音太短，请重录（至少 0.25 秒）');
  const { frames, energy } = logMel(samples, 16000);
  const [a, b] = trimSilence(energy);
  const cut = frames.slice(a, b + 1);
  if (cut.length < 6) throw new Error('录音过短');
  return { n: cmvn(cut) };
}

async function score(blob, sentence, gen) {
  const s = sentence || S.find(x => x.id === st.idx);
  const [ref, user] = await Promise.all([
    refSamples(s.id),
    blob.arrayBuffer().then(decodeTo16k),
  ]);
  if (gen !== undefined && gen !== st.gen) return;   // 已切句：丢弃，避免串句

  const A = feats(ref), B = feats(user);
  const ranges = wordRangesBySyllable(s.syl, A.n.length, s.gaps || []);
  const res = dtw(A.n, B.n, 0.35);
  const costs = wordCosts(A.n, B.n, res, ranges);
  const sc = scoreWords(costs);
  if (!sc.length) throw new Error('未取到有效音频帧，请重录');

  st.lastUser = user; st.lastSentence = s;
  el.asrOut.hidden = true; el.asrOut.innerHTML = '';
  refreshASRGate();
  const refDur = ref.length / 16000, userDur = user.length / 16000;
  const ratio = userDur / refDur;

  // 高亮
  st.showSpoken = true;
  applyReveal();
  const nodes = el.spoken.querySelectorAll('.w');
  sc.forEach((v, i) => {
    const n = nodes[i]; if (!n) return;
    n.classList.remove('good', 'mid', 'bad');
    n.classList.add(v >= 82 ? 'good' : v >= 62 ? 'mid' : 'bad');
    n.title = v + ' 分';
  });

  // 分数
  const mean = sc.reduce((x, y) => x + y, 0) / sc.length;
  const dim = sc.filter(v => v < 62).length;
  const meanCost = costs.reduce((x, y) => x + y, 0) / costs.length;
  const overall = Math.round(Math.max(0, Math.min(mean - dim * 1.6, overallCap(meanCost))));
  el.scoreVal.textContent = overall;
  el.scoreLabel.textContent = '句内相对评分（v1.0 声学比对）';
  el.detail.innerHTML = `偏差词 <b>${dim}</b> / ${sc.length} · 语速比 <b>${ratio.toFixed(2)}×</b> · 时长 <b>${userDur.toFixed(1)}s</b> / ${refDur.toFixed(1)}s`;

  // 结论
  const bad = sc.map((v, i) => [v, i]).filter(x => x[0] < 62).sort((a, b) => a[0] - b[0]).slice(0, 3);
  const parts = [];
  if (ratio < 0.72) parts.push('录音长度明显短于标准音，可能有 <b>漏读</b> 或吞音。');
  if (ratio > 1.45) parts.push('语速明显偏慢，注意连贯。');
  if (bad.length) {
    parts.push('偏离最明显：' + bad.map(([v, i]) => `<span class="bad-t">${s.words[i]}</span>（${v}）`).join('、') + '。');
    const hs = bad.map(([, i]) => s.words[i]).filter(w => HINT[w]).map(w => HINT[w]);
    if (hs.length) parts.push('提示：' + [...new Set(hs)].join('；'));
  } else {
    parts.push('各词都比较贴近标准音，可以进入下一句。');
  }
  el.verdict.innerHTML = parts.join('<br>');

  // 存库
  const rec = st.db.rec[s.id] || { n: 0, best: 0, last: 0 };
  rec.n++; rec.last = overall; rec.best = Math.max(rec.best, overall);
  st.db.rec[s.id] = rec;
  if (overall < 62) st.db.wrong[s.id] = 1; else if (overall >= 85) delete st.db.wrong[s.id];
  save();
  el.meta.textContent = `练过 ${rec.n} 次 · 最好 ${rec.best}`;
  updatePill();
  track('practice');
}

/* ---------------- 语音识别比对 ---------------- */
const esc = (x) => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const CLS_TXT = { ok: '一致', pron: '读音', sub: '用词', miss: '漏读', extra: '多读' };

function renderASR(text, sentence) {
  const s = sentence || st.lastSentence;
  const r = compare(s.spoken, text, CORPUS.meta.abbr || {});
  const k = r.stats;
  const diffN = k.pron + k.sub + k.miss + k.extra;
  let cls = 'ok', verdict = '与原句一致';
  if (diffN > 0) {
    if (k.sub === 0 && k.miss === 0 && k.extra === 0) {
      cls = 'warn'; verdict = `${k.pron} 处读音与标准不同`;
    } else {
      cls = 'bad'; verdict = `有 ${diffN} 处不同`;
    }
  }
  const chips = r.items.filter(i => i.cls !== 'ok').slice(0, 4).map(i => {
    if (i.cls === 'miss') return `<span class="chip miss">漏读 ${esc(i.exp)}</span>`;
    if (i.cls === 'extra') return `<span class="chip extra">多读 ${esc(i.hyp)}</span>`;
    return `<span class="chip ${i.cls}">${esc(i.exp)} → ${esc(i.hyp)}</span>`;
  }).join('');
  el.asrOut.hidden = false;
  el.asrOut.innerHTML = `
    <div class="cmp"><span class="k">原句</span><span class="v">${esc(s.text)}</span></div>
    <div class="cmp"><span class="k">识别</span><span class="v">${esc(text) || '（没有识别到内容）'}</span></div>
    <div class="asr-verdict ${cls}">${verdict}</div>
    ${chips ? `<div class="asr-chips">${chips}</div>` : ''}`;
}

async function runASR() {
  const env = asrEnv();
  if (!env.ok) { el.asrStatus.textContent = env.reason; return; }
  if (!st.lastUser) { el.asrStatus.textContent = '请先录音'; return; }
  const gen = st.gen, sentence = st.lastSentence, user = st.lastUser;
  el.asrBtn.disabled = true;
  el.asrOut.hidden = true;
  try {
    const files = new Map();
    let shown = -1;
    const text = await transcribe(user, (p) => {
      if (!p) return;
      if (p.status === 'progress' && p.total) {
        files.set(p.file || 'model', [p.loaded, p.total]);
        let loaded = 0, total = 0;
        for (const [l, t] of files.values()) { loaded += l; total += t; }
        const pct = total ? Math.round(loaded / total * 100) : 0;
        if (pct !== shown) { shown = pct; el.asrStatus.textContent = `下载识别模型 ${pct}%（约 35MB，仅首次）`; }
      } else if (p.status === 'ready') {
        el.asrStatus.textContent = '识别中…';
      }
    });
    if (gen !== st.gen) return;   // 识别期间已切句：丢弃结果
    el.asrStatus.textContent = '';
    try {
      renderASR(text, sentence);
      track('asr');
    } catch (e2) {
      console.error('[diff]', e2);
      el.asrStatus.textContent = '比对失败：' + (e2 && e2.message ? e2.message : e2);
    }
  } catch (e) {
    console.error('[asr]', e);
    const head = (e && e.stack ? String(e.stack).split('\n').slice(0, 2).join(' ') : '');
    el.asrStatus.textContent = '识别失败：' + (e && e.message ? e.message : e)
      + (head ? ' ｜ ' + head.slice(0, 160) : '');
  } finally {
    if (gen === st.gen) refreshASRGate();
  }
}

/* ---------------- 交互 ---------------- */
el.rec.onclick = startRec;
el.stop.onclick = stopRec;
el.next.onclick = next;
el.again.onclick = () => { if (st.recording) return; startRec(); };
el.asrBtn.onclick = runASR;
el.reveal.onclick = () => {
  if (st.recording) return;
  st.reveal = !st.reveal;
  if (st.reveal) st.showSpoken = true;
  applyReveal();
};

function next() {
  if (st.recording || st.starting) return;
  const s = pick();
  if (!s) {
    el.textWrap.classList.remove('hide');
    el.text.textContent = '（该筛选下没有句子）';
    el.placeholder.classList.add('hide');
    return;
  }
  renderSentence(s);
}

document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
  if (e.target.tagName === 'BUTTON' && (e.code === 'Space' || e.key === 'Enter')) return;
  if (e.code === 'Space') { e.preventDefault(); st.recording ? stopRec() : play(); }
  else if (e.key === 'r' || e.key === 'R') { e.preventDefault(); st.recording ? stopRec() : startRec(); }
  else if (e.key === 'n' || e.key === 'N') { e.preventDefault(); next(); }
  else if (e.key === 't' || e.key === 'T') {
    if (st.recording) return;
    e.preventDefault(); st.reveal = !st.reveal;
    if (st.reveal) st.showSpoken = true;
    applyReveal();
  }
});

window.addEventListener('resize', () => { fitCanvas(); drawIdle(); });

/* ---------------- 启动 ---------------- */
renderBar();
refreshASRGate();
initWeChatGuide();
armAudioUnlock();
next();
track('open');
drawIdle();
