<div align="center">

# Qwen4 Strata Studio

**Run Qwen4-35B-A3B with 262K context, Q8_0 Engram, Vision, and Dec 7 MTP at ~96–105 tok/s on an 8 GB VRAM GPU — paired with a zero-dependency Pi Agent Studio WebUI.**

[![License: MIT](https://img.shields.io/badge/License-MIT-2A7B5F.svg)](LICENSE)
[![Engine: Strata PR #8211](https://img.shields.io/badge/Engine-Strata_PR_%238211-2D5B7C.svg)](https://github.com/niko1221/strata)
[![Tested GPU: RTX 4060 8GB](https://img.shields.io/badge/Tested-RTX_4060_8GB_VRAM-C8552E.svg)](#measured-benchmarks)
[![WebUI: Zero npm Deps](https://img.shields.io/badge/WebUI-Node.js_Zero_Deps-57524A.svg)](#studio-webui-v30--pi-agent)

[Architecture](#system-architecture--memory-hierarchy) · [Measured Benchmarks](#measured-benchmarks) · [Studio WebUI v3.0](#studio-webui-v30--pi-agent) · [Quick Start](#quick-start-windows--nvidia-cuda) · [Türkçe Rehber](README.tr.md)

</div>

<br />

![Qwen4 Strata Studio v3.0 WebUI](docs/assets/05-studio-webui-showcase.png)

| Headline Metric (Measured on RTX 4060 8 GB + 32 GB RAM) | Result |
|---|---|
| **262K Allocated Decode Speed** (`GSQ-RCO IQ3_XXS`, Q8_0 Engram, Dec 7 MTP-Q4, short prompts) | **95.8 – 102.9 tok/s** (peak **111.6 tok/s** live) |
| **Long-Context Prefill & Recall** (`k8v4` KV, `--kv-resident 20480`) | **1,585 tok/s** (4K) · **1,871 tok/s** (19K) · **Needle PASS** |
| **Dec 7, 2026 MTP Speedup** (`--mtp-q4 all --spec 3` vs lookup baseline) | **+35% to +44%** (75–84% draft acceptance) |
| **Multimodal Vision Overhead** (`strata-vision.exe`, 6 CPU threads) | **1.26 s / image** · **0 MiB VRAM** |
| **Studio WebUI v3.0 + Pi Agent** (`127.0.0.1`, 0 external npm deps) | **17 Tools · 7 Skills · Visual Self-Inspection (`inspect_visual`) · Automated Code QA (`verify_code`)** |

---

## Why This Exists

Running a 35B-parameter MoE model with a **262,144-token context window**, **Q8_0 Engram (PLE) tables (20.27 GB)**, **multimodal Vision**, and a **full coding agent** on a mainstream **8 GB VRAM / 32 GB RAM** desktop usually means either crippling context to 8K–16K or crawling at 5–12 tok/s from disk thrashing.

**Qwen4 Strata Studio** combines four carefully measured engineering choices into one reproducible local workbench:

1. **`ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-IQ3_XXS` on Strata (`q4_lite`, CUDA `sm_89`)** — Its `11.28 GiB` MoE expert pool fits **100% inside 32 GB system RAM** (zero SSD expert paging during decode), while `1,827–2,051` hot expert slots stay resident in 8 GB VRAM via learned router profiles.
2. **Direct NVMe Q8_0 Engram (`--ple-io direct`)** — Streams the 20.27 GB Q8_0 Per-Layer Embedding table straight from NVMe SSD (~34,655 rows/s) without bloating RAM.
3. **Dec 7, 2026 Qwen4 MTP Weights (`--mtp-q4 all --spec 3`)** — Delivers a measured **+35% to +44% decode speedup** (75–84% draft acceptance) over lookup-only baselines.
4. **CPU Vision Tower (`strata-vision.exe`, 6 threads, 0 VRAM)** — Encodes images in **1.26 s** without stealing a single megabyte of VRAM from KV cache or hot experts, paired with **Studio WebUI v3.0** driving a real **`pi --mode rpc`** coding agent (15 tools, 6 skills, Qwen4 Smart Guard, official `Off | Low | High | XHigh` reasoning effort, Auto-Compact, and sandboxed HTML/SVG/Mermaid preview).

---

## System Architecture & Memory Hierarchy

![System Architecture and Memory Hierarchy](docs/assets/01-architecture-diagram.png)

---

## Measured Benchmarks

> **Transparency note:** Every single number below was **measured directly** on real hardware (never estimated or extrapolated). Raw datasets live in [`benchmarks/data/`](benchmarks/data/) and every chart in `docs/assets/` can be regenerated with [`benchmarks/scripts/generate_charts.py`](benchmarks/scripts/generate_charts.py).

**Test Rig:** Windows 11 · **NVIDIA RTX 4060 8 GB VRAM** (CUDA 13.3, `sm_89`) · **AMD Ryzen 5 5600X** (6C/12T) · **32 GB DDR4 RAM** · NVMe SSD · Strata PR #8211 (commit `6ce175a49`, `q4_lite` geometry) · Vision ON (`strata-vision.exe`, 6 CPU threads, 0 VRAM) in all runs.

### 1. Context Window Scaling (`32K` → `65K` → `131K` → `262K`)

![Context Window Scaling on 8 GB VRAM](docs/assets/03-context-tiers-chart.png)

| Profile | Context | KV Mode | GPU Slots | VRAM | RAM | Code 1 Decode | Code 2 Decode | 4K Prefill | Needle Test |
|---|---:|---|---:|---:|---:|---:|---:|---:|---|
| `32k-vram-q8` | 32,768 | `k8v4` (100% VRAM) | 1,983 | 7,367 MiB | 23.64 GiB | **102.8 tok/s** | **99.2 tok/s** | **1,869 tok/s** | PASS |
| `65k-vram-q8` | 65,536 | `k8v4` (100% VRAM) | 1,667 | 7,313 MiB | 23.71 GiB | 99.1 tok/s | 97.7 tok/s | 1,865 tok/s | PASS |
| `65k-res-q8` | 65,536 | `k8v4` (`--kv-resident 20480`) | **2,051** | 7,326 MiB | 24.37 GiB | 96.2 tok/s | **105.4 tok/s** | **1,881 tok/s** | PASS |
| `131k-res-q8` | 131,072 | `k8v4` (`--kv-resident 20480`) | 1,961 | 7,296 MiB | 24.98 GiB | 89.7 tok/s | 96.2 tok/s | 1,871 tok/s | PASS |
| **`262k-res-q8` (Default)** | **262,144** | **`k8v4` (`--kv-resident 20480`)** | **1,827** | **7,371 MiB** | **24.38 GiB** | **102.9 tok/s** | **95.8 tok/s** | **1,585 tok/s** | **4K + 19K PASS** |

- **19K long-context prefill (measured at 262K Q8_0):** **1,871 tok/s** (Needle PASS).
- **Peak live Studio v3.0 session speed (measured):** **111.6 tok/s** during real tool-calling & artifact generation.
- **Vision latency (measured):** **1.26 s / image** on 6 CPU threads with **0 VRAM** impact.

> **Benchmark Methodology & Filled-Context Caveat (Important)**
> - **Allocated vs. Filled Context:** The **95.8–105.4 tok/s** decode numbers across `32K / 65K / 131K / 262K` were measured on **short coding prompts (`42–49` prompt tokens, `240` generated tokens)** with the full context window allocated. This proves that allocating a 262K window does **not** penalize everyday speed.
> - **Filled-Context Decode Scaling:** Decode slows down as active context fills, especially once context exceeds the `--kv-resident 20480` VRAM KV window and offloaded KV streams from system RAM over PCIe (**measured `13.1 GB/s`** host→device on this PC). Measured filled-context points from our logs:
>   - **`4,902` prompt tokens** (`262K` Q8_0 + Dec 7 MTP, 12-token needle reply): **`71.5 tok/s`** decode (`1,584.5 tok/s` prefill, 90.2% KV hits in VRAM).
>   - **`18,933` prompt tokens** (`262K` Q8_0, no-MTP run, 22-token needle burst): **`26.1 tok/s`** decode (`1,870.6 tok/s` prefill).
>   - **Not benchmarked:** Deep full-fill decode at `100K–262K` active tokens was not benchmarked.
> - **Why We Ship Both `32K` and `262K` Profiles:** `32K (100% VRAM)` stays fastest when heavily filled (zero KV PCIe streaming), while `262K` is paired in Studio WebUI v3.0 with **Pi Auto-Compact** and the **12K Smart Guard output trimmer** so everyday turns remain in the fast VRAM-resident zone while large codebases/files never hit a hard context crash.

---

### 2. Dec 7, 2026 Qwen4 MTP Speculative Decoding Speedup

![Dec 7 Qwen4 MTP Speculative Decoding Speedup](docs/assets/02-mtp-speedup-chart.png)

| Configuration (262K `k8v4`, idle SSD) | Engram | Load | VRAM | Python LRU | TypeScript | Draft Accept (Combined) |
|---|---|---:|---:|---:|---:|---:|
| No MTP (Lookup only) | Q4 (`IQ4_NL`) | 18.1 s | 7,172 MiB | 65.5 tok/s | 68.8 tok/s | 43% (28/65) |
| Dec 7 MTP-Q4 (`--spec 2`) | Q4 (`IQ4_NL`) | 19.6 s | 7,171 MiB | 84.6 tok/s | 85.8 tok/s | **84%** (213/253) |
| Dec 7 MTP-Q4 (`--spec 3`) | Q4 (`IQ4_NL`) | 19.6 s | 7,171 MiB | **94.2 tok/s** | 89.6 tok/s | 78% (278/356) |
| Dec 7 MTP-Q4 (`--spec 4`) | Q4 (`IQ4_NL`) | 19.0 s | 7,195 MiB | 90.8 tok/s | 90.4 tok/s | 70% (307/439) |
| Dec 7 Full MTP (`--spec 3`) | Q4 (`IQ4_NL`) | 19.0 s | 7,173 MiB | 91.6 tok/s | **92.2 tok/s** | 79% (283/359) |
| **Default: Dec 7 MTP-Q4 (`--spec 3`)** | **Q8_0 (20.3 GB)** | **19.6 s** | **7,157 MiB** | **91.3 tok/s** | **91.8 tok/s** | **75% (277/369)** |

---

### 3. Quantization Fit (`GSQ-RCO IQ3_XXS` vs `UD-Q4_K_M`) & 262K KV Precision

![Quantization Fit and KV Cache Precision Trade-Offs](docs/assets/04-quant-and-kv-comparison.png)

- **Why `GSQ-RCO IQ3_XXS` is ~8–10x faster on 32 GB RAM:** Its `11.28 GiB` MoE experts fit completely inside 32 GB RAM + 8 GB VRAM. `UD-Q4_K_M`'s `18.77 GiB` experts exceed free Windows RAM and spill to NVMe (`9.6–12.6 tok/s` tuned, `5.8 tok/s` auto).
- **Why `k8v4` KV cache is the default:** Attention **Keys** are quantization-sensitive while **Values** tolerate 4-bit rotation well. `k8v4` preserves INT8 Keys while cutting 262K KV RAM from `2.58 GiB` (`int8`) to **`1.99 GiB`** (-23%) with 100% Needle PASS at 4K and 19K.

---

## Studio WebUI v3.0 + Pi Agent

Built in pure **Node.js + Vanilla JS/CSS** (`0` external npm dependencies), designed around a warm Dieter Rams / Linear editorial aesthetic (Warm Slate Dark & Warm Paper Light themes):

- **Official Qwen4 Reasoning Effort:** Exact `Off | Low | High | XHigh` control mapped via `chat_template_kwargs` (`enable_thinking`, `reasoning_effort`, `preserve_thinking`) with Qwen4's official per-effort sampling parameters (`temperature`, `top_p`, `top_k`, `presence_penalty`).
- **17 Active Agent Tools:**
  - *Custom Studio Extension (`webui/extensions/strata-web-tools.ts`):* `inspect_visual` (zero-dep headless Chromium CDP renderer + console/DOM/action checker returning the live screenshot directly to Qwen4 Vision), `verify_code` (auto `py_compile`/`pytest`, `node --check`/`node --test`/`npm test`, JSON & headless HTML smoke checks), `web_search` (zero-key DuckDuckGo/Wikipedia), `web_fetch`, `fetch_github`, `run_python`, `render_artifact`, `workspace_tree`, `memory_save`, `memory_recall`, `system_info`, `update_plan`, `git_inspect`.
  - *Core Pi Coding Tools:* `bash`, `read`, `write`, `edit`.
- **7 Curated Pi Skills (`webui/skills/`):** `self-verify`, `interactive-canvas`, `deep-research`, `code-architect`, `data-visualizer`, `vision-inspector`, `local-benchmark`.
- **Tailored for a 35B MoE Model (Qwen4 Smart Guard):**
  - Automatic `12K` head+tail output trimmer prevents noisy tool outputs from poisoning long-context attention.
  - Consecutive-error loop breaker nudges the model to change strategy after 2 identical failures.
  - Concise 341-word system prompt (`webui/prompts/qwen4-studio-system.md`).
  - Real Pi RPC **Auto-Compact** & **Auto-Retry** (`ON` by default) + manual `Compact Now` + live Context Meter.
- **Rich Workbench UI:**
  - **Engine & Context Matrix Popover:** One-click switch between `32K`, `65K`, `131K`, `131K INT8`, and `262K` profiles.
  - **6 Agent Modes:** `Studio`, `Builder`, `Research`, `Designer`, `Deep`, `Fast`.
  - **Sandboxed Artifact Drawer:** Live HTML/CSS/JS, SVG, and Mermaid rendering with Desktop / 768px / 390px viewport switcher, sandbox console capture, and one-click **"Fix with Pi"**.
  - **Color-Coded Unified Diffs** inside `edit` tool cards, **Pinned Live Task Plan Bar**, **`Ctrl+K` Command Palette**, **`Ctrl+B` Workspace/Chats/Skills Sidebar**, Vision drag/paste upload, and **Live `tok/s` SVG Sparkline** in Telemetry.

---

## Quick Start (Windows + NVIDIA CUDA)

### Prerequisites

- **GPU:** NVIDIA RTX GPU with 8 GB+ VRAM (tested on RTX 4060 8 GB, CUDA 13.3 `sm_89`).
- **RAM & Storage:** 32 GB+ system RAM recommended (~37.5 GB NVMe SSD for `GSQ-RCO IQ3_XXS + Q8_0 Engram + Vision + MTP`).
- **Tools:** Windows 11, Visual Studio 2022 (C++ Desktop workload), CUDA Toolkit, CMake ≥ 3.28, Ninja, Python 3.10+, Node.js 20+, and [Pi Coding Agent](https://github.com/badlogic/pi-mono) (`pi` CLI on `PATH`).

### 1. Clone This Repo & Build Strata

```powershell
git clone https://github.com/A-z-i-z-z/qwen4-strata-studio.git
cd qwen4-strata-studio

# Clone upstream Strata (tested with PR #8211 / commit 6ce175a49)
git clone https://github.com/niko1221/strata.git strata-src

# Build bin\strata.exe (q4_lite) and bin\strata-vision.exe
# Optional: set CUDA_ARCH=86 (RTX 30xx), 89 (RTX 40xx), or 120 (RTX 50xx)
scripts\build-strata-windows.bat
```

> **Windows path tip:** `scripts\build-strata-windows.bat` automatically maps a temporary `subst S:` drive during compilation so `nvcc` never chokes on spaces or apostrophes in parent folder paths.

### 2. Download Model Files & Prepare Strata Pack

Place the model assets into `models/`:

```text
models/
├── gsq-rco-iq3_xxs/
│   ├── trunk40.gguf                   # Split from ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF (IQ3_XXS)
│   └── pack-trunk40/                  # Packed via strata-src/terminal tools (+ tokenizer/)
└── shared/
    ├── Qwen4-35B-A3B-ngram-Q8_0.gguf  # Q8_0 Engram (PLE) table (20.27 GB)
    ├── mmproj-Qwen4-35B-A3B-BF16.gguf # Vision projector (0.84 GB)
    └── mtp-rt-1207/                   # Dec 7 Qwen4 MTP weights extracted via qwen4_mtp_rt.py --experts iq4_nl
```

> **Important Strata MTP note:** Keep `"model_name": "qwen4-35b-a3b-ud-iq3_xxs"` and `"drafting": "mtp"` in your Strata JSON configs so `serve/server.py` recognizes the GGUF build and keeps `--mtp` active.

### 3. Generate Portable Local Configs

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\generate-configs.ps1
```

This materializes `configs/templates/strata-*.template.json` into local `configs/strata-*.json` files matching your exact install directory (these generated files are gitignored).

### 4. Configure Pi (and Optionally OpenCode)

- **Pi CLI:** Copy the `strata-local` provider block from [`configs/harness/pi-models.example.json`](configs/harness/pi-models.example.json) into `~/.pi/agent/models.json`.
- **OpenCode:** Copy [`configs/harness/opencode.example.json`](configs/harness/opencode.example.json) into `~/.config/opencode/opencode.json`.
- **Any OpenAI / Anthropic Client:**
  - OpenAI Base URL: `http://127.0.0.1:8095/v1` (any non-empty API key, e.g. `strata-local`)
  - Anthropic Base URL: `http://127.0.0.1:8095/v1/messages`

### 5. Launch Studio

Double-click **`START-STUDIO.bat`** (or run `START-STUDIO.bat gsq-rco-iq3xxs-65k-q8` for a specific context tier):

- Strata Engine: `http://127.0.0.1:8095`
- Studio WebUI v3.0: `http://127.0.0.1:8787`
- Stop both cleanly: **`STOP-STUDIO.bat`**

---

## Repository Layout

```text
qwen4-strata-studio/
├── START-STUDIO.bat                # Portable Windows one-click launcher
├── STOP-STUDIO.bat                 # Clean shutdown for Strata + WebUI
├── configs/
│   ├── profiles.json               # 5 verified context/KV profiles (32K–262K)
│   ├── templates/                  # Portable Strata JSON templates ({{STUDIO_ROOT}})
│   └── harness/                    # Pi & OpenCode provider examples
├── scripts/
│   ├── generate-configs.ps1        # Materializes templates for your local path
│   ├── switch-strata.ps1           # Hot-swaps Strata profiles on :8095
│   └── build-strata-windows.bat    # Portable CUDA build script
├── webui/
│   ├── server.mjs                  # Zero-dependency Node.js HTTP/SSE + Pi RPC bridge
│   ├── extensions/strata-web-tools.ts  # 11 custom tools + Qwen4 Smart Guard
│   ├── prompts/qwen4-studio-system.md  # Concise Qwen4 master system prompt
│   ├── skills/                     # 6 native Pi skills
│   └── public/                     # Studio WebUI v3.0 (index.html, styles.css, app.js)
├── benchmarks/
│   ├── data/                       # Measured JSON datasets (RTX 4060 8 GB)
│   └── scripts/generate_charts.py  # Reproducible matplotlib chart generator
└── docs/assets/                    # High-DPI architecture diagram, charts & UI showcase
```

---

## Security & Privacy

See [SECURITY.md](SECURITY.md). Both servers bind strictly to `127.0.0.1`, artifacts render in an origin-isolated sandbox `<iframe>`, and zero API keys or telemetry are used.

---

## Credits & Upstream Projects

- **[Strata](https://github.com/niko1221/strata)** (MIT License) by Niko1221 and contributors — the heterogeneous MoE + PLE + MTP inference engine that makes 35B + 262K on 8 GB VRAM possible.
- **[Qwen4-35B-A3B](https://huggingface.co/Qwen)** by the Qwen Team (including the Dec 7, 2026 MTP weights).
- **[ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF](https://huggingface.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF)** — high-accuracy IQ3_XXS quantization that fits 100% in 32 GB RAM.
- **[Pi Coding Agent](https://github.com/badlogic/pi-mono)** — the RPC coding agent powering Studio WebUI v3.0.

## License

This repository (Studio WebUI v3.0, Pi extensions, skills, portable scripts, benchmark tools, and documentation) is licensed under the **[MIT License](LICENSE)**. Model weights and upstream engines remain subject to their respective upstream licenses.
