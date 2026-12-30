import test from "node:test";
import assert from "node:assert/strict";
import { apply, type Task } from "../src/tasks.ts";

const history: Task[] = [
	{ id: 1, subject: "Done", status: "completed" },
	{ id: 2, subject: "Later", status: "pending" },
	{ id: 3, subject: "Now", status: "in_progress" },
	{ id: 4, subject: "Removed", status: "deleted" },
];

test("open output is identical with or without history", () => {
	const result = apply(history, { action: "list" });
	assert.equal(result.tasks, history);
	assert.equal(result.text, apply(history.slice(1, 3), { action: "list" }).text);
	assert.equal(result.text, "[pending] #2 Later\n[in_progress] #3 Now");
	assert.equal(apply(history, { action: "list", status: "open", includeCompleted: true }).text, result.text);
});

test("status selects one state and history flags are independent", () => {
	for (const task of history) {
		assert.equal(apply(history, { action: "list", status: task.status }).text,
			`[${task.status}] #${task.id} ${task.subject}`);
	}
	const deleted = apply(history, { action: "list", includeDeleted: true }).text;
	assert.match(deleted, /Removed/);
	assert.doesNotMatch(deleted, /Done/);
	assert.doesNotMatch(apply(history, { action: "list", includeCompleted: true }).text, /Removed/);
});

test("batch is atomic and subjects cannot inject extra rows", () => {
	assert.throws(() => apply(history, { action: "create", tasks: [{ subject: "ok" }, { subject: "  " }] }));
	assert.equal(history.length, 4);
	const { tasks, text } = apply(history, { action: "create", tasks: [{ subject: "A\nB" }, { subject: "C" }] });
	assert.equal(text, "Created #5, #6");
	assert.equal(apply(tasks, { action: "list" }).text.split("\n").length, 4);
});

test("cycles and early starts fail, completion releases the dependent", () => {
	const { tasks } = apply(history, { action: "create", subject: "Dependent", blockedBy: [2] });
	assert.throws(() => apply(tasks, { action: "update", id: 2, addBlockedBy: [5] }), /cycle/);
	assert.throws(() => apply(tasks, { action: "update", id: 5, status: "in_progress" }), /prerequisites/);
	const done = apply(tasks, { action: "update", id: 2, status: "completed" });
	assert.deepEqual(done.tasks.at(-1)?.blockedBy, []);
	assert.deepEqual(tasks.at(-1)?.blockedBy, [2]);
	assert.match(apply(done.tasks, { action: "update", id: 5, status: "in_progress" }).text, /in_progress/);
});

test("get includes private details omitted from list", () => {
	const { tasks } = apply(history, { action: "update", id: 2, description: "Details", owner: "Kai" });
	assert.doesNotMatch(apply(tasks, { action: "list" }).text, /Details|Kai/);
	assert.equal(JSON.parse(apply(tasks, { action: "get", id: 2 }).text).owner, "Kai");
});

test("closing a task cannot silently discard requested dependency changes", () => {
	for (const status of ["completed", "deleted"] as const) {
		assert.throws(() => apply(history, { action: "update", id: 2, status, blockedBy: [2, 999] }), /dependency/);
	}
});

test("delete and clear keep IDs reserved", () => {
	const { tasks } = apply(history, { action: "delete", id: 2 });
	assert.equal(tasks[1].status, "deleted");
	const cleared = apply(tasks, { action: "clear" }).tasks;
	assert.equal(apply(cleared, { action: "list" }).text, "No matching tasks");
	assert.equal(apply(cleared, { action: "create", subject: "Next" }).text, "Created #5");
});
