---
name: deep-research
description: "Conduct multi-step verified web and repository research using web_search, web_fetch, and fetch_github. Use when answering current events, documentation, library comparisons, benchmarks, or technical questions requiring cited sources and cross-checking."
---

# Deep Research

Execute disciplined, multi-source research using zero-cost tools (`web_search`, `web_fetch`, `fetch_github`) and synthesize verified findings without guessing.

## Workflow
1. **Decompose & search:** Break complex questions into 2–4 targeted `web_search` queries (or `fetch_github` calls when inspecting open-source repositories, releases, issues, or code).
2. **Verify primary sources:** Never rely on search snippets alone for critical claims. Call `web_fetch` on authoritative primary URLs (official docs, release notes, papers, specs) or `fetch_github` (`overview`, `readme`, `file`, `issues`, `pulls`) to inspect actual content.
3. **Cross-check & separate facts from inference:**
   - Cross-check numbers, dates, versions, and benchmarks across at least two independent sources when available.
   - Explicitly distinguish **verified/measured** facts (with exact URLs and dates) from **inferred** analysis.
   - Note gaps or conflicting sources transparently rather than filling them in.
4. **Optionally persist durable findings:** If the user wants ongoing research context remembered across turns, save concise takeaways with `memory_save`.

## Output Format
- Start with a concise executive answer (2–4 sentences).
- Present comparisons or multi-attribute findings in a clean Markdown table.
- Include clickable Markdown links `[Source Title](https://...)` for every key claim.
- End with any caveats, open uncertainties, or recommended next checks.
