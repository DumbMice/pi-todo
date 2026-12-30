import test from "node:test";
import assert from "node:assert/strict";
import { stripVTControlCharacters as plain } from "node:util";
import { visibleWidth } from "@earendil-works/pi-tui";
import { goalsWidget, taskWidget } from "../src/widget.ts";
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

const goal = { id: 8, subject: "Ship release", done: 5, total: 11 };

test("collapsed views prioritize the active task over shortcut hints", () => {
	for (const current of [undefined, { ...goal, subject: "Long objective ".repeat(10) }]) {
		const widget = taskWidget(tasks, true, current, "Alt+G")!(null, theme);
		const narrow = plain(widget.render(30)[0]);
		assert.match(narrow, /▶ Test/);
		assert.doesNotMatch(narrow, /Alt\+G/);
		assert.match(plain(widget.render(80)[0]), /▶ Testing.*Alt\+G goals/);
	}
});

test("view hints fit resized terminals and leave room for the goal progress fraction", () => {
	const long = { ...goal, subject: "中文 task ".repeat(15) };
	const detail = taskWidget(tasks, false, long, "Ctrl+Alt+T")!(null, theme);
	const overview = goalsWidget({ tasks: [], nextId: 1, nextGoalId: 9,
		goals: [{ ...long, status: "active", acceptanceCriteria: ["Pass"] }] }, "Ctrl+Alt+T")!(null, theme);
	for (let width = 1; width <= 100; width++) {
		for (const line of [...detail.render(width), ...overview.render(width)]) assert.ok(visibleWidth(line) <= width);
		if (width >= 40) {
			assert.match(plain(detail.render(width)[0]), /5\/11.*Ctrl\+Alt\+T goals/);
			assert.match(plain(overview.render(width)[0]), /Ctrl\+Alt\+T tasks/);
		}
	}
});

test("goal progress counts all completions but only recent ones appear below open work", () => {
	const lines = taskWidget(tasks, false, goal)!(null, theme).render(90);
	const rows = lines.map(plain);
	assert.match(rows[0], /◆ Ship release +5\/11/);
	assert.match(rows[1], /▶ #12 +Testing/);
	assert.match(rows[2], /◇ #2 +Release +← #12/);
	assert.match(rows[5], /✓ #1 +Previous task/);
	assert.match(lines[5], /\x1b\[9mPrevious task\x1b\[29m/);
	assert.match(rows[6], /2 more.*\/todos/);
	assert.doesNotMatch(taskWidget(tasks, false)!(null, theme).render(90).join(""), /\x1b\[9m/);
	const collapsed = taskWidget(tasks, true, goal)!(null, theme).render(90).map(plain);
	assert.equal(collapsed.length, 1);
	assert.match(collapsed[0], /◆ Ship release +5\/11.*▶ Testing/);
});

test("a goal awaiting verification stays visible after recent completions clear", () => {
	const finished = { ...goal, done: 11 };
	const rows = taskWidget([tasks[0]], false, finished)!(null, theme).render(60).map(plain);
	assert.match(rows[0], /◆ Ship release +11\/11 +verification pending/);
	assert.match(rows[1], /✓ #1 +Previous task/);
	for (const collapsed of [true, false]) {
		assert.deepEqual(taskWidget([], collapsed, finished)!(null, theme).render(60).map(plain), [rows[0]]);
	}
});

test("goal titles are sanitized and leave room for progress in compact mode", () => {
	const subject = "Ship\n\x1b[31m\u202e中文\u2028👩‍💻".repeat(5);
	for (const collapsed of [true, false]) {
		const widget = taskWidget(tasks, collapsed, { ...goal, subject })!(null, theme);
		const heading = plain(widget.render(32)[0]);
		assert.match(heading, /◆ Ship.*… +5\/11/);
		if (collapsed) assert.match(heading, /▶ Test/);
		for (let width = 90; width >= 1; width--) {
			for (const line of widget.render(width)) {
				assert.ok(visibleWidth(line) <= width, `overflow at width ${width}`);
				assert.doesNotMatch(line, /[\r\n\u2028\u202e]|\x1b\[31m/);
			}
		}
	}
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
