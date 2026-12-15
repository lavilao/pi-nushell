/** The meter line appended to the last tool result of each turn. Pure: no pi imports. */
import { fmtCost, fmtElapsed, fmtTok, type Tally } from "./tally.ts";

export interface MeterInput {
	turns: number;
	/** From ctx.getContextUsage(); tokens may be null right after compaction. */
	context?: { tokens: number | null; contextWindow: number };
	total: Tally;
	self: Tally;
	childRuns: number;
	budgetUsd?: number;
	budgetTokens?: number;
	/** What is left; usd is undefined when a dollar budget is set but cost is unknown. */
	remaining: { usd?: number; tokens?: number };
	elapsedMs: number;
	depth: number;
}

export function meterLine(m: MeterInput): string {
	const t = m.total;
	const ctx = m.context
		? `ctx ${m.context.tokens == null ? "?" : fmtTok(m.context.tokens)}/${fmtTok(m.context.contextWindow)}`
		: "ctx ?";
	const prompt = t.input + t.cacheRead + t.cacheWrite;
	const cached = prompt > 0 ? Math.round((100 * t.cacheRead) / prompt) : 0;
	const bits = [`turn ${m.turns}`, ctx, `tokens ${fmtTok(t.tokens)} (${cached}% cached)`];
	if (m.childRuns > 0) {
		bits.push(`${fmtCost(t)} (self ${fmtCost(m.self)}, ${m.childRuns} child run${m.childRuns > 1 ? "s" : ""})`);
	} else {
		bits.push(fmtCost(t));
	}
	if (m.budgetUsd !== undefined) {
		bits.push(m.remaining.usd === undefined ? "budget $? left" : `budget $${m.remaining.usd.toFixed(2)} left`);
	}
	if (m.budgetTokens !== undefined) bits.push(`budget ${fmtTok(Math.max(0, m.remaining.tokens ?? 0))} tok left`);
	bits.push(fmtElapsed(m.elapsedMs));
	if (m.depth > 0) bits.push(`depth ${m.depth}`);
	return `[meter] ${bits.join(" · ")}`;
}
