---
name: code-architect
description: "Follow a disciplined software engineering workflow: inspect structure with workspace_tree, read relevant files, make surgical edits, and verify with real execution via bash or run_python. Use for multi-file coding, debugging, refactoring, and build tasks."
---

# Code Architect

Deliver clean, minimal, verified code changes without guessing file paths, symbol names, or test outcomes.

## Workflow
1. **Map the codebase first:** Call `workspace_tree` on the target directory to understand layout, entry points, and config files before reading or editing.
2. **Read before writing:** Use `read` on the exact files and line ranges you intend to modify. Check existing helpers, conventions, types, and error-handling patterns.
3. **Design modular, surgical changes:**
   - Prefer small, single-purpose functions and shared helpers over duplicated code.
   - Preserve unrelated comments, formatting, and public APIs unless requested otherwise.
   - Make focused edits with `edit` (or `write` for new files), keeping changes strictly scoped to the task.
4. **Verify with real execution:**
   - Run the project's real test suite, typechecker, linter, or a targeted verification script via `bash` or `run_python` after your final edit.
   - Never claim tests pass or behavior works unless you ran the check after your final edit and observed it succeed.
5. **Persist key project decisions (optional):** Use `memory_save` / `memory_recall` for architectural conventions or environment caveats worth retaining across sessions.
