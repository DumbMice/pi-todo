import type { Args, GoalArgs } from "./index.ts";
import { apply, type Task } from "./tasks.ts";

export type Goal = {
	id: number;
	subject: string;
	status: "active" | "paused" | "blocked" | "completed" | "cancelled";
	acceptanceCriteria: string[];
	description?: string;
	progress?: string;
	reason?: string;
	evidence?: string;
};
export type Snapshot = { tasks: Task[]; nextId: number; goals: Goal[]; nextGoalId: number };

const nonempty = (s: unknown): s is string => typeof s === "string" && !!s.trim();
function required(value: string | undefined, name: string) {
	if (!nonempty(value)) throw new Error(`Provide ${name}.`);
	return value.trim();
}
function validCriteria(items: unknown): items is string[] {
	return Array.isArray(items) && items.length > 0 && items.every(nonempty);
}

export function validateGoals(goals: unknown, tasks: Task[]): asserts goals is Goal[] {
	const fail = () => { throw new Error("Invalid goal snapshot. Refusing to overwrite goals."); };
	if (!Array.isArray(goals)) throw new Error("Invalid goal snapshot.");
	const byId = new Map<number, Goal>();
	let active = false;
	for (const goal of goals) {
		if (!goal || !Number.isSafeInteger(goal.id) || goal.id < 1 || byId.has(goal.id) || !nonempty(goal.subject)
			|| !validCriteria(goal.acceptanceCriteria) || !["active", "paused", "blocked", "completed", "cancelled"].includes(goal.status)
			|| [goal.description, goal.progress, goal.reason, goal.evidence].some(v => v !== undefined && typeof v !== "string")
			|| (goal.status === "completed" && !nonempty(goal.evidence))
			|| (["blocked", "cancelled"].includes(goal.status) && !nonempty(goal.reason))
			|| (goal.status === "active" && active)) fail();
		if (goal.status === "active") active = true;
		byId.set(goal.id, goal);
	}
	const scopes = new Map(tasks.map(t => [t.id, t.goalId]));
	for (const t of tasks) {
		if (t.goalId !== undefined && !byId.has(t.goalId)) fail();
		if (t.goalId && byId.get(t.goalId)?.status === "completed" && isOpen(t)) fail();
		if (t.blockedBy?.some(id => scopes.get(id) !== t.goalId)) fail();
	}
}

const isOpen = (t: Task) => t.status === "pending" || t.status === "in_progress";
export const activeGoal = (state: Snapshot) => state.goals.find(g => g.status === "active");
export function scoped(state: Snapshot, goalId = activeGoal(state)?.id) {
	return state.tasks.filter(t => t.goalId === (goalId || undefined));
}
export function summary(goal: Goal, tasks: Task[]) {
	const visible = tasks.filter(t => t.status !== "deleted");
	return { id: goal.id, subject: goal.subject, done: visible.filter(t => !isOpen(t)).length, total: visible.length };
}

export function changeGoal(state: Snapshot, args: GoalArgs): { state: Snapshot; text: string } {
	const { action } = args;
	if (args.tasks !== undefined && action !== "create") throw new Error("Use tasks only with goal create.");
	const current = activeGoal(state);
	if (action === "list") {
		const rows = state.goals.filter(g => args.includeClosed || !["completed", "cancelled"].includes(g.status));
		const text = rows.map(g => {
			const { done, total } = summary(g, scoped(state, g.id));
			return `[${g.status}] #${g.id} ${g.subject.replace(/[\x00-\x1f\x7f-\x9f]/g, " ")} (${done}/${total})`;
		}).join("\n");
		return { state, text: text || "No matching goals" };
	}
	if (action === "create") {
		if (current) throw new Error(`Pause or finish active goal #${current.id} first.`);
		if (!validCriteria(args.acceptanceCriteria)) throw new Error("Provide nonempty acceptanceCriteria.");
		const id = state.nextGoalId;
		if (!Number.isSafeInteger(id + 1)) throw new Error("No goal IDs available.");
		const goal: Goal = { id, subject: required(args.subject, "a subject"), status: "active",
			acceptanceCriteria: args.acceptanceCriteria.map(s => s.trim()), description: args.description, progress: args.progress };
		const created = { ...state, goals: [...state.goals, goal], nextGoalId: id + 1 };
		const text = `Created active goal #${id}`;
		if (args.tasks === undefined) return { state: created, text };
		const batch = changeTask(created, { action: "create", tasks: args.tasks });
		const ids = batch.state.tasks.slice(state.tasks.length).map(t => `#${t.id}`);
		return { state: batch.state, text: `${text}; tasks ${ids.join(", ")}` };
	}
	const goal = state.goals.find(g => g.id === (args.id ?? current?.id));
	if (!goal) throw new Error("Specify a goal id or create an active goal first.");
	if (action === "get") return { state, text: JSON.stringify({ ...goal, ...summary(goal, scoped(state, goal.id)) }) };
	if (goal.status === "completed" || goal.status === "cancelled") throw new Error("Closed goals are read-only.");
	const next = { ...goal };
	switch (action) {
		case "update":
			if ([args.subject, args.description, args.progress, args.acceptanceCriteria].every(x => x === undefined)) throw new Error("Specify a goal field to update.");
			if (args.subject !== undefined) next.subject = required(args.subject, "a subject");
			if (args.description !== undefined) next.description = args.description;
			if (args.progress !== undefined) next.progress = args.progress;
			if (args.acceptanceCriteria !== undefined) {
				if (!validCriteria(args.acceptanceCriteria)) throw new Error("Provide nonempty acceptanceCriteria.");
				next.acceptanceCriteria = args.acceptanceCriteria.map(s => s.trim());
			}
			break;
		case "resume":
			if (current) throw new Error(`Goal #${current.id} is already active. Pause it before switching.`);
			next.status = "active";
			delete next.reason;
			break;
		case "cancel":
			next.status = "cancelled";
			next.reason = required(args.reason, "a cancellation reason");
			break;
		case "pause": case "block": case "complete":
			if (goal.status !== "active") throw new Error("Resume this goal first.");
			if (action === "complete") {
				if (scoped(state, goal.id).some(isOpen)) throw new Error("Finish the open tasks before verifying this goal.");
				next.evidence = required(args.evidence, "verification evidence for the acceptance criteria");
				next.status = "completed";
			} else {
				next.status = action === "pause" ? "paused" : "blocked";
				next.reason = action === "block" ? required(args.reason, "a blocking reason") : args.reason;
			}
			break;
	}
	return { state: { ...state, goals: state.goals.map(g => g.id === next.id ? next : g) }, text: `Goal #${next.id} ${next.status}` };
}

export function changeTask(state: Snapshot, args: Args) {
	const active = activeGoal(state)?.id ?? 0;
	const scope = args.goalId ?? active;
	if (scope && !state.goals.some(g => g.id === scope)) throw new Error("Unknown goal id.");
	if (scope !== active && args.action !== "list" && args.action !== "get") throw new Error("Only the current scope can be changed. Switch goals first.");
	const tasks = scoped(state, scope);
	const result = apply(tasks, args, state.nextId);
	if (result.tasks === tasks) return { state, text: result.text };
	// Preserve global ID order and the other scopes, even for clear and batch creation.
	const changed = new Map(result.tasks.map(t => [t.id, t]));
	const merged = state.tasks.map(t => changed.get(t.id) ?? t);
	for (const task of result.tasks.slice(tasks.length)) merged.push(scope ? { ...task, goalId: scope } : task);
	const nextId = Math.max(state.nextId, (merged.at(-1)?.id ?? 0) + 1);
	return { state: { ...state, tasks: merged, nextId }, text: result.text };
}
