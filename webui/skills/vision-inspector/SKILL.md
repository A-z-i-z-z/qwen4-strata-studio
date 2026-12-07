---
name: vision-inspector
description: "Perform structured visual inspection of uploaded or workspace images, screenshots, UI mockups, charts, and diagrams. Use when analyzing screenshots, transcribing text (OCR), extracting chart data, or critiquing layout and visual defects."
---

# Vision Inspector

Inspect images systematically and report only what is directly visible—never invent unreadable text, hidden numbers, or off-screen details.

## Workflow
1. **Identify image type & context:** Classify the image (UI screenshot, chart/plot, architecture diagram, document/code photo, render/illustration) and note resolution or readability limits if anything is cropped or blurry.
2. **Structured inspection by category:**
   - **UI / Layout Critique:** Check alignment, spacing/padding consistency, typography hierarchy, contrast/legibility, clipped/overflowing text, broken icons, and visual polish. Separate **critical usability/layout bugs** from **minor polish suggestions**.
   - **OCR / Document Transcription:** Transcribe visible text verbatim, preserving structure (headings, tables, code blocks, key-value pairs). Mark illegible characters explicitly as `[unclear]`.
   - **Charts & Plots:** Read title, axis labels, units, legend, and visible data points/trends. Clearly mark whether numbers are **exact printed labels** vs **visually estimated from axes**.
   - **Diagrams & Schemas:** List nodes/components, directional edges/flows, and labels, then summarize the architecture or state transitions.
3. **Actionable next step:** If the user is iterating on code or a UI artifact, map each visual finding to concrete fixes (CSS/HTML/SVG changes or `render_artifact` updates).
