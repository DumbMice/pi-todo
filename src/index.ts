import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { requestTasks, restore, save } from "./state.ts";
import { taskWidget } from "./widget.ts";
import { apply, type Task } from "./tasks.ts";

// A plain string enum works with providers that reject unions of literal schemas.
function choices<const T extends readonly string[]>(values: T, options = {}) {
	return Type.Unsafe<T[number]>({ type: "string", enum: [...values], ...options });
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
const parameters = Type.Object({
	action: choices(["create", "update", "list", "get", "delete", "clear"] as const),
	id: Type.Optional(id),
	subject: Type.Optional(subject),
	...fields,
	tasks: Type.Optional(Type.Array(Type.Object({ subject, ...fields }), { minItems: 1 })),
	status: Type.Optional(choices(["open", "pending", "in_progress", "completed", "deleted"] as const,
		{ description: "List filter or new status. 'open' is a list filter only." })),
	includeCompleted: Type.Optional(Type.Boolean()),
	includeDeleted: Type.Optional(Type.Boolean()),
	addBlockedBy: Type.Optional(Type.Array(id)),
	removeBlockedBy: Type.Optional(Type.Array(id)),
});

export type Args = Static<typeof parameters>;

export default function todo(pi: ExtensionAPI) {
	let collapsed = false;
	function display(ctx: ExtensionContext, tasks: Task[], newRequest = false) {
		if (ctx.mode !== "tui") return;
		const visible = newRequest ? tasks.filter(t => t.status !== "completed") : requestTasks(ctx, tasks);
		ctx.ui.setWidget("pi-todo", taskWidget(visible, collapsed));
	}
	pi.on("message_start", ({ message }, ctx) => {
		// The new message may not yet be on the persisted branch.
		if (ctx.mode === "tui" && message.role === "user" && !("customType" in message)) {
			display(ctx, restore(pi, ctx).tasks, true);
		}
	});
	pi.on("session_start", (event, ctx) => display(ctx, restore(pi, ctx, event.reason === "fork").tasks));
	pi.on("session_tree", (_event, ctx) => display(ctx, restore(pi, ctx).tasks));
	pi.registerCommand("todos", {
		description: "Show open tasks and work completed since your last request. Use /todos open, /todos all or /todos toggle.",
		handler: async (args, ctx) => {
			const { tasks, recoverable } = restore(pi, ctx);
			if (args.trim() === "import") {
				if (!recoverable) return ctx.ui.notify("No legacy list awaiting import.", "info");
				save(pi, ctx, recoverable.tasks, recoverable.nextId);
				display(ctx, recoverable.tasks);
				ctx.ui.notify("Imported legacy tasks into this session.", "info");
			} else if (args.trim() === "toggle") {
				collapsed = !collapsed;
				display(ctx, tasks);
			} else {
				const view = args.trim() ? tasks : requestTasks(ctx, tasks);
				ctx.ui.notify(apply(view, { action: "list", includeCompleted: !args.trim() || args.trim() === "all" }).text, "info");
			}
		},
	});
	pi.registerTool({
		name: "todo",
		label: "Todo",
		description: "Manage session tasks. Create with subject or tasks[]. Update, get or delete by id. List shows pending and in_progress together by default. Use includeCompleted for history. Clear deletes all tasks.",
		promptSnippet: "Track multi-step work and list open tasks in one call",
		promptGuidelines: ["Use todo for multi-step work. Mark a task in_progress when starting and completed when verified. Use list without filters to see all open work."],
		parameters,
		executionMode: "sequential",
		async execute(_callId, args, _signal, _update, ctx) {
			const before = restore(pi, ctx);
			const { tasks, text } = apply(before.tasks, args, before.nextId);
			if (tasks !== before.tasks) {
				const completedId = args.action === "update" && args.status === "completed"
					&& before.tasks.find(t => t.id === args.id)?.status !== "completed" ? args.id : undefined;
				save(pi, ctx, tasks, before.nextId, completedId);
				display(ctx, tasks);
			}
			return { content: [{ type: "text", text }], details: { action: args.action } };
		},
	});
}
