---
name: self-verify
description: End-to-end engineering QA workflow combining automated code tests (verify_code) and real headless browser visual inspection (inspect_visual) so the agent sees and tests its own output before declaring done.
---

# Self-Verification & Visual QA Workflow

Use this skill whenever you build or modify code, web apps, interactive HTML/SVG artifacts, or generated charts/images.

## 1. Automated Code & Logic Testing (`verify_code`)
1. After writing or editing `.py`, `.js`, `.mjs`, `.json`, or `.html` files, run `verify_code` with `mode: "auto"` on the target file or folder.
2. For algorithmic or library code, write at least a small focused unit test (`test_*.py` for `pytest`, or `*.test.mjs` for `node --test`) covering edge cases, then run `verify_code` until all checks report `PASS` (`exit 0`).
3. Never claim a fix works until `verify_code` passes **after your final edit**.

## 2. Visual Self-Inspection (`inspect_visual`)
1. After creating an HTML/SVG artifact with `render_artifact` (which saves to `artifacts/<name>.html` or `.svg`) or generating a `.png`/`.jpg` chart via `run_python`, call `inspect_visual` on that exact file path (or `http://127.0.0.1:PORT`).
2. For interactive web apps/widgets, pass `actions` (e.g., `click`, `fill`, `wait`, `assert`) to test real user flows before capturing the screenshot.
3. Inspect the returned screenshot carefully with your Vision capability:
   - **Runtime & Console:** Must be `0` uncaught exceptions, `0` console errors, `0` broken images.
   - **Layout & Typography:** No horizontal overflow, no clipped/overlapping text or axis labels, clean margins, strong contrast (`>= 4.5:1`).
   - **Mobile Check (for responsive pages):** Re-run `inspect_visual` with `viewport: "mobile"` (`390x844`) if responsiveness matters.
4. If you spot ANY visual or runtime defect, fix the source file and re-run `inspect_visual` to confirm the fix before answering the user.
