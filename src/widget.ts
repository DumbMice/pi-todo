import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import type { Task } from "./tasks.ts";

function label(task: Task) {
	const form = task.status === "in_progress" && task.activeForm?.trim();
	return (form || task.subject).replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ");
}

export function taskWidget(tasks: Task[], collapsed: boolean) {
	const active = tasks.filter(t => t.status === "in_progress");
	const pending = tasks.filter(t => t.status === "pending");
	const count = active.length + pending.length;
	const completed = tasks.filter(t => t.status === "completed");
	const done = completed.length;
	if (!count && !done) return undefined;
	const rows = [...[...active, ...pending].slice(0, 4), ...completed.slice(0, 3)];
	const hidden = count + done - rows.length;
	const digits = Math.max(...rows.map(t => String(t.id).length));

	return (_tui: unknown, theme: Pick<Theme, "fg" | "bold">) => ({
		invalidate() {},
		render(width: number) {
			if (width < 1) return [];
			const muted = (s: string) => theme.fg("muted", s);
			const accent = (s: string) => theme.fg("accent", theme.bold(s));
			const compact = width < 36;
			const lines: string[] = [];
			let heading = theme.bold("Tasks");
			if (count) heading += `  ${muted(`${count} open`)}`;
			if (collapsed && active.length) {
				heading += `   ${accent(`▶ ${label(active[0])}`)}`;
			} else if (done && (!compact || !count)) {
				if (count) heading += `  ${theme.fg("dim", "·")}`;
				heading += `  ${theme.fg("success", `✓ ${done} done`)}`;
			}
			lines.push(heading);
			if (!collapsed) {
				for (const task of rows) {
					const current = task.status === "in_progress";
					const blockers = task.blockedBy ?? [];
					const blocked = blockers.length > 0;
					const id = compact ? "" : theme.fg("dim", `#${task.id}`.padEnd(digits + 1)) + "  ";
					if (task.status === "completed") {
						lines.push(`${theme.fg("success", "✓")} ${id}${muted(label(task))}`);
						continue;
					}
					const icon = current ? accent("▶") : blocked ? theme.fg("warning", "◇") : muted("○");
					const text = current ? accent(label(task)) : theme.fg("text", label(task));
					const note = blocked ? muted(`  ← ${blockers.map(n => `#${n}`).join(", ")}`) : "";
					lines.push(`${icon} ${id}${text}${note}`);
				}
				if (hidden) lines.push(muted(`  + ${hidden} more  ·  /todos`));
			}
			return lines.map(line => truncateToWidth((compact ? "" : " ") + line, width, "…"));
		},
	});
}
