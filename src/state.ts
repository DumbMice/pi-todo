import { isDeepStrictEqual } from "node:util";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { Task } from "./tasks.ts";
import { validateGoals, type Snapshot } from "./goals.ts";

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

type Stored = { parentSession?: string | null; forkMask?: boolean; sessionId?: string; tasks?: unknown; nextId?: number; recoverId?: string; goals?: unknown; nextGoalId?: number };

function reserve(records: { id: number }[], counter?: number, previous = 1) {
	// MAX_SAFE_INTEGER + 1 is the exhausted sentinel, never an allocatable ID.
	const minimum = typeof counter === "number" && (Number.isSafeInteger(counter) || counter === Number.MAX_SAFE_INTEGER + 1)
		? Math.max(previous, counter) : previous;
	return records.reduce((n, record) => Math.max(n, record.id + 1), minimum);
}

function readSnapshot(data: Stored | undefined, base?: Snapshot): Snapshot {
	if (!data || !validTasks(data.tasks) || (data.sessionId !== undefined && (typeof data.sessionId !== "string" || !data.sessionId.trim()))) {
		throw new Error("Invalid todo snapshot. Refusing to overwrite the task list.");
	}
	if ((base || data.goals !== undefined) && (data.recoverId !== undefined || data.forkMask === true)) {
		throw new Error("Invalid goal snapshot. Recovery masks cannot carry goals.");
	}
	const goals = base ? base.goals : data.goals === undefined ? [] : data.goals;
	if (base) {
		// Missing standalone tasks are allowed; every linked ID must retain its scope.
		const scopes = new Map(data.tasks.map(t => [t.id, t.goalId]));
		if ((data.goals !== undefined && !isDeepStrictEqual(data.goals, goals)) || base.tasks.some(t => scopes.get(t.id) !== t.goalId)) {
			throw new Error("Invalid goal snapshot. Conflicting todo history; refusing to overwrite goals.");
		}
	}
	validateGoals(goals, data.tasks);
	// rpiv-todo keeps completed prerequisites. Normalize only after checking links.
	const done = new Set(data.tasks.filter(t => t.status === "completed").map(t => t.id));
	const tasks = data.tasks.map(t => t.blockedBy?.some(id => done.has(id))
		? { ...t, blockedBy: t.blockedBy.filter(id => !done.has(id)) } : t);
	return { tasks, nextId: reserve(tasks, data.nextId, base?.nextId),
		goals, nextGoalId: reserve(goals, data.nextGoalId, base?.nextGoalId) };
}

export function save(pi: ExtensionAPI, ctx: ExtensionContext, state: Snapshot, completedId?: number) {
	const { tasks, nextId, goals, nextGoalId } = state;
	pi.appendEntry(key, { sessionId: ctx.sessionManager.getSessionId(), parentSession: ctx.sessionManager.getHeader()?.parentSession ?? null,
		tasks, nextId, goals, nextGoalId,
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

// A custom snapshot starts a new history, even if an older manager omitted goals.
function history(branch: SessionEntry[], end: number) {
	const results: { entry: SessionEntry; data: Stored }[] = [];
	let custom;
	let start = end;
	while (start > 0) {
		const entry = branch[--start];
		if (entry.type === "custom" && entry.customType === key) {
			custom = { entry, data: entry.data as Stored | undefined };
			break;
		}
		if (entry.type !== "message" || entry.message.role !== "toolResult" || entry.message.toolName !== "todo") continue;
		const data = entry.message.details as Stored | undefined;
		// Ordinary tool acknowledgements contain only an action.
		if (data && ["tasks", "nextId", "sessionId", "goals", "nextGoalId"].some(field => Object.hasOwn(data, field))) {
			results.push({ entry, data });
		}
	}
	return { custom, results: results.reverse(), start };
}

const empty = (): Snapshot => ({ tasks: [], nextId: 1, goals: [], nextGoalId: 1 });

export function restore(pi: ExtensionAPI, ctx: ExtensionContext, fork = false): Snapshot & { recoverable?: Snapshot } {
	const manager = ctx.sessionManager;
	const branch = manager.getBranch();
	const sessionId = manager.getSessionId();
	// Mask inherited tasks for the independent loop reader, even before the first tool call.
	const header = manager.getHeader();
	const parentSession = header?.parentSession ?? null;
	const mask = (recoverId?: string) => pi.appendEntry(key, { sessionId, parentSession, tasks: [], nextId: 1, forkMask: true, ...(recoverId ? { recoverId } : {}) });
	const foreign = (id?: string) => typeof id === "string" && id.trim() && id !== sessionId;
	let recoverId: string | undefined;
	let end = branch.length;
	while (end > 0) {
		const { custom, results, start } = history(branch, end);
		const latest = results.at(-1) ?? custom;
		if (!latest) break;
		const goalState = custom?.data?.goals !== undefined ? custom : undefined;
		const source = goalState ?? latest;
		const owner = source.data?.sessionId;
		if (foreign(custom?.data?.sessionId) || results.some(r => foreign(r.data.sessionId))) {
			mask();
			return empty();
		}
		if (recoverId && (latest.entry.id !== recoverId || owner !== undefined)) throw new Error("Legacy task source changed.");
		let ambiguous = false;
		const predatesSession = !header || !(Date.parse(source.entry.timestamp) > Date.parse(header.timestamp));
		// --fork can reuse the parent's ID in a different session directory. The
		// parent boundary distinguishes the two even for same-millisecond writes.
		const origin = source.data?.parentSession;
		if (!recoverId && owner === sessionId && (fork || (parentSession !== null
			&& (origin === undefined ? predatesSession : origin !== parentSession)))) {
			mask();
			return empty();
		}
		if (owner !== sessionId && !recoverId) {
			// A definitive mask identifies the copied branch after tree navigation.
			// A pending import is not evidence of inheritance.
			const inherited = fork || (header?.parentSession && predatesSession)
				|| manager.getEntries().some(e => {
					if (e.type !== "custom" || e.customType !== key || !e.parentId) return false;
					const data = e.data as { sessionId?: string; forkMask?: boolean; recoverId?: string } | null;
					return data?.sessionId === sessionId && data.forkMask === true && !data.recoverId
						&& manager.getBranch(e.parentId).some(parent => parent.id === source.entry.id);
				});
			if (inherited) {
				mask();
				return empty();
			}
			ambiguous = !manager.getSessionFile() && predatesSession;
		}
		let snapshot = readSnapshot(source.data);
		if (goalState && results.length) {
			// Linked tasks must survive every step. Standalone rows may disappear,
			// but their IDs cannot later be claimed by a goal in this replay.
			const standalone = new Set<number>();
			for (const result of results) {
				for (const task of snapshot.tasks) if (task.goalId === undefined) standalone.add(task.id);
				snapshot = readSnapshot(result.data, snapshot);
				if (snapshot.tasks.some(t => t.goalId !== undefined && standalone.has(t.id))) {
					throw new Error("Invalid goal snapshot. A standalone task changed scope.");
				}
			}
		} else if (results.some(({ data }) => (data.goals !== undefined && !isDeepStrictEqual(data.goals, []))
			|| (Array.isArray(data.tasks) && data.tasks.some(task => task?.goalId !== undefined)))) {
			throw new Error("Invalid goal snapshot. Todo results cannot establish goals.");
		}
		if (recoverId) return { ...empty(), recoverable: snapshot };
		if (latest === custom && owner === sessionId && custom.data?.recoverId && !snapshot.tasks.length) {
			recoverId = custom.data.recoverId;
			end = start;
			continue;
		}
		if (ambiguous) {
			mask(latest.entry.id);
			ctx.ui.notify("Legacy tasks may belong to a parent session. Use /todos import before creating tasks to adopt them.", "warning");
			return { ...empty(), recoverable: snapshot };
		}
		return snapshot;
	}
	return empty();
}
