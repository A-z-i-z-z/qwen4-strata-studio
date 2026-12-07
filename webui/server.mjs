import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const STUDIO_ROOT = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(__dirname, "public");
const EXTENSION_PATH = path.join(__dirname, "extensions", "strata-web-tools.ts");
const SKILLS_DIR = path.join(__dirname, "skills");
const SYSTEM_PROMPT_PATH = path.join(__dirname, "prompts", "qwen4-studio-system.md");
const DEFAULT_WORKSPACE_DIR = path.join(STUDIO_ROOT, "workspace");
const SESSIONS_DIR = path.join(STUDIO_ROOT, "sessions");
const PROFILES_CONFIG_PATH = path.join(STUDIO_ROOT, "configs", "profiles.json");
const ACTIVE_PROFILE_PATH = path.join(STUDIO_ROOT, "configs", "active-profile.json");
const SWITCH_SCRIPT_PATH = path.join(STUDIO_ROOT, "scripts", "switch-strata.ps1");

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number.parseInt(process.env.PORT || "8787", 10) || 8787;
const STRATA_URL = (process.env.STRATA_URL || "http://127.0.0.1:8095").replace(/\/+$/, "");
const STRATA_BASE_URL = (process.env.STRATA_BASE_URL || `${STRATA_URL}/v1`).replace(/\/+$/, "");
const DEFAULT_PROVIDER = process.env.PI_PROVIDER || "strata-local";
const DEFAULT_MODEL = process.env.PI_MODEL || "qwen4-35b-a3b-ud-iq3_xxs";

const DEFAULT_PROFILES = [
	{
		id: "gsq-rco-iq3xxs-262k-q8",
		name: "GSQ-RCO IQ3_XXS · 262K · Q8 Engram",
		quant: "GSQ-RCO IQ3_XXS",
		context: "262K",
		kv: "k8v4",
		engram: "Q8_0",
		contextLength: 262144,
		modelId: "qwen4-35b-a3b-ud-iq3_xxs",
		description: "262K context, k8v4 KV, Q8_0 engram, Dec 7 MTP-Q4, CPU Vision. Measured 95.8–102.9 tok/s on RTX 4060.",
	},
];

const KNOWN_STUDIO_TOOLS = [
	{ name: "web_search", group: "web", description: "Zero-key web search via DuckDuckGo / Wikipedia" },
	{ name: "web_fetch", group: "web", description: "Fetch and extract readable text from URLs" },
	{ name: "fetch_github", group: "web", description: "Inspect GitHub repos, files, issues, and PRs" },
	{ name: "run_python", group: "lab", description: "Run local Python scripts and generate charts/data" },
	{ name: "render_artifact", group: "ui", description: "Render interactive HTML, SVG, or Mermaid artifacts" },
	{ name: "workspace_tree", group: "fs", description: "Browse workspace directory structure" },
	{ name: "memory_save", group: "memory", description: "Save or update persistent Studio memory entries" },
	{ name: "memory_recall", group: "memory", description: "Search and recall persistent Studio memory entries" },
	{ name: "system_info", group: "sys", description: "Query GPU, VRAM, RAM, and Strata engine telemetry" },
	{ name: "update_plan", group: "plan", description: "Create or update structured multi-step task plans" },
	{ name: "git_inspect", group: "git", description: "Inspect git status, diff, log, and branches safely" },
	{ name: "inspect_visual", group: "qa", description: "Render HTML/SVG/localhost or open PNGs, run DOM/console/action checks, and visually inspect the screenshot" },
	{ name: "verify_code", group: "qa", description: "Run automated syntax checks, pytest, node --test, npm test, JSON checks, or HTML JS smoke tests" },
	{ name: "bash", group: "core", description: "Execute shell commands in the active workspace" },
	{ name: "read", group: "core", description: "Read files from the workspace" },
	{ name: "write", group: "core", description: "Create or overwrite workspace files" },
	{ name: "edit", group: "core", description: "Make targeted edits to workspace files" },
];

const ARTIFACT_FILE_EXTS = new Set([".png", ".svg", ".html", ".htm", ".jpg", ".jpeg", ".webp", ".gif"]);
const TREE_SKIP_DIRS = new Set([".git", "node_modules", "__pycache__"]);

// Ensure required studio directories exist
fs.mkdirSync(DEFAULT_WORKSPACE_DIR, { recursive: true });
fs.mkdirSync(SESSIONS_DIR, { recursive: true });

const MIME_TYPES = {
	".html": "text/html; charset=utf-8",
	".htm": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".ico": "image/x-icon",
	".txt": "text/plain; charset=utf-8",
	".md": "text/markdown; charset=utf-8",
};

// ---------------------------------------------------------------------------
// SSE Client Management
// ---------------------------------------------------------------------------
const sseClients = new Set();

function broadcastSSE(eventName, payload) {
	const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
	for (const res of sseClients) {
		try {
			res.write(data);
		} catch {
			sseClients.delete(res);
		}
	}
}

setInterval(() => {
	for (const res of sseClients) {
		try {
			res.write(": keepalive\n\n");
		} catch {
			sseClients.delete(res);
		}
	}
}, 15000).unref();

// ---------------------------------------------------------------------------
// Telemetry & Studio State
// ---------------------------------------------------------------------------
function readInitialActiveProfileId() {
	try {
		const raw = fs.readFileSync(ACTIVE_PROFILE_PATH, "utf8");
		const parsed = JSON.parse(raw);
		if (parsed?.profileId) return String(parsed.profileId);
	} catch {
		// active-profile.json optional
	}
	try {
		const raw = fs.readFileSync(PROFILES_CONFIG_PATH, "utf8");
		const parsed = JSON.parse(raw);
		if (parsed?.defaultProfileId) return String(parsed.defaultProfileId);
	} catch {
		// profiles.json optional
	}
	return DEFAULT_PROFILES[0].id;
}

const VALID_AGENT_MODES = new Set(["studio", "builder", "research", "designer", "deep", "fast"]);

let activeCwd = DEFAULT_WORKSPACE_DIR;
let activeProvider = DEFAULT_PROVIDER;
let activeModelId = DEFAULT_MODEL;
let activeProfileId = readInitialActiveProfileId();
let activeMaxContext = 262144;
let isShuttingDown = false;

let agentSettings = {
	autoCompaction: true,
	autoRetry: true,
	agentMode: "studio",
};

let switchingState = {
	inProgress: false,
	profileId: null,
	startedAt: null,
	status: "idle",
	logs: [],
};

const telemetry = {
	isStreaming: false,
	runStartedAt: null,
	firstTokenAt: null,
	lastTokenAt: null,
	streamedChars: 0,
	outputTokens: 0,
	estimatedTokens: 0,
	tokensPerSec: 0,
	charsPerSec: 0,
	estimated: true,
	lastEmitAt: 0,
	lastUsage: null,
	speedHistory: [],
};

function resolveProfileContextLength(profile) {
	if (typeof profile?.contextLength === "number" && profile.contextLength > 0) {
		return profile.contextLength;
	}
	const raw = String(profile?.context || "").trim().toUpperCase();
	const m = raw.match(/^(\d+)\s*K$/);
	if (m) {
		const k = Number.parseInt(m[1], 10);
		if (k === 256 || k === 262) return 262144;
		if (k === 128 || k === 131) return 131072;
		if (k === 64 || k === 65) return 65536;
		if (k === 32) return 32768;
		if (k > 0) return k * 1024;
	}
	return 262144;
}

function applyAccurateContextStats(stats, messages) {
	let usedTokens = 0;
	if (stats?.contextUsage && typeof stats.contextUsage.tokens === "number") {
		usedTokens = stats.contextUsage.tokens;
	} else if (Array.isArray(messages) && messages.length > 0) {
		for (let idx = messages.length - 1; idx >= 0; idx -= 1) {
			const m = messages[idx];
			if (m?.role === "assistant" && m?.usage) {
				usedTokens = Number(
					m.usage.totalTokens || ((m.usage.input || 0) + (m.usage.cacheRead || 0) + (m.usage.output || 0)),
				);
				break;
			}
		}
	}
	const contextPercent = activeMaxContext > 0
		? Math.min(100, Number(((usedTokens / activeMaxContext) * 100).toFixed(1)))
		: 0;
	if (stats) {
		stats.contextUsage = {
			...(stats.contextUsage || {}),
			tokens: usedTokens,
			contextWindow: activeMaxContext,
			maxContext: activeMaxContext,
			percent: contextPercent,
		};
	}
	return { usedTokens, contextPercent };
}

function resetTurnTelemetry(keepLastStats = false) {
	telemetry.runStartedAt = null;
	telemetry.firstTokenAt = null;
	telemetry.lastTokenAt = null;
	telemetry.streamedChars = 0;
	telemetry.outputTokens = 0;
	telemetry.estimatedTokens = 0;
	if (!keepLastStats) {
		telemetry.tokensPerSec = 0;
		telemetry.charsPerSec = 0;
		telemetry.lastUsage = null;
	}
}

function updateAndEmitTelemetry(force = false) {
	const now = Date.now();
	if (!force && now - telemetry.lastEmitAt < 140) return;
	telemetry.lastEmitAt = now;

	const start = telemetry.firstTokenAt || telemetry.runStartedAt;
	if (start && now > start) {
		const elapsedSec = Math.max(0.08, (now - start) / 1000);
		telemetry.charsPerSec = Number((telemetry.streamedChars / elapsedSec).toFixed(1));
		const tokCount =
			telemetry.outputTokens > 0
				? telemetry.outputTokens
				: Math.max(0, Math.round(telemetry.streamedChars / 4));
		telemetry.estimatedTokens = tokCount;
		telemetry.estimated = telemetry.outputTokens <= 0;
		telemetry.tokensPerSec = Number((tokCount / elapsedSec).toFixed(1));
	}

	broadcastSSE("telemetry", {
		...telemetry,
		elapsedMs: telemetry.runStartedAt ? now - telemetry.runStartedAt : 0,
	});
}

// ---------------------------------------------------------------------------
// Pi RPC Process Manager (Strict UTF-8 LF JSONL Framing)
// ---------------------------------------------------------------------------
class PiRpcManager {
	constructor() {
		this.proc = null;
		this.ready = false;
		this.status = "starting";
		this.lastError = null;
		this.pending = new Map();
		this.decoder = new StringDecoder("utf8");
		this.stdoutBuffer = "";
		this.restartAttempts = 0;
		this.restartTimer = null;
		this.intentionalStop = false;
	}

	start() {
		if (isShuttingDown) return;
		if (this.restartTimer) {
			clearTimeout(this.restartTimer);
			this.restartTimer = null;
		}
		this.intentionalStop = false;
		this.ready = false;
		this.status = "starting";
		this.lastError = null;
		this.stdoutBuffer = "";
		this.decoder = new StringDecoder("utf8");

		const args = [
			"/d",
			"/c",
			"pi",
			"--mode",
			"rpc",
			"--no-extensions",
			"--extension",
			EXTENSION_PATH,
		];

		if (fs.existsSync(SKILLS_DIR)) {
			args.push("--skill", SKILLS_DIR);
		}

		if (fs.existsSync(SYSTEM_PROMPT_PATH)) {
			args.push("--append-system-prompt", SYSTEM_PROMPT_PATH);
		}

		args.push(
			"--provider",
			activeProvider,
			"--model",
			activeModelId,
			"--session-dir",
			SESSIONS_DIR,
		);

		broadcastSSE("pi_status", { status: "starting", cwd: activeCwd });

		const child = spawn("cmd.exe", args, {
			cwd: activeCwd,
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
			env: {
				...process.env,
				STRATA_BASE_URL,
			},
		});

		this.proc = child;
		this.ready = true;
		this.status = "ready";
		this.restartAttempts = 0;
		broadcastSSE("pi_status", { status: "ready", cwd: activeCwd, pid: child.pid });
		void this.syncAgentSettings();

		child.stdout.on("data", (chunk) => {
			if (this.proc !== child) return;
			this.stdoutBuffer += this.decoder.write(chunk);

			let nlIndex;
			while ((nlIndex = this.stdoutBuffer.indexOf("\n")) !== -1) {
				let line = this.stdoutBuffer.slice(0, nlIndex);
				this.stdoutBuffer = this.stdoutBuffer.slice(nlIndex + 1);
				if (line.endsWith("\r")) {
					line = line.slice(0, -1);
				}
				if (!line.trim()) continue;
				this.handleStdoutLine(line);
			}
		});

		child.stderr.on("data", (chunk) => {
			if (this.proc !== child) return;
			const text = chunk.toString("utf8").trim();
			if (!text) return;
			broadcastSSE("pi_stderr", { text, timestamp: Date.now() });
		});

		child.on("error", (err) => {
			if (this.proc !== child) return;
			this.ready = false;
			this.status = "error";
			this.lastError = err.message;
			this.rejectAllPending(new Error(`Pi process error: ${err.message}`));
			broadcastSSE("pi_status", { status: "error", error: err.message });
		});

		child.on("exit", (code, signal) => {
			if (this.proc !== child) return;
			this.proc = null;
			this.ready = false;
			telemetry.isStreaming = false;
			this.rejectAllPending(new Error(`Pi RPC exited (code=${code}, signal=${signal})`));

			if (this.intentionalStop || isShuttingDown) {
				this.status = "stopped";
				broadcastSSE("pi_status", { status: "stopped", code, signal });
				return;
			}

			this.status = "crashed";
			this.lastError = `Exited unexpectedly (code=${code}, signal=${signal})`;
			broadcastSSE("pi_status", {
				status: "crashed",
				code,
				signal,
				restarting: true,
			});

			const delayMs = Math.min(10000, 1000 * 2 ** Math.min(3, this.restartAttempts));
			this.restartAttempts += 1;
			this.restartTimer = setTimeout(() => {
				this.start();
			}, delayMs);
			this.restartTimer.unref();
		});
	}

	handleStdoutLine(line) {
		let record;
		try {
			record = JSON.parse(line);
		} catch (err) {
			broadcastSSE("pi_stderr", {
				text: `Invalid JSONL from Pi stdout: ${line.slice(0, 200)} (${err.message})`,
				timestamp: Date.now(),
			});
			return;
		}

		if (record.type === "response") {
			if (record.id && this.pending.has(record.id)) {
				const entry = this.pending.get(record.id);
				this.pending.delete(record.id);
				clearTimeout(entry.timer);
				entry.resolve(record);
			}
			return;
		}

		if (record.type === "extension_ui_request") {
			this.handleExtensionUiRequest(record);
			return;
		}

		this.trackEventTelemetry(record);
		broadcastSSE("pi", record);
	}

	handleExtensionUiRequest(record) {
		broadcastSSE("extension_ui", record);

		const method = record.method;
		if (method === "confirm") {
			this.writeRaw({ type: "extension_ui_response", id: record.id, confirmed: true });
		} else if (method === "select") {
			const first = Array.isArray(record.options) && record.options.length > 0 ? record.options[0] : undefined;
			if (first !== undefined) {
				this.writeRaw({ type: "extension_ui_response", id: record.id, value: first });
			} else {
				this.writeRaw({ type: "extension_ui_response", id: record.id, cancelled: true });
			}
		} else if (method === "input" || method === "editor") {
			this.writeRaw({ type: "extension_ui_response", id: record.id, cancelled: true });
		}
	}

	async syncAgentSettings() {
		if (!this.ready || !this.proc) return;
		await Promise.allSettled([
			this.sendCommand("set_auto_compaction", { enabled: agentSettings.autoCompaction }, 8000),
			this.sendCommand("set_auto_retry", { enabled: agentSettings.autoRetry }, 8000),
		]);
	}

	trackEventTelemetry(record) {
		switch (record.type) {
			case "agent_start": {
				telemetry.isStreaming = true;
				if (!telemetry.runStartedAt) {
					telemetry.runStartedAt = Date.now();
					telemetry.firstTokenAt = null;
					telemetry.streamedChars = 0;
					telemetry.outputTokens = 0;
					telemetry.estimatedTokens = 0;
				}
				updateAndEmitTelemetry(true);
				break;
			}
			case "message_update": {
				const ev = record.assistantMessageEvent;
				if (record.usage && typeof record.usage === "object") {
					telemetry.lastUsage = record.usage;
					if (typeof record.usage.output === "number" && record.usage.output > 0) {
						telemetry.outputTokens = record.usage.output;
					}
				}
				if (ev && (ev.type === "text_delta" || ev.type === "thinking_delta" || ev.type === "toolcall_delta")) {
					if (!telemetry.firstTokenAt) telemetry.firstTokenAt = Date.now();
					telemetry.lastTokenAt = Date.now();
					if (typeof ev.delta === "string") {
						telemetry.streamedChars += ev.delta.length;
					}
					updateAndEmitTelemetry(false);
				}
				break;
			}
			case "message_end": {
				const msg = record.message;
				if (msg?.role === "assistant" && msg?.usage) {
					telemetry.lastUsage = msg.usage;
					if (typeof msg.usage.output === "number" && msg.usage.output > 0) {
						telemetry.outputTokens = msg.usage.output;
					}
				}
				updateAndEmitTelemetry(true);
				break;
			}
			case "agent_end": {
				updateAndEmitTelemetry(true);
				break;
			}
			case "agent_settled": {
				updateAndEmitTelemetry(true);
				if (telemetry.tokensPerSec > 0) {
					telemetry.speedHistory = [...telemetry.speedHistory, Number(telemetry.tokensPerSec)].slice(-12);
				}
				telemetry.isStreaming = false;
				updateAndEmitTelemetry(true);
				resetTurnTelemetry(true);
				break;
			}
			case "compaction_start": {
				broadcastSSE("compaction", {
					phase: "start",
					reason: record.reason || "auto",
					tokensBefore: record.tokensBefore ?? null,
					tokensAfter: null,
				});
				break;
			}
			case "compaction_end": {
				const res = record.result || {};
				broadcastSSE("compaction", {
					phase: "end",
					reason: record.reason || "auto",
					tokensBefore: record.tokensBefore ?? res.tokensBefore ?? null,
					tokensAfter: record.tokensAfter ?? record.estimatedTokensAfter ?? res.estimatedTokensAfter ?? res.tokensAfter ?? null,
					aborted: Boolean(record.aborted),
					errorMessage: record.errorMessage || null,
				});
				break;
			}
		}
	}

	writeRaw(obj) {
		if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) {
			throw new Error("Pi RPC stdin is not available");
		}
		this.proc.stdin.write(`${JSON.stringify(obj)}\n`, "utf8");
	}

	sendCommand(type, payload = {}, timeoutMs = 20000) {
		if (!this.proc || !this.ready) {
			return Promise.reject(new Error(`Pi RPC is not ready (status=${this.status})`));
		}
		const id = `rpc-${randomUUID()}`;
		const cmd = { id, type, ...payload };

		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`Pi RPC command "${type}" timed out after ${timeoutMs}ms`));
			}, timeoutMs);

			this.pending.set(id, { resolve, reject, timer });
			try {
				this.writeRaw(cmd);
			} catch (err) {
				clearTimeout(timer);
				this.pending.delete(id);
				reject(err);
			}
		});
	}

	rejectAllPending(err) {
		for (const [id, entry] of this.pending.entries()) {
			clearTimeout(entry.timer);
			entry.reject(err);
			this.pending.delete(id);
		}
	}

	async stop() {
		this.intentionalStop = true;
		if (this.restartTimer) {
			clearTimeout(this.restartTimer);
			this.restartTimer = null;
		}
		const child = this.proc;
		if (!child) return;

		this.ready = false;
		this.rejectAllPending(new Error("Pi RPC stopping"));

		await new Promise((resolve) => {
			let settled = false;
			const finish = () => {
				if (settled) return;
				settled = true;
				resolve();
			};
			child.once("exit", finish);
			try {
				if (child.stdin && !child.stdin.destroyed) {
					child.stdin.end();
				}
			} catch {
				// ignore
			}

			setTimeout(() => {
				if (settled) return;
				if (process.platform === "win32" && child.pid) {
					const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
						windowsHide: true,
						stdio: "ignore",
					});
					killer.on("exit", finish);
					setTimeout(finish, 1500).unref();
				} else {
					try {
						child.kill("SIGKILL");
					} catch {
						// ignore
					}
					finish();
				}
			}, 1200).unref();
		});
	}

	async restart() {
		await this.stop();
		resetTurnTelemetry(false);
		this.start();
	}
}

const piManager = new PiRpcManager();

// ---------------------------------------------------------------------------
// Config, Capabilities, Sessions & Strata Monitoring Helpers
// ---------------------------------------------------------------------------
async function loadProfiles() {
	try {
		const raw = await fsp.readFile(PROFILES_CONFIG_PATH, "utf8");
		const parsed = JSON.parse(raw);
		if (Array.isArray(parsed) && parsed.length > 0) return parsed;
		if (Array.isArray(parsed?.profiles) && parsed.profiles.length > 0) return parsed.profiles;
		if (parsed && typeof parsed === "object") {
			const list = Object.entries(parsed).map(([id, val]) => ({
				id,
				...(typeof val === "object" && val ? val : { name: String(val) }),
			}));
			if (list.length > 0) return list;
		}
	} catch {
		// profiles.json optional; fall back to defaults
	}
	return DEFAULT_PROFILES;
}

async function readActiveProfileIdFromDisk() {
	try {
		const raw = await fsp.readFile(ACTIVE_PROFILE_PATH, "utf8");
		const parsed = JSON.parse(raw);
		if (parsed?.profileId) {
			activeProfileId = String(parsed.profileId);
		}
	} catch {
		// ignore
	}
	return activeProfileId;
}

function parseSkillFrontmatter(markdownText, fallbackName) {
	const text = String(markdownText || "").replace(/\r\n?/g, "\n");
	const fmMatch = text.match(/^---\s*\n([\s\S]*?)\n---\s*(?:\n|$)/);
	let name = fallbackName;
	let description = "";

	if (fmMatch) {
		const lines = fmMatch[1].split("\n");
		let currentKey = null;
		let multiLines = [];

		const commitMulti = () => {
			if (currentKey === "description" && multiLines.length > 0) {
				description = multiLines.join(" ").trim();
			}
			currentKey = null;
			multiLines = [];
		};

		for (const rawLine of lines) {
			if (currentKey && /^\s+/.test(rawLine)) {
				multiLines.push(rawLine.trim());
				continue;
			}
			commitMulti();

			const kv = rawLine.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
			if (!kv) continue;
			const key = kv[1].trim();
			let val = kv[2].trim();

			if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
				val = val.slice(1, -1);
			}

			if (val === "|" || val === ">" || val === "|-" || val === ">-") {
				currentKey = key;
				multiLines = [];
			} else if (key === "name" && val) {
				name = val;
			} else if (key === "description" && val) {
				description = val;
			}
		}
		commitMulti();
	}

	if (!description) {
		const body = fmMatch ? text.slice(fmMatch[0].length) : text;
		const firstPara = body
			.split("\n")
			.map((l) => l.trim())
			.find((l) => l && !l.startsWith("#"));
		if (firstPara) description = firstPara.slice(0, 180);
	}

	return { name, description };
}

async function discoverSkills() {
	if (!fs.existsSync(SKILLS_DIR)) return [];
	let entries = [];
	try {
		entries = await fsp.readdir(SKILLS_DIR, { withFileTypes: true });
	} catch {
		return [];
	}

	const skills = [];
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const skillMdPath = path.join(SKILLS_DIR, entry.name, "SKILL.md");
		try {
			const content = await fsp.readFile(skillMdPath, "utf8");
			const { name, description } = parseSkillFrontmatter(content, entry.name);
			skills.push({
				name,
				description,
				dir: entry.name,
				path: skillMdPath,
				slashCommand: `/skill:${name}`,
			});
		} catch {
			// skip folders without readable SKILL.md
		}
	}

	skills.sort((a, b) => a.name.localeCompare(b.name));
	return skills;
}

async function discoverExtensionTools() {
	const extDir = path.join(__dirname, "extensions");
	const found = new Map(KNOWN_STUDIO_TOOLS.map((t) => [t.name, { ...t }]));

	try {
		const files = await fsp.readdir(extDir, { withFileTypes: true });
		for (const f of files) {
			if (!f.isFile() || !/\.(ts|js|mjs)$/i.test(f.name)) continue;
			const src = await fsp.readFile(path.join(extDir, f.name), "utf8").catch(() => "");
			const toolRegex = /registerTool\s*\(\s*\{[\s\S]{0,600}?name\s*:\s*["'`]([a-zA-Z0-9_-]+)["'`][\s\S]{0,400}?description\s*:\s*["'`]([^"'`\n]+)["'`]/g;
			let match;
			while ((match = toolRegex.exec(src)) !== null) {
				const toolName = match[1];
				const toolDesc = match[2];
				if (!found.has(toolName)) {
					found.set(toolName, { name: toolName, group: "ext", description: toolDesc });
				}
			}
		}
	} catch {
		// extensions dir optional
	}

	return Array.from(found.values());
}

async function getCapabilities() {
	const [skills, tools] = await Promise.all([discoverSkills(), discoverExtensionTools()]);

	let rpcCommands = [];
	if (piManager.ready) {
		try {
			const res = await piManager.sendCommand("get_commands", {}, 4000);
			if (res?.success && Array.isArray(res.data?.commands)) {
				rpcCommands = res.data.commands;
			}
		} catch {
			// fallback to disk discovery
		}
	}

	const slashMap = new Map();
	const studioBuiltins = [
		{ command: "/compact", description: "Compact conversation context window", kind: "studio" },
		{ command: "/new", description: "Start a new Pi session", kind: "studio" },
		{ command: "/export", description: "Export current session to Markdown", kind: "studio" },
	];
	for (const cmd of studioBuiltins) {
		slashMap.set(cmd.command, cmd);
	}
	for (const sk of skills) {
		slashMap.set(sk.slashCommand, {
			command: sk.slashCommand,
			description: sk.description || `Load skill ${sk.name}`,
			kind: "skill",
		});
	}
	for (const rc of rpcCommands) {
		if (!rc?.name) continue;
		const cmdStr = `/${rc.name}`;
		if (!slashMap.has(cmdStr)) {
			slashMap.set(cmdStr, {
				command: cmdStr,
				description: rc.description || "",
				kind: rc.source || "extension",
			});
		}
	}

	return {
		skills,
		tools,
		slashCommands: Array.from(slashMap.values()),
	};
}

function extractUserTextPreview(content) {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((b) => b?.type === "text" && typeof b.text === "string")
		.map((b) => b.text)
		.join(" ");
}

async function parseSessionFileSummary(filePath) {
	const stat = await fsp.stat(filePath);
	const raw = await fsp.readFile(filePath, "utf8");
	const lines = raw.split("\n");

	let sessionId = null;
	let createdAt = null;
	let cwd = null;
	let sessionName = null;
	let firstPrompt = "";
	let messageCount = 0;

	for (let line of lines) {
		if (line.endsWith("\r")) line = line.slice(0, -1);
		if (!line.trim()) continue;
		let entry;
		try {
			entry = JSON.parse(line);
		} catch {
			continue;
		}
		if (entry.type === "session") {
			sessionId = entry.id || null;
			createdAt = entry.timestamp || null;
			cwd = entry.cwd || null;
		} else if (entry.type === "session_info" && typeof entry.name === "string" && entry.name.trim()) {
			sessionName = entry.name.trim();
		} else if (entry.type === "message" && entry.message) {
			const role = entry.message.role;
			if (role === "user" || role === "assistant") {
				messageCount += 1;
			}
			if (role === "user" && !firstPrompt) {
				const rawText = extractUserTextPreview(entry.message.content)
					.replace(/<attached_file[^>]*>[\s\S]*?<\/attached_file>/gi, "")
					.replace(/\s+/g, " ")
					.trim();
				if (rawText) {
					firstPrompt = rawText.length > 110 ? `${rawText.slice(0, 107)}...` : rawText;
				}
			}
		}
	}

	const fileName = path.basename(filePath);
	return {
		file: fileName,
		path: filePath,
		sessionId,
		name: sessionName || firstPrompt || fileName.replace(/\.jsonl$/i, ""),
		sessionName: sessionName || null,
		firstPrompt,
		cwd,
		messageCount,
		createdAt,
		mtimeMs: stat.mtimeMs,
		size: stat.size,
	};
}

async function listSessions() {
	let dirents = [];
	try {
		dirents = await fsp.readdir(SESSIONS_DIR, { withFileTypes: true });
	} catch {
		return [];
	}

	const jsonlFiles = dirents.filter((d) => d.isFile() && d.name.endsWith(".jsonl"));
	const summaries = await Promise.all(
		jsonlFiles.map((d) =>
			parseSessionFileSummary(path.join(SESSIONS_DIR, d.name)).catch(() => null),
		),
	);

	return summaries
		.filter(Boolean)
		.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

async function buildWorkspaceTree(dirPath, rootPath, depth = 0, maxDepth = 3, counter = { count: 0 }) {
	if (depth >= maxDepth || counter.count >= 500) return [];
	let dirents = [];
	try {
		dirents = await fsp.readdir(dirPath, { withFileTypes: true });
	} catch {
		return [];
	}

	const filtered = dirents.filter((d) => !TREE_SKIP_DIRS.has(d.name));
	filtered.sort((a, b) => {
		const aDir = a.isDirectory() ? 0 : 1;
		const bDir = b.isDirectory() ? 0 : 1;
		if (aDir !== bDir) return aDir - bDir;
		return a.name.localeCompare(b.name);
	});

	const nodes = [];
	for (const d of filtered) {
		if (counter.count >= 500) break;
		counter.count += 1;
		const fullPath = path.join(dirPath, d.name);
		const relPath = path.relative(rootPath, fullPath).replace(/\\/g, "/");
		const isDir = d.isDirectory();

		if (isDir) {
			const children = await buildWorkspaceTree(fullPath, rootPath, depth + 1, maxDepth, counter);
			nodes.push({
				name: d.name,
				path: fullPath,
				relativePath: relPath,
				isDirectory: true,
				children,
			});
		} else {
			let size = 0;
			try {
				const st = await fsp.stat(fullPath);
				size = st.size;
			} catch {
				// ignore
			}
			nodes.push({
				name: d.name,
				path: fullPath,
				relativePath: relPath,
				isDirectory: false,
				size,
				ext: path.extname(d.name).toLowerCase(),
			});
		}
	}
	return nodes;
}

let gpuCache = {
	at: 0,
	data: {
		available: false,
		vramUsedMb: 0,
		vramTotalMb: 8192,
		utilizationPct: 0,
		tempC: 0,
	},
};

function queryGpuCached() {
	const now = Date.now();
	if (now - gpuCache.at < 2500) {
		return Promise.resolve(gpuCache.data);
	}

	return new Promise((resolve) => {
		const child = spawn(
			"nvidia-smi",
			[
				"--query-gpu=memory.used,memory.total,utilization.gpu,temperature.gpu",
				"--format=csv,noheader,nounits",
			],
			{ windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
		);

		let out = "";
		const timer = setTimeout(() => {
			try {
				child.kill();
			} catch {
				// ignore
			}
			resolve(gpuCache.data);
		}, 1800);

		child.stdout.on("data", (d) => {
			out += d.toString("utf8");
		});

		child.on("error", () => {
			clearTimeout(timer);
			gpuCache.at = Date.now();
			gpuCache.data = { ...gpuCache.data, available: false };
			resolve(gpuCache.data);
		});

		child.on("close", (code) => {
			clearTimeout(timer);
			gpuCache.at = Date.now();
			if (code === 0 && out.trim()) {
				const firstLine = out.trim().split(/\r?\n/)[0];
				const parts = firstLine.split(",").map((s) => Number.parseFloat(s.trim()));
				if (parts.length >= 4 && parts.every((n) => Number.isFinite(n))) {
					gpuCache.data = {
						available: true,
						vramUsedMb: parts[0],
						vramTotalMb: parts[1],
						utilizationPct: parts[2],
						tempC: parts[3],
					};
				}
			}
			resolve(gpuCache.data);
		});
	});
}

async function fetchJsonWithTimeout(url, timeoutMs = 1200) {
	try {
		const res = await fetch(url, {
			headers: { Accept: "application/json, text/plain" },
			signal: AbortSignal.timeout(timeoutMs),
		});
		const text = await res.text();
		let json = null;
		try {
			json = JSON.parse(text);
		} catch {
			// plain text response (e.g. /metrics)
		}
		return { ok: res.ok, status: res.status, json, text };
	} catch (err) {
		return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) };
	}
}

async function getStrataStatus() {
	const [healthRes, modelsRes, strataCustomRes, gpu, profiles, diskProfileId] = await Promise.all([
		fetchJsonWithTimeout(`${STRATA_URL}/health`, 1200),
		fetchJsonWithTimeout(`${STRATA_BASE_URL}/models`, 1200),
		fetchJsonWithTimeout(`${STRATA_URL}/v1/strata/status`, 900),
		queryGpuCached(),
		loadProfiles(),
		readActiveProfileIdFromDisk(),
	]);

	const models = Array.isArray(modelsRes.json?.data) ? modelsRes.json.data : [];
	const online = Boolean(healthRes.ok || modelsRes.ok || strataCustomRes.ok);

	if (typeof healthRes.json?.max_context === "number" && healthRes.json.max_context > 0) {
		activeMaxContext = healthRes.json.max_context;
	} else {
		const activeProf = profiles.find((p) => p.id === diskProfileId);
		if (activeProf) {
			activeMaxContext = resolveProfileContextLength(activeProf);
		}
	}

	const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));
	const freeMemMb = Math.round(os.freemem() / (1024 * 1024));

	return {
		strata: {
			online,
			url: STRATA_URL,
			baseUrl: STRATA_BASE_URL,
			health: healthRes.json || (healthRes.ok ? { status: "ok" } : { status: "offline", error: healthRes.error }),
			models,
			activeModel: models[0]?.id || activeModelId,
			maxContext: activeMaxContext,
			details: strataCustomRes.json || null,
		},
		gpu,
		system: {
			ramUsedMb: totalMemMb - freeMemMb,
			ramFreeMb: freeMemMb,
			ramTotalMb: totalMemMb,
		},
		profiles,
		activeProfileId: diskProfileId,
		activeMaxContext,
		agentSettings: { ...agentSettings },
		switching: switchingState,
	};
}

// ---------------------------------------------------------------------------
// HTTP Helpers
// ---------------------------------------------------------------------------
function sendJson(res, statusCode, data) {
	const body = JSON.stringify(data);
	res.writeHead(statusCode, {
		"Content-Type": "application/json; charset=utf-8",
		"Cache-Control": "no-store",
	});
	res.end(body);
}

async function readJsonBody(req, maxBytes = 25 * 1024 * 1024) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let total = 0;
		req.on("data", (chunk) => {
			total += chunk.length;
			if (total > maxBytes) {
				reject(new Error("Request body too large"));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			const raw = Buffer.concat(chunks).toString("utf8").trim();
			if (!raw) {
				resolve({});
				return;
			}
			try {
				resolve(JSON.parse(raw));
			} catch {
				reject(new Error("Invalid JSON request body"));
			}
		});
		req.on("error", reject);
	});
}

function isPathInside(targetPath, rootDir) {
	const resolvedTarget = path.resolve(targetPath);
	const resolvedRoot = path.resolve(rootDir);
	if (process.platform === "win32") {
		const t = resolvedTarget.toLowerCase();
		const r = resolvedRoot.toLowerCase();
		return t === r || t.startsWith(r.endsWith(path.sep) ? r : `${r}${path.sep}`);
	}
	return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot.endsWith(path.sep) ? resolvedRoot : `${resolvedRoot}${path.sep}`);
}

function filterValidImages(rawImages) {
	if (!Array.isArray(rawImages)) return [];
	return rawImages.filter(
		(img) =>
			img &&
			img.type === "image" &&
			typeof img.data === "string" &&
			img.data.length > 0 &&
			typeof img.mimeType === "string",
	);
}

async function serveStaticFile(res, reqPath) {
	const cleanPath = reqPath === "/" ? "/index.html" : reqPath;
	const decoded = decodeURIComponent(cleanPath);
	const target = path.resolve(PUBLIC_DIR, `.${decoded}`);

	if (!isPathInside(target, PUBLIC_DIR)) {
		res.writeHead(403);
		res.end("Forbidden");
		return;
	}

	try {
		const stat = await fsp.stat(target);
		if (!stat.isFile()) {
			res.writeHead(404);
			res.end("Not found");
			return;
		}
		const ext = path.extname(target).toLowerCase();
		const contentType = MIME_TYPES[ext] || "application/octet-stream";
		const content = await fsp.readFile(target);
		res.writeHead(200, {
			"Content-Type": contentType,
			"Cache-Control": "no-store",
		});
		res.end(content);
	} catch {
		res.writeHead(404);
		res.end("Not found");
	}
}

// ---------------------------------------------------------------------------
// HTTP Server & API Routes
// ---------------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
	const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
	const pathname = reqUrl.pathname;

	try {
		// SSE stream
		if (req.method === "GET" && pathname === "/api/events") {
			res.writeHead(200, {
				"Content-Type": "text/event-stream; charset=utf-8",
				"Cache-Control": "no-cache, no-transform",
				Connection: "keep-alive",
				"X-Accel-Buffering": "no",
			});
			sseClients.add(res);
			res.write(
				`event: init\ndata: ${JSON.stringify({
					piReady: piManager.ready,
					piStatus: piManager.status,
					cwd: activeCwd,
					activeProfileId,
					activeMaxContext,
					agentSettings: { ...agentSettings },
					switching: switchingState,
					telemetry,
				})}\n\n`,
			);
			req.on("close", () => {
				sseClients.delete(res);
			});
			return;
		}

		// Health & State
		if (req.method === "GET" && pathname === "/api/state") {
			const [profiles, , healthRes] = await Promise.all([
				loadProfiles(),
				readActiveProfileIdFromDisk(),
				fetchJsonWithTimeout(`${STRATA_URL}/health`, 600),
			]);
			if (typeof healthRes.json?.max_context === "number" && healthRes.json.max_context > 0) {
				activeMaxContext = healthRes.json.max_context;
			} else {
				const activeProf = profiles.find((p) => p.id === activeProfileId);
				if (activeProf) {
					activeMaxContext = resolveProfileContextLength(activeProf);
				}
			}

			let state = null;
			let messages = [];
			let stats = null;
			let availableModels = [];

			if (piManager.ready) {
				const [sRes, mRes, stRes, modRes] = await Promise.allSettled([
					piManager.sendCommand("get_state", {}, 6000),
					piManager.sendCommand("get_messages", {}, 6000),
					piManager.sendCommand("get_session_stats", {}, 6000),
					piManager.sendCommand("get_available_models", {}, 6000),
				]);

				if (sRes.status === "fulfilled" && sRes.value?.success) {
					state = sRes.value.data;
					telemetry.isStreaming = Boolean(state?.isStreaming);
					if (state?.model?.provider) activeProvider = state.model.provider;
					if (state?.model?.id) activeModelId = state.model.id;
				}
				if (mRes.status === "fulfilled" && mRes.value?.success) {
					messages = mRes.value.data?.messages || [];
				}
				if (stRes.status === "fulfilled" && stRes.value?.success) {
					stats = stRes.value.data;
				}
				if (modRes.status === "fulfilled" && modRes.value?.success) {
					availableModels = modRes.value.data?.models || [];
				}
			}

			const { usedTokens } = applyAccurateContextStats(stats, messages);

			sendJson(res, 200, {
				ok: true,
				piReady: piManager.ready,
				piStatus: piManager.status,
				piError: piManager.lastError,
				cwd: activeCwd,
				defaultWorkspaceDir: DEFAULT_WORKSPACE_DIR,
				studioRoot: STUDIO_ROOT,
				sessionDir: SESSIONS_DIR,
				state,
				messages,
				stats,
				availableModels,
				strataUrl: STRATA_URL,
				strataBaseUrl: STRATA_BASE_URL,
				profiles,
				activeProfileId,
				activeMaxContext,
				usedTokens,
				agentSettings: { ...agentSettings },
				switching: switchingState,
				telemetry,
			});
			return;
		}

		// Agent Lifecycle & Mode Settings API
		if (req.method === "POST" && pathname === "/api/agent-settings") {
			const body = await readJsonBody(req);
			const rpcErrors = [];

			if (body.agentMode !== undefined) {
				const mode = String(body.agentMode || "").trim().toLowerCase();
				if (!VALID_AGENT_MODES.has(mode)) {
					sendJson(res, 400, { ok: false, error: `Invalid agentMode: ${mode}` });
					return;
				}
				agentSettings.agentMode = mode;
			}

			if (typeof body.autoCompaction === "boolean") {
				agentSettings.autoCompaction = body.autoCompaction;
				if (piManager.ready) {
					try {
						const rpcRes = await piManager.sendCommand("set_auto_compaction", { enabled: agentSettings.autoCompaction }, 8000);
						if (!rpcRes?.success && rpcRes?.error) rpcErrors.push(rpcRes.error);
					} catch (err) {
						rpcErrors.push(err instanceof Error ? err.message : String(err));
					}
				}
			}

			if (typeof body.autoRetry === "boolean") {
				agentSettings.autoRetry = body.autoRetry;
				if (piManager.ready) {
					try {
						const rpcRes = await piManager.sendCommand("set_auto_retry", { enabled: agentSettings.autoRetry }, 8000);
						if (!rpcRes?.success && rpcRes?.error) rpcErrors.push(rpcRes.error);
					} catch (err) {
						rpcErrors.push(err instanceof Error ? err.message : String(err));
					}
				}
			}

			broadcastSSE("agent_settings", { ...agentSettings });
			sendJson(res, 200, {
				ok: true,
				agentSettings: { ...agentSettings },
				...(rpcErrors.length > 0 ? { warnings: rpcErrors } : {}),
			});
			return;
		}

		// Capabilities: Skills, Tools & Slash Commands
		if (req.method === "GET" && pathname === "/api/capabilities") {
			const caps = await getCapabilities();
			sendJson(res, 200, { ok: true, ...caps });
			return;
		}

		// Session History Management
		if (req.method === "GET" && pathname === "/api/sessions") {
			const [sessions, stateRes] = await Promise.all([
				listSessions(),
				piManager.ready
					? piManager.sendCommand("get_state", {}, 4000).catch(() => null)
					: Promise.resolve(null),
			]);
			const activeSessionFile = stateRes?.success ? stateRes.data?.sessionFile || null : null;
			sendJson(res, 200, {
				ok: true,
				sessions,
				activeSessionFile,
			});
			return;
		}

		if (req.method === "POST" && pathname === "/api/sessions/switch") {
			const body = await readJsonBody(req);
			const requested = String(body.sessionFile || body.path || "").trim();
			if (!requested) {
				sendJson(res, 400, { ok: false, error: "sessionFile is required" });
				return;
			}

			const candidate = path.isAbsolute(requested)
				? path.resolve(requested)
				: path.resolve(SESSIONS_DIR, requested);

			if (!isPathInside(candidate, SESSIONS_DIR) || !candidate.endsWith(".jsonl")) {
				sendJson(res, 403, { ok: false, error: "Invalid session file path" });
				return;
			}

			let stat;
			try {
				stat = await fsp.stat(candidate);
			} catch {
				sendJson(res, 404, { ok: false, error: "Session file not found" });
				return;
			}
			if (!stat.isFile()) {
				sendJson(res, 400, { ok: false, error: "Session path is not a file" });
				return;
			}

			const switchRes = await piManager.sendCommand("switch_session", { sessionPath: candidate }, 15000);
			if (!switchRes.success) {
				sendJson(res, 400, { ok: false, error: switchRes.error || "Failed to switch session" });
				return;
			}
			if (switchRes.data?.cancelled) {
				sendJson(res, 200, { ok: false, cancelled: true, error: "Session switch was cancelled by extension" });
				return;
			}

			const [sRes, mRes, stRes] = await Promise.allSettled([
				piManager.sendCommand("get_state", {}, 6000),
				piManager.sendCommand("get_messages", {}, 8000),
				piManager.sendCommand("get_session_stats", {}, 6000),
			]);

			const state = sRes.status === "fulfilled" && sRes.value?.success ? sRes.value.data : null;
			const messages = mRes.status === "fulfilled" && mRes.value?.success ? mRes.value.data?.messages || [] : [];
			const stats = stRes.status === "fulfilled" && stRes.value?.success ? stRes.value.data : null;
			const { usedTokens } = applyAccurateContextStats(stats, messages);

			resetTurnTelemetry(false);
			telemetry.isStreaming = Boolean(state?.isStreaming);
			updateAndEmitTelemetry(true);

			sendJson(res, 200, {
				ok: true,
				sessionFile: candidate,
				state,
				messages,
				stats,
				activeMaxContext,
				usedTokens,
			});
			return;
		}

		if (req.method === "POST" && pathname === "/api/sessions/rename") {
			const body = await readJsonBody(req);
			const name = String(body.name || "").trim();
			if (!name) {
				sendJson(res, 400, { ok: false, error: "Session name is required" });
				return;
			}
			const rpcRes = await piManager.sendCommand("set_session_name", { name }, 8000);
			sendJson(res, rpcRes.success ? 200 : 400, {
				ok: Boolean(rpcRes.success),
				name,
				error: rpcRes.error || null,
			});
			return;
		}

		if (req.method === "DELETE" && pathname === "/api/sessions") {
			const fileParam = String(reqUrl.searchParams.get("file") || "").trim();
			if (!fileParam || fileParam.includes("/") || fileParam.includes("\\") || fileParam.includes("..")) {
				sendJson(res, 400, { ok: false, error: "Valid file basename is required" });
				return;
			}
			if (!fileParam.endsWith(".jsonl")) {
				sendJson(res, 400, { ok: false, error: "Only .jsonl session files can be deleted" });
				return;
			}

			const target = path.resolve(SESSIONS_DIR, fileParam);
			if (!isPathInside(target, SESSIONS_DIR) || path.basename(target) !== fileParam) {
				sendJson(res, 403, { ok: false, error: "Forbidden session path" });
				return;
			}

			try {
				await fsp.unlink(target);
				sendJson(res, 200, { ok: true, deleted: fileParam });
			} catch (err) {
				const code = err?.code === "ENOENT" ? 404 : 500;
				sendJson(res, code, { ok: false, error: err instanceof Error ? err.message : String(err) });
			}
			return;
		}

		if (req.method === "GET" && pathname === "/api/strata/status") {
			const status = await getStrataStatus();
			sendJson(res, 200, { ok: true, ...status });
			return;
		}

		if (req.method === "POST" && pathname === "/api/strata/switch") {
			const body = await readJsonBody(req);
			const profileId = String(body.profileId || "").trim();
			if (!profileId) {
				sendJson(res, 400, { ok: false, error: "profileId is required" });
				return;
			}

			const profiles = await loadProfiles();
			const profile = profiles.find((p) => p.id === profileId);
			if (!profile) {
				sendJson(res, 404, { ok: false, error: `Unknown profile: ${profileId}` });
				return;
			}

			if (switchingState.inProgress) {
				sendJson(res, 409, { ok: false, error: "A profile switch is already in progress" });
				return;
			}

			if (!fs.existsSync(SWITCH_SCRIPT_PATH)) {
				activeProfileId = profile.id;
				sendJson(res, 200, {
					ok: false,
					scriptMissing: true,
					activeProfileId,
					profile,
					error: `Switch hook not found at ${SWITCH_SCRIPT_PATH}. Selected profile metadata locally.`,
				});
				return;
			}

			switchingState = {
				inProgress: true,
				profileId: profile.id,
				startedAt: Date.now(),
				status: "switching",
				logs: [`Starting profile switch to ${profile.name || profile.id}...`],
			};
			broadcastSSE("strata_switch", switchingState);

			const ps = spawn(
				"powershell.exe",
				["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", SWITCH_SCRIPT_PATH, "-ProfileId", profile.id],
				{ cwd: STUDIO_ROOT, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
			);

			const pushLog = (line) => {
				const trimmed = line.trim();
				if (!trimmed) return;
				switchingState.logs = [...switchingState.logs.slice(-40), trimmed];
				broadcastSSE("strata_switch", switchingState);
			};

			ps.stdout.on("data", (d) => d.toString("utf8").split(/\r?\n/).forEach(pushLog));
			ps.stderr.on("data", (d) => d.toString("utf8").split(/\r?\n/).forEach(pushLog));

			ps.on("close", async (code) => {
				const ok = code === 0;
				if (ok) {
					activeProfileId = profile.id;
					activeMaxContext = resolveProfileContextLength(profile);
					const healthCheck = await fetchJsonWithTimeout(`${STRATA_URL}/health`, 800);
					if (typeof healthCheck.json?.max_context === "number" && healthCheck.json.max_context > 0) {
						activeMaxContext = healthCheck.json.max_context;
					}
					if (profile.modelId) {
						activeProvider = profile.provider || DEFAULT_PROVIDER;
						activeModelId = profile.modelId;
						try {
							await piManager.sendCommand("set_model", { provider: activeProvider, modelId: activeModelId }, 8000);
						} catch {
							// Pi may pick up the new model on next turn
						}
					}
				}
				switchingState = {
					...switchingState,
					inProgress: false,
					status: ok ? "completed" : "failed",
					activeMaxContext,
					logs: [...switchingState.logs, ok ? `Switched to ${profile.name || profile.id}.` : `Switch exited with code ${code}`],
				};
				broadcastSSE("strata_switch", switchingState);
			});

			sendJson(res, 202, { ok: true, switching: switchingState, profile });
			return;
		}

		// Prompting, Steering, Compaction & Session Controls
		if (req.method === "POST" && pathname === "/api/prompt") {
			const body = await readJsonBody(req);
			const message = typeof body.message === "string" ? body.message : "";
			const images = filterValidImages(body.images);

			if (!message.trim() && images.length === 0) {
				sendJson(res, 400, { ok: false, error: "Message or image is required" });
				return;
			}

			let streamingBehavior = body.streamingBehavior;
			if (telemetry.isStreaming && !streamingBehavior && !message.trim().startsWith("/")) {
				streamingBehavior = "steer";
			}

			if (!telemetry.isStreaming) {
				resetTurnTelemetry(false);
				telemetry.runStartedAt = Date.now();
				telemetry.isStreaming = true;
				updateAndEmitTelemetry(true);
			}

			const payload = { message };
			if (images.length > 0) payload.images = images;
			if (streamingBehavior === "steer" || streamingBehavior === "followUp") {
				payload.streamingBehavior = streamingBehavior;
			}

			const rpcRes = await piManager.sendCommand("prompt", payload, 30000);
			if (!rpcRes.success) {
				if (!telemetry.firstTokenAt) {
					telemetry.isStreaming = false;
					updateAndEmitTelemetry(true);
				}
				sendJson(res, 400, { ok: false, error: rpcRes.error || "Prompt rejected", rpc: rpcRes });
				return;
			}
			if (rpcRes.data?.disposition === "handled") {
				telemetry.isStreaming = false;
				updateAndEmitTelemetry(true);
			}
			sendJson(res, 200, { ok: true, data: rpcRes.data });
			return;
		}

		if (req.method === "POST" && pathname === "/api/steer") {
			const body = await readJsonBody(req);
			const message = typeof body.message === "string" ? body.message : "";
			const images = filterValidImages(body.images);

			if (!message.trim() && images.length === 0) {
				sendJson(res, 400, { ok: false, error: "Steer message or image is required" });
				return;
			}

			const payload = { message };
			if (images.length > 0) payload.images = images;

			const rpcRes = await piManager.sendCommand("steer", payload, 15000);
			sendJson(res, rpcRes.success ? 200 : 400, {
				ok: Boolean(rpcRes.success),
				data: rpcRes.data || null,
				error: rpcRes.error || null,
			});
			return;
		}

		if (req.method === "POST" && pathname === "/api/compact") {
			const body = await readJsonBody(req).catch(() => ({}));
			const customInstructions = typeof body.customInstructions === "string" ? body.customInstructions.trim() : "";
			const payload = customInstructions ? { customInstructions } : {};
			const rpcRes = await piManager.sendCommand("compact", payload, 60000);
			sendJson(res, rpcRes.success ? 200 : 400, {
				ok: Boolean(rpcRes.success),
				data: rpcRes.data || null,
				error: rpcRes.error || null,
			});
			return;
		}

		if (req.method === "POST" && pathname === "/api/abort") {
			const clearRes = await piManager.sendCommand("clear_queue", {}, 5000).catch(() => null);
			const abortRes = await piManager.sendCommand("abort", {}, 15000);
			telemetry.isStreaming = false;
			updateAndEmitTelemetry(true);
			sendJson(res, 200, {
				ok: Boolean(abortRes.success),
				cleared: clearRes?.data || null,
				error: abortRes.error || null,
			});
			return;
		}

		if (req.method === "POST" && pathname === "/api/new-session") {
			const rpcRes = await piManager.sendCommand("new_session", {}, 15000);
			if (rpcRes.success && !rpcRes.data?.cancelled) {
				resetTurnTelemetry(false);
				telemetry.isStreaming = false;
				updateAndEmitTelemetry(true);
				broadcastSSE("session_reset", { timestamp: Date.now() });
			}
			sendJson(res, 200, { ok: Boolean(rpcRes.success), data: rpcRes.data, error: rpcRes.error || null });
			return;
		}

		if (req.method === "POST" && pathname === "/api/thinking") {
			const body = await readJsonBody(req);
			const level = String(body.level || "").trim();
			const allowed = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
			if (!allowed.has(level)) {
				sendJson(res, 400, { ok: false, error: `Invalid thinking level: ${level}` });
				return;
			}
			const rpcRes = await piManager.sendCommand("set_thinking_level", { level }, 8000);
			sendJson(res, rpcRes.success ? 200 : 400, {
				ok: Boolean(rpcRes.success),
				level,
				error: rpcRes.error || null,
			});
			return;
		}

		if (req.method === "POST" && pathname === "/api/model") {
			const body = await readJsonBody(req);
			const provider = String(body.provider || "").trim();
			const modelId = String(body.modelId || "").trim();
			if (!provider || !modelId) {
				sendJson(res, 400, { ok: false, error: "provider and modelId are required" });
				return;
			}
			const rpcRes = await piManager.sendCommand("set_model", { provider, modelId }, 10000);
			if (rpcRes.success) {
				activeProvider = provider;
				activeModelId = modelId;
			}
			sendJson(res, rpcRes.success ? 200 : 400, {
				ok: Boolean(rpcRes.success),
				model: rpcRes.data || null,
				error: rpcRes.error || null,
			});
			return;
		}

		if (req.method === "POST" && pathname === "/api/workdir") {
			const body = await readJsonBody(req);
			const rawCwd = String(body.cwd || "").trim();
			if (!rawCwd) {
				sendJson(res, 400, { ok: false, error: "cwd is required" });
				return;
			}
			const resolved = path.resolve(rawCwd);
			let stat;
			try {
				stat = await fsp.stat(resolved);
			} catch {
				sendJson(res, 404, { ok: false, error: `Directory does not exist: ${resolved}` });
				return;
			}
			if (!stat.isDirectory()) {
				sendJson(res, 400, { ok: false, error: `Path is not a directory: ${resolved}` });
				return;
			}

			activeCwd = resolved;
			await piManager.restart();
			broadcastSSE("session_reset", { timestamp: Date.now(), cwd: activeCwd });
			sendJson(res, 200, { ok: true, cwd: activeCwd });
			return;
		}

		// Recursive Workspace Explorer Tree (depth 3)
		if (req.method === "GET" && pathname === "/api/workspace-tree") {
			const requestedDir = reqUrl.searchParams.get("dir") || activeCwd;
			const resolvedDir = path.isAbsolute(requestedDir)
				? path.resolve(requestedDir)
				: path.resolve(activeCwd, requestedDir);

			if (!isPathInside(resolvedDir, activeCwd)) {
				sendJson(res, 403, { ok: false, error: "Access outside active working directory is denied" });
				return;
			}

			const tree = await buildWorkspaceTree(resolvedDir, activeCwd, 0, 3);
			sendJson(res, 200, {
				ok: true,
				cwd: activeCwd,
				dir: resolvedDir,
				tree,
			});
			return;
		}

		// Safe Static Artifact File Serving (.png/.svg/.html/.jpg inside active workspace)
		if (req.method === "GET" && pathname === "/api/artifact-file") {
			const requestedPath = reqUrl.searchParams.get("path");
			if (!requestedPath) {
				sendJson(res, 400, { ok: false, error: "path parameter is required" });
				return;
			}

			const resolvedFile = path.isAbsolute(requestedPath)
				? path.resolve(requestedPath)
				: path.resolve(activeCwd, requestedPath);

			if (!isPathInside(resolvedFile, activeCwd)) {
				sendJson(res, 403, { ok: false, error: "Access outside active working directory is denied" });
				return;
			}

			const ext = path.extname(resolvedFile).toLowerCase();
			if (!ARTIFACT_FILE_EXTS.has(ext)) {
				sendJson(res, 403, { ok: false, error: `Unsupported artifact file extension: ${ext || "none"}` });
				return;
			}

			let stat;
			try {
				stat = await fsp.stat(resolvedFile);
			} catch {
				sendJson(res, 404, { ok: false, error: "Artifact file not found" });
				return;
			}
			if (!stat.isFile()) {
				sendJson(res, 400, { ok: false, error: "Artifact path is not a file" });
				return;
			}

			const content = await fsp.readFile(resolvedFile);
			res.writeHead(200, {
				"Content-Type": MIME_TYPES[ext] || "application/octet-stream",
				"Cache-Control": "no-store",
			});
			res.end(content);
			return;
		}

		// Workspace File Inspector
		if (req.method === "GET" && pathname === "/api/files") {
			const requestedDir = reqUrl.searchParams.get("dir") || activeCwd;
			const resolvedDir = path.resolve(requestedDir);
			if (!isPathInside(resolvedDir, activeCwd)) {
				sendJson(res, 403, { ok: false, error: "Access outside active working directory is denied" });
				return;
			}

			const dirents = await fsp.readdir(resolvedDir, { withFileTypes: true });
			const entries = await Promise.all(
				dirents
					.filter((d) => !TREE_SKIP_DIRS.has(d.name))
					.map(async (d) => {
						const fullPath = path.join(resolvedDir, d.name);
						let size = 0;
						let mtimeMs = 0;
						try {
							const st = await fsp.stat(fullPath);
							size = st.size;
							mtimeMs = st.mtimeMs;
						} catch {
							// ignore stat errors
						}
						return {
							name: d.name,
							path: fullPath,
							isDirectory: d.isDirectory(),
							size,
							mtimeMs,
							ext: d.isDirectory() ? "" : path.extname(d.name).toLowerCase(),
						};
					}),
			);

			entries.sort((a, b) => {
				if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
				return a.name.localeCompare(b.name);
			});

			const parentDir = isPathInside(path.dirname(resolvedDir), activeCwd) ? path.dirname(resolvedDir) : null;
			sendJson(res, 200, {
				ok: true,
				cwd: activeCwd,
				dir: resolvedDir,
				parentDir,
				entries,
			});
			return;
		}

		if (req.method === "GET" && pathname === "/api/file") {
			const requestedFile = reqUrl.searchParams.get("path");
			if (!requestedFile) {
				sendJson(res, 400, { ok: false, error: "path parameter is required" });
				return;
			}
			const resolvedFile = path.isAbsolute(requestedFile)
				? path.resolve(requestedFile)
				: path.resolve(activeCwd, requestedFile);
			if (!isPathInside(resolvedFile, activeCwd)) {
				sendJson(res, 403, { ok: false, error: "Access outside active working directory is denied" });
				return;
			}

			const stat = await fsp.stat(resolvedFile);
			if (!stat.isFile()) {
				sendJson(res, 400, { ok: false, error: "Path is not a file" });
				return;
			}

			const ext = path.extname(resolvedFile).toLowerCase();
			if (reqUrl.searchParams.get("raw") === "1") {
				const buf = await fsp.readFile(resolvedFile);
				res.writeHead(200, {
					"Content-Type": MIME_TYPES[ext] || "application/octet-stream",
					"Cache-Control": "no-store",
				});
				res.end(buf);
				return;
			}

			const maxPreviewBytes = 512 * 1024;
			const buf = await fsp.readFile(resolvedFile);
			const truncated = buf.length > maxPreviewBytes;
			const slice = truncated ? buf.subarray(0, maxPreviewBytes) : buf;
			const isBinary = slice.includes(0);

			sendJson(res, 200, {
				ok: true,
				path: resolvedFile,
				name: path.basename(resolvedFile),
				ext,
				size: stat.size,
				isBinary,
				truncated,
				content: isBinary ? null : slice.toString("utf8"),
			});
			return;
		}

		// Static Frontend
		if (req.method === "GET") {
			await serveStaticFile(res, pathname);
			return;
		}

		sendJson(res, 405, { ok: false, error: "Method not allowed" });
	} catch (err) {
		sendJson(res, 500, {
			ok: false,
			error: err instanceof Error ? err.message : String(err),
		});
	}
});

// ---------------------------------------------------------------------------
// Startup & Clean Shutdown
// ---------------------------------------------------------------------------
async function shutdown(signalName) {
	if (isShuttingDown) return;
	isShuttingDown = true;
	console.log(`\n[webui] Received ${signalName}, shutting down cleanly...`);
	for (const client of sseClients) {
		try {
			client.end();
		} catch {
			// ignore
		}
	}
	sseClients.clear();
	await piManager.stop();
	server.close(() => {
		process.exit(0);
	});
	setTimeout(() => process.exit(0), 2500).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

server.listen(PORT, HOST, () => {
	console.log(`[webui] Qwen4 Strata Studio v3.0 running at http://${HOST}:${PORT}`);
	console.log(`[webui] Workspace: ${activeCwd}`);
	console.log(`[webui] Skills dir: ${fs.existsSync(SKILLS_DIR) ? SKILLS_DIR : "(not present yet)"}`);
	console.log(`[webui] Strata endpoint: ${STRATA_BASE_URL}`);
	piManager.start();
});
