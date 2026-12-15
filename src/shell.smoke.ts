/** Local smoke test for shell.ts: no pi, no model. Run with `bun src/shell.smoke.ts`. */
import { runScript } from "./shell.ts";

const cases: { name: string; script: string; timeoutSec?: number }[] = [
	{ name: "stdout", script: "print 'hola'" },
	{ name: "structured", script: "[[name age]; [ana 3] [luis 5]] | where age > 3 | to json --raw" },
	{ name: "exit code", script: "^sh -c 'exit 7'" },
	{ name: "stderr", script: "print -e 'aviso' " },
	{ name: "timeout", script: "sleep 5sec", timeoutSec: 1 },
];

for (const c of cases) {
	const t0 = Date.now();
	const r = await runScript(c.script, {
		bin: "nu",
		args: [],
		cwd: process.cwd(),
		timeoutSec: c.timeoutSec ?? 30,
	});
	console.log(
		`--- ${c.name} (${Date.now() - t0}ms) exit=${r.details.exitCode} timedOut=${r.details.timedOut}\n${r.content[0].text}`,
	);
}

try {
	await runScript("print 1", { bin: "nope-nu", args: [], cwd: process.cwd(), timeoutSec: 5 });
} catch (e) {
	console.log(`--- missing binary\n${(e as Error).message}`);
}
