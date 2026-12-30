import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type, type Static, type TSchema } from "typebox";
import { Value } from "typebox/value";
import { requestTasks, restore, save } from "./state.ts";
import { viewBinding } from "./shortcut.ts";
import { goalsWidget, taskWidget } from "./widget.ts";
import { apply } from "./tasks.ts";
import { completeGoals, completeTodo, goalReport, selectTasks, taskReport } from "./commands.ts";
import { activeGoal, changeGoal, changeTask, scoped, summary, type Snapshot } from "./goals.ts";

// A plain string enum works with providers that reject unions of literal schemas.
function choices<const T extends readonly string[]>(values: T, options = {}) {
	return Type.Unsafe<T[number]>({ type: "string", enum: [...values], ...options });
}

// Keep every field, type and enum visible, including rich task drafts. Repeated
// numeric bounds and nonempty checks are enforced locally before any state access.
function modelSchema<T extends TSchema>(schema: T) {
	const local = new Set(["minimum", "maximum", "minLength", "minItems"]);
	return Type.Unsafe<Static<T>>(JSON.parse(JSON.stringify(schema, (key, value) =>
		local.has(key) || (key === "additionalProperties" && value === true) ? undefined : value)));
}

// Check raw arguments before pi can coerce them, and again for direct execute callers.
function validate<T extends TSchema>(schema: T, args: unknown): Static<T> {
	if (Value.Check(schema, args)) return args;
	const error = Value.Errors(schema, args)[0];
	throw new Error(`Invalid argument ${error.instancePath}: ${error.message}`);
}

const id = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const subject = Type.String({ minLength: 1 });
const fields = {
	description: Type.Optional(Type.String()),
	activeForm: Type.Optional(Type.String()),
	owner: Type.Optional(Type.String()),
	metadata: Type.Optional(Type.Object({}, { additionalProperties: true })),
	blockedBy: Type.Optional(Type.Array(id)),
};
const drafts = Type.Array(Type.Object({ subject, ...fields }), { minItems: 1 });
const parameters = Type.Object({
	action: choices(["create", "update", "list", "get", "delete", "clear"] as const),
	id: Type.Optional(id),
	goalId: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: "List/get: 0 for standalone, otherwise goal ID." })),
	subject: Type.Optional(subject),
	...fields,
	tasks: Type.Optional(drafts),
	startNextId: Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER,
		description: "On completion, start this pending task atomically." })),
	status: Type.Optional(choices(["open", "pending", "in_progress", "completed", "deleted"] as const,
		{ description: "'open' is list-only." })),
	includeCompleted: Type.Optional(Type.Boolean()),
	includeDeleted: Type.Optional(Type.Boolean()),
	addBlockedBy: Type.Optional(Type.Array(id)),
	removeBlockedBy: Type.Optional(Type.Array(id)),
});

export type Args = Static<typeof parameters>;
const goalParameters = Type.Object({
	action: choices(["create", "list", "get", "update", "pause", "resume", "block", "cancel", "complete"]),
	id: Type.Optional(id),
	subject: Type.Optional(subject),
	description: Type.Optional(Type.String()),
	tasks: Type.Optional(drafts),
	acceptanceCriteria: Type.Optional(Type.Array(subject, { minItems: 1 })),
	progress: Type.Optional(Type.String()),
	reason: Type.Optional(Type.String()),
	evidence: Type.Optional(Type.String()),
	includeClosed: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });
export type GoalArgs = Static<typeof goalParameters>;

export default function todo(pi: ExtensionAPI, binding = viewBinding()) {
	let collapsed = false;
	let overview = false;
	let goalChoices: Snapshot["goals"] = [];
	function display(ctx: ExtensionContext, state: Snapshot, newRequest = false) {
		goalChoices = state.goals;
		if (ctx.mode !== "tui") return;
		if (overview) {
			const widget = goalsWidget(state, binding.label);
			if (widget) return ctx.ui.setWidget("pi-todo", widget);
			overview = false;
		}
		const goal = activeGoal(state);
		const tasks = scoped(state);
		const visible = newRequest ? tasks.filter(t => t.status !== "completed") : requestTasks(ctx, tasks);
		const hasGoals = state.goals.some(g => g.status !== "completed" && g.status !== "cancelled");
		ctx.ui.setWidget("pi-todo", taskWidget(visible, collapsed, goal && summary(goal, tasks), hasGoals ? binding.label : undefined));
	}
	function switchView(ctx: ExtensionContext) {
		const state = restore(pi, ctx);
		if (!overview && !state.goals.some(g => g.status !== "completed" && g.status !== "cancelled")) {
			return ctx.ui.notify("No open goals. Use /goals all for history.", "info");
		}
		overview = !overview;
		display(ctx, state);
	}
	if (binding.key) pi.registerShortcut(binding.key, {
		description: "Switch between this goal's tasks and the goals overview",
		handler: async ctx => switchView(ctx),
	});
	pi.on("message_start", ({ message }, ctx) => {
		// The new message may not yet be on the persisted branch.
		if (ctx.mode === "tui" && message.role === "user" && !("customType" in message)) {
			display(ctx, restore(pi, ctx), true);
		}
	});
	pi.on("session_start", (event, ctx) => {
		overview = false;
		if (binding.warning) ctx.ui.notify(binding.warning, "warning");
		display(ctx, restore(pi, ctx, event.reason === "fork"));
	});
	pi.on("session_tree", (_event, ctx) => display(ctx, restore(pi, ctx)));
	function runGoal(ctx: ExtensionContext, args: GoalArgs, styled = false) {
		const before = restore(pi, ctx);
		if (before.recoverable && args.action === "create") {
			throw new Error("A legacy list is awaiting a decision. Ask the user to run /todos import or /todos dismiss before creating a goal.");
		}
		const { state, text } = changeGoal(before, args);
		if (state !== before) {
			save(pi, ctx, state);
			display(ctx, state);
		}
		if (styled && ctx.mode === "tui" && ctx.ui.theme) {
			if (args.action === "list" || args.action === "get") return goalReport(ctx.ui.theme, state, args.id, args.includeClosed);
			return ctx.ui.theme.fg("accent", text);
		}
		return text;
	}
	pi.registerCommand("goals", {
		getArgumentCompletions: prefix => completeGoals(prefix, goalChoices, binding.label),
		description: `Show goals. Use /goals toggle (${binding.label}), all, <id>, pause or resume <id>.`,
		handler: async (args, ctx) => {
			const arg = args.trim();
			if (arg === "toggle") return switchView(ctx);
			let op: GoalArgs;
			if (!arg || arg === "all") op = { action: "list", includeClosed: !!arg };
			else if (arg === "pause") op = { action: "pause" };
			else if (/^resume [1-9]\d*$/.test(arg)) op = { action: "resume", id: Number(arg.slice(7)) };
			else if (/^[1-9]\d*$/.test(arg)) op = { action: "get", id: Number(arg) };
			else return ctx.ui.notify("Use /goals [all | toggle | <id> | pause | resume <id>]", "warning");
			if ((op.action === "pause" || op.action === "resume") && !ctx.isIdle()) {
				return ctx.ui.notify("Wait for the current turn to finish before switching goals.", "warning");
			}
			try { ctx.ui.notify(runGoal(ctx, op, true), "info"); }
			catch (error) { ctx.ui.notify(String(error), "error"); }
		},
	});
	pi.registerTool({
		name: "goal", label: "Goal", parameters: modelSchema(goalParameters), executionMode: "sequential",
		prepareArguments: args => validate(goalParameters, args),
		description: "Create with subject, acceptanceCriteria and optional tasks. Get/update default to active goal. Update progress, pause before switching, resume by id. Block/cancel need reason. Complete requires evidence and no open tasks. List hides closed goals by default.",
		promptSnippet: "Track an objective across messages and verify its acceptance criteria",
		promptGuidelines: ["Use goal for work spanning requests, needing approval or requiring substantial acceptance checks. Reuse the active goal or create with tasks. Use goal get, verify each criterion, then add missing todos or complete with evidence. Never change criteria, pause or cancel just to stop the loop."],
		async execute(_id, args, _signal, _update, ctx) {
			validate(goalParameters, args);
			return { content: [{ type: "text", text: runGoal(ctx, args) }], details: { action: args.action } };
		},
	});
	for (const name of ["todo", "todos"]) pi.registerCommand(name, {
		getArgumentCompletions: prefix => completeTodo(prefix, binding.label),
		description: "Show tasks and recent progress. Tab lists filters and widget commands.",
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();
			if (arg === "view") return switchView(ctx);
			const state = restore(pi, ctx);
			const { recoverable } = state;
			if (arg === "import" || arg === "dismiss") {
				if (!recoverable) return ctx.ui.notify("No legacy list awaiting import.", "info");
				if (!ctx.isIdle()) return ctx.ui.notify("Wait for the current turn to finish before changing the list.", "warning");
				const chosen = arg === "import" ? recoverable : state;
				save(pi, ctx, chosen);
				display(ctx, chosen);
				ctx.ui.notify(arg === "import" ? "Imported legacy tasks into this session." : "Kept the current list empty.", "info");
			} else if (arg === "toggle") {
				collapsed = overview ? false : !collapsed;
				overview = false;
				display(ctx, state);
			} else {
				try {
					const view = selectTasks(ctx, state, arg);
					const text = ctx.mode === "tui" && ctx.ui.theme ? taskReport(ctx.ui.theme, state, view, arg)
						: apply(view, { action: "list", includeCompleted: true }).text;
					ctx.ui.notify(text, "info");
				} catch (error) { ctx.ui.notify(String(error), "warning"); }
			}
		},
	});
	pi.registerTool({
		name: "todo",
		label: "Todo",
		description: "Create with subject or tasks[]. Update/get/delete by id. List defaults to pending and in_progress. Use includeCompleted for history. Writes affect only the active goal or, if none, standalone tasks. Clear deletes that scope's tasks.",
		promptSnippet: "Track multi-step work and list open tasks in one call",
		promptGuidelines: ["Skip simple single steps. Before multi-step work (e.g. implement, test, document), create a short todo list. Use standalone todos for routine work. Update the first to in_progress. After verification mark completed, adding startNextId to begin the next task now."],
		parameters: modelSchema(parameters),
		prepareArguments: args => validate(parameters, args),
		executionMode: "sequential",
		async execute(_callId, args, _signal, _update, ctx) {
			validate(parameters, args);
			const before = restore(pi, ctx);
			const { state, text } = changeTask(before, args);
			if (state !== before) {
				const completedId = args.action === "update" && args.status === "completed"
					&& before.tasks.find(t => t.id === args.id)?.status !== "completed" ? args.id : undefined;
				save(pi, ctx, state, completedId);
				display(ctx, state);
			}
			return { content: [{ type: "text", text }], details: { action: args.action } };
		},
	});
}
