# PEPEC 900 复诵训练器

听标准音 → 复诵录音 → 立刻指出哪几个词读偏了。给民航飞行员 / ATC 学员练 PEPEC 900 句用。

**不联网、不上传录音、不调用任何大模型**：全部处理在浏览器本地完成。

作者：**CharlieL**

---

## 两种用法

**在线用（免安装）**
https://charlieling-jiajie.github.io/pepec900-trainer/
手机浏览器可"添加到主屏幕"，体验接近 App。

**本地用**
1. 双击 `start.bat`（需要 Python 3.7+，仅用来起一个本地静态服务器）
2. 服务就绪后浏览器自动打开 `http://127.0.0.1:8080/`

> 不要直接双击 `web/index.html`：浏览器会因安全限制拒绝读取音频文件，评分不可用。

---

## v1.0 做了什么

| 功能 | 说明 |
|---|---|
| 900 句题库 | 民航局《PEPEC 英语考试 900 句》全文，8 章可筛选 |
| 读法 | 缩写与航路点**逐字母直读**（V-O-R、B-K-M），`LOC` 读 localizer；数字 3 读 TREE、9 读 NINER，小数点读 DECIMAL |
| 听写模式 | 默认**不显示原文与应读**，先听再复诵；按「原文」才展开，播放时自动收起 |
| 语音识别比对 | 点「识别我说的」把录音转成文字（Whisper-tiny，**本地推理**），与原句逐词对比，区分**读音问题 / 用词错误 / 漏读 / 多读** |
| 标准音 | 每句一条离线合成音（**Kokoro-82M**，24 kHz，男声），支持 0.75–1.25 倍速 |
| 录音 | 一键录/停，实时波形与计时，最长 16 秒 |
| 比对 | 录音与标准音做时间对齐，逐词给出读对 / 接近 / 偏差大 |
| 辅助指标 | 句内相对分、偏差词数、语速比、漏读提示 |
| 记忆 | 练习次数、最好分、错句本（存在浏览器 localStorage） |

例：#1 `Maintaining FL310.` 显示"应读"为 `maintaining flight level tree one zero` —— 这正是考试要的读法。

## v1.0 的能力边界（务必知情）

1. **判分是"声学比对"，不是音素识别**。它能指出*哪个词*偏离标准音，但说不出*读成了什么*（"你把 three 念成 tree"这一层要等 v0.2）。
2. **分数是句内相对分**，不是绝对水平。词与词之间可比，跨句、跨人不严格可比（阈值尚未用公开语料校准）。
3. **参考音是合成音**，不是考试原声，语速与语调仅作示范。
4. 对麦克风与噪声敏感：安静环境 + 耳麦效果最好；外放会串音。

这些限制不是实现缺陷，而是"不依赖大模型 + 纯浏览器"路线的阶段性取舍，改进路径见文末路线图。

---

## 语音识别比对（v1.1）

点结果卡里的「识别我说的」，浏览器会：

1. 首次下载约 **43MB** 模型到本地缓存（Whisper-tiny.en，int8 量化，仅一次）
2. 用 WASM 在本地把录音转成文字
3. 与原句「应读」逐词比对，标出四类差异：

| 标记 | 含义 | 例子 |
|---|---|---|
| 一致 | 完全对上 | `runway` → `runway` |
| **读音** | 内容对，读法不同 | `tree` → `three`，`v o r` → `VOR` |
| **用词** | 说的不是这个词 | `n d b` → `ILS` |
| 漏读 / 多读 | 少说或多说 | — |

技术要点：识别结果先按语料里的 `meta.abbr` 把缩写还原（`VOR` → `v o r`），数字按数值归一（`three thousand` 与 `3000` 等价），再做 LCS 对齐——否则 Whisper 会把 `tree` 写成 `three`，误判成用词错误。

> **微信内不支持**：微信内置浏览器跑不动 WASM 模型，按钮会置灰并提示「在浏览器打开」。手机浏览器可用，但首次下载与推理较慢（30–60 秒），建议电脑使用。

识别准确率的现状与提升路径（模型升级、降噪、为何不做参考句偏置）见 [docs/asr-accuracy.md](docs/asr-accuracy.md)。

## 难度分级（v1.2）

难度来自《PEPEC900句 排序分级表 中英文版》（绵阳分院 2022.1.1）的难度列，与训练器语料逐句对齐：

| 原表难度 | 归入选项 | 句数 |
|---|---|---|
| 2 / 3 / 4 | **ICAO4** | 724 |
| 5 | **ICAO5** | 176 |

- 筛选栏新增「ICAO4 / ICAO5」两档（与章节筛选并列），句卡标题行显示当前句的等级
- 每句带 `level`（原始 2–5）与 `grade`（ICAO4 / ICAO5）字段，见 `data/corpus.json`
- 难度原始数据与修订记录在 `data/levels.json`：原表 62 题难度「33」按笔误计 3；14 题难度列空白默认按 3（ICAO4）计（47/109/233/307/309/315/329/427/499/501/558/704/844/897），如需调整只改 `levels.json` 后跑 `python tools/merge_grades.py`

## 使用统计

页面会向 `ggvps.charlieljj.ccwu.cc` 的自建计数服务上报三个事件：`open`（打开）、`practice`（完成一次复诵）、`asr`（用过识别）。
**只上报事件名与浏览器本地随机 ID，不上传录音、不记录 IP。**

服务端代码见 `deploy/hitcounter/hit.py`，部署与运维说明见 `docs/HANDOVER.md`。

## 交接文档

换设备继续维护，或让 AI 接手，先读 [docs/HANDOVER.md](docs/HANDOVER.md)：
里面有读法规则、语料流水线顺序、音频合成参数、版本号机制和所有已知坑。

## 目录结构

```
pepec900-trainer/
├─ web/                     # 纯静态站点，可直接托管
│  ├─ index.html
│  ├─ styles.css
│  ├─ app.js                # 交互 + 录音 + 评分调度
│  ├─ lib/dsp.js            # FFT / 对数梅尔 / DTW / 逐词打分（纯函数）
│  ├─ data/corpus.js        # 由 corpus.json 生成的语料模块
│  └─ audio/{1..900}.mp3    # 参考音（约 36 MB）
├─ data/
│  ├─ corpus.json           # 900 句：原文 / 口语形式 / 词表 / 章节 / 读法提示
│  └─ audio_meta.json       # 参考音时长
├─ tools/
│  ├─ build_corpus.py       # PDF → 900 句 → ICAO 口语形式
│  ├─ build_audio.py        # 口语形式 → 参考音（离线 TTS）
│  ├─ export_web.py         # corpus.json → web/data/corpus.js
│  ├─ serve.py              # 本地静态服务器（start.bat 调用）
│  └─ test_dsp.mjs          # DSP 链路自检（Node）
├─ models/                  # TTS 语音（不入库，脚本下载）
└─ start.bat
```

---

## 读法标准

**通话中的读法**（本工具实际采用）：

| 原文 | 应读 |
|---|---|
| `VOR` / `DME` / `ILS` / `NDB` | V-O-R / D-M-E / I-L-S / N-D-B |
| `QNH 997` / `QFE 997` | Q-N-H niner niner seven / Q-F-E … |
| `HF` / `VHF` / `UHF` / `SSR` | H-F / V-H-F / U-H-F / S-S-R |
| `ATC` / `ADS-B` / `ELT` | A-T-C / A-D-S-B / E-L-T |
| `LOC` | localizer |
| `RNAV` / `TCAS` / `RAIM` | ar-nav / T-cas / raim |
| `BKM` / `BK-1A` / `HUR` | Bravo-Kilo-Mike / Bravo-Kilo-one-Alfa / Hotel-Uniform-Romeo |
| `NOTAM` / `CAVOK` / `MAYDAY` / `NOT` | 按词读，不拼字母 |

**标点停顿**：参考音保留原文的逗号与句号，合成时自然停顿；「应读」行仍按词显示（不含标点），便于逐词比对。

**数字**只在读出时特殊：3 → **TREE**、9 → **NINER**、小数点 → **DECIMAL**；其余按常规读法。

**three 一律读 tree**（ICAO 规定）：不仅数字 `3`，文本里出现的英文词 `three`、数词 `three thousand` 也读成 `tree` / `tree thousand`。`CAT IIIB` 读 `category tree bravo`。

**逐条发音对照表**：93 条缩写的权威读法见 [`data/pron.txt`](data/pron.txt)（`tools/build_corpus.py` 的 `PRON` 表）。命中后直接替换，覆盖默认的字母/ICAO 拼读回退。台名保护：`AMS VOR` 这类「台名 + 导航台类型」里的台名强制走 ICAO 拼读，不会被对照表误当术语。

**ICAO 拼读词**（仅在需要逐字确认时使用，如读呼号、拼地名；界面中已不再展示此表）：

| | | | | | | | |
|---|---|---|---|---|---|---|---|
| A Alfa | B Bravo | C Charlie | D Delta | E Echo | F Foxtrot | G Golf | H Hotel |
| I India | J Juliett | K Kilo | L Lima | M Mike | N November | O Oscar | P Papa |
| Q Quebec | R Romeo | S Sierra | T Tango | U Uniform | V Victor | W Whiskey | X X-ray |
| Y Yankee | Z Zulu | | | | | | |

实例：

| 原文 | 应读 |
|---|---|
| `Maintaining FL310.` | maintaining flight level tree one zero |
| `Cleared VOR-DME approach Runway 24` | cleared V-O-R D-M-E approach runway two four |
| `Runway 36R` | runway tree six right |
| `Cleared for CAT II ILS approach` | cleared for category two I-L-S approach |

## 音色

参考音由 **Kokoro-82M**（kokoro-multi-lang-v1_0）离线合成，24 kHz。换音色只需改 `--sid`：

```bash
python tools/build_audio.py --engine kokoro --sid 16 --force
```

已内置的常用男声：`16`（默认，117 Hz）、`11`（121 Hz）、`12`（109 Hz）、`17`（低沉 87 Hz）、`24`（128 Hz）；女声 `0`（144 Hz）。
试听对比页：`web/audition/index.html`（同句多音色）。

## 维护语料与读法

改读法只需要动 `tools/build_corpus.py` 顶部的几张表：

- `DIGIT`：0–9 的读法
- `ALPHA`：26 个字母的 ICAO 拼读词（仅作参考表输出到界面）
- `WORD_ABBR`：按「词」读的缩写（NOTAM、CAVOK、SIGMET、MAYDAY…）
- `SPECIAL`：按「词」读的特定缩写（如 `LOC` → localizer）

然后依次执行：

```bash
python tools/build_corpus.py      # 重建 900 句与口语形式
python tools/merge_grades.py      # 回填难度分级（level/grade）并导出前端模块
python tools/build_audio.py --force   # 重生成参考音（约 2 分钟）
```

DSP 链路自检：

```bash
node tools/test_dsp.mjs     # 应输出 PASS
```

---

## 部署到 GitHub Pages

仓库已包含 `.github/workflows/pages.yml`，推送后自动把 `web/` 目录发布出去（自带 HTTPS，无需域名）。

```bash
# 1. 安装并登录 gh（只需一次）
winget install GitHub.cli
gh auth login

# 2. 建公开仓库并推送
cd pepec900-trainer
gh repo create pepec900-trainer --public --source . --push

# 3. 打开仓库 → Settings → Pages → Source 选 "GitHub Actions"
#    等 Actions 跑完，地址为 https://charlieling-jiajie.github.io/pepec900-trainer/
```

没有 `gh` 也可以：在 GitHub 网页新建仓库后执行

```bash
git remote add origin https://github.com/<账号>/pepec900-trainer.git
git push -u origin main
```

**更新流程**：改完 → `git add -A && git commit -m "..." && git push`，1–2 分钟后站点自动更新。
页面与资源都带 `?v=N` 版本号，改版后记得同时把 `v` 加一，避免浏览器用旧缓存。

**仓库体积**：`web/` 约 90 MB（900 条音频约 36 MB + Whisper 模型约 42 MB + transformers.js 运行时约 10 MB）。首次推送用的是压缩后的单条初始提交，之后只推增量。

> 语料为民航局公开发布的教材文本，仅用于学习交流；商用或再分发请自行确认授权。

---

## 更新日志

### v2.2（2026-12-31）

- #361/#363/#364/#439 参考音重生成（Kokoro sid 24），与修正后文本一致
- RNAV 读 are-nav、SELCAL 读 sell-cal（原拼读会被语音引擎跳过，已修正）；LDA 确认逐字母 l-d-a 读
- 资源版本 v20（破浏览器缓存）

### v2.1（2026-12-30）

**Bug 修复**

- 状态串句：句子代次校验 + 切句清识别状态，评分/识别结果不再对到错句子
- 识别比对归一补全：跑道号粘连（36R/09C）、千分位（10,000）、复合词拆写（stand by/take off）、
  x-ray 变体、LOC/HUR/CAT IIIB 等缩写展开、alfa/alpha 等价；tree/three、niner/nine 判定保留
- 语料粘连修正：#361/#363/#364/#439（参考音待重生成，LDA 暂按字母 l d a 读）
- 短句总分绝对上限（噪声不再靠句内相对分拿高分）、录音连点竞态、参考音缓存上限
- 识别预处理：80Hz 高通 + RMS 归一 + 头尾留边 150ms，输出长度按时长封顶
- 资源版本 v19（破浏览器缓存）

### v2.0（2026-11-23）

**难度分级**

- 对齐《PEPEC900句 排序分级表 中英文版》（绵阳分院 2022.1.1）难度列：每句新增 `level`（原始难度 2–5）与 `grade`
- 筛选栏新增两档：**ICAO4**（难度 2/3/4，724 句）/ **ICAO5**（难度 5，176 句），句卡标题显示等级
- 难度原始数据与修订记录在 `data/levels.json`；语料重建后 `python tools/merge_grades.py` 一键回填
- 原表 62 题难度「33」按笔误计 3；14 题难度列空白默认按 3（ICAO4）计，详见 `data/levels.json` 的 `fixes`

**发音规则（v1.1.3，本版一并纳入）**

- 93 条缩写权威读法对照表 [`data/pron.txt`](data/pron.txt)（`PRON` 表），命中即替换，覆盖默认字母/ICAO 拼读回退
- three 一律读 tree（ICAO 规定）：数字 `3`、英文词 `three`、`CAT IIIB` → `category tree bravo` 统一处理
- 台名保护（`AMS VOR` / `PER NDB` 台名强制 ICAO 拼读）、selcal 读法修正、91 句参考音重生成

**语音识别**

- 送识别前掐头去尾静音 + 峰值归一（消短音频幻觉）；beam search 解码（`num_beams=5`），口音/噪音下更稳
- 新增 [`docs/asr-accuracy.md`](docs/asr-accuracy.md)：准确率现状与提升路径（下一步推荐 whisper-base.en；明确不做参考句偏置，避免掩盖真实读错）

**校订**

- 与分级表逐句对照：4 处措辞差异（#27/#295/#456/#752）与 3 处分级表自身缺陷（#81 缺句 / #763 拼写 / #645 标点）已核实，文本保留语料现行版本
- 资源版本 v18（破浏览器缓存）

### v1.1.2 及更早

见 [docs/HANDOVER.md](docs/HANDOVER.md) 与提交历史。

---

## 路线图

| 版本 | 内容 |
|---|---|
| **v2.1（当前）** | 900 句 + ICAO 读法（PRON 对照表）+ 难度分级（ICAO4/ICAO5）+ 标准音 + 录音逐词比对 + 本地语音识别 |
| 下一版 | **音素级判定**：wav2vec2 音素 CTC + 已知文本强制对齐 + GOP，能说出"此处把 tree 读成了 three" |
| 以后 | 用 speechocean762（中文母语者语料）校准逐音素阈值；个人薄弱音素统计；多用户、云端同步进度 |

## 许可

代码 MIT。教材文本版权归原发布方，本项目仅作学习用途，不作商业分发。
