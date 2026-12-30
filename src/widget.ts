import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Task } from "./tasks.ts";
import type { Snapshot } from "./goals.ts";

function clean(text: string) {
	return text.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ");
}

function label(task: Task) {
	const form = task.status === "in_progress" && task.activeForm?.trim();
	return clean(form || task.subject);
}

function viewHint(key: string, destination: string) {
	return `${key}${key.startsWith("/") ? " →" : ""} ${destination}`;
}

function withHint(title: string, hint: string, width: number, theme: Pick<Theme, "fg">) {
	const room = width - visibleWidth(hint) - 3;
	if (room < 10) return title;
	const left = truncateToWidth(title, room, "…");
	return left + " ".repeat(Math.min(8, width - 1 - visibleWidth(left) - visibleWidth(hint))) + theme.fg("muted", hint);
}

export function taskWidget(tasks: Task[], collapsed: boolean, goal?: { subject: string; id: number; done: number; total: number }, viewKey?: string) {
	const active = tasks.filter(t => t.status === "in_progress");
	const pending = tasks.filter(t => t.status === "pending");
	const count = active.length + pending.length;
	const completed = tasks.filter(t => t.status === "completed");
	const done = completed.length;
	if (!goal && !count && !done && !viewKey) return undefined;
	const rows = [...[...active, ...pending].slice(0, 4), ...completed.slice(0, 3)];
	const hidden = count + done - rows.length;
	const digits = Math.max(1, ...rows.map(t => String(t.id).length));

	return (_tui: unknown, theme: Pick<Theme, "fg" | "bold">) => ({
		invalidate() {},
		render(width: number) {
			if (width < 1) return [];
			const muted = (s: string) => theme.fg("muted", s);
			const accent = (s: string) => theme.fg("accent", theme.bold(s));
			const compact = width < 36;
			const indent = compact ? "" : " ";
			const lines: string[] = [];
			let heading: string;
			let hint = viewKey ? viewHint(viewKey, "goals") : "";
			if (goal) {
				const progress = `  ${goal.done}/${goal.total}${count ? "" : "  verification pending"}`;
				const available = width - visibleWidth(hint) - 3;
				// Reserve space for the active task before the shortcut.
				if (available < progress.length + (collapsed && active.length ? 22 : 8)) hint = "";
				const room = (hint ? available : width - indent.length) - "◆ ".length - progress.length;
				const titleWidth = collapsed && active.length ? Math.floor(room / 2) : room;
				const subject = truncateToWidth(clean(goal.subject), Math.max(4, titleWidth), "…");
				heading = `${accent(`◆ ${subject}`)}${muted(progress)}`;
			} else {
				heading = theme.bold("Tasks");
				if (!count && !done) heading += muted("  No active goal");
				if (count) heading += `  ${muted(`${count} open`)}`;
			}
			if (collapsed && active.length) {
				if (!goal && width - visibleWidth(hint) - 3 < visibleWidth(heading) + 10) hint = "";
				heading += `   ${accent(`▶ ${label(active[0])}`)}`;
			} else if (!goal && done && (!compact || !count)) {
				if (count) heading += `  ${theme.fg("dim", "·")}`;
				heading += `  ${theme.fg("success", `✓ ${done} done`)}`;
			}
			lines.push(hint ? withHint(heading, hint, width, theme) : heading);
			if (!collapsed) {
				for (const task of rows) {
					const current = task.status === "in_progress";
					const blockers = task.blockedBy ?? [];
					const blocked = blockers.length > 0;
					const id = compact ? "" : theme.fg("dim", `#${task.id}`.padEnd(digits + 1)) + "  ";
					if (task.status === "completed") {
						const text = goal ? `\x1b[9m${label(task)}\x1b[29m` : label(task);
						lines.push(`${theme.fg("success", "✓")} ${id}${muted(text)}`);
						continue;
					}
					const icon = current ? accent("▶") : blocked ? theme.fg("warning", "◇") : muted("○");
					const text = current ? accent(label(task)) : theme.fg("text", label(task));
					const note = blocked ? muted(`  ← ${blockers.map(n => `#${n}`).join(", ")}`) : "";
					lines.push(`${icon} ${id}${text}${note}`);
				}
				if (hidden) lines.push(muted(`  + ${hidden} more  ·  /todos`));
			}
			return lines.map((line, i) => truncateToWidth(indent + (goal && i > 0 ? "  " : "") + line, width, "…"));
		},
	});
}

/** A display-only overview. Active work comes first, then suspended objectives. */
export function goalsWidget(state: Snapshot, viewKey: string) {
	const goals = state.goals.filter(g => g.status !== "completed" && g.status !== "cancelled");
	if (!goals.length) return undefined;
	goals.sort((a, b) => Number(b.status === "active") - Number(a.status === "active"));
	const rows = goals.slice(0, 5).map(goal => {
		const tasks = state.tasks.filter(t => t.goalId === goal.id && t.status !== "deleted");
		const done = tasks.filter(t => t.status === "completed").length;
		return { goal, progress: `${done}/${tasks.length}` };
	});
	return (_tui: unknown, theme: Pick<Theme, "fg" | "bold">) => ({
		invalidate() {},
		render(width: number) {
			if (width < 1) return [];
			const lines = [withHint(theme.bold(`Goals  ${goals.length} open`), viewHint(viewKey, "tasks"), width, theme)];
			for (const { goal, progress } of rows) {
				const active = goal.status === "active";
				const color = active ? "accent" : goal.status === "blocked" ? "warning" : "muted";
				const title = `${active ? "◆" : "◇"} #${goal.id} ${clean(goal.subject)}`;
				const suffix = `  ${progress}  ·  ${goal.status}`;
				const label = truncateToWidth(title, Math.max(6, width - 3 - suffix.length), "…");
				lines.push(`  ${theme.fg(color, active ? theme.bold(label) : label)}${theme.fg("muted", suffix)}`);
			}
			if (goals.length > rows.length) lines.push(theme.fg("muted", `  + ${goals.length - rows.length} more  ·  /goals`));
			return lines.map(line => truncateToWidth(" " + line, width, "…"));
		},
	});
}
