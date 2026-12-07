import type { ExtensionAPI, ToolResultEvent, ToolResultEventResult } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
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
				if (artifact.kind === "html" || artifact.kind === "svg") {
					lines.push(`Tip: Call \`inspect_visual\` with target \`${artifact.path}\` to visually inspect the rendered screenshot and verify 0 console/JS errors.`);
				}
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

	pi.registerTool({
		name: "inspect_visual",
		label: "Inspect Visual",
		description:
			"Render a local HTML/SVG/web app in a real headless Chromium browser (or load a generated PNG/JPG/WebP image), capture console errors, uncaught JS exceptions, failed requests, layout overflow, optional click/fill/assert interactions, AND return the rendered screenshot directly to your Vision input so you can inspect your own work by eye.",
		promptSnippet: "Render HTML/SVG/localhost or open an image, run DOM/console/interaction checks, and visually inspect the screenshot",
		promptGuidelines: [
			"ALWAYS call inspect_visual after creating or editing an HTML/SVG artifact, web page, or Python chart/image so you can visually verify contrast, alignment, spacing, zero clipped/overlapping text, and zero JS console errors before finishing.",
			"Use the optional actions array (click, fill, wait, assert) to verify interactive buttons, tabs, forms, and state transitions.",
		],
		parameters: Type.Object({
			target: Type.String({
				description:
					'Relative workspace path to an .html, .htm, .svg, .png, .jpg, or .webp file (e.g. "artifacts/app.html" or "chart.png"), OR a local loopback URL ("http://127.0.0.1:PORT/...").',
			}),
			viewport: Type.Optional(
				stringEnum(["desktop", "tablet", "mobile"] as const, {
					description: 'Viewport preset: "desktop" (1280x800, default), "tablet" (768x1024), or "mobile" (390x844)',
				}),
			),
			width: Type.Optional(
				Type.Number({ description: "Optional custom viewport width in pixels (320–1920)", minimum: 320, maximum: 1920 }),
			),
			height: Type.Optional(
				Type.Number({ description: "Optional custom viewport height in pixels (320–1600)", minimum: 320, maximum: 1600 }),
			),
			waitMs: Type.Optional(
				Type.Number({ description: "Milliseconds to wait after load for JS/canvas/animations (default 600, max 8000)", minimum: 0, maximum: 8000 }),
			),
			fullPage: Type.Optional(
				Type.Boolean({ description: "Capture full scrollable page height instead of viewport only (default false)" }),
			),
			actions: Type.Optional(
				Type.Array(
					Type.Object({
						type: stringEnum(["click", "fill", "wait", "assert"] as const),
						selector: Type.Optional(Type.String({ description: "CSS selector for click or fill" })),
						value: Type.Optional(Type.String({ description: "Text value for fill" })),
						ms: Type.Optional(Type.Number({ description: "Wait duration in ms", minimum: 0, maximum: 5000 })),
						expression: Type.Optional(Type.String({ description: "JS boolean expression for assert" })),
						label: Type.Optional(Type.String({ description: "Short description of the assertion or step" })),
					}),
					{ description: "Optional interactive smoke-test steps to run before taking the screenshot", maxItems: 15 },
				),
			),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const cwd = ctx?.cwd || process.cwd();
			try {
				const result = await runInspectVisual(
					cwd,
					{
						target: params.target,
						viewport: params.viewport,
						width: params.width,
						height: params.height,
						waitMs: params.waitMs,
						fullPage: params.fullPage,
						actions: params.actions,
					},
					signal,
				);
				const content: Array<
					{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
				> = [{ type: "text", text: result.markdown }];
				if (result.imageBase64 && result.imageMimeType) {
					content.push({
						type: "image",
						data: result.imageBase64,
						mimeType: result.imageMimeType,
					});
				}
				return {
					content,
					details: result.details,
				};
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text", text: `Visual inspection failed: ${msg}` }],
					details: { target: params.target, error: msg },
					isError: true,
				};
			}
		},
	});

	pi.registerTool({
		name: "verify_code",
		label: "Verify Code",
		description:
			"Run real automated verification and test suites on workspace code: Python syntax check (`py_compile`) + `pytest`, JavaScript syntax check (`node --check`) + `node --test` / `npm test`, strict JSON validation, headless HTML/SVG JS smoke tests (0 console/runtime errors), or a custom test command. Always reports exact exit codes and trimmed failure traces.",
		promptSnippet: "Run automated syntax checks, unit tests (pytest/node --test/npm test), JSON checks, or HTML JS smoke tests",
		promptGuidelines: [
			"ALWAYS call verify_code after creating or editing Python, JavaScript, JSON, or HTML files before claiming the task is complete.",
			"Prefer mode='auto' first; it auto-detects syntax checks and unit tests for the target file or directory.",
		],
		parameters: Type.Object({
			path: Type.Optional(
				Type.String({
					description: 'Relative file or directory inside the workspace to verify (default ".")',
				}),
			),
			mode: Type.Optional(
				stringEnum(["auto", "syntax", "pytest", "node-test", "npm-test", "html-smoke", "json", "custom"] as const, {
					description: 'Verification mode: "auto" (default), "syntax", "pytest", "node-test", "npm-test", "html-smoke", "json", or "custom"',
				}),
			),
			command: Type.Optional(
				Type.String({
					description: 'Shell test command to execute when mode="custom" (e.g. "python -m unittest discover")',
				}),
			),
			timeoutSec: Type.Optional(
				Type.Number({
					description: "Timeout in seconds (default 30, max 120)",
					minimum: 2,
					maximum: 120,
				}),
			),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const cwd = ctx?.cwd || process.cwd();
			try {
				const result = await runVerifyCode(
					cwd,
					{
						path: params.path ?? ".",
						mode: params.mode ?? "auto",
						command: params.command,
						timeoutSec: params.timeoutSec ?? 30,
					},
					signal,
				);
				return {
					content: [{ type: "text", text: result.markdown }],
					details: result.details,
					...(result.passed ? {} : { isError: true }),
				};
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text", text: `Code verification failed: ${msg}` }],
					details: { path: params.path ?? ".", mode: params.mode ?? "auto", passed: false, error: msg },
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

// ---------------------------------------------------------------------------
// Visual Self-Inspection (`inspect_visual`) — Zero-Dep Headless Chromium CDP
// ---------------------------------------------------------------------------

interface VisualAction {
	type: "click" | "fill" | "wait" | "assert";
	selector?: string;
	value?: string;
	ms?: number;
	expression?: string;
	label?: string;
}

interface InspectVisualParams {
	target: string;
	viewport?: "desktop" | "tablet" | "mobile";
	width?: number;
	height?: number;
	waitMs?: number;
	fullPage?: boolean;
	actions?: VisualAction[];
}

interface BrowserAuditResult {
	url: string;
	title: string;
	viewport: { width: number; height: number };
	consoleErrors: string[];
	consoleWarnings: string[];
	runtimeExceptions: string[];
	failedRequests: string[];
	actionResults: Array<{ step: string; passed: boolean; detail: string }>;
	domMetrics: {
		textLength: number;
		svgCount: number;
		canvasCount: number;
		imgCount: number;
		brokenImages: number;
		scrollWidth: number;
		innerWidth: number;
		scrollHeight: number;
		innerHeight: number;
		hasHorizontalOverflow: boolean;
		isVisuallyEmpty: boolean;
	};
	screenshotBase64?: string;
}

const STATIC_MIME_TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".htm": "text/html; charset=utf-8",
	".svg": "image/svg+xml; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".ico": "image/x-icon",
	".woff2": "font/woff2",
	".wasm": "application/wasm",
	".txt": "text/plain; charset=utf-8",
};

function findHeadlessBrowserExecutable(): string | null {
	const envPath = (process.env.STUDIO_BROWSER_PATH || "").trim();
	if (envPath && fs.existsSync(envPath)) return envPath;

	const candidates =
		process.platform === "win32"
			? [
					"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
					"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
					"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
					"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
				]
			: process.platform === "darwin"
				? [
						"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
						"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
						"/Applications/Chromium.app/Contents/MacOS/Chromium",
					]
				: [
						"/usr/bin/google-chrome",
						"/usr/bin/google-chrome-stable",
						"/usr/bin/chromium",
						"/usr/bin/chromium-browser",
						"/usr/bin/microsoft-edge",
					];

	for (const candidate of candidates) {
		if (fs.existsSync(candidate)) return candidate;
	}
	return null;
}

function resolveViewport(params: Pick<InspectVisualParams, "viewport" | "width" | "height">): {
	width: number;
	height: number;
	mobile: boolean;
} {
	const preset = params.viewport || "desktop";
	const defaults =
		preset === "mobile"
			? { width: 390, height: 844, mobile: true }
			: preset === "tablet"
				? { width: 768, height: 1024, mobile: false }
				: { width: 1280, height: 800, mobile: false };
	return {
		width: Math.max(320, Math.min(1920, Math.round(params.width ?? defaults.width))),
		height: Math.max(320, Math.min(1600, Math.round(params.height ?? defaults.height))),
		mobile: preset === "mobile",
	};
}

async function startTempStaticServer(
	rootDir: string,
	svgWrapperRelPath?: string,
): Promise<{ server: http.Server; baseUrl: string }> {
	const absRoot = path.resolve(rootDir);
	const server = http.createServer((req, res) => {
		try {
			const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
			if (reqUrl.pathname === "/favicon.ico") {
				const favPath = path.resolve(absRoot, "favicon.ico");
				if (!fs.existsSync(favPath)) {
					res.writeHead(204);
					res.end();
					return;
				}
			}
			if (svgWrapperRelPath && reqUrl.pathname === "/__svg_preview__.html") {
				const encodedSvgPath = encodeURI(`/${svgWrapperRelPath.replace(/\\/g, "/")}`);
				const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:16px;background:#f7f5f0;display:flex;align-items:center;justify-content:center;min-height:100vh;box-sizing:border-box}img,svg{max-width:100%;max-height:calc(100vh - 32px);display:block}</style></head><body><img id="svg-preview" src="${encodedSvgPath}" alt="SVG preview"/></body></html>`;
				res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
				res.end(html);
				return;
			}
			const relPath = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, "");
			const targetPath = path.resolve(absRoot, relPath);
			const relCheck = path.relative(absRoot, targetPath);
			if (relCheck === ".." || relCheck.startsWith(`..${path.sep}`) || path.isAbsolute(relCheck)) {
				res.writeHead(403, { "Content-Type": "text/plain" });
				res.end("Forbidden");
				return;
			}
			if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
				res.writeHead(404, { "Content-Type": "text/plain" });
				res.end("Not found");
				return;
			}
			const ext = path.extname(targetPath).toLowerCase();
			res.writeHead(200, { "Content-Type": STATIC_MIME_TYPES[ext] || "application/octet-stream" });
			fs.createReadStream(targetPath).pipe(res);
		} catch (err) {
			res.writeHead(500, { "Content-Type": "text/plain" });
			res.end(String(err));
		}
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const addr = server.address();
	if (!addr || typeof addr === "string") {
		server.close();
		throw new Error("Failed to bind temporary static inspection server.");
	}
	return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

class MiniCdpClient {
	private ws: WebSocket;
	private nextId = 1;
	private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
	private eventHandlers = new Map<string, Set<(params: any) => void>>();

	private constructor(ws: WebSocket) {
		this.ws = ws;
		ws.addEventListener("message", (ev) => {
			try {
				const msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
				if (typeof msg.id === "number") {
					const entry = this.pending.get(msg.id);
					if (entry) {
						clearTimeout(entry.timer);
						this.pending.delete(msg.id);
						if (msg.error) {
							entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
						} else {
							entry.resolve(msg.result);
						}
					}
				} else if (typeof msg.method === "string") {
					const set = this.eventHandlers.get(msg.method);
					if (set) {
						for (const fn of set) {
							try {
								fn(msg.params);
							} catch {
								// ignore listener error
							}
						}
					}
				}
			} catch {
				// ignore malformed frame
			}
		});
		ws.addEventListener("close", () => {
			for (const [, entry] of this.pending) {
				clearTimeout(entry.timer);
				entry.reject(new Error("CDP WebSocket closed"));
			}
			this.pending.clear();
		});
	}

	static async connect(wsUrl: string, timeoutMs = 8000): Promise<MiniCdpClient> {
		const WS = globalThis.WebSocket;
		if (typeof WS !== "function") {
			throw new Error("Node WebSocket API is unavailable (requires Node 22+).");
		}
		const ws = new WS(wsUrl);
		await new Promise<void>((resolve, reject) => {
			const t = setTimeout(() => reject(new Error("Timed out connecting to browser CDP WebSocket")), timeoutMs);
			ws.addEventListener("open", () => {
				clearTimeout(t);
				resolve();
			});
			ws.addEventListener("error", () => {
				clearTimeout(t);
				reject(new Error("Failed to connect to browser CDP WebSocket"));
			});
		});
		return new MiniCdpClient(ws);
	}

	on(method: string, handler: (params: any) => void): () => void {
		let set = this.eventHandlers.get(method);
		if (!set) {
			set = new Set();
			this.eventHandlers.set(method, set);
		}
		set.add(handler);
		return () => set?.delete(handler);
	}

	send(method: string, params: Record<string, unknown> = {}, timeoutMs = 12000): Promise<any> {
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
			}, timeoutMs);
			this.pending.set(id, { resolve, reject, timer });
			this.ws.send(JSON.stringify({ id, method, params }));
		});
	}

	close(): void {
		try {
			this.ws.close();
		} catch {
			// ignore
		}
	}
}

async function runHeadlessBrowserAudit(
	url: string,
	options: {
		width: number;
		height: number;
		mobile: boolean;
		waitMs: number;
		fullPage: boolean;
		captureScreenshot: boolean;
		actions: VisualAction[];
	},
	signal?: AbortSignal,
): Promise<BrowserAuditResult> {
	const browserExe = findHeadlessBrowserExecutable();
	if (!browserExe) {
		throw new Error("No Chromium/Edge/Chrome executable found. Set STUDIO_BROWSER_PATH to enable headless visual inspection.");
	}

	const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "strata-inspect-"));
	const args = [
		"--headless=new",
		"--disable-gpu",
		"--no-first-run",
		"--no-default-browser-check",
		"--disable-background-networking",
		"--disable-extensions",
		"--disable-sync",
		"--mute-audio",
		"--hide-scrollbars",
		"--remote-debugging-port=0",
		`--user-data-dir=${userDataDir}`,
		`--window-size=${options.width},${options.height}`,
		"about:blank",
	];

	const proc = spawn(browserExe, args, {
		stdio: ["ignore", "pipe", "pipe"],
		windowsHide: true,
	});

	let cdp: MiniCdpClient | null = null;
	const cleanup = async () => {
		cdp?.close();
		if (proc.exitCode === null && !proc.killed) {
			try {
				proc.kill("SIGKILL");
			} catch {
				// ignore
			}
			if (process.platform === "win32" && proc.pid) {
				try {
					spawn("taskkill", ["/T", "/F", "/PID", String(proc.pid)], { stdio: "ignore", windowsHide: true });
				} catch {
					// ignore
				}
			}
		}
		await new Promise((r) => setTimeout(r, 120));
		try {
			await fsp.rm(userDataDir, { recursive: true, force: true });
		} catch {
			// ignore temp dir cleanup failure
		}
	};

	const onAbort = () => {
		void cleanup();
	};
	signal?.addEventListener("abort", onAbort, { once: true });

	try {
		// Wait for DevTools listening port from browser stderr
		const debugPort = await new Promise<number>((resolve, reject) => {
			let stderrBuf = "";
			const timer = setTimeout(() => {
				reject(new Error(`Headless browser did not open DevTools port within 10s. stderr: ${stderrBuf.slice(-400)}`));
			}, 10000);
			const onData = (chunk: Buffer) => {
				stderrBuf += chunk.toString("utf8");
				const m = stderrBuf.match(/DevTools listening on ws:\/\/(?:127\.0\.0\.1|\[::1\]|localhost):(\d+)\//i);
				if (m) {
					clearTimeout(timer);
					resolve(Number.parseInt(m[1], 10));
				}
			};
			proc.stderr?.on("data", onData);
			proc.once("exit", (code) => {
				clearTimeout(timer);
				reject(new Error(`Headless browser exited early (code=${code}). ${stderrBuf.slice(-300)}`));
			});
		});

		// Locate page target WebSocket URL
		let pageWsUrl = "";
		for (let attempt = 0; attempt < 20; attempt++) {
			try {
				const listRes = await fetch(`http://127.0.0.1:${debugPort}/json/list`, {
					signal: createTimeoutSignal(2500, signal),
				});
				const targets = (await listRes.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
				const pageTarget = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
				if (pageTarget?.webSocketDebuggerUrl) {
					pageWsUrl = pageTarget.webSocketDebuggerUrl;
					break;
				}
			} catch {
				// retry shortly
			}
			await new Promise((r) => setTimeout(r, 120));
		}
		if (!pageWsUrl) {
			throw new Error("Could not find page WebSocket target on headless browser.");
		}

		cdp = await MiniCdpClient.connect(pageWsUrl, 8000);
		await cdp.send("Page.enable");
		await cdp.send("Runtime.enable");
		await cdp.send("Log.enable");
		await cdp.send("Network.enable");
		await cdp.send("Emulation.setDeviceMetricsOverride", {
			width: options.width,
			height: options.height,
			deviceScaleFactor: 1,
			mobile: options.mobile,
		});

		const consoleErrors: string[] = [];
		const consoleWarnings: string[] = [];
		const runtimeExceptions: string[] = [];
		const failedRequests: string[] = [];
		const requestUrls = new Map<string, string>();

		cdp.on("Network.requestWillBeSent", (p) => {
			if (p?.requestId && p?.request?.url) requestUrls.set(p.requestId, p.request.url);
		});
		cdp.on("Network.loadingFailed", (p) => {
			if (p?.canceled) return;
			const reqUrl = requestUrls.get(p?.requestId) || "unknown";
			failedRequests.push(`${reqUrl} (${p?.errorText || "failed"})`);
		});
		cdp.on("Network.responseReceived", (p) => {
			const status = p?.response?.status;
			const respUrl = String(p?.response?.url || "");
			if (typeof status === "number" && status >= 400 && !/\/favicon\.ico(?:\?|$)/i.test(respUrl)) {
				failedRequests.push(`HTTP ${status}: ${respUrl || "unknown"}`);
			}
		});
		cdp.on("Runtime.exceptionThrown", (p) => {
			const d = p?.exceptionDetails;
			const msg = d?.exception?.description || d?.text || "Uncaught exception";
			const loc = d?.url ? ` (${d.url}:${(d.lineNumber ?? 0) + 1})` : "";
			runtimeExceptions.push(`${String(msg).slice(0, 300)}${loc}`);
		});
		cdp.on("Runtime.consoleAPICalled", (p) => {
			const type = p?.type;
			if (type !== "error" && type !== "warning") return;
			const text = Array.isArray(p?.args)
				? p.args.map((a: any) => a?.value ?? a?.description ?? "").join(" ").trim()
				: "";
			if (!text) return;
			if (type === "error") consoleErrors.push(text.slice(0, 300));
			else consoleWarnings.push(text.slice(0, 220));
		});
		cdp.on("Log.entryAdded", (p) => {
			const entry = p?.entry;
			if (entry?.level === "error" && entry?.text) {
				consoleErrors.push(String(entry.text).slice(0, 300));
			}
		});

		let loadResolve: (() => void) | null = null;
		const loadPromise = new Promise<void>((resolve) => {
			loadResolve = resolve;
		});
		const unsubLoad = cdp.on("Page.loadEventFired", () => loadResolve?.());

		await cdp.send("Page.navigate", { url });
		await Promise.race([loadPromise, new Promise((r) => setTimeout(r, 8000))]);
		unsubLoad();

		if (options.waitMs > 0) {
			await new Promise((r) => setTimeout(r, options.waitMs));
		}

		// Execute optional interactive smoke test actions
		const actionResults: Array<{ step: string; passed: boolean; detail: string }> = [];
		for (const act of options.actions) {
			const stepLabel = act.label || `${act.type}${act.selector ? `(${act.selector})` : ""}`;
			if (act.type === "wait") {
				const ms = Math.max(0, Math.min(5000, Math.round(act.ms ?? 300)));
				await new Promise((r) => setTimeout(r, ms));
				actionResults.push({ step: stepLabel, passed: true, detail: `waited ${ms}ms` });
			} else if (act.type === "click") {
				const sel = JSON.stringify(act.selector || "");
				const evalRes = await cdp.send("Runtime.evaluate", {
					expression: `(() => {
						const el = document.querySelector(${sel});
						if (!el) return { ok: false, detail: "Element not found" };
						el.scrollIntoView({ block: "center" });
						el.click();
						return { ok: true, detail: "Clicked <" + el.tagName.toLowerCase() + ">" };
					})()`,
					returnByValue: true,
				});
				const val = evalRes?.result?.value || { ok: false, detail: "Evaluation failed" };
				actionResults.push({ step: stepLabel, passed: Boolean(val.ok), detail: String(val.detail || "") });
				await new Promise((r) => setTimeout(r, 150));
			} else if (act.type === "fill") {
				const sel = JSON.stringify(act.selector || "");
				const fillVal = JSON.stringify(act.value ?? "");
				const evalRes = await cdp.send("Runtime.evaluate", {
					expression: `(() => {
						const el = document.querySelector(${sel});
						if (!el) return { ok: false, detail: "Element not found" };
						el.focus();
						el.value = ${fillVal};
						el.dispatchEvent(new Event("input", { bubbles: true }));
						el.dispatchEvent(new Event("change", { bubbles: true }));
						return { ok: true, detail: "Filled " + String(${fillVal}).length + " chars" };
					})()`,
					returnByValue: true,
				});
				const val = evalRes?.result?.value || { ok: false, detail: "Evaluation failed" };
				actionResults.push({ step: stepLabel, passed: Boolean(val.ok), detail: String(val.detail || "") });
				await new Promise((r) => setTimeout(r, 120));
			} else if (act.type === "assert") {
				const expr = String(act.expression || "false");
				const evalRes = await cdp.send("Runtime.evaluate", {
					expression: `(() => { try { const v = (${expr}); return { ok: Boolean(v), detail: "value=" + JSON.stringify(v) }; } catch (e) { return { ok: false, detail: String(e) }; } })()`,
					returnByValue: true,
				});
				const val = evalRes?.result?.value || { ok: false, detail: "Evaluation failed" };
				actionResults.push({ step: stepLabel, passed: Boolean(val.ok), detail: String(val.detail || "") });
			}
		}

		// DOM & layout health check
		const metricsEval = await cdp.send("Runtime.evaluate", {
			expression: `(() => {
				const textLength = (document.body?.innerText || "").trim().length;
				const svgCount = document.querySelectorAll("svg").length;
				const canvasCount = document.querySelectorAll("canvas").length;
				const imgs = Array.from(document.querySelectorAll("img"));
				const brokenImages = imgs.filter((i) => i.complete && i.naturalWidth === 0).length;
				const docEl = document.documentElement;
				const scrollWidth = Math.max(docEl?.scrollWidth || 0, document.body?.scrollWidth || 0);
				const innerWidth = window.innerWidth || ${options.width};
				const scrollHeight = Math.max(docEl?.scrollHeight || 0, document.body?.scrollHeight || 0);
				const innerHeight = window.innerHeight || ${options.height};
				return {
					title: document.title || "",
					textLength,
					svgCount,
					canvasCount,
					imgCount: imgs.length,
					brokenImages,
					scrollWidth,
					innerWidth,
					scrollHeight,
					innerHeight,
					hasHorizontalOverflow: scrollWidth > innerWidth + 2,
					isVisuallyEmpty: textLength === 0 && svgCount === 0 && canvasCount === 0 && imgs.length === 0,
				};
			})()`,
			returnByValue: true,
		});
		const mVal = metricsEval?.result?.value || {};
		const domMetrics = {
			textLength: Number(mVal.textLength || 0),
			svgCount: Number(mVal.svgCount || 0),
			canvasCount: Number(mVal.canvasCount || 0),
			imgCount: Number(mVal.imgCount || 0),
			brokenImages: Number(mVal.brokenImages || 0),
			scrollWidth: Number(mVal.scrollWidth || options.width),
			innerWidth: Number(mVal.innerWidth || options.width),
			scrollHeight: Number(mVal.scrollHeight || options.height),
			innerHeight: Number(mVal.innerHeight || options.height),
			hasHorizontalOverflow: Boolean(mVal.hasHorizontalOverflow),
			isVisuallyEmpty: Boolean(mVal.isVisuallyEmpty),
		};

		let screenshotBase64: string | undefined;
		if (options.captureScreenshot) {
			const shot = await cdp.send("Page.captureScreenshot", {
				format: "jpeg",
				quality: 84,
				fromSurface: true,
				...(options.fullPage ? { captureBeyondViewport: true } : {}),
			});
			screenshotBase64 = typeof shot?.data === "string" ? shot.data : undefined;
		}

		return {
			url,
			title: String(mVal.title || ""),
			viewport: { width: options.width, height: options.height },
			consoleErrors: Array.from(new Set(consoleErrors)).slice(0, 15),
			consoleWarnings: Array.from(new Set(consoleWarnings)).slice(0, 10),
			runtimeExceptions: Array.from(new Set(runtimeExceptions)).slice(0, 15),
			failedRequests: Array.from(new Set(failedRequests)).slice(0, 15),
			actionResults,
			domMetrics,
			screenshotBase64,
		};
	} finally {
		signal?.removeEventListener("abort", onAbort);
		await cleanup();
	}
}

async function prepareDirectImageForVision(absPath: string, signal?: AbortSignal): Promise<{ base64: string; mimeType: string; width?: number; height?: number; bytes: number }> {
	const ext = path.extname(absPath).toLowerCase();
	const rawBuf = await fsp.readFile(absPath);
	// If image is small JPEG/PNG (< 450 KB), send directly; otherwise use PIL to downscale to <=1280px JPEG for crisp fast Qwen4 VL encoding
	if (rawBuf.length <= 450 * 1024 && (ext === ".jpg" || ext === ".jpeg" || ext === ".png" || ext === ".webp")) {
		const mimeType = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
		return { base64: rawBuf.toString("base64"), mimeType, bytes: rawBuf.length };
	}

	const pyScript = `
import base64, io, json, sys
from PIL import Image
im = Image.open(sys.argv[1]).convert("RGB")
w, h = im.size
im.thumbnail((1280, 1280), Image.Resampling.LANCZOS)
buf = io.BytesIO()
im.save(buf, format="JPEG", quality=84, optimize=True)
data = buf.getvalue()
print(json.dumps({"w": w, "h": h, "bytes": len(data), "b64": base64.b64encode(data).decode("ascii")}))
`;
	const res = await execProcess("python", ["-c", pyScript, absPath], path.dirname(absPath), 12000, signal);
	if (res.exitCode === 0 && res.stdout.trim()) {
		try {
			const parsed = JSON.parse(res.stdout.trim());
			return {
				base64: parsed.b64,
				mimeType: "image/jpeg",
				width: parsed.w,
				height: parsed.h,
				bytes: parsed.bytes,
			};
		} catch {
			// fallback to raw
		}
	}
	const mimeType = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
	return { base64: rawBuf.toString("base64"), mimeType, bytes: rawBuf.length };
}

export async function runInspectVisual(
	cwd: string,
	params: InspectVisualParams,
	signal?: AbortSignal,
): Promise<{
	markdown: string;
	imageBase64?: string;
	imageMimeType?: string;
	details: Record<string, unknown>;
}> {
	const rawTarget = String(params.target || "").trim();
	if (!rawTarget) {
		throw new Error("target is required (local .html/.svg/.png/.jpg/.webp path or http://127.0.0.1:PORT URL).");
	}

	// Case 1: Local loopback URL
	const isUrl = /^https?:\/\//i.test(rawTarget);
	if (isUrl) {
		const parsed = new URL(rawTarget);
		if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
			throw new Error(`For safety, inspect_visual URLs must point to localhost or 127.0.0.1 (got ${parsed.hostname}).`);
		}
		const vp = resolveViewport(params);
		const audit = await runHeadlessBrowserAudit(
			rawTarget,
			{
				width: vp.width,
				height: vp.height,
				mobile: vp.mobile,
				waitMs: Math.max(0, Math.min(8000, Math.round(params.waitMs ?? 600))),
				fullPage: Boolean(params.fullPage),
				captureScreenshot: true,
				actions: Array.isArray(params.actions) ? params.actions : [],
			},
			signal,
		);
		return await finalizeBrowserInspectResult(cwd, rawTarget, audit);
	}

	// Case 2: Local workspace file
	const absPath = resolveSafeSubpath(cwd, rawTarget);
	if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
		throw new Error(`File not found in workspace: ${rawTarget}`);
	}
	const ext = path.extname(absPath).toLowerCase();

	// Case 2A: Raster image (.png, .jpg, .jpeg, .webp) — feed straight to Qwen4 Vision!
	if ([".png", ".jpg", ".jpeg", ".webp"].includes(ext)) {
		const img = await prepareDirectImageForVision(absPath, signal);
		const relPath = path.relative(path.resolve(cwd), absPath).replace(/\\/g, "/");
		const dimNote = img.width && img.height ? `${img.width}×${img.height} px` : "image loaded";
		const md = [
			`# Visual Inspection: \`${relPath}\``,
			`- **Type:** Direct image (${dimNote}, ${formatBytes(img.bytes)})`,
			`- **Vision Input:** Attached below — inspect carefully for clipped text, overlapping labels, contrast, alignment, or visual bugs before declaring done.`,
		].join("\n");
		return {
			markdown: md,
			imageBase64: img.base64,
			imageMimeType: img.mimeType,
			details: {
				target: relPath,
				kind: "image",
				screenshotPath: relPath,
				bytes: img.bytes,
				passed: true,
			},
		};
	}

	// Case 2B: HTML or SVG file — render via temporary localhost server + headless Chromium CDP!
	if (![".html", ".htm", ".svg"].includes(ext)) {
		throw new Error(`Unsupported visual file type "${ext}". Supported: .html, .htm, .svg, .png, .jpg, .webp, or http://127.0.0.1:PORT URL.`);
	}

	const relPath = path.relative(path.resolve(cwd), absPath).replace(/\\/g, "/");
	const vp = resolveViewport(params);
	const { server, baseUrl } = await startTempStaticServer(cwd, ext === ".svg" ? relPath : undefined);
	try {
		const targetUrl =
			ext === ".svg" ? `${baseUrl}/__svg_preview__.html` : `${baseUrl}/${encodeURI(relPath)}`;
		const audit = await runHeadlessBrowserAudit(
			targetUrl,
			{
				width: vp.width,
				height: vp.height,
				mobile: vp.mobile,
				waitMs: Math.max(0, Math.min(8000, Math.round(params.waitMs ?? 600))),
				fullPage: Boolean(params.fullPage),
				captureScreenshot: true,
				actions: Array.isArray(params.actions) ? params.actions : [],
			},
			signal,
		);
		return await finalizeBrowserInspectResult(cwd, relPath, audit);
	} finally {
		server.close();
	}
}

async function finalizeBrowserInspectResult(
	cwd: string,
	targetLabel: string,
	audit: BrowserAuditResult,
): Promise<{
	markdown: string;
	imageBase64?: string;
	imageMimeType?: string;
	details: Record<string, unknown>;
}> {
	let savedRelPath = "";
	if (audit.screenshotBase64) {
		const artifactsDir = path.join(path.resolve(cwd), "artifacts");
		await fsp.mkdir(artifactsDir, { recursive: true });
		const slug = targetLabel
			.replace(/[^a-zA-Z0-9_-]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 36) || "page";
		const fileName = `inspect-${slug}-${Date.now().toString(36)}.jpg`;
		const absOut = path.join(artifactsDir, fileName);
		await fsp.writeFile(absOut, Buffer.from(audit.screenshotBase64, "base64"));
		savedRelPath = `artifacts/${fileName}`;
	}

	const failedActions = audit.actionResults.filter((a) => !a.passed);
	const passed =
		audit.runtimeExceptions.length === 0 &&
		audit.consoleErrors.length === 0 &&
		audit.domMetrics.brokenImages === 0 &&
		!audit.domMetrics.isVisuallyEmpty &&
		failedActions.length === 0;

	const lines = [
		`# Visual Inspection: \`${targetLabel}\` — ${passed ? "PASS" : "ISSUES FOUND"}`,
		`- **Viewport:** ${audit.viewport.width}×${audit.viewport.height} · **Title:** ${audit.title || "(untitled)"}`,
		`- **Runtime / Console:** ${audit.runtimeExceptions.length} uncaught exceptions · ${audit.consoleErrors.length} console errors · ${audit.consoleWarnings.length} warnings · ${audit.failedRequests.length} failed requests`,
		`- **DOM & Layout:** ${audit.domMetrics.textLength} text chars · ${audit.domMetrics.svgCount} SVG · ${audit.domMetrics.canvasCount} Canvas · ${audit.domMetrics.imgCount} img (${audit.domMetrics.brokenImages} broken) · Horizontal overflow: ${audit.domMetrics.hasHorizontalOverflow ? `YES (${audit.domMetrics.scrollWidth}px > ${audit.domMetrics.innerWidth}px)` : "No"}`,
	];
	if (savedRelPath) {
		lines.push(`- **Captured Screenshot:** \`${savedRelPath}\` (attached to your Vision input below — inspect by eye!)`);
	}
	if (audit.domMetrics.isVisuallyEmpty) {
		lines.push(`- **WARNING:** Rendered page appears visually empty (0 text, 0 SVG, 0 Canvas, 0 images).`);
	}
	if (audit.runtimeExceptions.length > 0) {
		lines.push("", "## Uncaught JS Exceptions", ...audit.runtimeExceptions.map((e) => `- \`${e}\``));
	}
	if (audit.consoleErrors.length > 0) {
		lines.push("", "## Console Errors", ...audit.consoleErrors.map((e) => `- \`${e}\``));
	}
	if (audit.failedRequests.length > 0) {
		lines.push("", "## Failed Requests", ...audit.failedRequests.map((e) => `- \`${e}\``));
	}
	if (audit.actionResults.length > 0) {
		lines.push(
			"",
			"## Interactive Action Checks",
			...audit.actionResults.map((a) => `- [${a.passed ? "PASS" : "FAIL"}] **${a.step}** — ${a.detail}`),
		);
	}

	return {
		markdown: lines.join("\n"),
		imageBase64: audit.screenshotBase64,
		imageMimeType: audit.screenshotBase64 ? "image/jpeg" : undefined,
		details: {
			target: targetLabel,
			viewport: `${audit.viewport.width}x${audit.viewport.height}`,
			screenshotPath: savedRelPath,
			passed,
			exceptionCount: audit.runtimeExceptions.length,
			consoleErrorCount: audit.consoleErrors.length,
			failedRequestCount: audit.failedRequests.length,
			hasHorizontalOverflow: audit.domMetrics.hasHorizontalOverflow,
			brokenImages: audit.domMetrics.brokenImages,
			actionResults: audit.actionResults,
		},
	};
}

// ---------------------------------------------------------------------------
// Automated Code Verification & Test Runner (`verify_code`)
// ---------------------------------------------------------------------------

interface VerifyCodeParams {
	path: string;
	mode: "auto" | "syntax" | "pytest" | "node-test" | "npm-test" | "html-smoke" | "json" | "custom";
	command?: string;
	timeoutSec: number;
}

interface VerifyCheckEntry {
	name: string;
	passed: boolean;
	exitCode: number;
	durationMs: number;
	output: string;
}

async function execProcess(
	command: string,
	args: string[],
	cwd: string,
	timeoutMs: number,
	signal?: AbortSignal,
): Promise<{ exitCode: number; stdout: string; stderr: string; durationMs: number }> {
	const started = Date.now();
	return await new Promise((resolve, reject) => {
		const proc = spawn(command, args, {
			cwd,
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true,
		});
		let stdout = "";
		let stderr = "";
		let finished = false;
		const finish = (code: number) => {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			resolve({ exitCode: code, stdout, stderr, durationMs: Date.now() - started });
		};
		const killProc = () => {
			try {
				proc.kill("SIGKILL");
			} catch {
				// ignore
			}
		};
		const onAbort = () => {
			killProc();
			finish(130);
		};
		const timer = setTimeout(() => {
			killProc();
			stderr += `\n[verify_code] Timed out after ${Math.round(timeoutMs / 1000)}s.`;
			finish(124);
		}, timeoutMs);

		signal?.addEventListener("abort", onAbort, { once: true });
		proc.stdout?.on("data", (d: Buffer) => {
			if (stdout.length < 32000) stdout += d.toString("utf8");
		});
		proc.stderr?.on("data", (d: Buffer) => {
			if (stderr.length < 32000) stderr += d.toString("utf8");
		});
		proc.once("error", (err) => {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			reject(err);
		});
		proc.once("close", (code) => finish(typeof code === "number" ? code : 1));
	});
}

function collectFilesByExt(rootDir: string, exts: Set<string>, limit = 40): string[] {
	const found: string[] = [];
	const skip = new Set(["node_modules", ".git", "__pycache__", ".venv", "venv", "dist", "build"]);
	const walk = (dir: string, depth: number) => {
		if (depth > 4 || found.length >= limit) return;
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const ent of entries) {
			if (found.length >= limit) break;
			if (ent.isDirectory()) {
				if (!skip.has(ent.name)) walk(path.join(dir, ent.name), depth + 1);
			} else if (ent.isFile() && exts.has(path.extname(ent.name).toLowerCase())) {
				found.push(path.join(dir, ent.name));
			}
		}
	};
	walk(rootDir, 0);
	return found;
}

export async function runVerifyCode(
	cwd: string,
	params: VerifyCodeParams,
	signal?: AbortSignal,
): Promise<{
	passed: boolean;
	markdown: string;
	details: Record<string, unknown>;
}> {
	const timeoutMs = Math.max(2000, Math.min(120000, Math.round(params.timeoutSec * 1000)));
	const absTarget = resolveSafeSubpath(cwd, params.path || ".");
	const relTarget = path.relative(path.resolve(cwd), absTarget).replace(/\\/g, "/") || ".";
	const checks: VerifyCheckEntry[] = [];

	// Custom shell test command
	if (params.mode === "custom") {
		const cmd = String(params.command || "").trim();
		if (!cmd) throw new Error('mode="custom" requires a non-empty command.');
		const runDir = fs.existsSync(absTarget) && fs.statSync(absTarget).isDirectory() ? absTarget : path.resolve(cwd);
		const res =
			process.platform === "win32"
				? await execProcess("cmd.exe", ["/d", "/s", "/c", cmd], runDir, timeoutMs, signal)
				: await execProcess("/bin/sh", ["-lc", cmd], runDir, timeoutMs, signal);
		checks.push({
			name: `custom: ${cmd}`,
			passed: res.exitCode === 0,
			exitCode: res.exitCode,
			durationMs: res.durationMs,
			output: [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n"),
		});
	} else {
		if (!fs.existsSync(absTarget)) {
			throw new Error(`Target not found in workspace: ${params.path}`);
		}
		const stat = fs.statSync(absTarget);
		const isFile = stat.isFile();
		const ext = isFile ? path.extname(absTarget).toLowerCase() : "";

		// JSON validation
		if (params.mode === "json" || (params.mode === "auto" && ext === ".json")) {
			const started = Date.now();
			try {
				const raw = await fsp.readFile(absTarget, "utf8");
				const parsed = JSON.parse(raw);
				const summary = Array.isArray(parsed)
					? `Valid JSON array (${parsed.length} items)`
					: parsed && typeof parsed === "object"
						? `Valid JSON object (${Object.keys(parsed).length} keys)`
						: `Valid JSON (${typeof parsed})`;
				checks.push({ name: `JSON parse (${relTarget})`, passed: true, exitCode: 0, durationMs: Date.now() - started, output: summary });
			} catch (err) {
				checks.push({
					name: `JSON parse (${relTarget})`,
					passed: false,
					exitCode: 1,
					durationMs: Date.now() - started,
					output: err instanceof Error ? err.message : String(err),
				});
			}
		}

		// HTML / SVG headless smoke check
		if (params.mode === "html-smoke" || (params.mode === "auto" && [".html", ".htm", ".svg"].includes(ext))) {
			const started = Date.now();
			const { server, baseUrl } = await startTempStaticServer(cwd, ext === ".svg" ? relTarget : undefined);
			try {
				const targetUrl = ext === ".svg" ? `${baseUrl}/__svg_preview__.html` : `${baseUrl}/${encodeURI(relTarget)}`;
				const audit = await runHeadlessBrowserAudit(
					targetUrl,
					{
						width: 1280,
						height: 800,
						mobile: false,
						waitMs: 500,
						fullPage: false,
						captureScreenshot: false,
						actions: [],
					},
					signal,
				);
				const ok =
					audit.runtimeExceptions.length === 0 &&
					audit.consoleErrors.length === 0 &&
					audit.domMetrics.brokenImages === 0 &&
					!audit.domMetrics.isVisuallyEmpty;
				const notes = [
					`Exceptions: ${audit.runtimeExceptions.length}, Console errors: ${audit.consoleErrors.length}, Broken images: ${audit.domMetrics.brokenImages}, Overflow: ${audit.domMetrics.hasHorizontalOverflow ? "YES" : "No"}`,
					...audit.runtimeExceptions.map((e) => `EXCEPTION: ${e}`),
					...audit.consoleErrors.map((e) => `CONSOLE ERROR: ${e}`),
					`Tip: Call inspect_visual("${relTarget}") to visually inspect the rendered pixels.`,
				].join("\n");
				checks.push({
					name: `HTML/SVG headless smoke (${relTarget})`,
					passed: ok,
					exitCode: ok ? 0 : 1,
					durationMs: Date.now() - started,
					output: notes,
				});
			} finally {
				server.close();
			}
		}

		// Python syntax + pytest
		const pyFiles = isFile
			? ext === ".py"
				? [absTarget]
				: []
			: collectFilesByExt(absTarget, new Set([".py"]), 40);
		if (params.mode === "pytest" || ((params.mode === "auto" || params.mode === "syntax") && pyFiles.length > 0)) {
			if (pyFiles.length > 0) {
				const res = await execProcess("python", ["-m", "py_compile", ...pyFiles], path.resolve(cwd), timeoutMs, signal);
				checks.push({
					name: `python py_compile (${pyFiles.length} file${pyFiles.length === 1 ? "" : "s"})`,
					passed: res.exitCode === 0,
					exitCode: res.exitCode,
					durationMs: res.durationMs,
					output: [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n") || "Syntax OK",
				});
			}
			const hasPyTests =
				params.mode === "pytest" ||
				pyFiles.some((f) => /(?:^|[\\/])(?:test_[^\\/]+\.py|[^\\/]+_test\.py)$/i.test(f));
			if (hasPyTests && params.mode !== "syntax") {
				const pytestArgs = isFile ? ["-m", "pytest", "-q", "--tb=short", absTarget] : ["-m", "pytest", "-q", "--tb=short", absTarget];
				const res = await execProcess("python", pytestArgs, path.resolve(cwd), timeoutMs, signal);
				checks.push({
					name: `pytest (${relTarget})`,
					passed: res.exitCode === 0,
					exitCode: res.exitCode,
					durationMs: res.durationMs,
					output: [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n"),
				});
			}
		}

		// JavaScript / Node syntax + node --test / npm test
		const jsFiles = isFile
			? [".js", ".mjs", ".cjs"].includes(ext)
				? [absTarget]
				: []
			: collectFilesByExt(absTarget, new Set([".js", ".mjs", ".cjs"]), 30);
		if (
			params.mode === "node-test" ||
			params.mode === "npm-test" ||
			((params.mode === "auto" || params.mode === "syntax") && jsFiles.length > 0)
		) {
			if (jsFiles.length > 0 && params.mode !== "npm-test") {
				const started = Date.now();
				const errors: string[] = [];
				for (const jf of jsFiles) {
					const r = await execProcess("node", ["--check", jf], path.resolve(cwd), Math.min(timeoutMs, 10000), signal);
					if (r.exitCode !== 0) {
						errors.push(`${path.relative(path.resolve(cwd), jf)}: ${(r.stderr || r.stdout).trim()}`);
					}
				}
				checks.push({
					name: `node --check (${jsFiles.length} file${jsFiles.length === 1 ? "" : "s"})`,
					passed: errors.length === 0,
					exitCode: errors.length === 0 ? 0 : 1,
					durationMs: Date.now() - started,
					output: errors.length === 0 ? "Syntax OK" : errors.join("\n"),
				});
			}

			const nodeTestFiles = jsFiles.filter((f) => /\.test\.(?:js|mjs|cjs)$/i.test(f));
			if ((params.mode === "node-test" || (params.mode === "auto" && nodeTestFiles.length > 0)) && params.mode !== "syntax") {
				const testTargets = nodeTestFiles.length > 0 ? nodeTestFiles : [absTarget];
				const res = await execProcess("node", ["--test", ...testTargets], path.resolve(cwd), timeoutMs, signal);
				checks.push({
					name: `node --test (${testTargets.length} file${testTargets.length === 1 ? "" : "s"})`,
					passed: res.exitCode === 0,
					exitCode: res.exitCode,
					durationMs: res.durationMs,
					output: [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n"),
				});
			}

			if (params.mode === "npm-test") {
				const pkgDir = isFile ? path.dirname(absTarget) : absTarget;
				const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
				const res = await execProcess(npmBin, ["test"], pkgDir, timeoutMs, signal);
				checks.push({
					name: `npm test (${relTarget})`,
					passed: res.exitCode === 0,
					exitCode: res.exitCode,
					durationMs: res.durationMs,
					output: [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n"),
				});
			}
		}
	}

	if (checks.length === 0) {
		throw new Error(
			`No verifiable files found for "${relTarget}" (mode=${params.mode}). Specify a .py, .js/.mjs, .json, .html/.svg file, or use mode="custom" with a test command.`,
		);
	}

	const allPassed = checks.every((c) => c.passed);
	const lines = [
		`# Code Verification: \`${relTarget}\` — ${allPassed ? "ALL PASSED" : "FAILED"}`,
		"",
		...checks.flatMap((c) => {
			const trimmedOut = truncateText(c.output || "(no output)", 6000).text;
			return [
				`## [${c.passed ? "PASS" : "FAIL"}] ${c.name} (exit ${c.exitCode} · ${c.durationMs}ms)`,
				"```text",
				trimmedOut,
				"```",
				"",
			];
		}),
	];

	return {
		passed: allPassed,
		markdown: lines.join("\n").trim(),
		details: {
			path: relTarget,
			mode: params.mode,
			passed: allPassed,
			checks: checks.map((c) => ({
				name: c.name,
				passed: c.passed,
				exitCode: c.exitCode,
				durationMs: c.durationMs,
			})),
		},
	};
}
