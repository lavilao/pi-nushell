/**
 * pi-nushell — Nushell mode for pi.
 *
 * The same shape as pi-freehand (https://github.com/seandavi/pi-freehand, MIT © Sean Davis), which follows
 * FreeHand (Microsoft Research, MIT): give the model a shell, its own memory, and a meter, and let it decide
 * everything else. This variant keeps the shell and the meter, and swaps the shell: the model gets a `nushell`
 * tool running `nu -c`, and no `bash` tool at all.
 *
 * This file is the wiring: it holds per-process state and connects pi's events to the pure modules
 * (tally, marker, meter, prompt, config, pricing) and to the shell tool. See README.md for behavior and environment.
 */

import { randomUUID } from "node:crypto";
import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { type Config, DEFAULT_TOOLS, keeps, num, readConfig } from "./config.ts";
import { extractMarkers, formatMarker, type MarkerPayload, newer, summaryLine } from "./marker.ts";
import { meterLine } from "./meter.ts";
import { tallyMessage } from "./pricing.ts";
import { buildPrompt } from "./prompt.ts";
import { type NuParams, type NuResult, runScript } from "./shell.ts";
import { add, sum, type Tally, zero } from "./tally.ts";

// Survives /reload, /new and /fork in the same process, which re-run this factory after
// process.env has already been bumped for children.
const G = globalThis as typeof globalThis & { __piNushellDepth?: number; __piNushellId?: string };

const TOOL = "nushell";

const PARAMS = Type.Object({
	command: Type.String({
		description: "Nushell script to run. Pipelines carry structured data; prefix an external command with ^ when a builtin shadows it.",
	}),
	timeout: Type.Optional(
		Type.Number({ description: "Seconds before the command is killed. Defaults to PI_NUSHELL_TIMEOUT (120)." }),
	),
});

export default function nushell(pi: ExtensionAPI): void {
	pi.registerFlag("nushell", {
		description: "Nushell mode: a nushell tool instead of bash, a minimal prompt, a meter",
		type: "boolean",
		default: false,
	});

	let active = false;
	let depth = 0;
	let cfg: Config = {
		tools: DEFAULT_TOOLS,
		hard: false,
		bin: "nu",
		args: [],
		defaultTimeoutSec: 120,
	};

	const self = zero();
	const children = new Map<string, MarkerPayload>(); // child id -> latest report from that child
	let turns = 0;
	let started = Date.now();
	let lastToolCallId: string | undefined;
	let markerWritten = false;
	let lastProvider: string | undefined;
	let lastModel: string | undefined;

	const total = (): Tally => sum([self, ...children.values()]);

	function remaining(t = total()): { usd?: number; tokens?: number } {
		return {
			usd: cfg.budgetUsd === undefined || t.costMode === "unknown" ? undefined : cfg.budgetUsd - t.cost,
			tokens: cfg.budgetTokens === undefined ? undefined : cfg.budgetTokens - t.tokens,
		};
	}

	function spent(): string | undefined {
		const r = remaining();
		if (r.usd !== undefined && r.usd <= 0) return "dollar budget";
		if (r.tokens !== undefined && r.tokens <= 0) return "token budget";
		return undefined;
	}

	function marker(complete: boolean): string {
		return formatMarker({
			v: 1,
			id: G.__piNushellId ?? "",
			provider: lastProvider,
			model: lastModel,
			turns,
			depth,
			complete,
			...total(),
		});
	}

	/** Count a child's report once: only what it adds over the last report from the same child. */
	function record(p: MarkerPayload): Tally {
		const prev = children.get(p.id);
		const delta = zero();
		if (prev && !newer(p, prev)) return delta;
		children.set(p.id, p);
		const d = (k: "input" | "output" | "cacheRead" | "cacheWrite" | "tokens" | "cost") =>
			Math.max(0, p[k] - (prev?.[k] ?? 0));
		add(delta, {
			input: d("input"),
			output: d("output"),
			cacheRead: d("cacheRead"),
			cacheWrite: d("cacheWrite"),
			tokens: d("tokens"),
			cost: d("cost"),
			costMode: p.costMode,
		});
		return delta;
	}

	/** The Usage a tool_result carries so pi's own footer and /session totals see the child's usage too. */
	function usageOf(t: Tally): Usage {
		return {
			input: t.input,
			output: t.output,
			cacheRead: t.cacheRead,
			cacheWrite: t.cacheWrite,
			totalTokens: t.tokens,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: t.cost, totalFromProvider: false },
		};
	}

	/** Pass what is left of the budget down to children: the shell tool copies process.env at spawn. */
	function updateChildEnv(): void {
		const r = remaining();
		if (r.usd !== undefined) process.env.PI_NUSHELL_BUDGET_USD = Math.max(0, r.usd).toFixed(4);
		else if (cfg.budgetUsd !== undefined) delete process.env.PI_NUSHELL_BUDGET_USD; // cost unknown: can't say
		if (r.tokens !== undefined) process.env.PI_NUSHELL_BUDGET_TOKENS = String(Math.max(0, Math.floor(r.tokens)));
	}

	/** Register the `nushell` tool, once per registry, and only when the mode is on. */
	function registerTool(): void {
		if (pi.getAllTools().some((t) => t.name === TOOL)) return;
		pi.registerTool({
			name: TOOL,
			label: "Nushell",
			description:
				"Run a Nushell script and return its combined stdout and stderr. Pipelines carry structured data; prefix an external command with ^ when a Nushell builtin shadows it.",
			promptSnippet: "Run a Nushell script and return its combined stdout and stderr",
			parameters: PARAMS,
			// Like bash: a call runs alone, so two shell commands never interleave.
			executionMode: "sequential",
			async execute(_toolCallId, params: NuParams, signal, onUpdate, ctx) {
				const asked = params.timeout;
				const timeoutSec =
					typeof asked === "number" && Number.isFinite(asked) && asked > 0
						? Math.min(asked, 3600)
						: cfg.defaultTimeoutSec;
				return runScript(params.command, {
					bin: cfg.bin,
					args: cfg.args,
					cwd: ctx.cwd,
					timeoutSec,
					signal,
					onUpdate: onUpdate as ((r: NuResult) => void) | undefined,
				});
			},
		});
	}

	pi.on("session_start", async (event) => {
		active = process.env.PI_NUSHELL === "1" || pi.getFlag("nushell") === true;
		if (!active) return;
		process.env.PI_NUSHELL = "1"; // children inherit the mode

		G.__piNushellDepth ??= num(process.env.PI_NUSHELL_DEPTH) ?? 0;
		G.__piNushellId ??= randomUUID();
		depth = G.__piNushellDepth;
		process.env.PI_NUSHELL_DEPTH = String(depth + 1);

		cfg = readConfig(process.env);
		registerTool();
		if (event.reason === "startup" || event.reason === "new") started = Date.now();
	});

	/** Deactivate every active tool the mask does not keep; returns the ones left. It never activates a tool. */
	function mask(): string[] {
		const before = pi.getActiveTools();
		const kept = before.filter((name) => keeps(cfg.tools, name));
		if (kept.length !== before.length) pi.setActiveTools(kept);
		return kept;
	}

	// Narrow pi's tool selection and swap the prompt's preamble. Both leave the rest to pi: the mask only
	// deactivates tools, so `--tools`, `defaultTools` and MCP exposure still decide what there is to keep, and
	// setting `customPrompt` (rather than returning `systemPrompt`) keeps pi's own sections and other extensions'.
	pi.on("before_agent_start", async (event) => {
		if (!active) return;
		event.systemPromptOptions.customPrompt = buildPrompt({
			budget: cfg.budgetUsd !== undefined || cfg.budgetTokens !== undefined,
			// MCP tools are left out of the line: pi's MCP extension runs after this handler and may still be
			// registering them, and their declarations and its `mcp_servers` section already name them.
			tools: mask().filter((name) => !name.startsWith("mcp__")),
		});
	});

	// Count usage, note which tool call closes the turn, and in print mode end the final answer
	// with the usage marker. Print mode writes the final assistant text to stdout, so the marker
	// lands on stdout after the answer.
	pi.on("message_end", async (event, ctx) => {
		if (!active || event.message.role !== "assistant") return;
		const msg = event.message as AssistantMessage;
		add(
			self,
			tallyMessage(msg, (p, id) => ctx.modelRegistry.find(p, id), cfg.priceAs),
		);
		turns++;
		lastProvider = msg.provider;
		lastModel = msg.model;
		const calls = msg.content.filter((c) => c.type === "toolCall");
		lastToolCallId = calls.length ? (calls[calls.length - 1] as { id: string }).id : undefined;
		updateChildEnv();

		const final = calls.length === 0 && (msg.stopReason === "stop" || msg.stopReason === "length");
		if (final && ctx.mode === "print") {
			markerWritten = true;
			return { message: { ...msg, content: [...msg.content, { type: "text" as const, text: marker(true) }] } };
		}
		// A child also reports after every turn, on stderr. The shell tool kills a timed-out command's
		// process group with SIGKILL, so no exit hook runs; the last of these lines is what the parent keeps.
		if (ctx.mode === "print" && depth > 0) process.stderr.write(`\n${marker(false)}\n`);
	});

	pi.on("tool_call", async (event) => {
		if (!active) return;
		if (cfg.maxDepth !== undefined && depth > cfg.maxDepth) {
			return {
				block: true,
				reason: `Depth ${depth} exceeds PI_NUSHELL_MAX_DEPTH=${cfg.maxDepth}; no tools at this depth.`,
			};
		}
		const s = cfg.hard ? spent() : undefined;
		if (s) return { block: true, reason: `The ${s} is spent (PI_NUSHELL_BUDGET_HARD=1).` };
		// Tools can become active after the mask ran: an MCP server that connects later registers its tools, and
		// pi's MCP extension then turns on codemode. Mask again so they are gone from the next turn, and refuse
		// a call to one that was declared in the meantime.
		mask();
		if (!keeps(cfg.tools, event.toolName)) {
			return { block: true, reason: `${event.toolName} is outside PI_NUSHELL_TOOLS (${cfg.tools.join(",")}).` };
		}
		updateChildEnv();
	});

	// Read child markers out of shell output, roll them up, and put the meter on the turn's last result.
	pi.on("tool_result", async (event, ctx) => {
		if (!active) return;
		let changed = false;
		const childUsage = zero();

		let content = event.content.map((part) => {
			if (part.type !== "text") return part;
			// A child writes a partial marker per turn and a complete one at the end: keep the newest
			// report per child, drop every marker line, and show one summary line per child instead.
			const found = extractMarkers(part.text, G.__piNushellId);
			if (!found) return part;
			for (const p of found.reports) add(childUsage, record(p));
			changed = true;
			const summaries = found.reports.map(summaryLine).join("\n");
			return { ...part, text: found.text ? `${found.text}\n${summaries}` : summaries };
		});

		if (event.toolCallId === lastToolCallId) {
			const t = total();
			const line = meterLine({
				turns,
				context: ctx.getContextUsage?.() ?? undefined,
				total: t,
				self,
				childRuns: children.size,
				budgetUsd: cfg.budgetUsd,
				budgetTokens: cfg.budgetTokens,
				remaining: remaining(t),
				elapsedMs: Date.now() - started,
				depth,
			});
			content = [...content, { type: "text" as const, text: line }];
			changed = true;
		}
		if (!changed) return;
		// `usage` on the result is how pi's footer and /session totals learn what the child spent.
		const spent = childUsage.tokens > 0 || childUsage.cost > 0;
		return {
			content,
			structuredContent: event.structuredContent,
			...(spent ? { usage: usageOf(childUsage) } : {}),
		};
	});

	// Killed, timed out (SIGTERM) or errored before a final answer: still report what was spent.
	// stdout is reserved in print mode, so this goes to stderr, which the parent's shell tool also captures.
	pi.on("session_shutdown", async (_event, ctx) => {
		if (!active || markerWritten || ctx.mode !== "print") return;
		if (turns === 0 && children.size === 0) return;
		markerWritten = true;
		process.stderr.write(`\n${marker(false)}\n`);
	});
}
