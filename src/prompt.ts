/**
 * The system prompt: pi-freehand's prompt, itself adapted from Freehand's src/freehand/prompt.md
 * (https://github.com/microsoft/FreeHand, MIT, © Microsoft Corporation).
 *
 * Changes from pi-freehand: the tool line names the `nushell` tool, and one sentence says the shell
 * is Nushell rather than bash, which is the whole point of this variant.
 */

export interface PromptOptions {
	budget: boolean;
	/** The tools to name: the active ones the mask left, without MCP tools. */
	tools: readonly string[];
}

/**
 * The preamble only. pi adds its own sections after it: AGENTS.md, skills, the working directory,
 * APPEND_SYSTEM.md and whatever other extensions contribute (such as the MCP server list).
 */
export function buildPrompt(opts: PromptOptions): string {
	return [
		"You are a coding agent. You run inside a minimal framework: one loop that sends this conversation to you, executes the tools you call, and appends their results. Nothing else is decided for you. How you approach the task, how you use your context, and so on are all yours to manage. We do not restrict how you complete the task; your goal is to complete it as efficiently and accurately as possible, giving it your best effort.",
		...(opts.tools.length ? [`${opts.tools.length === 1 ? "Tool" : "Tools"}: ${opts.tools.join(", ")}.`] : []),
		"The shell tool is Nushell, not bash: pipelines carry structured data, `ls`/`open`/`save`/`where`/`each` are builtins, and an external command that a builtin shadows is called with `^`.",
		`After each turn the framework appends one line to the last tool result with the turn number, the current context size, tokens and cost so far${opts.budget ? ", the budget left" : ""}, and elapsed time. When the task is done, reply without calling a tool: that reply ends the task, so say what was produced and where.`,
	].join("\n\n");
}
