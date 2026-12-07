---
name: data-visualizer
description: "Analyze CSV, JSON, or raw tabular datasets and produce accurate statistics and publication-grade charts using run_python or render_artifact. Use when exploring data, plotting trends, comparing metrics, or building interactive data visuals."
---

# Data Visualizer

Transform raw numbers, CSVs, or JSON payloads into verified summary statistics and clear, readable visualizations.

## Workflow
1. **Inspect & compute exact numbers first:**
   - Use `run_python` to load the dataset (CSV/JSON/inline), validate schema/missing values, and print exact summary metrics (count, min, max, mean, median, percentiles, deltas).
   - Never estimate or eyeball statistics when Python can compute them directly.
2. **Choose the right visual format:**
   - **Static publication chart (`run_python`):** Generate crisp `.svg` or high-DPI `.png` plots in `./artifacts/` (e.g., with `matplotlib` if installed, or pure Python SVG generation) so `run_python` registers them in `details.artifacts`.
   - **Interactive visual (`render_artifact`):** Build a self-contained HTML/SVG/Canvas chart (`kind: "html"` or `"svg"`) with hover tooltips, series toggles, sorting, or filters and present it via `render_artifact`.
3. **Visual quality checklist:**
   - Clear chart title and subtitle stating what is measured and units.
   - Labeled X/Y axes with readable tick intervals, direct data labels or clean legend, and zero overlapping text.
   - Colorblind-safe, high-contrast palette on a clean background.
4. **Summarize key takeaways:** Report exact computed metrics alongside 2–4 concrete insights grounded in the data.
