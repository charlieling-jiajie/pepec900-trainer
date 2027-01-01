/**
 * 浏览器内语音识别（TinyASR 英语包，INT4 + WASM，en 模式）
 * - 按需加载：只有用户点击「识别我说的」才下载约 35MB 模型（英语包 33MB + VAD）
 * - 全程本地推理，录音不出浏览器
 * - 支路 demo/tinyasr-ab：引擎与模型暂从 CDN/Hugging Face 拉取，
 *   合并进正式版时改为自托管（放 web/models/ 下）以保证可用性
 *
 * 与原 Whisper-tiny.en 版接口一致：asrEnv() / loadASR(onProgress) / transcribe(samples, onProgress)
 * onProgress 沿用 transformers.js 的事件形状 {status:'progress',file,loaded,total} / {status:'ready'}
 *
 * 准确率相关：
 * - beam=4 全上下文二遍（开发者基准口径），手机上仍为亚秒级
 * - 不使用「参考句偏置」：训练器靠 ASR 当独立裁判，偏置会掩盖真实读错
 * - TinyASR 自带 Silero VAD 切分，不再做 Whisper 版的掐头去尾预处理
 */

const HF = 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/';
const WASM_URL = 'https://cdn.jsdelivr.net/gh/dkaraush/tinyasr@main/web/tinyasr.wasm';
let enginePromise = null;

export function asrEnv() {
  const ua = (typeof navigator !== 'undefined' ? navigator.userAgent : '') || '';
  const wechat = /MicroMessenger/i.test(ua);
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  const wasm = typeof WebAssembly === 'object';
  let reason = '', warn = '';
  if (wechat) reason = '微信内置浏览器跑不动识别模型：点右上角「···」→「在浏览器打开」后再试';
  else if (!wasm) reason = '当前浏览器不支持 WebAssembly，无法本地识别';
  else if (typeof DecompressionStream !== 'function') reason = '当前浏览器版本太旧，无法解压识别模型，请升级浏览器后再试';
  else if (mobile) warn = '手机端首次需下载约 35MB 模型，之后识别约 1 秒';
  return { wechat, mobile, wasm, ok: !reason, reason, warn };
}

async function gunzip(buf) {
  const b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

async function fetchBuf(url, file, onProgress) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(file + ' 下载失败 ' + r.status);
  const total = +r.headers.get('content-length') || 0;
  const reader = r.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
    if (onProgress && total) onProgress({ status: 'progress', file, loaded: got, total });
  }
  const buf = new Uint8Array(got);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.length; }
  return buf.buffer;
}

export async function loadASR(onProgress) {
  if (!enginePromise) {
    enginePromise = (async () => {
      const [wasm, modelGz, vadGz] = await Promise.all([
        fetchBuf(WASM_URL, 'tinyasr.wasm', onProgress),
        fetchBuf(HF + 'en-ru-uk.tzf.gz', 'en-ru-uk.tzf.gz', onProgress),
        fetchBuf(HF + 'silero_vad.onnx.gz', 'silero_vad.onnx.gz', onProgress),
      ]);
      const [model, vad] = await Promise.all([gunzip(modelGz), gunzip(vadGz)]);
      const { instance } = await WebAssembly.instantiate(wasm, {
        env: { now: () => performance.now() / 1000 },
      });
      const x = instance.exports;
      const mem = () => new Uint8Array(x.memory.buffer);
      const str = (p) => {
        const m = mem(); let e = p;
        while (m[e]) e++;
        return new TextDecoder().decode(m.subarray(p, e));
      };
      const put = (b) => { const p = x.tinyasr_alloc(b.length); mem().set(b, p); return [p, b.length]; };
      const a = put(new Uint8Array(model)), v = put(new Uint8Array(vad));
      const err = x.tinyasr_alloc(256);
      const M = x.tinyasr_load(a[0], a[1], v[0], v[1], err, 256);
      const e = str(err);
      x.tinyasr_dealloc(err, 256);
      if (!M) throw new Error('TinyASR 加载失败：' + e);
      if (onProgress) onProgress({ status: 'ready' });
      return { x, M, mem, str, put };
    })();
    enginePromise.catch(() => { enginePromise = null; });
  }
  return enginePromise;
}

/** @param {Float32Array} samples 16kHz 单声道 */
export async function transcribe(samples, onProgress) {
  if (!samples || !samples.length) throw new Error('录音为空，无法识别');
  if (samples.length < 1600) throw new Error('录音太短（<0.1 秒），无法识别');
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  if (peak < 0.01) throw new Error('录音音量太低，请靠近手机重录');
  const { x, M, mem, str, put } = await loadASR(onProgress);
  const l = put(new TextEncoder().encode('en\0'));
  const err = x.tinyasr_alloc(512);
  mem()[err] = 0;
  const f = x.tinyasr_file_new(M, l[0], 4, err, 512);
  const e = str(err);
  x.tinyasr_dealloc(err, 512);
  if (!f) throw new Error(e || '无法开始识别');
  try {
    const words = [];
    const drain = () => {
      let r;
      while ((r = x.tinyasr_file_next(f))) words.push(...JSON.parse(str(r)));
    };
    for (let off = 0; off < samples.length; off += 80000) {
      const ch = samples.subarray(off, Math.min(off + 80000, samples.length));
      const p = x.tinyasr_alloc(ch.length * 4);
      new Float32Array(x.memory.buffer, p, ch.length).set(ch);
      x.tinyasr_file_push(f, p, ch.length);
      x.tinyasr_dealloc(p, ch.length * 4);
      drain();
    }
    x.tinyasr_file_finish(f);
    drain();
    return words.map((w) => w.text).join(' ').trim();
  } finally {
    x.tinyasr_file_free(f);
  }
}
