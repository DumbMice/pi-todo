import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Task } from "./tasks.ts";

// pi-todo-loop 0.4.4 reads this envelope directly from the active branch.
const key = "rpiv-todo-state";

function validTasks(value: unknown): value is Task[] {
	if (!Array.isArray(value)) return false;
	const ids = new Set<number>();
	const deleted = new Set<number>();
	for (const t of value) {
		if (!t || !Number.isSafeInteger(t.id) || t.id < 1 || ids.has(t.id) || typeof t.subject !== "string"
			|| !["pending", "in_progress", "completed", "deleted"].includes(t.status)
			|| [t.description, t.activeForm, t.owner].some(s => s !== undefined && typeof s !== "string")
			|| (t.blockedBy !== undefined && (!Array.isArray(t.blockedBy) || !t.blockedBy.every(Number.isSafeInteger)))) return false;
		ids.add(t.id);
		if (t.status === "deleted") deleted.add(t.id);
	}
	return value.every(t => !t.blockedBy || t.blockedBy.every((id: number) => id !== t.id && ids.has(id) && !deleted.has(id)));
}

function reserve(tasks: Task[], minimum: number) {
	return tasks.reduce((n, task) => Math.max(n, task.id + 1), minimum);
}

export function save(pi: ExtensionAPI, ctx: ExtensionContext, tasks: Task[], minimum = 1, completedId?: number) {
	const nextId = reserve(tasks, minimum);
	pi.appendEntry(key, { sessionId: ctx.sessionManager.getSessionId(), tasks, nextId,
		...(completedId === undefined ? {} : { completedId }) });
}

// Only genuine completion transitions carry completedId. Imports and edits to a
// finished task must not make old work look like progress on a new request.
export function requestTasks(ctx: ExtensionContext, tasks: Task[]): Task[] {
	const open = tasks.filter(t => t.status === "pending" || t.status === "in_progress");
	const completed = new Map(tasks.filter(t => t.status === "completed").map(t => [t.id, t]));
	if (!completed.size) return open;
	const branch = ctx.sessionManager.getBranch();
	const sessionId = ctx.sessionManager.getSessionId();
	const recent: Task[] = [];
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry.type === "message" && entry.message.role === "user" && !("customType" in entry.message)) {
			return [...open, ...recent];
		}
		if (entry.type !== "custom" || entry.customType !== key) continue;
		const data = entry.data as { sessionId?: string; completedId?: number } | undefined;
		if (data?.sessionId !== sessionId || data.completedId === undefined) continue;
		const task = completed.get(data.completedId);
		if (task) {
			recent.push(task);
			completed.delete(task.id);
		}
	}
	return open;
}

type Snapshot = { tasks: Task[]; nextId: number };

export function restore(pi: ExtensionAPI, ctx: ExtensionContext, fork = false): Snapshot & { recoverable?: Snapshot } {
	const manager = ctx.sessionManager;
	const branch = manager.getBranch();
	let recoverId: string | undefined;
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		let raw: unknown;
		if (entry.type === "custom" && entry.customType === key) raw = entry.data;
		else if (entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === "todo") raw = entry.message.details;
		else continue;
		const data = raw as { sessionId?: string; tasks?: unknown; nextId?: number; recoverId?: string } | undefined;
		// Ordinary tool acknowledgements contain only an action. Custom entries must be snapshots.
		if (entry.type === "message" && !["tasks", "nextId", "sessionId"].some(field => Object.hasOwn(data ?? {}, field))) continue;
		if (!data || !validTasks(data.tasks) || (data.sessionId !== undefined && (typeof data.sessionId !== "string" || !data.sessionId.trim()))) {
			throw new Error("Invalid todo snapshot. Refusing to overwrite the task list.");
		}
		const sessionId = manager.getSessionId();
		const minimum = typeof data.nextId === "number" && Number.isSafeInteger(data.nextId) && data.nextId > 0 ? data.nextId : 1;
		const snapshot = { tasks: data.tasks, nextId: reserve(data.tasks, minimum) };
		if (recoverId) {
			if (entry.id !== recoverId || data.sessionId !== undefined) throw new Error("Legacy task source changed.");
			return { tasks: [], nextId: 1, recoverable: snapshot };
		}
		if (data.sessionId === sessionId && data.recoverId && !data.tasks.length) {
			recoverId = data.recoverId;
			continue;
		}
		let ambiguous = false;
		let inherited = data.sessionId !== sessionId;
		if (data.sessionId === undefined) {
			const header = manager.getHeader();
			// In-memory forks lack parentSession. A previous mask identifies the copied
			// branch even after navigating back before that mask or reloading the tool.
			const predatesSession = !header || !(Date.parse(entry.timestamp) > Date.parse(header.timestamp));
			ambiguous = !fork && !manager.getSessionFile() && predatesSession;
			inherited = fork || ambiguous || Boolean(header?.parentSession && predatesSession)
				|| manager.getEntries().some(e => {
					if (e.type !== "custom" || e.customType !== key || !e.parentId) return false;
					const mask = e.data as { sessionId?: string; forkMask?: boolean } | null;
					return mask?.sessionId === sessionId && mask.forkMask === true
						&& manager.getBranch(e.parentId).some(parent => parent.id === entry.id);
				});
		}
		if (inherited) {
			// Mask inherited tasks for the independent loop reader, even before the first tool call.
			pi.appendEntry(key, { sessionId, tasks: [], nextId: 1, forkMask: true, ...(ambiguous ? { recoverId: entry.id } : {}) });
			if (ambiguous) {
				ctx.ui.notify("Legacy tasks may belong to a parent session. Use /todos import before creating tasks to adopt them.", "warning");
				return { tasks: [], nextId: 1, recoverable: snapshot };
			}
			return { tasks: [], nextId: 1 };
		}
		return snapshot;
	}
	return { tasks: [], nextId: 1 };
}
