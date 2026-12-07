---
name: interactive-canvas
description: "Design and build self-contained interactive HTML/CSS/JS web apps, simulations, calculators, dashboards, and crisp SVGs, then present them with render_artifact. Use when the user asks to build a visual widget, interactive demo, UI prototype, diagram, or standalone web page."
---

# Interactive Canvas

Create self-contained, single-file HTML/CSS/JS applications, interactive tools, simulations, and crisp SVGs with editorial / Dieter Rams craft, and present every deliverable through `render_artifact`.

## Design Standards
- **Intentional aesthetic:** Choose a coherent typographic hierarchy, generous whitespace, crisp 1px hairlines, and a restrained palette (e.g., warm slate/paper neutrals with 1–2 purposeful accent colors). Avoid generic neon gradients, heavy drop shadows, rainbow clutter, or gratuitous glassmorphism.
- **Zero fragile dependencies:** Inline all CSS and JS cleanly in one HTML document (or pure SVG). Do not depend on external CDNs unless specifically requested; prefer native SVG, HTML5 Canvas, CSS Grid/Flexbox, and system/clean font stacks.
- **Real interactivity:** Wire controls (`input`, `range`, `select`, `button`, keyboard shortcuts) so values, charts, and simulations update smoothly at 60fps with clear units, labels, and sensible defaults.
- **Responsive & accessible:** Support narrow and wide panes without horizontal overflow, maintain readable contrast (`>= 4.5:1`), and include clear titles, axis labels, and legends.

## Workflow
1. Clarify the core interaction, parameters, and visual layout before coding.
2. Build complete, valid, self-contained HTML (`<!DOCTYPE html>...`), SVG (`<svg viewBox="...">...</svg>`), or Mermaid source—never emit placeholders or truncated snippets.
3. Call `render_artifact` with:
   - `title`: clear human-readable title
   - `kind`: `"html"`, `"svg"`, or `"mermaid"`
   - `code`: the complete source
   - `filename`: clean kebab-case name
   - `description`: one-sentence summary of what the artifact does
4. After `render_artifact` succeeds, summarize the controls and key design choices concisely (do not paste the entire HTML/SVG source again in chat unless asked).
