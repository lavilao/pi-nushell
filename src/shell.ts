/**
 * The `nushell` tool: run a Nushell script in a child process and return its combined output.
 *
 * This replaces pi's `bash` tool in Nushell mode. It keeps what the bash tool gives the model —
 * a cwd, a timeout the model sets, streaming output, and the whole process group killed when the
 * command is killed or the turn is interrupted — and it runs `nu -c <script>` instead of a shell.
 */

import { spawn } from "node:child_process";

export interface NuParams {
	/** The Nushell script to run. */
	command: string;
	/** Seconds before the command is killed. Defaults to PI_NUSHELL_TIMEOUT (120). */
	timeout?: number;
}

export interface NuDetails {
	command: string;
	exitCode: number | null;
	timedOut: boolean;
	aborted: boolean;
	durationMs: number;
	truncated: boolean;
}

export interface NuResult {
	content: { type: "text"; text: string }[];
	details: NuDetails;
	isError?: boolean;
}

export interface RunOptions {
	bin: string;
	args: readonly string[];
	cwd: string;
	/** Seconds; already resolved from the model's request and the configured default. */
	timeoutSec: number;
	signal?: AbortSignal;
	onUpdate?: (result: NuResult) => void;
}

/** Keep the tail: the end of a command's output is what the model usually needs. */
const MAX_OUTPUT = 100_000;
const STREAM_TAIL = 4_000;
const STREAM_INTERVAL_MS = 200;
/** How long a SIGTERMed command gets before the group is SIGKILLed. */
const KILL_GRACE_MS = 2_000;

function tail(s: string): string {
	return s.length <= STREAM_TAIL ? s : `…${s.slice(-STREAM_TAIL)}`;
}

function keep(s: string): { text: string; truncated: boolean } {
	if (s.length <= MAX_OUTPUT) return { text: s, truncated: false };
	const marker = `[output truncated to the last ${MAX_OUTPUT} characters]\n`;
	return { text: `${marker}${s.slice(-MAX_OUTPUT)}`, truncated: true };
}

export function runScript(script: string, o: RunOptions): Promise<NuResult> {
	const started = Date.now();
	return new Promise<NuResult>((resolve, reject) => {
		let out = "";
		let timedOut = false;
		let aborted = false;
		let settled = false;
		let lastStream = 0;
		let killTimer: NodeJS.Timeout | undefined;
		let timeoutTimer: NodeJS.Timeout | undefined;

		const details = (exitCode: number | null): NuDetails => {
			const cut = keep(out);
			return {
				command: script,
				exitCode,
				timedOut,
				aborted,
				durationMs: Date.now() - started,
				truncated: cut.truncated,
			};
		};

		const text = (exitCode: number | null): string => {
			const cut = keep(out);
			const notes: string[] = [];
			if (timedOut) notes.push(`[timed out after ${o.timeoutSec}s]`);
			if (aborted) notes.push("[interrupted]");
			if (exitCode !== null && exitCode !== 0) notes.push(`[exit code ${exitCode}]`);
			const body = cut.text.trim() || "(no output)";
			return [body, ...notes].join("\n\n");
		};

		const finish = (exitCode: number | null): void => {
			if (settled) return;
			settled = true;
			if (timeoutTimer) clearTimeout(timeoutTimer);
			if (killTimer) clearTimeout(killTimer);
			o.signal?.removeEventListener("abort", onAbort);
			resolve({ content: [{ type: "text", text: text(exitCode) }], details: details(exitCode) });
		};

		// The child is a process-group leader, so a shell command that starts other processes is
		// killed with them rather than left running in the background.
		const child = spawn(o.bin, [...o.args, "-c", script], {
			cwd: o.cwd,
			env: process.env,
			detached: process.platform !== "win32",
			stdio: ["ignore", "pipe", "pipe"],
		});

		const kill = (sig: NodeJS.Signals): void => {
			try {
				if (child.pid !== undefined && process.platform !== "win32") process.kill(-child.pid, sig);
				else child.kill(sig);
			} catch {
				// Already gone: nothing to do.
			}
		};

		function onAbort(): void {
			if (settled) return;
			aborted = true;
			kill("SIGKILL");
		}

		const onData = (chunk: Buffer): void => {
			out += chunk.toString("utf8");
			const now = Date.now();
			if (!o.onUpdate || now - lastStream < STREAM_INTERVAL_MS) return;
			lastStream = now;
			o.onUpdate({
				content: [{ type: "text", text: tail(out.trim()) || "(running…)" }],
				details: details(null),
			});
		};

		child.stdout?.on("data", onData);
		child.stderr?.on("data", onData);

		child.on("error", (err: NodeJS.ErrnoException) => {
			if (settled) return;
			settled = true;
			if (timeoutTimer) clearTimeout(timeoutTimer);
			if (killTimer) clearTimeout(killTimer);
			o.signal?.removeEventListener("abort", onAbort);
			if (err.code === "ENOENT") {
				reject(new Error(`Cannot run "${o.bin}": command not found. Set PI_NUSHELL_BIN to the nushell binary.`));
				return;
			}
			reject(err);
		});

		child.on("close", (code) => finish(code));

		timeoutTimer = setTimeout(() => {
			if (settled) return;
			timedOut = true;
			kill("SIGTERM");
			killTimer = setTimeout(() => kill("SIGKILL"), KILL_GRACE_MS);
		}, Math.max(1, o.timeoutSec) * 1000);

		if (o.signal?.aborted) onAbort();
		else o.signal?.addEventListener("abort", onAbort);
	});
}
