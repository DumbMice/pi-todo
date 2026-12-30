import test from "node:test";
import assert from "node:assert/strict";
import { stripVTControlCharacters as plain } from "node:util";
import { visibleWidth } from "@earendil-works/pi-tui";
import { taskWidget } from "../src/widget.ts";
import type { Task } from "../src/tasks.ts";

const tasks: Task[] = [
	{ id: 1, status: "completed", subject: "Previous task" },
	{ id: 2, status: "pending", subject: "Release", blockedBy: [12] },
	{ id: 12, status: "in_progress", subject: "Test", activeForm: "Testing 中文 👩‍💻\n\x1b[31m wide text" },
	{ id: 13, status: "deleted", subject: "Deleted task" },
	...Array.from({ length: 4 }, (_, i) => ({ id: i + 20, status: "pending" as const, subject: `Item ${i}` })),
];
const theme = {
	fg: (_: string, s: string) => `\x1b[36m${s}\x1b[39m`,
	bold: (s: string) => `\x1b[1m${s}\x1b[22m`,
};

test("the widget highlights active work, identifies blockers and summarizes overflow", () => {
	const rows = taskWidget(tasks, false)!(null, theme).render(90).map(plain);
	assert.equal(rows.length, 7);
	assert.match(rows[0], /6 open.*1 done/);
	assert.match(rows[1], /▶ #12 +Testing/);
	assert.match(rows[2], /◇ #2 +Release +← #12/);
	assert.match(rows[3], /○ #20/);
	assert.match(rows[5], /✓ #1 +Previous task/);
	assert.match(rows[6], /2 more.*\/todos/);
	assert.doesNotMatch(rows.join(""), /Deleted task/);
	assert.equal(taskWidget([tasks[3]], false), undefined);
	const finished = taskWidget([tasks[0]], false)!(null, theme).render(32).map(plain);
	assert.match(finished[0], /✓ 1 done/);
	assert.match(finished[1], /✓ Previous task/);
});

for (const collapsed of [true, false]) {
	test(`resizing keeps styled lines within terminal columns (collapsed: ${collapsed})`, () => {
		const widget = taskWidget(tasks, collapsed)!(null, theme);
		const initial = widget.render(90);
		if (collapsed) assert.equal(initial.length, 1);
		assert.match(plain(initial.join("")), /▶.*Testing/);
		for (let width = 90; width >= 1; width--) {
			for (const line of widget.render(width)) {
				assert.ok(visibleWidth(line) <= width, `overflow at width ${width}`);
				assert.doesNotMatch(line, /[\r\n]|\x1b\[31m/);
			}
		}
		widget.invalidate();
		assert.deepEqual(widget.render(90), initial);
	});
}
