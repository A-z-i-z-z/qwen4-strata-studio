# Contributing to Qwen4 Strata Studio

Contributions are welcome — especially benchmark measurements on additional GPUs (8 GB, 12 GB, 16 GB, 24 GB VRAM), Linux/macOS launcher scripts, and new Pi skills.

## Submitting Hardware Benchmarks

Please follow these rules when contributing benchmark numbers:

1. **Measured numbers only** — never estimate or extrapolate `tok/s` or VRAM usage.
2. Include exact hardware specs: GPU model & VRAM, CPU, System RAM, OS, CUDA version, and NVMe/SSD model.
3. Include the exact Strata flags (`--max-context`, `--kv`, `--kv-resident`, `--spec`, `--mtp-q4`, `--ple-io`) and whether Vision was enabled.
4. Add your JSON result file under `benchmarks/data/` and ensure no local usernames, absolute user paths, or personal identifiers appear anywhere in logs or configs.

## Adding Pi Skills or Tools

- Skills live in `webui/skills/<skill-name>/SKILL.md` and should remain concise (small-to-medium MoE models perform best with crisp, unambiguous instructions).
- Custom Pi tools live in `webui/extensions/strata-web-tools.ts` and should respect the 12K output trimmer guard to prevent context rot.
- Verify syntax before opening a PR:
  ```bash
  node --check webui/server.mjs
  node --check webui/public/app.js
  ```
