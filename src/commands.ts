import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { scoped, summary, type Goal, type Snapshot } from "./goals.ts";
import { requestTasks } from "./state.ts";
import type { Task } from "./tasks.ts";

const options = {
	open: "All unfinished tasks in this scope",
	all: "All scopes, including completed work",
	active: "In-progress tasks",
	pending: "Pending tasks, including blocked ones",
	blocked: "Tasks waiting on prerequisites",
	completed: "Completed tasks in this scope",
	view: "Switch between tasks and goals",
	toggle: "Collapse or expand the widget",
	import: "Adopt a legacy list after a migration warning",
	dismiss: "Decline the pending legacy import and start empty",
};

function clean(s: string) {
	return s.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ");
}
function matches(prefix: string, entries: string[][]) {
	const hits = entries.filter(([value]) => value.startsWith(prefix.trimStart().toLowerCase()));
	return hits.length ? hits.map(([value, description]) => ({ value, label: value, description: clean(description) })) : null;
}
export const completeTodo = (prefix: string, key: string) => matches(prefix, Object.entries({ ...options, view: `${key} · ${options.view}` }));
export function completeGoals(prefix: string, goals: Goal[], key: string) {
	const items = [["all", "Include completed and cancelled goals"], ["toggle", `${key} · ${options.view}`]];
	if (goals.some(g => g.status === "active")) items.push(["pause", "Pause the current goal"]);
	else for (const g of goals) {
		if (g.status === "paused" || g.status === "blocked") items.push([`resume ${g.id}`, g.subject]);
	}
	for (const g of goals) {
		if (prefix.trim() || !["completed", "cancelled"].includes(g.status)) items.push([String(g.id), g.subject]);
	}
	return matches(prefix, items);
}

export function selectTasks(ctx: ExtensionContext, state: Snapshot, filter: string): Task[] {
	const tasks = filter === "all" ? state.tasks : scoped(state);
	switch (filter) {
		case "": return requestTasks(ctx, tasks);
		case "open": return tasks.filter(t => t.status === "in_progress" || t.status === "pending");
		case "active": return tasks.filter(t => t.status === "in_progress");
		case "pending": case "completed": return tasks.filter(t => t.status === filter);
		case "blocked": return tasks.filter(t => t.status === "pending" && t.blockedBy?.length);
		case "all": return tasks.filter(t => t.status !== "deleted");
		default: throw new Error(`Use /todos ${Object.keys(options).join(" | ")}`);
	}
}

type Palette = Pick<Theme, "fg" | "bold">;
function goalHeading(theme: Palette, goal: Goal, tasks: Task[]) {
	const { done, total } = summary(goal, tasks);
	const color = goal.status === "active" ? "accent" : goal.status === "completed" ? "success"
		: goal.status === "blocked" ? "warning" : "muted";
	const icon = goal.status === "active" ? "◆" : goal.status === "completed" ? "✓" : "◇";
	return theme.fg(color, theme.bold(`${icon} #${goal.id} ${clean(goal.subject)}`))
		+ theme.fg("muted", `  ${done}/${total}  ·  ${goal.status}`);
}

export function goalReport(theme: Palette, state: Snapshot, id?: number, all = false) {
	const goals = state.goals.filter(g => id ? g.id === id : all || !["completed", "cancelled"].includes(g.status));
	if (!goals.length) return theme.fg("muted", "No matching goals");
	const lines = [theme.bold(id ? "Goal details" : all ? "All goals" : "Open goals")];
	for (const goal of goals) {
		lines.push(goalHeading(theme, goal, scoped(state, goal.id)));
		if (id) {
			if (goal.description) lines.push(`  ${theme.fg("text", clean(goal.description))}`);
			lines.push(theme.fg("muted", "  Acceptance criteria"));
			for (const criterion of goal.acceptanceCriteria) lines.push(`    ${theme.fg("text", `• ${clean(criterion)}`)}`);
			for (const [key, value] of [["Progress", goal.progress], ["Reason", goal.reason], ["Evidence", goal.evidence]]) {
				if (value) lines.push(`  ${theme.fg("muted", `${key}:`)} ${theme.fg("text", clean(value))}`);
			}
		}
	}
	return lines.join("\n");
}

export function taskReport(theme: Palette, state: Snapshot, tasks: Task[], filter: string) {
	const title = filter ? `${filter[0].toUpperCase()}${filter.slice(1)} tasks` : "Tasks";
	const done = tasks.filter(t => t.status === "completed").length;
	const lines = [theme.fg("text", theme.bold(title)) + theme.fg("muted", `  ${tasks.length - done} open`)
		+ (done ? theme.fg("success", `  ✓ ${done} done`) : "")];
	if (!tasks.length) return theme.fg("muted", `${title}  ·  No matching tasks`);
	const groups = new Map<number, Task[]>();
	for (const t of tasks) {
		const scope = t.goalId ?? 0;
		if (!groups.has(scope)) groups.set(scope, []);
		groups.get(scope)!.push(t);
	}
	const digits = tasks.reduce((max, t) => Math.max(max, String(t.id).length), 1);
	const order = { in_progress: 0, pending: 1, completed: 2, deleted: 3 };
	const goals = new Map(state.goals.map(g => [g.id, g]));
	for (const [id, rows] of groups) {
		const goal = goals.get(id);
		if (goal) lines.push(goalHeading(theme, goal, filter === "all" ? rows : scoped(state, id)));
		else if (groups.size > 1) lines.push(theme.fg("muted", "Standalone"));
		for (const t of rows.sort((a, b) => order[a.status] - order[b.status])) {
			const active = t.status === "in_progress";
			const finished = t.status === "completed";
			const refs = t.blockedBy ?? [];
			const icon = active ? theme.fg("accent", "▶") : finished ? theme.fg("success", "✓")
				: refs.length ? theme.fg("warning", "◇") : theme.fg("muted", "○");
			const subject = clean(t.subject);
			const text = active ? theme.fg("accent", theme.bold(subject)) : finished
				? theme.fg("muted", `\x1b[9m${subject}\x1b[29m`) : theme.fg("text", subject);
			const note = refs.length ? theme.fg("warning", `  ← ${refs.map(n => `#${n}`).join(", ")}`) : "";
			lines.push(`  ${icon} ${theme.fg("dim", `#${t.id}`.padEnd(digits + 1))}  ${text}${note}`);
		}
	}
	return lines.join("\n");
}
