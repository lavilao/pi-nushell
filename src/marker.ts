/**
 * The usage marker: one line a child pi process prints so the parent that ran it through the
 * nushell tool can add the child's usage to its own. Pure: no pi imports.
 *
 *   [nushell:usage] {"v":1,"id":"…","turns":3,"depth":1,"complete":true,"tokens":…,"cost":…,…}
 */
import { fmtCost, fmtTok, type Tally } from "./tally.ts";

export const MARKER = "[nushell:usage]";
const MARKER_RE = /^\[nushell:usage\] (\{.*\})\s*$/gm;

/** What a child prints at the end of stdout (or stderr, if it is cut short). */
export interface MarkerPayload extends Tally {
	v: 1;
	/** One per process, so a marker read twice is counted once. */
	id: string;
	provider?: string;
	model?: string;
	turns: number;
	depth: number;
	/** False when written before a final answer (each turn, or killed, timed out, errored). */
	complete: boolean;
}

export function formatMarker(p: MarkerPayload): string {
	return `${MARKER} ${JSON.stringify(p)}`;
}

/** Is report `a` later than report `b` from the same child? A complete report beats a partial one. */
export function newer(a: MarkerPayload, b: MarkerPayload): boolean {
	if (a.complete !== b.complete) return a.complete;
	return a.turns > b.turns || a.tokens > b.tokens;
}

function isPayload(x: unknown): x is MarkerPayload {
	if (typeof x !== "object" || x === null) return false;
	const p = x as Record<string, unknown>;
	return (
		p.v === 1 &&
		typeof p.id === "string" &&
		p.id !== "" &&
		typeof p.tokens === "number" &&
		typeof p.cost === "number" &&
		typeof p.turns === "number" &&
		typeof p.complete === "boolean"
	);
}

export interface Extracted {
	/** The text with every recognized marker line removed and blank runs collapsed. */
	text: string;
	/** The newest report per child id found in the text, in first-seen order. */
	reports: MarkerPayload[];
}

/**
 * Find marker lines in tool output. Lines from `selfId` (this process's own marker, echoed back)
 * and lines that do not parse are left in place. Returns undefined when nothing was recognized.
 */
export function extractMarkers(text: string, selfId: string | undefined): Extracted | undefined {
	if (!text.includes(MARKER)) return undefined;
	const latest = new Map<string, MarkerPayload>();
	const stripped = text.replace(MARKER_RE, (line, json: string) => {
		let p: unknown;
		try {
			p = JSON.parse(json);
		} catch {
			return line;
		}
		if (!isPayload(p) || p.id === selfId) return line;
		const seen = latest.get(p.id);
		if (!seen || newer(p, seen)) latest.set(p.id, p);
		return "";
	});
	if (latest.size === 0) return undefined;
	const kept = stripped
		.replace(/\n{3,}/g, "\n\n")
		.replace(/^\n+/, "")
		.trimEnd();
	return { text: kept, reports: [...latest.values()] };
}

/** The one line that replaces a child's markers in the tool result the model sees. */
export function summaryLine(p: MarkerPayload): string {
	const label = p.complete ? "child run" : "child run (cut short)";
	return `[${label}] ${fmtTok(p.tokens)} tokens · ${fmtCost(p)} · ${p.turns} turn${p.turns === 1 ? "" : "s"}`;
}
