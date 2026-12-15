/** Turn one assistant message's usage into a Tally, pricing it where the provider or catalog allows. */
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { calculateCost } from "@earendil-works/pi-ai";
import type { Tally } from "./tally.ts";

type Model = Parameters<typeof calculateCost>[0];
/** ctx.modelRegistry.find, or a stand-in for it. */
export type FindModel = (provider: string, id: string) => Model | undefined;

export function tallyMessage(
	msg: Pick<AssistantMessage, "usage" | "provider" | "model">,
	find: FindModel,
	priceAs?: { provider: string; id: string },
): Tally {
	const u = msg.usage;
	const t: Tally = {
		input: u.input,
		output: u.output,
		cacheRead: u.cacheRead,
		cacheWrite: u.cacheWrite,
		tokens: u.totalTokens,
		cost: u.cost?.total ?? 0,
		costMode: "known",
	};
	if (t.cost > 0 || t.tokens === 0) return t;
	// Tokens but no dollars: either the provider left cost empty for a priced model (use the catalog,
	// as pi does), or the model has zero rates, e.g. a subscription bridge (estimate if asked, else unknown).
	// calculateCost writes into usage.cost, so price a copy: the message itself must keep what the provider said.
	const price = (m: Model) => calculateCost(m, { ...u, cost: { ...u.cost } }).total;
	const model = find(msg.provider, msg.model);
	const rates = model?.cost;
	if (model && rates && (rates.input > 0 || rates.output > 0)) return { ...t, cost: price(model) };
	const ref = priceAs && find(priceAs.provider, priceAs.id);
	if (ref) return { ...t, cost: price(ref), costMode: "estimated" };
	return { ...t, cost: 0, costMode: "unknown" };
}
