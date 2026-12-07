# Security Policy

## Local-Only Design

Qwen4 Strata Studio is engineered strictly as a **local workstation environment**:

- **Loopback binding by default:** Both Strata (`127.0.0.1:8095`) and Studio WebUI (`127.0.0.1:8787`) bind exclusively to `127.0.0.1` (localhost). Never expose these ports directly to the public internet without a reverse proxy and authentication, as the Pi agent can execute local shell commands and Python scripts in your workspace.
- **Sandboxed HTML/SVG Artifacts:** Interactive previews run inside a sandboxed `<iframe>` (`sandbox="allow-scripts allow-downloads"`) without `allow-same-origin`, preventing rendered artifacts from accessing the host Studio origin.
- **Zero API keys or telemetry:** `web_search` and `web_fetch` use key-free public endpoints; no analytics, tracking, or external reporting are included.
- **Workspace isolation:** Keep sensitive credentials out of the active `workspace/` directory that Pi operates in.

## Reporting a Vulnerability

If you discover a security issue (such as a path traversal, sandbox escape, or command injection in `webui/server.mjs` or `webui/extensions/strata-web-tools.ts`), please open a private GitHub Security Advisory on the repository rather than posting exploit details in a public issue.
