# ASR A/B Demo（旁支）

> 分支 `fix/pepec900-bugs-asr-ab` 专用。主线（main / GitHub Pages 线上版）不受影响；
> 合并前请删掉 `web/index.html` 页脚的 demo 链接，或确认保留。

## 目的

用**同一段手机录音**对比三个本地 ASR 模型，决定主线是否换模型：

| 模型 | 来源 | WASM q8 体积（约） |
|---|---|---|
| Whisper tiny.en（现主线） | `onnx-community/whisper-tiny.en` | 44MB |
| Moonshine Base | `onnx-community/moonshine-base-ONNX` | 67MB |
| Whisper base.en | `onnx-community/whisper-base.en` | 80MB |

运行时：transformers.js 3.8.1（CDN）+ Web Worker，模型从 HuggingFace 下载后浏览器缓存，
推理全在手机本地，录音不上传。GitHub Pages 无 COOP/COEP，WASM 单线程；
WebGPU 为实验选项，失败切回 WASM。

## 怎么测（手机）

1. 打开旁支预览的 `web/asr-ab.html`（微信内先「在浏览器中打开」），WiFi 下首次下载。
2. 固定测试集 10 句（#1/#18/#114/#116/#361/#363/#439/#546/#897/#900，
   覆盖数字、呼号、短句、长句、缩写），逐句录音后点「开始 A/B」。
3. 每句至少录 2 遍：安静环境 1 遍、正常环境 1 遍；beam 先用 5（与主线一致），
   再用同一录音切 beam 1 对比速度。
4. 点「导出结果 JSON」保存结果（不含录音），汇总后拍板。

## 判定口径

- 识别文本与「应读」经 `web/lib/diff.js` 归一后比对，统计一致/读音/用词/漏/多。
- 换模型门槛（建议）：假阳性（读音+用词误判）明显少于 tiny，
  且单句推理耗时手机上可接受（目标 <15 秒）、首次下载体积可接受。
- 若 Moonshine Base 与 Whisper Base 接近，优先体积小、短句快的那个。

## 已知限制

- demo 模型走 HuggingFace CDN，国内手机网络可能慢/失败；主线若换模型，
  应把模型自托管到 Pages 同域并做可选下载，默认仍 tiny。
- #361/#363/#364/#439 语料已修正，但参考音 mp3 尚未重生成
  （需在有 Kokoro 模型的机器上跑 `build_audio.py --engine kokoro --sid 24 --only 361 363 364 439 --force`），
  合并主线前必须补上，否则参考音与应读不一致。
- LDA 读法暂按字母 `l d a`，待 Charlie 确认。
