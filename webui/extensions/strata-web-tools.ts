import type { ExtensionAPI, ToolResultEvent, ToolResultEventResult } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const GITHUB_USER_AGENT = "qwen4-strata-studio-pi-agent/1.0";

function stringEnum<const T extends readonly string[]>(
	values: T,
	options?: { description?: string },
) {
	return Type.Unsafe<T[number]>({
		type: "string",
		enum: [...values],
		...options,
	});
}

function resolveSafeSubpath(baseDir: string, relativeTarget = "."): string {
	const root = path.resolve(baseDir);
	const resolved = path.resolve(root, relativeTarget || ".");
	const rel = path.relative(root, resolved);
	if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
		throw new Error(`Path escapes workspace root: ${relativeTarget}`);
	}
	return resolved;
}

function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const BROWSER_USER_AGENT =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

interface SearchResultItem {
	title: string;
	url: string;
	snippet: string;
}

const NAMED_ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	ndash: "–",
	mdash: "—",
	hellip: "…",
	laquo: "«",
	raquo: "»",
	rsquo: "’",
	lsquo: "‘",
	rdquo: "”",
	ldquo: "“",
	copy: "©",
	reg: "®",
	trade: "™",
	bull: "•",
	middot: "·",
};

function decodeHtmlEntities(input: string): string {
	return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
		if (entity.startsWith("#x") || entity.startsWith("#X")) {
			const code = Number.parseInt(entity.slice(2), 16);
			return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : full;
		}
		if (entity.startsWith("#")) {
			const code = Number.parseInt(entity.slice(1), 10);
			return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : full;
		}
		return NAMED_ENTITIES[entity.toLowerCase()] ?? full;
	});
}

function stripInlineTags(html: string): string {
	return decodeHtmlEntities(html.replace(/<[^>]+>/g, ""))
		.replace(/\s+/g, " ")
		.trim();
}

function decodeDdgUrl(rawHref: string): string {
	const cleaned = decodeHtmlEntities(rawHref.trim());
	if (!cleaned) return "";
	try {
		const absolute = cleaned.startsWith("//")
			? `https:${cleaned}`
			: cleaned.startsWith("/")
				? `https://duckduckgo.com${cleaned}`
				: cleaned;
		const parsed = new URL(absolute);
		if (parsed.hostname.endsWith("duckduckgo.com")) {
			const uddg = parsed.searchParams.get("uddg");
			if (uddg) return uddg;
		}
		return parsed.toString();
	} catch {
		return cleaned;
	}
}

function createTimeoutSignal(ms: number, parentSignal?: AbortSignal): AbortSignal {
	const timeoutSignal = AbortSignal.timeout(ms);
	if (!parentSignal) return timeoutSignal;
	return AbortSignal.any([parentSignal, timeoutSignal]);
}

function parseDuckDuckGoHtml(html: string, maxResults: number): SearchResultItem[] {
	const results: SearchResultItem[] = [];
	const seenUrls = new Set<string>();

	// Split roughly by result blocks when possible to pair title + snippet accurately
	const blockRegex = /<div[^>]+class="[^"]*\bresult\b[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]+class="[^"]*\bresult\b[^"]*"|$)/gi;
	let blockMatch: RegExpExecArray | null;

	while ((blockMatch = blockRegex.exec(html)) !== null && results.length < maxResults) {
		const block = blockMatch[1];
		if (/\bresult--ad\b/i.test(blockMatch[0]) || /duckduckgo\.com\/y\.js/i.test(block)) {
			continue;
		}

		const linkMatch =
			block.match(/<a[^>]+class="[^"]*\bresult__a\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i) ??
			block.match(/<a[^>]+href="([^"]+)"[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
		if (!linkMatch) continue;

		const url = decodeDdgUrl(linkMatch[1]);
		if (!url || !/^https?:\/\//i.test(url) || url.includes("duckduckgo.com/y.js")) continue;
		if (seenUrls.has(url)) continue;

		const title = stripInlineTags(linkMatch[2]);
		if (!title) continue;

		const snippetMatch =
			block.match(/<(?:a|div|span|td)[^>]+class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span|td)>/i) ??
			block.match(/<td[^>]+class="[^"]*\bresult-snippet\b[^"]*"[^>]*>([\s\S]*?)<\/td>/i);
		const snippet = snippetMatch ? stripInlineTags(snippetMatch[1]) : "";

		seenUrls.add(url);
		results.push({ title, url, snippet });
	}

	// Fallback regex if DDG changes outer div structure
	if (results.length === 0) {
		const linkOnlyRegex = /<a[^>]+class="[^"]*\bresult__a\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
		let m: RegExpExecArray | null;
		while ((m = linkOnlyRegex.exec(html)) !== null && results.length < maxResults) {
			const url = decodeDdgUrl(m[1]);
			const title = stripInlineTags(m[2]);
			if (!url || !/^https?:\/\//i.test(url) || !title || seenUrls.has(url)) continue;
			seenUrls.add(url);
			results.push({ title, url, snippet: "" });
		}
	}

	return results;
}

async function searchDuckDuckGoHtml(
	query: string,
	maxResults: number,
	signal?: AbortSignal,
): Promise<SearchResultItem[]> {
	const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
	const response = await fetch(url, {
		method: "GET",
		headers: {
			"User-Agent": BROWSER_USER_AGENT,
			Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
			"Accept-Language": "en-US,en;q=0.9",
			"Cache-Control": "no-cache",
		},
		signal: createTimeoutSignal(12000, signal),
	});

	if (!response.ok) {
		throw new Error(`DuckDuckGo HTML HTTP ${response.status}`);
	}

	const html = await response.text();
	if (/anomaly-modal|challenge-form|captcha/i.test(html) && !/result__a/i.test(html)) {
		throw new Error("DuckDuckGo HTML returned anti-bot challenge");
	}
	return parseDuckDuckGoHtml(html, maxResults);
}

async function searchDuckDuckGoInstantAnswer(
	query: string,
	maxResults: number,
	signal?: AbortSignal,
): Promise<SearchResultItem[]> {
	const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
	const response = await fetch(url, {
		headers: {
			"User-Agent": BROWSER_USER_AGENT,
			Accept: "application/json",
		},
		signal: createTimeoutSignal(10000, signal),
	});
	if (!response.ok) return [];

	const data = (await response.json()) as {
		Heading?: string;
		AbstractText?: string;
		AbstractURL?: string;
		Results?: Array<{ Text?: string; FirstURL?: string }>;
		RelatedTopics?: Array<
			| { Text?: string; FirstURL?: string }
			| { Name?: string; Topics?: Array<{ Text?: string; FirstURL?: string }> }
		>;
	};

	const items: SearchResultItem[] = [];
	const seen = new Set<string>();

	if (data.AbstractURL && (data.AbstractText || data.Heading)) {
		seen.add(data.AbstractURL);
		items.push({
			title: data.Heading || query,
			url: data.AbstractURL,
			snippet: data.AbstractText || "",
		});
	}

	const pushTopic = (topic?: { Text?: string; FirstURL?: string }) => {
		if (!topic?.FirstURL || !topic?.Text || seen.has(topic.FirstURL) || items.length >= maxResults) return;
		seen.add(topic.FirstURL);
		const parts = topic.Text.split(" - ");
		const title = parts[0]?.trim() || topic.Text.slice(0, 80);
		items.push({
			title,
			url: topic.FirstURL,
			snippet: topic.Text,
		});
	};

	for (const r of data.Results ?? []) pushTopic(r);
	for (const t of data.RelatedTopics ?? []) {
		if ("Topics" in t && Array.isArray(t.Topics)) {
			for (const nested of t.Topics) pushTopic(nested);
		} else if ("FirstURL" in t) {
			pushTopic(t);
		}
	}

	return items.slice(0, maxResults);
}

async function searchWikipediaOpenSearch(
	query: string,
	maxResults: number,
	signal?: AbortSignal,
): Promise<SearchResultItem[]> {
	const url = `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(query)}&limit=${maxResults}&namespace=0&format=json`;
	const response = await fetch(url, {
		headers: {
			"User-Agent": BROWSER_USER_AGENT,
			Accept: "application/json",
		},
		signal: createTimeoutSignal(10000, signal),
	});
	if (!response.ok) return [];

	const payload = (await response.json()) as [string, string[], string[], string[]];
	const titles = Array.isArray(payload[1]) ? payload[1] : [];
	const descriptions = Array.isArray(payload[2]) ? payload[2] : [];
	const urls = Array.isArray(payload[3]) ? payload[3] : [];

	const items: SearchResultItem[] = [];
	for (let i = 0; i < titles.length && items.length < maxResults; i++) {
		if (!urls[i]) continue;
		items.push({
			title: titles[i],
			url: urls[i],
			snippet: descriptions[i] || "",
		});
	}
	return items;
}

export async function runWebSearch(
	query: string,
	maxResults = 6,
	signal?: AbortSignal,
): Promise<{ source: string; results: SearchResultItem[]; errors: string[] }> {
	const limit = Math.max(1, Math.min(10, Math.floor(maxResults || 6)));
	const errors: string[] = [];

	try {
		const ddg = await searchDuckDuckGoHtml(query, limit, signal);
		if (ddg.length > 0) {
			return { source: "DuckDuckGo", results: ddg, errors };
		}
	} catch (err) {
		errors.push(`DDG HTML: ${err instanceof Error ? err.message : String(err)}`);
	}

	try {
		const ia = await searchDuckDuckGoInstantAnswer(query, limit, signal);
		if (ia.length > 0) {
			return { source: "DuckDuckGo Instant Answer", results: ia, errors };
		}
	} catch (err) {
		errors.push(`DDG Instant Answer: ${err instanceof Error ? err.message : String(err)}`);
	}

	try {
		const wiki = await searchWikipediaOpenSearch(query, limit, signal);
		if (wiki.length > 0) {
			return { source: "Wikipedia OpenSearch", results: wiki, errors };
		}
	} catch (err) {
		errors.push(`Wikipedia: ${err instanceof Error ? err.message : String(err)}`);
	}

	return { source: "none", results: [], errors };
}

export function extractReadableHtml(html: string): { title: string; text: string } {
	const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
	const title = titleMatch ? stripInlineTags(titleMatch[1]) : "";

	let cleaned = html
		.replace(/<!--[\s\S]*?-->/g, " ")
		.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
		.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
		.replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
		.replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, " ")
		.replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, " ");

	// Preserve readable structure across block elements
	cleaned = cleaned
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(?:p|div|section|article|header|footer|aside|main|li|tr|h[1-6]|blockquote|pre|dt|dd)>/gi, "\n")
		.replace(/<(?:li|h[1-6]|p|blockquote|tr)\b[^>]*>/gi, "\n")
		.replace(/<[^>]+>/g, " ");

	const decoded = decodeHtmlEntities(cleaned);
	const lines = decoded
		.replace(/\r\n?/g, "\n")
		.split("\n")
		.map((line) => line.replace(/[ \t\f\v]+/g, " ").trim());

	const normalized = lines
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();

	return { title, text: normalized };
}

export async function runWebFetch(
	rawUrl: string,
	maxChars = 14000,
	signal?: AbortSignal,
): Promise<{
	url: string;
	status: number;
	contentType: string;
	title: string;
	text: string;
	totalChars: number;
	truncated: boolean;
}> {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl.trim());
	} catch {
		throw new Error(`Invalid URL: ${rawUrl}`);
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
	}

	const limit = Math.max(500, Math.min(100000, Math.floor(maxChars || 14000)));
	const response = await fetch(parsed.toString(), {
		method: "GET",
		redirect: "follow",
		headers: {
			"User-Agent": BROWSER_USER_AGENT,
			Accept: "text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.8",
			"Accept-Language": "en-US,en;q=0.9",
		},
		signal: createTimeoutSignal(15000, signal),
	});

	if (!response.ok) {
		throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
	}

	const contentType = response.headers.get("content-type") ?? "";
	const rawBody = await response.text();

	let title = "";
	let readable = "";

	if (/json/i.test(contentType)) {
		try {
			readable = JSON.stringify(JSON.parse(rawBody), null, 2);
		} catch {
			readable = rawBody.trim();
		}
	} else if (/html|xhtml/i.test(contentType) || /<!doctype html|<html\b/i.test(rawBody.slice(0, 512))) {
		const extracted = extractReadableHtml(rawBody);
		title = extracted.title;
		readable = extracted.text;
	} else {
		readable = rawBody.replace(/\r\n?/g, "\n").trim();
	}

	const totalChars = readable.length;
	const truncated = totalChars > limit;
	const sliced = truncated ? readable.slice(0, limit).trimEnd() : readable;

	return {
		url: response.url || parsed.toString(),
		status: response.status,
		contentType,
		title,
		text: sliced,
		totalChars,
		truncated,
	};
}

const QWEN4_THINKING_LEVEL_MAP = {
	off: "off",
	minimal: null,
	low: "low",
	medium: null,
	high: "high",
	xhigh: "xhigh",
	max: null,
};

const QWEN4_SAMPLING = {
	temperature: 1.0,
	top_p: 0.95,
	top_k: 20,
	presence_penalty: 0.0,
};

const QWEN4_SAMPLING_BY_THINKING = {
	off: { temperature: 0.7, top_p: 0.8, top_k: 20, presence_penalty: 1.5 },
	low: { temperature: 1.0, top_p: 0.95, top_k: 20, presence_penalty: 0.0 },
	high: { temperature: 1.0, top_p: 0.95, top_k: 20, presence_penalty: 0.0 },
	xhigh: { temperature: 1.0, top_p: 0.95, top_k: 20, presence_penalty: 0.0 },
};

const STRATA_COMPAT = {
	supportsDeveloperRole: false,
	supportsReasoningEffort: true,
	thinkingFormat: "chat-template" as const,
	chatTemplateKwargs: {
		enable_thinking: { $var: "thinking.enabled" },
		reasoning_effort: { $var: "thinking.effort" },
		preserve_thinking: true,
	},
	maxTokensField: "max_tokens" as const,
	supportsUsageInStreaming: true,
};

const STRATA_DEFAULT_MODELS = [
	{
		id: "qwen4-35b-a3b-ud-iq3_xxs",
		name: "Qwen4-35B-A3B GSQ-RCO IQ3_XXS (Strata 256K)",
		reasoning: true,
		thinkingLevelMap: QWEN4_THINKING_LEVEL_MAP,
		input: ["text", "image"] as ("text" | "image")[],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 262144,
		maxTokens: 32768,
		samplingParams: QWEN4_SAMPLING,
		samplingParamsByThinkingLevel: QWEN4_SAMPLING_BY_THINKING,
		compat: STRATA_COMPAT,
	},
	{
		id: "qwen4-35b-a3b",
		name: "Qwen4-35B-A3B (Strata Active)",
		reasoning: true,
		thinkingLevelMap: QWEN4_THINKING_LEVEL_MAP,
		input: ["text", "image"] as ("text" | "image")[],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 262144,
		maxTokens: 32768,
		samplingParams: QWEN4_SAMPLING,
		samplingParamsByThinkingLevel: QWEN4_SAMPLING_BY_THINKING,
		compat: STRATA_COMPAT,
	},
];

export default async function strataWebToolsExtension(pi: ExtensionAPI) {
	// Guard against double-loading when both `~/.pi/agent/extensions/strata-web-tools.ts`
	// and explicit `--extension .../strata-web-tools.ts` are active in the same Pi process.
	const globalState = globalThis as Record<string, unknown>;
	if (globalState.__strataWebToolsRegistered) {
		return;
	}
	globalState.__strataWebToolsRegistered = true;
	pi.on("session_shutdown", () => {
		globalState.__strataWebToolsRegistered = false;
		latestPlan = null;
		latestPlanSummary = "";
		loopGuard.reset();
	});

	let latestPlan: TaskPlan | null = null;
	let latestPlanSummary = "";
	const loopGuard = createLoopGuardState();

	pi.on("session_start", () => {
		latestPlan = null;
		latestPlanSummary = "";
		loopGuard.reset();
	});

	pi.on("turn_start", (event) => {
		if (event.turnIndex === 0) {
			loopGuard.reset();
		}
	});

	pi.on("tool_result", (event) => {
		return applySmartGuardsToToolResult(event, loopGuard);
	});

	// Register strata-local OpenAI-compatible endpoint so `pi --provider strata-local` works seamlessly
	if (process.env.PI_REGISTER_STRATA_PROVIDER !== "0") {
		const baseUrl = (process.env.STRATA_BASE_URL || "http://127.0.0.1:8095/v1").replace(/\/+$/, "");
		let discoveredModels = [...STRATA_DEFAULT_MODELS];

		try {
			const res = await fetch(`${baseUrl}/models`, {
				signal: AbortSignal.timeout(450),
				headers: { Accept: "application/json" },
			});
			if (res.ok) {
				const json = (await res.json()) as { data?: Array<{ id?: string; name?: string; context_window?: number }> };
				if (Array.isArray(json.data) && json.data.length > 0) {
					const liveModels = json.data
						.filter((m) => typeof m?.id === "string" && m.id.trim().length > 0)
						.map((m) => ({
							id: m.id as string,
							name: m.name || (m.id as string),
							reasoning: true,
							thinkingLevelMap: QWEN4_THINKING_LEVEL_MAP,
							input: ["text", "image"] as ("text" | "image")[],
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
							contextWindow: typeof m.context_window === "number" ? m.context_window : 262144,
							maxTokens: 32768,
							samplingParams: QWEN4_SAMPLING,
							samplingParamsByThinkingLevel: QWEN4_SAMPLING_BY_THINKING,
							compat: STRATA_COMPAT,
						}));
					if (liveModels.length > 0) {
						const liveIds = new Set(liveModels.map((m) => m.id));
						const extras = STRATA_DEFAULT_MODELS.filter((m) => !liveIds.has(m.id));
						discoveredModels = [...liveModels, ...extras];
					}
				}
			}
		} catch {
			// Strata server may be offline at startup; keep default model definitions
		}

		pi.registerProvider("strata-local", {
			name: "Strata Local",
			baseUrl,
			apiKey: "strata-local",
			api: "openai-completions",
			models: discoveredModels,
		});
	}

	pi.registerTool({
		name: "web_search",
		label: "Web Search",
		description:
			"Search the web without an API key using DuckDuckGo (with Wikipedia/Instant Answer fallback). Returns titles, clean URLs, and snippets in Markdown.",
		promptSnippet: "Search the web for current information, docs, or references",
		promptGuidelines: [
			"Use web_search to look up documentation, recent facts, or URLs before guessing.",
			"Follow up with web_fetch on promising result URLs when full page details are needed.",
		],
		parameters: Type.Object({
			query: Type.String({ description: "Search query string" }),
			maxResults: Type.Optional(
				Type.Number({
					description: "Maximum number of results to return (default 6, max 10)",
					minimum: 1,
					maximum: 10,
				}),
			),
		}),
		async execute(_toolCallId, params, signal) {
			const query = params.query.trim();
			if (!query) {
				return {
					content: [{ type: "text", text: "Error: Search query cannot be empty." }],
					details: { query, count: 0, source: "none" },
					isError: true,
				};
			}

			const { source, results, errors } = await runWebSearch(query, params.maxResults ?? 6, signal);
			if (results.length === 0) {
				const errNote = errors.length > 0 ? `\nErrors: ${errors.join("; ")}` : "";
				return {
					content: [{ type: "text", text: `No web search results found for "${query}".${errNote}` }],
					details: { query, count: 0, source, errors },
				};
			}

			const lines = [`Search results for "${query}" (${source}):`, ""];
			results.forEach((item, index) => {
				lines.push(`${index + 1}. **${item.title}**`);
				lines.push(`   URL: ${item.url}`);
				if (item.snippet) {
					lines.push(`   ${item.snippet}`);
				}
				lines.push("");
			});

			return {
				content: [{ type: "text", text: lines.join("\n").trim() }],
				details: { query, count: results.length, source },
			};
		},
	});

	pi.registerTool({
		name: "web_fetch",
		label: "Web Fetch",
		description:
			"Fetch a web page or text/JSON URL, strip scripts/styles/navigation/HTML tags cleanly, decode entities, and return readable text with page title.",
		promptSnippet: "Fetch and extract readable text from a URL",
		parameters: Type.Object({
			url: Type.String({ description: "HTTP or HTTPS URL to fetch" }),
			maxChars: Type.Optional(
				Type.Number({
					description: "Maximum characters to return (default 14000)",
					minimum: 500,
					maximum: 100000,
				}),
			),
		}),
		async execute(_toolCallId, params, signal) {
			try {
				const fetched = await runWebFetch(params.url, params.maxChars ?? 14000, signal);
				const headerLines = [
					fetched.title ? `# ${fetched.title}` : `# Fetched Page`,
					`URL: ${fetched.url}`,
					`Length: ${fetched.totalChars} chars${fetched.truncated ? ` (truncated to ${fetched.text.length})` : ""}`,
					"",
				];
				const footer = fetched.truncated
					? `\n\n[Truncated: showing ${fetched.text.length} of ${fetched.totalChars} characters. Increase maxChars if more is needed.]`
					: "";

				return {
					content: [{ type: "text", text: `${headerLines.join("\n")}${fetched.text}${footer}` }],
					details: {
						url: fetched.url,
						title: fetched.title,
						status: fetched.status,
						totalChars: fetched.totalChars,
						truncated: fetched.truncated,
					},
				};
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text", text: `Failed to fetch ${params.url}: ${msg}` }],
					details: { url: params.url, error: msg },
					isError: true,
				};
			}
		},
	});

	pi.registerTool({
		name: "fetch_github",
		label: "Fetch GitHub",
		description:
			"Inspect public GitHub repositories via the GitHub REST API (no API key required): overview + latest release, README, file/directory contents, open issues, or open pull requests.",
		promptSnippet: "Inspect a GitHub repo (overview, readme, file, issues, or pulls)",
		promptGuidelines: [
			"Use fetch_github when inspecting a GitHub repository instead of scraping HTML with web_fetch.",
		],
		parameters: Type.Object({
			repo: Type.String({
				description: 'GitHub repository as "owner/name" or a https://github.com/owner/name URL',
			}),
			action: Type.Optional(
				stringEnum(["overview", "readme", "file", "issues", "pulls"] as const, {
					description: 'Action to run: "overview" (default), "readme", "file", "issues", or "pulls"',
				}),
			),
			path: Type.Optional(
				Type.String({
					description: 'File or directory path within the repo (for action="file")',
				}),
			),
			maxChars: Type.Optional(
				Type.Number({
					description: "Maximum characters to return (default 14000)",
					minimum: 500,
					maximum: 100000,
				}),
			),
		}),
		async execute(_toolCallId, params, signal) {
			try {
				const result = await runFetchGitHub(
					{
						repo: params.repo,
						action: params.action ?? "overview",
						path: params.path,
						maxChars: params.maxChars ?? 14000,
					},
					signal,
				);
				return {
					content: [{ type: "text", text: result.markdown }],
					details: result.details,
				};
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text", text: `GitHub fetch failed: ${msg}` }],
					details: { repo: params.repo, action: params.action ?? "overview", error: msg },
					isError: true,
				};
			}
		},
	});

	pi.registerTool({
		name: "run_python",
		label: "Run Python",
		description:
			"Execute Python 3 code in the workspace (with UTF-8 stdout/stderr and configurable timeout). Automatically detects newly created or updated .svg, .html, .png, and .csv artifact files.",
		promptSnippet: "Run Python 3 code for math, data analysis, or generating SVG/HTML/PNG/CSV artifacts",
		promptGuidelines: [
			"Use run_python for exact calculations, data processing, CSV/JSON analysis, or generating matplotlib/SVG/HTML/PNG/CSV outputs.",
			"Write generated visual or data outputs into the ./artifacts directory so the WebUI can auto-preview them.",
		],
		parameters: Type.Object({
			code: Type.String({ description: "Python 3 source code to execute" }),
			timeoutSec: Type.Optional(
				Type.Number({
					description: "Execution timeout in seconds (default 25, max 90)",
					minimum: 1,
					maximum: 90,
				}),
			),
			saveArtifactsDir: Type.Optional(
				Type.String({
					description: 'Relative artifacts folder to scan (default "artifacts")',
				}),
			),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const cwd = ctx?.cwd || process.cwd();
			try {
				const res = await runPythonSnippet(
					cwd,
					params.code,
					params.timeoutSec ?? 25,
					params.saveArtifactsDir ?? "artifacts",
					signal,
				);
				const sections: string[] = [];
				if (res.timedOut) {
					sections.push(`Python execution timed out after ${res.timeoutSec}s (exit code ${res.exitCode ?? "null"}).`);
				} else {
					sections.push(`Python exited with code ${res.exitCode ?? 0} in ${res.durationMs}ms.`);
				}
				if (res.output) {
					sections.push("", res.output);
				}
				if (res.artifacts.length > 0) {
					sections.push("", "Artifacts created/updated:", ...res.artifacts.map((a) => `- ${a}`));
				}
				return {
					content: [{ type: "text", text: sections.join("\n").trim() }],
					details: {
						exitCode: res.exitCode,
						timedOut: res.timedOut,
						durationMs: res.durationMs,
						truncated: res.truncated,
						artifacts: res.artifacts,
					},
					isError: Boolean(res.timedOut || (res.exitCode !== 0 && res.exitCode !== null)),
				};
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text", text: `Failed to run Python: ${msg}` }],
					details: { error: msg, artifacts: [] },
					isError: true,
				};
			}
		},
	});

	pi.registerTool({
		name: "render_artifact",
		label: "Render Artifact",
		description:
			"Save a self-contained HTML, SVG, or Mermaid artifact to ./artifacts/ and emit structured metadata so the WebUI Artifact Preview drawer renders it immediately.",
		promptSnippet: "Save and preview an interactive HTML, SVG, or Mermaid artifact",
		promptGuidelines: [
			"Always call render_artifact when delivering a standalone interactive HTML app, SVG illustration/chart, or Mermaid diagram so the user gets an instant live preview.",
		],
		parameters: Type.Object({
			title: Type.String({ description: "Clear human-readable title for the artifact" }),
			kind: stringEnum(["html", "svg", "mermaid"] as const, {
				description: 'Artifact format: "html", "svg", or "mermaid"',
			}),
			code: Type.String({ description: "Complete self-contained HTML, SVG, or Mermaid code" }),
			filename: Type.Optional(
				Type.String({ description: "Optional target filename inside artifacts/ (auto-slugified)" }),
			),
			description: Type.Optional(
				Type.String({ description: "Optional concise summary of the artifact" }),
			),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const cwd = ctx?.cwd || process.cwd();
			try {
				const artifact = await saveRenderedArtifact(cwd, {
					title: params.title,
					kind: params.kind,
					code: params.code,
					filename: params.filename,
					description: params.description,
				});
				const lines = [
					`Rendered ${artifact.kind.toUpperCase()} artifact: **${artifact.title}**`,
					`Saved to: \`${artifact.path}\` (${formatBytes(Buffer.byteLength(artifact.code, "utf8"))})`,
				];
				if (artifact.description) {
					lines.push(`Summary: ${artifact.description}`);
				}
				return {
					content: [{ type: "text", text: lines.join("\n") }],
					details: { artifact },
				};
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text", text: `Failed to render artifact: ${msg}` }],
					details: { error: msg },
					isError: true,
				};
			}
		},
	});

	pi.registerTool({
		name: "workspace_tree",
		label: "Workspace Tree",
		description:
			"Display a fast, clean directory tree of the workspace (skipping .git, node_modules, __pycache__, .venv, dist, .cache) with file sizes.",
		promptSnippet: "Inspect the workspace directory tree with file sizes",
		parameters: Type.Object({
			path: Type.Optional(Type.String({ description: 'Relative directory path inside workspace (default ".")' })),
			maxDepth: Type.Optional(
				Type.Number({ description: "Maximum traversal depth (default 3, max 6)", minimum: 1, maximum: 6 }),
			),
			maxEntries: Type.Optional(
				Type.Number({ description: "Maximum entries to list (default 200)", minimum: 10, maximum: 1000 }),
			),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const cwd = ctx?.cwd || process.cwd();
			try {
				const tree = await buildWorkspaceTree(
					cwd,
					params.path ?? ".",
					params.maxDepth ?? 3,
					params.maxEntries ?? 200,
				);
				return {
					content: [{ type: "text", text: tree.text }],
					details: {
						root: tree.root,
						entries: tree.entries,
						truncated: tree.truncated,
					},
				};
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text", text: `Failed to inspect workspace tree: ${msg}` }],
					details: { path: params.path ?? ".", error: msg },
					isError: true,
				};
			}
		},
	});

	pi.registerTool({
		name: "memory_save",
		label: "Memory Save",
		description:
			"Save or update a persistent local note in .pi-memory.json inside the workspace (upserts by key).",
		promptSnippet: "Save a persistent project note or preference to .pi-memory.json",
		parameters: Type.Object({
			key: Type.String({ description: "Unique short identifier for this memory entry" }),
			value: Type.String({ description: "Fact, decision, or note to persist" }),
			tags: Type.Optional(Type.Array(Type.String(), { description: "Optional tags for filtering" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const cwd = ctx?.cwd || process.cwd();
			try {
				const saved = await saveMemoryEntry(cwd, params.key, params.value, params.tags ?? []);
				return {
					content: [
						{
							type: "text",
							text: `Memory ${saved.action}: **${saved.entry.key}** (tags: ${saved.entry.tags.length > 0 ? saved.entry.tags.join(", ") : "none"}; total entries: ${saved.totalEntries})`,
						},
					],
					details: {
						action: saved.action,
						entry: saved.entry,
						totalEntries: saved.totalEntries,
						file: ".pi-memory.json",
					},
				};
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text", text: `Failed to save memory: ${msg}` }],
					details: { key: params.key, error: msg },
					isError: true,
				};
			}
		},
	});

	pi.registerTool({
		name: "memory_recall",
		label: "Memory Recall",
		description:
			"Read persistent local notes from .pi-memory.json, filtered by search query and/or tag (or list all entries when omitted).",
		promptSnippet: "Recall saved project notes from .pi-memory.json",
		parameters: Type.Object({
			query: Type.Optional(Type.String({ description: "Case-insensitive text filter across key, value, and tags" })),
			tag: Type.Optional(Type.String({ description: "Exact tag filter (case-insensitive)" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const cwd = ctx?.cwd || process.cwd();
			try {
				const recalled = await recallMemoryEntries(cwd, params.query, params.tag);
				return {
					content: [{ type: "text", text: recalled.markdown }],
					details: {
						count: recalled.entries.length,
						totalEntries: recalled.totalEntries,
						entries: recalled.entries,
					},
				};
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text", text: `Failed to recall memory: ${msg}` }],
					details: { error: msg },
					isError: true,
				};
			}
		},
	});

	pi.registerTool({
		name: "system_info",
		label: "System Info",
		description:
			"Measure live host hardware and Strata runtime status: OS RAM (free/total GB), CPU cores, NVIDIA GPU stats via nvidia-smi (name, VRAM used/total MiB, temperature, utilization), C: free disk space, and live Strata /health endpoint.",
		promptSnippet: "Inspect live CPU, RAM, RTX GPU/VRAM, disk space, and Strata /health status",
		parameters: Type.Object({}),
		async execute(_toolCallId, _params, signal) {
			try {
				const info = await collectSystemInfo(signal);
				return {
					content: [{ type: "text", text: info.markdown }],
					details: info.details,
				};
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text", text: `Failed to collect system info: ${msg}` }],
					details: { error: msg },
					isError: true,
				};
			}
		},
	});

	pi.registerTool({
		name: "update_plan",
		label: "Update Plan",
		description:
			"Create or update a structured multi-step task plan (1 to 12 steps) with live statuses (pending, in_progress, done, blocked) so the Studio WebUI renders a pinned Task Progress Bar.",
		promptSnippet: "Create or update a structured multi-step task plan",
		promptGuidelines: [
			"For tasks with 3 or more steps, call update_plan upfront and update step statuses as you complete them.",
			"Keep step titles concise (2-8 words) and mark the active step as in_progress.",
		],
		parameters: Type.Object({
			goal: Type.Optional(
				Type.String({ description: "Optional concise overall goal for this task" }),
			),
			steps: Type.Array(
				Type.Object({
					title: Type.String({ description: "Short imperative step title (2-8 words)" }),
					status: stringEnum(["pending", "in_progress", "done", "blocked"] as const, {
						description: 'Step status: "pending", "in_progress", "done", or "blocked"',
					}),
				}),
				{
					description: "Ordered list of 1 to 12 steps",
					minItems: 1,
					maxItems: 12,
				},
			),
		}),
		async execute(_toolCallId, params) {
			try {
				const built = buildTaskPlanUpdate(
					{
						goal: params.goal,
						steps: params.steps,
					},
					latestPlan?.goal,
				);
				latestPlan = built.plan;
				latestPlanSummary = built.summary;
				return {
					content: [{ type: "text", text: built.summary }],
					details: {
						plan: built.plan,
						summary: latestPlanSummary,
					},
				};
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text", text: `Invalid plan update: ${msg}` }],
					details: { error: msg },
					isError: true,
				};
			}
		},
	});

	pi.registerTool({
		name: "git_inspect",
		label: "Git Inspect",
		description:
			"Inspect local Git repository state (read-only): working tree status (`git status -sb`), diff summary + patch (`git diff --stat` + `git diff`), or recent commit history (`git log -n 12 --oneline --decorate`). Handles non-Git directories gracefully.",
		promptSnippet: "Inspect read-only git status, diff, or recent commit log",
		promptGuidelines: [
			"Use git_inspect before modifying tracked files to check current changes and recent history.",
		],
		parameters: Type.Object({
			action: Type.Optional(
				stringEnum(["status", "diff", "log"] as const, {
					description: 'Git inspection action: "status" (default), "diff", or "log"',
				}),
			),
			path: Type.Optional(
				Type.String({
					description: "Optional relative file or directory path inside the workspace",
				}),
			),
			maxChars: Type.Optional(
				Type.Number({
					description: "Maximum characters to return (default 10000)",
					minimum: 500,
					maximum: 100000,
				}),
			),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const cwd = ctx?.cwd || process.cwd();
			try {
				const result = await runGitInspect(
					cwd,
					{
						action: params.action ?? "status",
						path: params.path,
						maxChars: params.maxChars ?? 10000,
					},
					signal,
				);
				return {
					content: [{ type: "text", text: result.markdown }],
					details: result.details,
				};
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text", text: `Git inspect failed: ${msg}` }],
					details: { action: params.action ?? "status", path: params.path, error: msg },
					isError: true,
				};
			}
		},
	});
}

// ---------------------------------------------------------------------------
// GitHub REST API Helper (`fetch_github`)
// ---------------------------------------------------------------------------

export function parseGitHubRepo(input: string): { owner: string; name: string } {
	const raw = input.trim();
	if (!raw) {
		throw new Error("Repository cannot be empty.");
	}
	if (/^https?:\/\//i.test(raw)) {
		let parsed: URL;
		try {
			parsed = new URL(raw);
		} catch {
			throw new Error(`Invalid GitHub URL: ${raw}`);
		}
		if (!/(^|\.)github\.com$/i.test(parsed.hostname)) {
			throw new Error(`Expected a github.com URL, got: ${parsed.hostname}`);
		}
		const parts = parsed.pathname.split("/").filter(Boolean);
		if (parts.length < 2) {
			throw new Error(`URL does not contain owner/repo: ${raw}`);
		}
		const owner = parts[0];
		const name = parts[1].replace(/\.git$/i, "");
		if (!owner || !name) {
			throw new Error(`Invalid GitHub repository in URL: ${raw}`);
		}
		return { owner, name };
	}

	const cleaned = raw.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
	const parts = cleaned.split("/").filter(Boolean);
	if (parts.length !== 2) {
		throw new Error(`Expected "owner/name" or GitHub URL, got: ${raw}`);
	}
	return { owner: parts[0], name: parts[1] };
}

async function fetchGitHubJson<T>(url: string, signal?: AbortSignal): Promise<T> {
	const response = await fetch(url, {
		method: "GET",
		headers: {
			"User-Agent": GITHUB_USER_AGENT,
			Accept: "application/vnd.github+json",
			"X-GitHub-Api-Version": "2022-11-28",
		},
		signal: createTimeoutSignal(15000, signal),
	});

	if (!response.ok) {
		const remaining = response.headers.get("x-ratelimit-remaining");
		const reset = response.headers.get("x-ratelimit-reset");
		let apiMessage = "";
		try {
			const body = (await response.json()) as { message?: string };
			if (body?.message) apiMessage = body.message;
		} catch {
			// Ignore JSON parse error on error response
		}
		const rateNote =
			response.status === 403 && remaining === "0" && reset
				? ` (rate limit resets at ${new Date(Number(reset) * 1000).toISOString()})`
				: "";
		throw new Error(
			`GitHub API HTTP ${response.status}${apiMessage ? `: ${apiMessage}` : ""}${rateNote}`,
		);
	}

	return (await response.json()) as T;
}

function truncateText(text: string, maxChars: number): { text: string; totalChars: number; truncated: boolean } {
	const limit = Math.max(500, Math.min(100000, Math.floor(maxChars || 14000)));
	const totalChars = text.length;
	const truncated = totalChars > limit;
	return {
		text: truncated ? `${text.slice(0, limit).trimEnd()}\n\n[Truncated: showing ${limit} of ${totalChars} characters]` : text,
		totalChars,
		truncated,
	};
}

export async function runFetchGitHub(
	opts: {
		repo: string;
		action?: "overview" | "readme" | "file" | "issues" | "pulls";
		path?: string;
		maxChars?: number;
	},
	signal?: AbortSignal,
): Promise<{ markdown: string; details: Record<string, unknown> }> {
	const { owner, name } = parseGitHubRepo(opts.repo);
	const action = opts.action ?? "overview";
	const maxChars = opts.maxChars ?? 14000;
	const base = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

	if (action === "overview") {
		const repoData = await fetchGitHubJson<{
			full_name: string;
			description: string | null;
			html_url: string;
			stargazers_count: number;
			forks_count: number;
			open_issues_count: number;
			language: string | null;
			license?: { spdx_id?: string; name?: string } | null;
			topics?: string[];
			default_branch: string;
			pushed_at: string;
		}>(base, signal);

		let latestRelease: { tag_name: string; name?: string; published_at?: string; body?: string; html_url?: string } | null = null;
		try {
			latestRelease = await fetchGitHubJson(`${base}/releases/latest`, signal);
		} catch {
			// Repo may have no releases
		}

		const lines = [
			`# ${repoData.full_name}`,
			repoData.description ? repoData.description : "_No description provided._",
			"",
			`- **URL:** ${repoData.html_url}`,
			`- **Stars:** ${repoData.stargazers_count.toLocaleString("en-US")} | **Forks:** ${repoData.forks_count.toLocaleString("en-US")} | **Open Issues:** ${repoData.open_issues_count.toLocaleString("en-US")}`,
			`- **Language:** ${repoData.language || "N/A"} | **License:** ${repoData.license?.spdx_id || repoData.license?.name || "None"} | **Default Branch:** \`${repoData.default_branch}\``,
			`- **Last Push:** ${repoData.pushed_at}`,
		];

		if (Array.isArray(repoData.topics) && repoData.topics.length > 0) {
			lines.push(`- **Topics:** ${repoData.topics.map((t) => `\`${t}\``).join(", ")}`);
		}

		if (latestRelease) {
			lines.push(
				"",
				`## Latest Release: ${latestRelease.tag_name}${latestRelease.name && latestRelease.name !== latestRelease.tag_name ? ` — ${latestRelease.name}` : ""}`,
				`- **Published:** ${latestRelease.published_at || "N/A"}`,
			);
			if (latestRelease.html_url) lines.push(`- **Release URL:** ${latestRelease.html_url}`);
			if (latestRelease.body) {
				const notes = latestRelease.body.trim().slice(0, 1800);
				lines.push("", notes + (latestRelease.body.trim().length > 1800 ? "\n..." : ""));
			}
		}

		const { text, totalChars, truncated } = truncateText(lines.join("\n"), maxChars);
		return {
			markdown: text,
			details: {
				repo: repoData.full_name,
				action,
				stars: repoData.stargazers_count,
				language: repoData.language,
				latestRelease: latestRelease?.tag_name ?? null,
				totalChars,
				truncated,
			},
		};
	}

	if (action === "readme") {
		const readme = await fetchGitHubJson<{
			name: string;
			path: string;
			html_url: string;
			encoding?: string;
			content?: string;
			download_url?: string;
		}>(`${base}/readme`, signal);

		let content = "";
		if (readme.encoding === "base64" && readme.content) {
			content = Buffer.from(readme.content.replace(/\s+/g, ""), "base64").toString("utf8");
		} else if (readme.download_url) {
			const fetched = await fetch(readme.download_url, {
				headers: { "User-Agent": GITHUB_USER_AGENT },
				signal: createTimeoutSignal(15000, signal),
			});
			if (!fetched.ok) throw new Error(`Failed to download README: HTTP ${fetched.status}`);
			content = await fetched.text();
		}

		const header = `# ${owner}/${name} — ${readme.path}\nURL: ${readme.html_url}\n\n`;
		const { text, totalChars, truncated } = truncateText(`${header}${content.trim()}`, maxChars);
		return {
			markdown: text,
			details: { repo: `${owner}/${name}`, action, path: readme.path, totalChars, truncated },
		};
	}

	if (action === "file") {
		const targetPath = (opts.path || "").replace(/^\/+|\/+$/g, "");
		const encodedPath = targetPath
			? targetPath.split("/").filter(Boolean).map(encodeURIComponent).join("/")
			: "";
		const endpoint = encodedPath ? `${base}/contents/${encodedPath}` : `${base}/contents`;
		const payload = await fetchGitHubJson<
			| Array<{ name: string; path: string; type: string; size: number }>
			| {
					name: string;
					path: string;
					type: string;
					size: number;
					encoding?: string;
					content?: string;
					download_url?: string;
					html_url?: string;
			  }
		>(endpoint, signal);

		if (Array.isArray(payload)) {
			const sorted = [...payload].sort((a, b) => {
				if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
				return a.name.localeCompare(b.name);
			});
			const lines = [
				`# ${owner}/${name} — Directory \`/${targetPath}\``,
				"",
				...sorted.map((entry) =>
					entry.type === "dir"
						? `- 📁 \`${entry.name}/\``
						: `- 📄 \`${entry.name}\` (${formatBytes(entry.size)})`,
				),
			];
			const { text, totalChars, truncated } = truncateText(lines.join("\n"), maxChars);
			return {
				markdown: text,
				details: { repo: `${owner}/${name}`, action, path: targetPath || ".", kind: "dir", count: sorted.length, totalChars, truncated },
			};
		}

		let fileText = "";
		if (payload.encoding === "base64" && payload.content) {
			fileText = Buffer.from(payload.content.replace(/\s+/g, ""), "base64").toString("utf8");
		} else if (payload.download_url) {
			if (payload.size > 1024 * 1024) {
				throw new Error(`File ${payload.path} is ${formatBytes(payload.size)}, which exceeds the 1 MB inline limit.`);
			}
			const rawRes = await fetch(payload.download_url, {
				headers: { "User-Agent": GITHUB_USER_AGENT },
				signal: createTimeoutSignal(15000, signal),
			});
			if (!rawRes.ok) throw new Error(`Failed to download ${payload.path}: HTTP ${rawRes.status}`);
			fileText = await rawRes.text();
		} else {
			throw new Error(`Unsupported GitHub content type "${payload.type}" for ${payload.path}`);
		}

		const header = `# ${owner}/${name} — \`${payload.path}\` (${formatBytes(payload.size)})\n${payload.html_url ? `URL: ${payload.html_url}\n` : ""}\n`;
		const { text, totalChars, truncated } = truncateText(`${header}${fileText}`, maxChars);
		return {
			markdown: text,
			details: { repo: `${owner}/${name}`, action, path: payload.path, kind: "file", size: payload.size, totalChars, truncated },
		};
	}

	if (action === "issues") {
		const rawIssues = await fetchGitHubJson<
			Array<{
				number: number;
				title: string;
				html_url: string;
				user?: { login?: string } | null;
				labels?: Array<{ name?: string }>;
				comments: number;
				created_at: string;
				body?: string | null;
				pull_request?: unknown;
			}>
		>(`${base}/issues?state=open&per_page=20`, signal);

		const issues = rawIssues.filter((item) => !item.pull_request).slice(0, 10);
		if (issues.length === 0) {
			return {
				markdown: `# ${owner}/${name} — Open Issues\n\nNo open issues found.`,
				details: { repo: `${owner}/${name}`, action, count: 0 },
			};
		}

		const lines = [`# ${owner}/${name} — Top ${issues.length} Open Issues`, ""];
		for (const issue of issues) {
			const labels = (issue.labels ?? []).map((l) => l.name).filter(Boolean);
			const snippet = (issue.body || "").replace(/\s+/g, " ").trim().slice(0, 220);
			lines.push(`- **#${issue.number} ${issue.title}**`);
			lines.push(
				`  Author: @${issue.user?.login || "unknown"} | Comments: ${issue.comments} | Created: ${issue.created_at.slice(0, 10)}${labels.length ? ` | Labels: ${labels.map((l) => `\`${l}\``).join(", ")}` : ""}`,
			);
			lines.push(`  URL: ${issue.html_url}`);
			if (snippet) lines.push(`  > ${snippet}${issue.body && issue.body.trim().length > 220 ? "…" : ""}`);
			lines.push("");
		}

		const { text, totalChars, truncated } = truncateText(lines.join("\n").trim(), maxChars);
		return {
			markdown: text,
			details: { repo: `${owner}/${name}`, action, count: issues.length, totalChars, truncated },
		};
	}

	// action === "pulls"
	const pulls = await fetchGitHubJson<
		Array<{
			number: number;
			title: string;
			html_url: string;
			draft?: boolean;
			user?: { login?: string } | null;
			base?: { ref?: string };
			head?: { ref?: string };
			created_at: string;
			body?: string | null;
		}>
	>(`${base}/pulls?state=open&per_page=10`, signal);

	if (pulls.length === 0) {
		return {
			markdown: `# ${owner}/${name} — Open Pull Requests\n\nNo open pull requests found.`,
			details: { repo: `${owner}/${name}`, action, count: 0 },
		};
	}

	const lines = [`# ${owner}/${name} — Top ${pulls.length} Open Pull Requests`, ""];
	for (const pr of pulls) {
		const snippet = (pr.body || "").replace(/\s+/g, " ").trim().slice(0, 220);
		lines.push(`- **#${pr.number} ${pr.title}**${pr.draft ? " `[DRAFT]`" : ""}`);
		lines.push(
			`  Author: @${pr.user?.login || "unknown"} | Branch: \`${pr.head?.ref || "?"}\` → \`${pr.base?.ref || "?"}\` | Created: ${pr.created_at.slice(0, 10)}`,
		);
		lines.push(`  URL: ${pr.html_url}`);
		if (snippet) lines.push(`  > ${snippet}${pr.body && pr.body.trim().length > 220 ? "…" : ""}`);
		lines.push("");
	}

	const { text, totalChars, truncated } = truncateText(lines.join("\n").trim(), maxChars);
	return {
		markdown: text,
		details: { repo: `${owner}/${name}`, action, count: pulls.length, totalChars, truncated },
	};
}

// ---------------------------------------------------------------------------
// Python Runner Helper (`run_python`)
// ---------------------------------------------------------------------------

const ARTIFACT_SCAN_EXTS = new Set([".svg", ".html", ".png", ".csv"]);
const SKIP_SCAN_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv", "venv", "dist", ".cache", ".pi-tmp"]);

async function snapshotArtifactFiles(
	rootDir: string,
	extraDir?: string,
): Promise<Map<string, number>> {
	const map = new Map<string, number>();

	async function walk(dir: string, depth: number) {
		if (depth > 4) return;
		let entries: fs.Dirent[];
		try {
			entries = await fsp.readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.isDirectory()) {
				if (SKIP_SCAN_DIRS.has(entry.name)) continue;
				await walk(path.join(dir, entry.name), depth + 1);
			} else if (entry.isFile()) {
				const ext = path.extname(entry.name).toLowerCase();
				if (!ARTIFACT_SCAN_EXTS.has(ext)) continue;
				const full = path.join(dir, entry.name);
				try {
					const st = await fsp.stat(full);
					map.set(path.resolve(full), st.mtimeMs);
				} catch {
					// Ignore transient file stat failures
				}
			}
		}
	}

	await walk(rootDir, 0);
	if (extraDir && path.resolve(extraDir) !== path.resolve(rootDir)) {
		await walk(extraDir, 0);
	}
	return map;
}

export async function runPythonSnippet(
	cwd: string,
	code: string,
	timeoutSec = 25,
	saveArtifactsDir = "artifacts",
	signal?: AbortSignal,
): Promise<{
	exitCode: number | null;
	timedOut: boolean;
	durationMs: number;
	output: string;
	truncated: boolean;
	artifacts: string[];
	timeoutSec: number;
}> {
	const workspaceRoot = path.resolve(cwd);
	const clampedTimeoutSec = Math.max(1, Math.min(90, Math.floor(timeoutSec || 25)));
	const artifactsDir = resolveSafeSubpath(workspaceRoot, saveArtifactsDir || "artifacts");
	const tmpDir = path.join(workspaceRoot, ".pi-tmp");
	await fsp.mkdir(tmpDir, { recursive: true });

	const scriptPath = path.join(tmpDir, `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.py`);
	const beforeSnapshot = await snapshotArtifactFiles(workspaceRoot, artifactsDir);
	const startMs = Date.now();

	await fsp.writeFile(scriptPath, code, "utf8");

	let stdout = "";
	let stderr = "";
	let exitCode: number | null = null;
	let timedOut = false;

	try {
		exitCode = await new Promise<number | null>((resolve, reject) => {
			const child = spawn("python", ["-u", scriptPath], {
				cwd: workspaceRoot,
				env: {
					...process.env,
					PYTHONIOENCODING: "utf-8",
					PYTHONUTF8: "1",
					PI_ARTIFACTS_DIR: artifactsDir,
				},
				windowsHide: true,
			});

			let settled = false;
			const finish = (fn: () => void) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				signal?.removeEventListener("abort", onAbort);
				fn();
			};

			const killChild = () => {
				try {
					child.kill("SIGKILL");
				} catch {
					// Ignore kill error
				}
			};

			const onAbort = () => {
				killChild();
				finish(() => reject(new Error("Python execution aborted")));
			};

			if (signal) {
				if (signal.aborted) {
					onAbort();
					return;
				}
				signal.addEventListener("abort", onAbort, { once: true });
			}

			const timer = setTimeout(() => {
				timedOut = true;
				killChild();
			}, clampedTimeoutSec * 1000);

			child.stdout.on("data", (chunk: Buffer) => {
				if (stdout.length < 24000) {
					stdout += chunk.toString("utf8");
				}
			});

			child.stderr.on("data", (chunk: Buffer) => {
				if (stderr.length < 24000) {
					stderr += chunk.toString("utf8");
				}
			});

			child.on("error", (err) => {
				finish(() => reject(err));
			});

			child.on("close", (codeVal) => {
				finish(() => resolve(codeVal));
			});
		});
	} finally {
		await fsp.rm(scriptPath, { force: true }).catch(() => {});
		const remaining = await fsp.readdir(tmpDir).catch(() => ["keep"]);
		if (remaining.length === 0) {
			await fsp.rmdir(tmpDir).catch(() => {});
		}
	}

	const durationMs = Date.now() - startMs;
	const afterSnapshot = await snapshotArtifactFiles(workspaceRoot, artifactsDir);
	const artifacts: string[] = [];
	for (const [fullPath, mtimeMs] of afterSnapshot.entries()) {
		const prevMtime = beforeSnapshot.get(fullPath);
		if (prevMtime === undefined || mtimeMs > prevMtime) {
			artifacts.push(path.relative(workspaceRoot, fullPath).replace(/\\/g, "/"));
		}
	}
	artifacts.sort();

	const parts: string[] = [];
	if (stdout.trimEnd()) {
		parts.push(`STDOUT:\n${stdout.trimEnd()}`);
	}
	if (stderr.trimEnd()) {
		parts.push(`STDERR:\n${stderr.trimEnd()}`);
	}
	const combined = parts.join("\n\n");
	const MAX_OUTPUT = 12000;
	const truncated = combined.length > MAX_OUTPUT;
	const cappedOutput = truncated
		? `${combined.slice(0, MAX_OUTPUT).trimEnd()}\n\n[Output truncated at ${MAX_OUTPUT} characters]`
		: combined;

	return {
		exitCode,
		timedOut,
		durationMs,
		output: cappedOutput,
		truncated,
		artifacts,
		timeoutSec: clampedTimeoutSec,
	};
}

// ---------------------------------------------------------------------------
// Artifact Renderer Helper (`render_artifact`)
// ---------------------------------------------------------------------------

export async function saveRenderedArtifact(
	cwd: string,
	input: {
		title: string;
		kind: "html" | "svg" | "mermaid";
		code: string;
		filename?: string;
		description?: string;
	},
): Promise<{
	title: string;
	kind: "html" | "svg" | "mermaid";
	code: string;
	path: string;
	filename: string;
	description?: string;
}> {
	const workspaceRoot = path.resolve(cwd);
	const artifactsDir = path.join(workspaceRoot, "artifacts");
	await fsp.mkdir(artifactsDir, { recursive: true });

	const extMap: Record<"html" | "svg" | "mermaid", string> = {
		html: ".html",
		svg: ".svg",
		mermaid: ".mmd",
	};
	const targetExt = extMap[input.kind];

	const rawBase = input.filename
		? path.basename(input.filename.trim()).replace(/\.(html?|svg|mmd|mermaid)$/i, "")
		: input.title.trim();

	const safeSlug =
		rawBase
			.toLowerCase()
			.replace(/[^a-z0-9_-]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 80) || "artifact";

	const finalFilename = `${safeSlug}${targetExt}`;
	const fullPath = path.join(artifactsDir, finalFilename);
	await fsp.writeFile(fullPath, input.code, "utf8");

	return {
		title: input.title.trim() || finalFilename,
		kind: input.kind,
		code: input.code,
		path: `artifacts/${finalFilename}`,
		filename: finalFilename,
		...(input.description?.trim() ? { description: input.description.trim() } : {}),
	};
}

// ---------------------------------------------------------------------------
// Workspace Tree Helper (`workspace_tree`)
// ---------------------------------------------------------------------------

const TREE_SKIP_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv", "venv", "dist", ".cache", ".pi-tmp"]);

export async function buildWorkspaceTree(
	cwd: string,
	relPath = ".",
	maxDepth = 3,
	maxEntries = 200,
): Promise<{ root: string; entries: number; truncated: boolean; text: string }> {
	const workspaceRoot = path.resolve(cwd);
	const targetDir = resolveSafeSubpath(workspaceRoot, relPath || ".");
	const stat = await fsp.stat(targetDir);
	if (!stat.isDirectory()) {
		throw new Error(`Not a directory: ${relPath}`);
	}

	const depthLimit = Math.max(1, Math.min(6, Math.floor(maxDepth || 3)));
	const entryLimit = Math.max(10, Math.min(1000, Math.floor(maxEntries || 200)));
	const relRoot = path.relative(workspaceRoot, targetDir).replace(/\\/g, "/") || ".";
	const lines: string[] = [`${relRoot === "." ? path.basename(workspaceRoot) || "." : relRoot}/`];

	let count = 0;
	let truncated = false;

	async function visit(dir: string, prefix: string, depth: number) {
		if (depth > depthLimit || truncated) return;
		let dirents: fs.Dirent[];
		try {
			dirents = await fsp.readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}

		const filtered = dirents
			.filter((d) => !(d.isDirectory() && TREE_SKIP_DIRS.has(d.name)))
			.sort((a, b) => {
				const aDir = a.isDirectory();
				const bDir = b.isDirectory();
				if (aDir !== bDir) return aDir ? -1 : 1;
				return a.name.localeCompare(b.name);
			});

		for (let i = 0; i < filtered.length; i++) {
			if (count >= entryLimit) {
				truncated = true;
				return;
			}
			const entry = filtered[i];
			const isLast = i === filtered.length - 1;
			const connector = isLast ? "└── " : "├── ";
			const nextPrefix = prefix + (isLast ? "    " : "│   ");
			const fullChild = path.join(dir, entry.name);

			count++;
			if (entry.isDirectory()) {
				lines.push(`${prefix}${connector}${entry.name}/`);
				if (depth < depthLimit) {
					await visit(fullChild, nextPrefix, depth + 1);
				}
			} else {
				let sizeLabel = "";
				try {
					const st = await fsp.stat(fullChild);
					sizeLabel = ` (${formatBytes(st.size)})`;
				} catch {
					// Ignore stat error
				}
				lines.push(`${prefix}${connector}${entry.name}${sizeLabel}`);
			}
		}
	}

	await visit(targetDir, "", 1);
	if (truncated) {
		lines.push(`... (truncated at ${entryLimit} entries)`);
	}

	return {
		root: relRoot,
		entries: count,
		truncated,
		text: lines.join("\n"),
	};
}

// ---------------------------------------------------------------------------
// Persistent Local Memory Helpers (`memory_save`, `memory_recall`)
// ---------------------------------------------------------------------------

export interface MemoryEntry {
	key: string;
	value: string;
	tags: string[];
	updatedAt: string;
}

async function readMemoryFile(memoryPath: string): Promise<MemoryEntry[]> {
	try {
		const raw = await fsp.readFile(memoryPath, "utf8");
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) {
			throw new Error(".pi-memory.json must contain a JSON array");
		}
		return parsed.filter(
			(item): item is MemoryEntry =>
				Boolean(item) &&
				typeof item.key === "string" &&
				typeof item.value === "string" &&
				Array.isArray(item.tags) &&
				typeof item.updatedAt === "string",
		);
	} catch (err) {
		if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
			return [];
		}
		throw err;
	}
}

export async function saveMemoryEntry(
	cwd: string,
	key: string,
	value: string,
	tags: string[] = [],
): Promise<{ action: "created" | "updated"; entry: MemoryEntry; totalEntries: number }> {
	const cleanKey = key.trim();
	const cleanValue = value.trim();
	if (!cleanKey) throw new Error("Memory key cannot be empty.");
	if (!cleanValue) throw new Error("Memory value cannot be empty.");

	const cleanTags = Array.from(
		new Set(tags.map((t) => t.trim()).filter(Boolean)),
	);
	const memoryPath = path.join(path.resolve(cwd), ".pi-memory.json");
	const entries = await readMemoryFile(memoryPath);
	const updatedAt = new Date().toISOString();
	const newEntry: MemoryEntry = {
		key: cleanKey,
		value: cleanValue,
		tags: cleanTags,
		updatedAt,
	};

	const idx = entries.findIndex((e) => e.key === cleanKey);
	let action: "created" | "updated" = "created";
	if (idx >= 0) {
		entries[idx] = newEntry;
		action = "updated";
	} else {
		entries.push(newEntry);
	}

	await fsp.writeFile(memoryPath, `${JSON.stringify(entries, null, 2)}\n`, "utf8");
	return { action, entry: newEntry, totalEntries: entries.length };
}

export async function recallMemoryEntries(
	cwd: string,
	query?: string,
	tag?: string,
): Promise<{ entries: MemoryEntry[]; totalEntries: number; markdown: string }> {
	const memoryPath = path.join(path.resolve(cwd), ".pi-memory.json");
	const allEntries = await readMemoryFile(memoryPath);
	const q = query?.trim().toLowerCase() || "";
	const tagFilter = tag?.trim().toLowerCase() || "";

	const matched = allEntries
		.filter((entry) => {
			if (tagFilter && !entry.tags.some((t) => t.toLowerCase() === tagFilter)) {
				return false;
			}
			if (q) {
				const haystack = `${entry.key}\n${entry.value}\n${entry.tags.join(" ")}`.toLowerCase();
				if (!haystack.includes(q)) return false;
			}
			return true;
		})
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

	if (matched.length === 0) {
		return {
			entries: [],
			totalEntries: allEntries.length,
			markdown:
				allEntries.length === 0
					? "No memories saved yet in `.pi-memory.json`."
					: `No memory entries matched (${allEntries.length} total saved).`,
		};
	}

	const lines = [`Recalled ${matched.length} of ${allEntries.length} memory entries:`, ""];
	for (const entry of matched) {
		lines.push(`### ${entry.key}`);
		lines.push(`- **Updated:** ${entry.updatedAt}${entry.tags.length ? ` | **Tags:** ${entry.tags.map((t) => `\`${t}\``).join(", ")}` : ""}`);
		lines.push(entry.value);
		lines.push("");
	}

	return {
		entries: matched,
		totalEntries: allEntries.length,
		markdown: lines.join("\n").trim(),
	};
}

// ---------------------------------------------------------------------------
// Live System & Strata Hardware Info Helper (`system_info`)
// ---------------------------------------------------------------------------

function execProcessText(
	command: string,
	args: string[],
	timeoutMs: number,
	signal?: AbortSignal,
): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { windowsHide: true });
		let out = "";
		let err = "";
		let done = false;

		const cleanup = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
		};
		const onAbort = () => {
			if (done) return;
			done = true;
			cleanup();
			try {
				child.kill();
			} catch {}
			reject(new Error("Aborted"));
		};
		if (signal) {
			if (signal.aborted) {
				onAbort();
				return;
			}
			signal.addEventListener("abort", onAbort, { once: true });
		}
		const timer = setTimeout(() => {
			if (done) return;
			done = true;
			cleanup();
			try {
				child.kill();
			} catch {}
			reject(new Error(`Timed out after ${timeoutMs}ms`));
		}, timeoutMs);

		child.stdout.on("data", (d: Buffer) => {
			out += d.toString("utf8");
		});
		child.stderr.on("data", (d: Buffer) => {
			err += d.toString("utf8");
		});
		child.on("error", (e) => {
			if (done) return;
			done = true;
			cleanup();
			reject(e);
		});
		child.on("close", (code) => {
			if (done) return;
			done = true;
			cleanup();
			if (code === 0) resolve(out.trim());
			else reject(new Error(err.trim() || `Exited with code ${code}`));
		});
	});
}

export async function collectSystemInfo(
	signal?: AbortSignal,
): Promise<{ markdown: string; details: Record<string, unknown> }> {
	const cpus = os.cpus();
	const totalRamBytes = os.totalmem();
	const freeRamBytes = os.freemem();
	const usedRamBytes = totalRamBytes - freeRamBytes;
	const toGB = (bytes: number) => Number((bytes / (1024 * 1024 * 1024)).toFixed(2));

	const osInfo = {
		platform: os.platform(),
		release: os.release(),
		arch: os.arch(),
		uptimeHours: Number((os.uptime() / 3600).toFixed(1)),
	};
	const cpuInfo = {
		model: cpus[0]?.model?.trim() || "Unknown CPU",
		logicalCores: cpus.length,
	};
	const memoryInfo = {
		usedGB: toGB(usedRamBytes),
		freeGB: toGB(freeRamBytes),
		totalGB: toGB(totalRamBytes),
	};

	// C: disk space via Node fs.statfs
	let diskInfo: { path: string; freeGB: number; totalGB: number; error?: string } = {
		path: "C:\\",
		freeGB: 0,
		totalGB: 0,
	};
	try {
		const targetDrive = process.platform === "win32" ? "C:\\" : "/";
		diskInfo.path = targetDrive;
		const st = await fsp.statfs(targetDrive);
		const bsize = Number(st.bsize);
		const totalBytes = Number(st.blocks) * bsize;
		const freeBytes = Number(st.bavail) * bsize;
		diskInfo.freeGB = toGB(freeBytes);
		diskInfo.totalGB = toGB(totalBytes);
	} catch (err) {
		diskInfo.error = err instanceof Error ? err.message : String(err);
	}

	// NVIDIA GPU via nvidia-smi
	let gpuInfo: Array<{
		name: string;
		vramUsedMiB: number;
		vramTotalMiB: number;
		tempC: number | null;
		utilPct: number | null;
		driver: string;
	}> = [];
	let gpuError: string | null = null;
	try {
		const smiOut = await execProcessText(
			"nvidia-smi",
			[
				"--query-gpu=name,memory.used,memory.total,temperature.gpu,utilization.gpu,driver_version",
				"--format=csv,noheader,nounits",
			],
			4000,
			signal,
		);
		gpuInfo = smiOut
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter(Boolean)
			.map((line) => {
				const [name, used, total, temp, util, driver] = line.split(",").map((s) => s.trim());
				return {
					name: name || "NVIDIA GPU",
					vramUsedMiB: Number(used) || 0,
					vramTotalMiB: Number(total) || 0,
					tempC: Number.isFinite(Number(temp)) ? Number(temp) : null,
					utilPct: Number.isFinite(Number(util)) ? Number(util) : null,
					driver: driver || "unknown",
				};
			});
	} catch (err) {
		gpuError = err instanceof Error ? err.message : String(err);
	}

	// Live Strata /health check
	const baseApiUrl = (process.env.STRATA_BASE_URL || "http://127.0.0.1:8095/v1").replace(/\/+$/, "");
	const strataRoot = baseApiUrl.replace(/\/v1$/i, "");
	const healthUrl = `${strataRoot}/health`;
	let strataInfo: { url: string; online: boolean; statusCode?: number; health?: unknown; error?: string } = {
		url: healthUrl,
		online: false,
	};
	try {
		const res = await fetch(healthUrl, {
			headers: { Accept: "application/json" },
			signal: createTimeoutSignal(1500, signal),
		});
		const rawText = await res.text();
		let parsed: unknown = rawText;
		try {
			parsed = JSON.parse(rawText);
		} catch {
			// Keep text
		}
		strataInfo = {
			url: healthUrl,
			online: res.ok,
			statusCode: res.status,
			health: parsed,
		};
	} catch (err) {
		strataInfo = {
			url: healthUrl,
			online: false,
			error: err instanceof Error ? err.message : String(err),
		};
	}

	const lines = [
		"# Live System & Strata Status (Measured)",
		"",
		`- **OS:** ${osInfo.platform} ${osInfo.release} (${osInfo.arch}), uptime ${osInfo.uptimeHours}h`,
		`- **CPU:** ${cpuInfo.model} (${cpuInfo.logicalCores} logical cores)`,
		`- **RAM:** ${memoryInfo.freeGB} GB free / ${memoryInfo.totalGB} GB total (${memoryInfo.usedGB} GB used)`,
		diskInfo.error
			? `- **Disk (${diskInfo.path}):** unavailable (${diskInfo.error})`
			: `- **Disk (${diskInfo.path}):** ${diskInfo.freeGB} GB free / ${diskInfo.totalGB} GB total`,
	];

	if (gpuInfo.length > 0) {
		gpuInfo.forEach((g, idx) => {
			lines.push(
				`- **GPU ${idx}:** ${g.name} — VRAM ${g.vramUsedMiB} / ${g.vramTotalMiB} MiB | Temp ${g.tempC ?? "?"}°C | Util ${g.utilPct ?? "?"}% | Driver ${g.driver}`,
			);
		});
	} else {
		lines.push(`- **GPU:** unavailable (${gpuError || "no NVIDIA GPU detected"})`);
	}

	if (strataInfo.online) {
		const healthSummary =
			typeof strataInfo.health === "string"
				? strataInfo.health
				: JSON.stringify(strataInfo.health);
		lines.push(`- **Strata Health (${strataInfo.url}):** ONLINE (HTTP ${strataInfo.statusCode}) — \`${healthSummary}\``);
	} else {
		lines.push(
			`- **Strata Health (${strataInfo.url}):** OFFLINE (${strataInfo.error || `HTTP ${strataInfo.statusCode}`})`,
		);
	}

	return {
		markdown: lines.join("\n"),
		details: {
			os: osInfo,
			cpu: cpuInfo,
			memory: memoryInfo,
			disk: diskInfo,
			gpu: gpuInfo.length > 0 ? gpuInfo : { error: gpuError },
			strata: strataInfo,
		},
	};
}

// ---------------------------------------------------------------------------
// Task Plan Helper (`update_plan`)
// ---------------------------------------------------------------------------

export type TaskPlanStatus = "pending" | "in_progress" | "done" | "blocked";

export interface TaskPlanStep {
	title: string;
	status: TaskPlanStatus;
}

export interface TaskPlan {
	goal?: string;
	steps: TaskPlanStep[];
	updatedAt: string;
}

const VALID_PLAN_STATUSES = new Set<TaskPlanStatus>(["pending", "in_progress", "done", "blocked"]);

const PLAN_STATUS_BADGE: Record<TaskPlanStatus, string> = {
	pending: "[ ]",
	in_progress: "[~]",
	done: "[x]",
	blocked: "[!]",
};

export function buildTaskPlanUpdate(
	input: {
		goal?: string;
		steps: Array<{ title: string; status: string }>;
	},
	fallbackGoal?: string,
): { plan: TaskPlan; summary: string } {
	if (!Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > 12) {
		throw new Error("steps must contain between 1 and 12 items.");
	}

	const normalizedSteps: TaskPlanStep[] = input.steps.map((step, index) => {
		const title = typeof step?.title === "string" ? step.title.trim() : "";
		if (!title) {
			throw new Error(`Step ${index + 1} title cannot be empty.`);
		}
		const status = step?.status as TaskPlanStatus;
		if (!VALID_PLAN_STATUSES.has(status)) {
			throw new Error(`Step ${index + 1} has invalid status "${String(step?.status)}".`);
		}
		return { title, status };
	});

	let cleanGoal: string | undefined;
	if (input.goal !== undefined) {
		const trimmed = input.goal.trim();
		cleanGoal = trimmed || undefined;
	} else if (fallbackGoal) {
		cleanGoal = fallbackGoal;
	}

	const updatedAt = new Date().toISOString();
	const plan: TaskPlan = {
		...(cleanGoal ? { goal: cleanGoal } : {}),
		steps: normalizedSteps,
		updatedAt,
	};

	const doneCount = normalizedSteps.filter((s) => s.status === "done").length;
	const inProgressCount = normalizedSteps.filter((s) => s.status === "in_progress").length;
	const blockedCount = normalizedSteps.filter((s) => s.status === "blocked").length;
	const counts = [`${doneCount}/${normalizedSteps.length} done`];
	if (inProgressCount > 0) counts.push(`${inProgressCount} in progress`);
	if (blockedCount > 0) counts.push(`${blockedCount} blocked`);

	const lines = [`Task Plan (${counts.join(", ")})`];
	if (cleanGoal) {
		lines.push(`Goal: ${cleanGoal}`);
	}
	lines.push("");
	normalizedSteps.forEach((step, idx) => {
		lines.push(`${idx + 1}. ${PLAN_STATUS_BADGE[step.status]} ${step.title}`);
	});

	return {
		plan,
		summary: lines.join("\n"),
	};
}

// ---------------------------------------------------------------------------
// Read-Only Git Inspection Helper (`git_inspect`)
// ---------------------------------------------------------------------------

function execProcessCapture(
	command: string,
	args: string[],
	cwd: string,
	timeoutMs: number,
	signal?: AbortSignal,
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { cwd, windowsHide: true });
		let stdout = "";
		let stderr = "";
		let done = false;

		const cleanup = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
		};
		const onAbort = () => {
			if (done) return;
			done = true;
			cleanup();
			try {
				child.kill();
			} catch {}
			reject(new Error("Aborted"));
		};
		if (signal) {
			if (signal.aborted) {
				onAbort();
				return;
			}
			signal.addEventListener("abort", onAbort, { once: true });
		}
		const timer = setTimeout(() => {
			if (done) return;
			done = true;
			cleanup();
			try {
				child.kill();
			} catch {}
			reject(new Error(`Timed out after ${timeoutMs}ms`));
		}, timeoutMs);

		child.stdout.on("data", (chunk: Buffer) => {
			if (stdout.length < 120000) {
				stdout += chunk.toString("utf8");
			}
		});
		child.stderr.on("data", (chunk: Buffer) => {
			if (stderr.length < 40000) {
				stderr += chunk.toString("utf8");
			}
		});
		child.on("error", (err) => {
			if (done) return;
			done = true;
			cleanup();
			reject(err);
		});
		child.on("close", (exitCode) => {
			if (done) return;
			done = true;
			cleanup();
			resolve({
				exitCode,
				stdout: stdout.trimEnd(),
				stderr: stderr.trimEnd(),
			});
		});
	});
}

function isNotGitRepoMessage(stderr: string): boolean {
	return /not a git repository/i.test(stderr);
}

export async function runGitInspect(
	cwd: string,
	opts: {
		action?: "status" | "diff" | "log";
		path?: string;
		maxChars?: number;
	} = {},
	signal?: AbortSignal,
): Promise<{ markdown: string; details: Record<string, unknown> }> {
	const workspaceRoot = path.resolve(cwd);
	const action = opts.action ?? "status";
	const maxChars = Math.max(500, Math.min(100000, Math.floor(opts.maxChars || 10000)));

	let relPath: string | undefined;
	if (opts.path && opts.path.trim()) {
		const resolved = resolveSafeSubpath(workspaceRoot, opts.path.trim());
		const computed = path.relative(workspaceRoot, resolved).replace(/\\/g, "/");
		relPath = computed && computed !== "." ? computed : undefined;
	}

	let insideCheck: { exitCode: number | null; stdout: string; stderr: string };
	try {
		insideCheck = await execProcessCapture(
			"git",
			["rev-parse", "--is-inside-work-tree"],
			workspaceRoot,
			5000,
			signal,
		);
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
			return {
				markdown: "Git executable (`git`) is not installed or not available on PATH.",
				details: { isGitRepo: false, gitAvailable: false, action, path: relPath, error: msg },
			};
		}
		throw err;
	}

	if (insideCheck.exitCode !== 0 || insideCheck.stdout.trim() !== "true") {
		const reason = isNotGitRepoMessage(insideCheck.stderr)
			? "Not a Git repository (no `.git` directory found in workspace or parent directories)."
			: insideCheck.stderr || "Workspace is not inside a Git work tree.";
		return {
			markdown: reason,
			details: { isGitRepo: false, action, path: relPath, truncated: false },
		};
	}

	const pathArgs = relPath ? ["--", relPath] : [];
	let rawMarkdown = "";

	if (action === "status") {
		const res = await execProcessCapture("git", ["status", "-sb", ...pathArgs], workspaceRoot, 8000, signal);
		if (res.exitCode !== 0) {
			throw new Error(res.stderr || `git status exited with code ${res.exitCode}`);
		}
		const body = res.stdout.trim() || "(empty status)";
		rawMarkdown = `# Git Status${relPath ? ` (\`${relPath}\`)` : ""}\n\n\`\`\`\n${body}\n\`\`\``;
	} else if (action === "diff") {
		const statRes = await execProcessCapture(
			"git",
			["diff", "--stat", ...pathArgs],
			workspaceRoot,
			10000,
			signal,
		);
		if (statRes.exitCode !== 0) {
			throw new Error(statRes.stderr || `git diff --stat exited with code ${statRes.exitCode}`);
		}
		const diffRes = await execProcessCapture("git", ["diff", ...pathArgs], workspaceRoot, 10000, signal);
		if (diffRes.exitCode !== 0) {
			throw new Error(diffRes.stderr || `git diff exited with code ${diffRes.exitCode}`);
		}

		const statText = statRes.stdout.trim();
		const diffText = diffRes.stdout.trim();
		if (!statText && !diffText) {
			rawMarkdown = `# Git Diff${relPath ? ` (\`${relPath}\`)` : ""}\n\nNo unstaged changes.`;
		} else {
			const parts = [`# Git Diff${relPath ? ` (\`${relPath}\`)` : ""}`];
			if (statText) {
				parts.push("", "## Diff Stat", "", `\`\`\`\n${statText}\n\`\`\``);
			}
			if (diffText) {
				parts.push("", "## Diff", "", `\`\`\`diff\n${diffText}\n\`\`\``);
			}
			rawMarkdown = parts.join("\n");
		}
	} else {
		const logRes = await execProcessCapture(
			"git",
			["log", "-n", "12", "--oneline", "--decorate", ...pathArgs],
			workspaceRoot,
			8000,
			signal,
		);
		if (logRes.exitCode !== 0) {
			if (/does not have any commits yet/i.test(logRes.stderr)) {
				return {
					markdown: `# Git Log${relPath ? ` (\`${relPath}\`)` : ""}\n\nRepository has no commits yet.`,
					details: { isGitRepo: true, action, path: relPath, count: 0, truncated: false },
				};
			}
			throw new Error(logRes.stderr || `git log exited with code ${logRes.exitCode}`);
		}
		const logText = logRes.stdout.trim();
		rawMarkdown = logText
			? `# Git Log (last 12)${relPath ? ` (\`${relPath}\`)` : ""}\n\n\`\`\`\n${logText}\n\`\`\``
			: `# Git Log${relPath ? ` (\`${relPath}\`)` : ""}\n\nNo matching commits found.`;
	}

	const { text, totalChars, truncated } = truncateText(rawMarkdown, maxChars);
	return {
		markdown: text,
		details: {
			isGitRepo: true,
			action,
			path: relPath,
			totalChars,
			truncated,
		},
	};
}

// ---------------------------------------------------------------------------
// Qwen4-35B-A3B Smart Guard Helpers (`tool_result` + `turn_start`)
// ---------------------------------------------------------------------------

const CONTEXT_ROT_SHIELD_TOOLS = new Set(["bash", "read", "web_fetch", "fetch_github"]);
const CONTEXT_ROT_MAX_CHARS = 12000;
const CONTEXT_ROT_HEAD_CHARS = 7000;
const CONTEXT_ROT_TAIL_CHARS = 3500;

export function applyContextRotOutputShield(toolName: string, text: string): { text: string; trimmed: boolean } {
	if (!CONTEXT_ROT_SHIELD_TOOLS.has(toolName) || text.length <= CONTEXT_ROT_MAX_CHARS) {
		return { text, trimmed: false };
	}
	const head = text.slice(0, CONTEXT_ROT_HEAD_CHARS);
	const tail = text.slice(-CONTEXT_ROT_TAIL_CHARS);
	const trimmedCount = text.length - CONTEXT_ROT_HEAD_CHARS - CONTEXT_ROT_TAIL_CHARS;
	const guarded = `${head}\n\n... [Qwen4 Smart Guard: trimmed ${trimmedCount} middle chars to preserve context clarity; use targeted offsets/grep if needed] ...\n\n${tail}`;
	return { text: guarded, trimmed: true };
}

export function stableStringify(value: unknown): string {
	if (value === null || typeof value !== "object") {
		return JSON.stringify(value) ?? "undefined";
	}
	if (Array.isArray(value)) {
		return `[${value.map((item) => stableStringify(item)).join(",")}]`;
	}
	const record = value as Record<string, unknown>;
	const keys = Object.keys(record).sort();
	const pairs: string[] = [];
	for (const key of keys) {
		if (record[key] === undefined) continue;
		pairs.push(`${JSON.stringify(key)}:${stableStringify(record[key])}`);
	}
	return `{${pairs.join(",")}}`;
}

export function buildToolCallSignature(toolName: string, input: unknown): string {
	let serialized = "{}";
	try {
		serialized = stableStringify(input ?? {});
	} catch {
		serialized = String(input ?? "");
	}
	return `${toolName}:${serialized}`;
}

export interface LoopGuardState {
	lastErrorSignature: string | null;
	consecutiveErrorCount: number;
	reset(): void;
}

export function createLoopGuardState(): LoopGuardState {
	return {
		lastErrorSignature: null,
		consecutiveErrorCount: 0,
		reset() {
			this.lastErrorSignature = null;
			this.consecutiveErrorCount = 0;
		},
	};
}

export function applySmartGuardsToToolResult(
	event: ToolResultEvent,
	loopGuard: LoopGuardState,
): ToolResultEventResult | undefined {
	const items = Array.isArray(event.content) ? event.content : [];
	const textParts: string[] = [];
	const otherItems: Exclude<ToolResultEvent["content"][number], { type: "text" }>[] = [];
	for (const item of items) {
		if (item && item.type === "text" && typeof item.text === "string") {
			textParts.push(item.text);
		} else if (item && item.type !== "text") {
			otherItems.push(item);
		}
	}

	let text = textParts.join("\n");
	let modified = false;

	const shield = applyContextRotOutputShield(event.toolName, text);
	if (shield.trimmed) {
		text = shield.text;
		modified = true;
	}

	if (event.isError === true) {
		const sig = buildToolCallSignature(event.toolName, event.input);
		if (sig === loopGuard.lastErrorSignature) {
			loopGuard.consecutiveErrorCount += 1;
		} else {
			loopGuard.lastErrorSignature = sig;
			loopGuard.consecutiveErrorCount = 1;
		}

		if (loopGuard.consecutiveErrorCount >= 2) {
			const nudge = `\n\n[Qwen4 Loop Guard] This exact call failed ${loopGuard.consecutiveErrorCount} times in a row. Do NOT repeat it verbatim. Read the error message, inspect the file/directory, and try a different approach.`;
			text = text ? `${text}${nudge}` : nudge.trimStart();
			modified = true;
		}
	} else {
		loopGuard.reset();
	}

	if (!modified) {
		return undefined;
	}

	const nextContent: ToolResultEvent["content"] = [{ type: "text", text }, ...otherItems];
	return {
		content: nextContent,
		details: event.details,
		...(event.structuredContent !== undefined ? { structuredContent: event.structuredContent } : {}),
	};
}
