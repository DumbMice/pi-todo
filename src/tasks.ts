import type { Args } from "./index.ts";

type Draft = NonNullable<Args["tasks"]>[number];
export type Task = Draft & { id: number; goalId?: number; status: "pending" | "in_progress" | "completed" | "deleted" };

function label(value?: string) {
	if (!value?.trim()) throw new Error("Provide a nonempty subject.");
	return value.trim();
}

function clean(text: string) {
	return text.replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
}

function row(t: Task) {
	const deps = t.blockedBy?.length ? ` (blocked by ${t.blockedBy.map(id => `#${id}`).join(", ")})` : "";
	return `[${t.status}] #${t.id} ${clean(t.subject)}${deps}`;
}

function visible(t: Task, args: Args) {
	if (args.status && args.status !== "open") return t.status === args.status;
	if (t.status === "completed") return !args.status && args.includeCompleted;
	if (t.status === "deleted") return !args.status && args.includeDeleted;
	return true;
}

function dependencies(tasks: Task[], id: number, refs: number[]) {
	const pending = [...new Set(refs)];
	if (!pending.length) return [];
	const byId = new Map(tasks.map(t => [t.id, t]));
	const seen = new Set<number>();
	while (pending.length) {
		const next = pending.pop()!;
		if (next === id) throw new Error("Task dependencies cannot form a cycle.");
		if (seen.has(next)) continue;
		seen.add(next);
		const task = byId.get(next);
		if (!task || task.status === "deleted") throw new Error(`Unknown dependency #${next}.`);
		if (task.status !== "completed") pending.push(...(task.blockedBy ?? []));
	}
	return [...new Set(refs)].filter(ref => byId.get(ref)?.status !== "completed");
}

function patch(t: Task, draft: Partial<Draft>): Task {
	const out = { ...t };
	if (draft.subject !== undefined) out.subject = label(draft.subject);
	if (draft.description !== undefined) out.description = draft.description;
	if (draft.activeForm !== undefined) out.activeForm = draft.activeForm;
	if (draft.owner !== undefined) out.owner = draft.owner;
	if (draft.metadata !== undefined) out.metadata = draft.metadata;
	return out;
}

export function apply(tasks: Task[], args: Args, minimumId = 1): { tasks: Task[]; text: string } {
	const { action, status, startNextId } = args;
	if (startNextId !== undefined && (action !== "update" || status !== "completed")) {
		throw new Error("Use startNextId only with update and status completed.");
	}
	if (action === "list") {
		const rows = tasks.filter(t => visible(t, args)).map(row);
		return { tasks, text: rows.join("\n") || "No matching tasks" };
	}
	if (action === "create") {
		if (args.tasks && args.subject !== undefined) throw new Error("Use subject or tasks, not both.");
		if (status) throw new Error("New tasks start pending. Change status with update.");
		const drafts = args.tasks ?? [args];
		if (!drafts.length) throw new Error("Provide at least one task.");
		const start = tasks.reduce((n, t) => Math.max(n, t.id + 1), minimumId);
		const created = drafts.map((draft, i) => {
			const id = start + i;
			if (!Number.isSafeInteger(id)) throw new Error("No task IDs available.");
			const task = patch({ id, subject: label(draft.subject), status: "pending" }, draft);
			if (draft.blockedBy) task.blockedBy = dependencies(tasks, id, draft.blockedBy);
			return task;
		});
		return { tasks: [...tasks, ...created], text: `Created ${created.map(t => `#${t.id}`).join(", ")}` };
	}
	if (action === "clear") {
		return { tasks: tasks.map(t => ({ ...t, status: "deleted", blockedBy: [] })), text: "Cleared tasks" };
	}
	const current = tasks.find(t => t.id === args.id);
	if (!current) throw new Error("Provide an existing task id.");
	if (action === "get") return { tasks, text: JSON.stringify(current) };
	if (current.status === "deleted") throw new Error("This task was deleted.");
	if (status === "open") throw new Error("Use open only as a list filter.");
	if (action === "update" && ![status, args.subject, args.description, args.activeForm, args.owner,
		args.metadata, args.blockedBy, args.addBlockedBy, args.removeBlockedBy].some(v => v !== undefined)) {
		throw new Error("Specify a field to update.");
	}
	const next = patch(current, args);
	next.status = action === "delete" ? "deleted" : status ?? current.status;
	const closed = next.status === "deleted" || next.status === "completed";
	if (closed && (args.blockedBy?.length || args.addBlockedBy?.length || args.removeBlockedBy?.length)) {
		throw new Error("Closed tasks cannot have dependency changes.");
	}
	const refs = [...(args.blockedBy ?? current.blockedBy ?? []), ...(args.addBlockedBy ?? [])];
	next.blockedBy = closed ? [] : dependencies(tasks, next.id, refs.filter(id => !args.removeBlockedBy?.includes(id)));
	if (next.status === "in_progress" && next.blockedBy.length) throw new Error("Finish prerequisites before starting this task.");
	const updated = tasks.map(t => {
		if (t.id === next.id) return next;
		if (closed && t.blockedBy?.includes(next.id)) return { ...t, blockedBy: t.blockedBy.filter(id => id !== next.id) };
		return t;
	});
	const text = `#${next.id} ${next.status}`;
	if (startNextId === undefined) return { tasks: updated, text };
	if (current.status === "completed" || current.blockedBy?.length) {
		throw new Error("Finish an open, unblocked task before starting the next one.");
	}
	// Check readiness after releasing dependents. Neither intermediate list is persisted.
	if (updated.find(t => t.id === startNextId)?.status !== "pending") {
		throw new Error("Choose a different pending task in this scope for startNextId.");
	}
	const started = apply(updated, { action: "update", id: startNextId, status: "in_progress" });
	return { tasks: started.tasks, text: `${text}; ${started.text}` };
}
