import test from "node:test";
import assert from "node:assert/strict";
import { stripVTControlCharacters as plain } from "node:util";
import { goalReport, taskReport } from "../src/commands.ts";
import type { Snapshot } from "../src/goals.ts";

const palette = { fg: (name: string, s: string) => `<${name}>${s}</${name}>`, bold: (s: string) => `**${s}**` };
const state: Snapshot = {
	goals: [{ id: 1, subject: "Export", status: "active", acceptanceCriteria: ["Tests pass"], progress: "Check\nquotes" }],
	tasks: [
		{ id: 1, subject: "Design", status: "completed", goalId: 1 },
		{ id: 2, subject: "Test", status: "in_progress", goalId: 1 },
		{ id: 3, subject: "Ship\x1b[31m", status: "pending", goalId: 1, blockedBy: [2] },
		{ id: 4, subject: "Other", status: "pending" },
	],
	nextId: 5, nextGoalId: 2,
};

test("all groups tasks by scope and marks active, blocked and completed rows without mutating history", () => {
	const view = taskReport(palette, state, state.tasks, "all");
	assert.match(view, /◆ #1 Export.*1\/3/);
	assert.match(view, /<accent>▶.*Test/);
	assert.match(view, /<warning>◇.*← #2/);
	assert.match(view, /<success>✓.*\x1b\[9mDesign\x1b\[29m/);
	assert.ok(view.indexOf("Test") < view.indexOf("Design"));
	assert.match(view, /Standalone.*\n.*Other/);
	assert.doesNotMatch(view, /\x1b\[31m/);
	assert.deepEqual(state.tasks.map(t => t.id), [1, 2, 3, 4]);
});

test("goal detail formats acceptance criteria and progress without raw JSON", () => {
	const view = plain(goalReport(palette, state, 1));
	assert.match(view, /Acceptance criteria.*\n.*• Tests pass/);
	assert.match(view, /Progress:.*Check quotes/);
});
