/**
 * ASR A/B demo worker（旁支测试用，不进主线默认路径）
 * - transformers.js 3.8.1 走 CDN，模型走 HuggingFace Hub，首次下载后浏览器缓存
 * - 推理在 Worker 里跑，手机上页面不冻结；一次只驻留一个模型，切换时 dispose
 * - GitHub Pages 无 COOP/COEP，WASM 只能单线程
 */
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';

env.allowRemoteModels = true;
env.allowLocalModels = false;
if (env.backends && env.backends.onnx && env.backends.onnx.wasm) {
  env.backends.onnx.wasm.numThreads = 1;
}

let current = null;   // { key, pipe }

async function getPipe(model, device, dtype, onProgress) {
  const key = `${model}|${device}|${dtype}`;
  if (current && current.key === key) return { pipe: current.pipe, loadMs: 0, cached: true };
  if (current) {
    try { await current.pipe.dispose(); } catch { /* ignore */ }
    current = null;
  }
  const t0 = performance.now();
  const pipe = await pipeline('automatic-speech-recognition', model, {
    device,
    dtype,
    progress_callback: onProgress,
  });
  current = { key, pipe };
  return { pipe, loadMs: Math.round(performance.now() - t0), cached: false };
}

self.onmessage = async (e) => {
  const { id, model, device, dtype, numBeams, audio } = e.data || {};
  try {
    const { pipe, loadMs, cached } = await getPipe(model, device, dtype, (p) => {
      self.postMessage({ id, type: 'progress', progress: p });
    });
    const samples = new Float32Array(audio);
    const t0 = performance.now();
    const maxNew = Math.min(224, Math.max(32, Math.ceil(samples.length / 16000 * 10) + 10));
    const out = await pipe(samples, { num_beams: numBeams || 1, max_new_tokens: maxNew });
    self.postMessage({
      id,
      type: 'result',
      text: String((out && out.text) || '').trim(),
      loadMs,
      cached,
      inferMs: Math.round(performance.now() - t0),
    });
  } catch (err) {
    self.postMessage({
      id,
      type: 'error',
      error: String((err && err.message) || err),
    });
  }
};
