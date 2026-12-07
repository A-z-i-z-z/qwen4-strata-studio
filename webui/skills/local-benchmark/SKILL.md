---
name: local-benchmark
description: "Inspect live RTX 4060 VRAM, host RAM, disk space, Strata /health status, and Studio model profiles using system_info and workspace configs. Use when diagnosing performance, context headroom, quantization trade-offs, or local inference bottlenecks."
---

# Local Benchmark

Measure actual local hardware and Strata server state before recommending profile, context, or quantization changes.

## Workflow
1. **Measure live telemetry first:** Always call `system_info` to get real-time CPU cores, free/total RAM, `nvidia-smi` GPU name / VRAM used & total MiB / temp / utilization, `C:` free disk space, and live Strata `/health` status.
2. **Inspect Studio configuration & benchmark records:**
   - When inside `qwen4-strata-studio`, check `configs/profiles.json`, `STATUS.md`, or `benchmarks/` (using `workspace_tree` / `read`) to compare active settings against verified local baselines.
   - Recall any saved hardware notes with `memory_recall` if helpful.
3. **Evaluate bottlenecks & headroom:**
   - **VRAM headroom (RTX 4060 8 GB / 8188 MiB):** Check free VRAM before raising context length, KV cache precision (`k8v4` vs `int8`), or GPU layer offload.
   - **System RAM & SSD Engram:** Note free RAM vs engram footprint (e.g., `Q8_0` ~20.3 GB vs `Q4 IQ4_NL` ~10.7 GB SSD-direct) and disk space on `C:`.
   - **Quantization vs speed trade-off:** Distinguish high-speed `GSQ-RCO IQ3_XXS` profiles from higher-precision `UD-Q4_K_M` profiles using measured tok/s and memory footprints.
4. **Report cleanly:** Label all numbers explicitly as **measured** (from `system_info` or benchmark files) vs **estimated**, and give concrete, $0-cost optimization steps.
