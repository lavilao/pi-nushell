/** Usage arithmetic and formatting. Pure: no pi imports. */

/** Whether a dollar figure is reported by the provider, estimated from a reference model, or not known. */
export type CostMode = "known" | "estimated" | "unknown";

/** One process's usage, its own plus everything it collected from children. */
export interface Tally {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	/** Reported totalTokens. */
	tokens: number;
	/** Dollars, where known or estimated. */
	cost: number;
	costMode: CostMode;
}

export const zero = (): Tally => ({
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	tokens: 0,
	cost: 0,
	costMode: "known",
});

/** Combine cost modes: anything unknown makes the sum unknown; any estimate makes it an estimate. */
export function worse(a: CostMode, b: CostMode): CostMode {
	if (a === "unknown" || b === "unknown") return "unknown";
	if (a === "estimated" || b === "estimated") return "estimated";
	return "known";
}

/** Add `t` into `into`, in place. */
export function add(into: Tally, t: Tally): void {
	into.input += t.input;
	into.output += t.output;
	into.cacheRead += t.cacheRead;
	into.cacheWrite += t.cacheWrite;
	into.tokens += t.tokens;
	into.cost += t.cost;
	into.costMode = worse(into.costMode, t.costMode);
}

/** Sum of any number of tallies. */
export function sum(tallies: Iterable<Tally>): Tally {
	const t = zero();
	for (const x of tallies) add(t, x);
	return t;
}

export const fmtTok = (n: number): string =>
	n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n);

export function fmtCost(t: Pick<Tally, "cost" | "costMode">): string {
	if (t.costMode === "unknown") return "cost n/a";
	return `${t.costMode === "estimated" ? "≈" : ""}$${t.cost.toFixed(2)}`;
}

export function fmtElapsed(ms: number): string {
	const s = Math.round(ms / 1000);
	const m = Math.floor(s / 60);
	return m > 0 ? `${m}m${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}
