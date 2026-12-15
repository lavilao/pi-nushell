/** Settings read from the environment. Pure: takes the environment as an argument. */

/**
 * What the tool mask keeps by default: the nushell tool, MCP tools, and the two tools pi reaches
 * non-direct MCP tools through (see pi's docs/mcp.md, "Control tool exposure").
 */
export const DEFAULT_TOOLS: readonly string[] = [
	"nushell",
	"mcp__*",
	"*mcp_resource*",
	"codemode",
	"tool_search",
];

export interface Config {
	/** Name patterns (`*` matches any characters) of the tools left active; every other tool is deactivated. */
	tools: readonly string[];
	/** Refuse every tool call when this process is deeper than this. */
	maxDepth?: number;
	budgetUsd?: number;
	budgetTokens?: number;
	/** Refuse tool calls once a budget is spent; otherwise the meter only reports. */
	hard: boolean;
	/** Catalog model whose rates price token-only (zero-rate) usage, as an estimate. */
	priceAs?: { provider: string; id: string };
	/** The nushell binary to run. */
	bin: string;
	/** Extra arguments passed to the nushell binary before `-c`. */
	args: readonly string[];
	/** Seconds a command may run before it is killed, unless the model asks for another. */
	defaultTimeoutSec: number;
}

/** A finite number, or undefined for unset, blank or unparseable values. */
export function num(v: string | undefined): number | undefined {
	if (v === undefined || v.trim() === "") return undefined;
	const n = Number(v);
	return Number.isFinite(n) ? n : undefined;
}

/** Whether a tool name matches one of the patterns. */
export function keeps(patterns: readonly string[], name: string): boolean {
	return patterns.some((p) => {
		const parts = p.split("*").map((s) => s.replace(/[\\^$.+?()[\]{}|]/g, "\\$&"));
		return new RegExp(`^${parts.join(".*")}$`).test(name);
	});
}

/** A list of only `+name` entries adds to the default, as in pi's `defaultTools`; any other list replaces it. */
function readTools(v: string | undefined): readonly string[] {
	const list = (v ?? "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	if (list.length === 0) return DEFAULT_TOOLS;
	const names = list.map((s) => s.replace(/^\+/, "")).filter(Boolean);
	return list.every((s) => s.startsWith("+")) ? [...DEFAULT_TOOLS, ...names] : names;
}

function readArgs(v: string | undefined): readonly string[] {
	return (v ?? "")
		.split(/\s+/)
		.map((s) => s.trim())
		.filter(Boolean);
}

export function readConfig(env: Record<string, string | undefined>): Config {
	const cfg: Config = {
		tools: readTools(env.PI_NUSHELL_TOOLS),
		maxDepth: num(env.PI_NUSHELL_MAX_DEPTH),
		budgetUsd: num(env.PI_NUSHELL_BUDGET_USD),
		budgetTokens: num(env.PI_NUSHELL_BUDGET_TOKENS),
		hard: env.PI_NUSHELL_BUDGET_HARD === "1",
		bin: env.PI_NUSHELL_BIN?.trim() || "nu",
		args: readArgs(env.PI_NUSHELL_ARGS),
		defaultTimeoutSec: num(env.PI_NUSHELL_TIMEOUT) ?? 120,
	};
	const pa = env.PI_NUSHELL_PRICE_AS;
	const i = pa?.indexOf("/") ?? -1;
	if (pa && i > 0 && i < pa.length - 1) cfg.priceAs = { provider: pa.slice(0, i), id: pa.slice(i + 1) };
	return cfg;
}
