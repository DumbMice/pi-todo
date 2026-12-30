// A deterministic, network-free model. The pi CLI still dispatches the real tools and hooks.
import { createAssistantMessageEventStream, type AssistantMessage, type ToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const criteria = ["A fixture exists", "The round-trip test passes"];
const create = { action: "create", subject: "CSV export", acceptanceCriteria: criteria };
type Step = [string, ToolCall["arguments"], string?] | null;
const verify = "check its acceptance criteria";
const scenarios: Record<string, Step[]> = {
	invalid: [
		["todo", { action: "create", subject: "Standalone", tasks: null }],
		["goal", { ...create, tasks: null }],
		["todo", { action: "create", tasks: [{ subject: "First" }, { subject: 42 }] }],
		["goal", { ...create, tasks: [{ subject: "First" }, { subject: false }] }],
		["todo", { action: "create", subject: "Standalone", id: 1.5 }],
		["goal", { ...create, id: 1.5 }], null,
	],
	noBlock: [["goal", create], null],
	fork: [["goal", { action: "list" }], ["todo", { action: "create", subject: "Child only" }],
		["todo_loop_block", { reason: "Need a review" }], null],
	child: [["todo", { action: "list" }], ["todo", { action: "update", id: 1, status: "completed" }], null],
	handoff: [
		["goal", { ...create, tasks: [{ subject: "Add fixture", owner: "dev", activeForm: "Adding fixture", metadata: { format: "csv" } }, { subject: "Run test" }] }],
		["todo", { action: "update", id: 1, status: "in_progress" }],
		["todo", { action: "update", id: 1, status: "completed", startNextId: 2 }], null,
		["todo", { action: "list" }, "Continue with the open todo tasks"],
		["todo", { action: "update", id: 2, status: "completed" }], null,
		["goal", { action: "get" }, verify],
		["goal", { action: "complete", evidence: "Fixture and round-trip verified in simulation." }], null,
	],
	verify: [
		["goal", create], ["todo", { action: "create", subject: "Add fixture" }], null,
		["todo", { action: "list" }, "Continue with the open todo tasks"],
		["todo", { action: "update", id: 1, status: "completed" }], null,
		["goal", { action: "get" }, verify],
		["todo", { action: "create", subject: "Run missing round-trip test" }],
		["todo", { action: "update", id: 2, status: "completed" }], null,
		["goal", { action: "get" }, verify],
		["goal", { action: "complete", evidence: "Fixture added and round-trip test passed (simulation)." }], null,
	],
	wait: [["goal", create], ["goal", { action: "update", progress: "Waiting on approval" }], null,
		["todo_loop_block", { reason: "Waiting on approval" }, verify], null],
	resume: [["goal", { action: "get" }], null, ["goal", { action: "get" }, verify],
		["goal", { action: "complete", evidence: "User confirmed both criteria (simulation)." }], null],
	block: [["todo", { action: "create", subject: "Standalone work" }], ["goal", create],
		["todo", { action: "create", subject: "Goal work" }], ["goal", { action: "block", reason: "Waiting for data" }], null,
		["todo", { action: "list" }, "Continue with the open todo tasks"],
		["todo", { action: "update", id: 1, status: "completed" }], null],
	unblock: [["goal", { action: "get", id: 1 }], ["goal", { action: "resume", id: 1 }], null,
		["todo", { action: "list" }, "Continue with the open todo tasks"],
		["todo", { action: "update", id: 2, status: "completed" }], null,
		["goal", { action: "complete", evidence: "Both criteria confirmed in simulation." }, verify], null],
	pause: [["goal", create], ["todo", { action: "create", subject: "Postponed" }], ["goal", { action: "pause" }], null],
};

export default function probe(pi: ExtensionAPI) {
	const steps = scenarios[process.env.PI_GOAL_CASE!];
	let index = 0;
	pi.registerProvider("goal-test", {
		baseUrl: "https://disabled.invalid", api: "goal-test-api", apiKey: "test-only",
		models: [{ type: "chat", id: "mock", name: "Mock", reasoning: false, input: ["text"], cost, contextWindow: 128000, maxTokens: 8192 }],
		streamSimple(model, context) {
			const step = steps[index++];
			if (step === undefined) throw Error("Unexpected extra turn");
			if (step?.[2] && !JSON.stringify(context.messages.at(-1)).includes(step[2])) throw Error(`Missing continuation: ${step[2]}`);
			const stream = createAssistantMessageEventStream();
			const msg: AssistantMessage = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
				timestamp: Date.now(), stopReason: step ? "toolUse" : "stop", usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } } };
			stream.push({ type: "start", partial: msg });
			if (step) {
				const call = { type: "toolCall" as const, name: step[0], arguments: step[1], id: `${process.env.PI_GOAL_CASE}_${index}` };
				msg.content.push(call);
				stream.push({ type: "toolcall_start", contentIndex: 0, partial: msg });
				stream.push({ type: "toolcall_delta", contentIndex: 0, delta: JSON.stringify(step[1]), partial: msg });
				stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial: msg });
			} else {
				msg.content.push({ type: "text", text: "Stopping here." });
				stream.push({ type: "text_start", contentIndex: 0, partial: msg });
				stream.push({ type: "text_delta", contentIndex: 0, delta: "Stopping here.", partial: msg });
				stream.push({ type: "text_end", contentIndex: 0, content: "Stopping here.", partial: msg });
			}
			stream.push({ type: "done", reason: step ? "toolUse" : "stop", message: msg });
			stream.end();
			return stream;
		},
	});
}
