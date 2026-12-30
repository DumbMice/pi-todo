import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'pi-goals-'));
const loop = resolve(process.env.PI_LOOP_PATH ?? '../pi-todo-loop/src/index.ts');
function run(scenario, file = scenario) {
	const path = join(home, `${file}.jsonl`);
	const output = execFileSync(resolve('node_modules/.bin/pi'), ['--offline', '--no-extensions', '--mode', 'json',
		'-e', resolve('src/index.ts'), '-e', loop, '-e', resolve('test/integration/goal-provider.ts'),
		'--tools', 'goal,todo,todo_loop_block', '--model', 'goal-test/mock', '--session', path, '-p', scenario], {
		cwd: home, encoding: 'utf8', timeout: 25000, maxBuffer: 8e6,
		env: { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: join(home, 'agent'), PI_OFFLINE: '1', PI_GOAL_CASE: scenario },
	});
	const events = output.trim().split('\n').map(line => JSON.parse(line));
	const calls = events.filter(e => e.type === 'tool_execution_end');
	for (const event of calls) assert.equal(event.isError, false, JSON.stringify(event.result));
	for (const event of events) assert.notEqual(event.message?.stopReason, 'error', event.message?.errorMessage);
	const entries = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
	const state = entries.findLast(e => e.customType === 'rpiv-todo-state').data;
	const reminders = entries.filter(e => e.customType === 'todo-loop:continue');
	assert.ok(reminders.every(e => !e.display && !e.content.includes('CSV export')));
	console.log(`${scenario}: ${calls.length} calls, ${reminders.length} cumulative reminders, goal ${state.goals[0].status}`);
	return { state, reminders, calls };
}
try {
	const h = run('handoff');
	assert.equal(h.calls[0].result.content[0].text, 'Created active goal #1; tasks #1, #2');
	assert.equal(h.calls[3].result.content[0].text, '[in_progress] #2 Run test');
	assert.equal(h.state.tasks[0].owner, 'dev');
	assert.equal(h.state.tasks[0].activeForm, 'Adding fixture');
	assert.deepEqual(h.state.tasks[0].metadata, { format: 'csv' });
	assert.deepEqual(h.reminders.map(e => e.content.includes('acceptance criteria')), [false, true]);
	assert.equal(h.state.goals[0].status, 'completed');
	assert.deepEqual(h.state.tasks.map(t => [t.status, t.goalId]), [['completed', 1], ['completed', 1]]);
	const v = run('verify');
	assert.equal(v.state.goals[0].status, 'completed');
	assert.equal(v.calls.length, 9);
	assert.deepEqual(v.state.tasks.map(t => [t.status, t.goalId]), [['completed', 1], ['completed', 1]]);
	assert.deepEqual(v.reminders.map(e => e.content.includes('acceptance criteria')), [false, true, true]);
	const w = run('wait');
	assert.equal(w.state.goals[0].status, 'active');
	assert.equal(w.reminders.length, 1);
	assert.equal(w.calls.at(-1).toolName, 'todo_loop_block');
	const r = run('resume', 'wait');
	assert.match(r.calls[0].result.content[0].text, /Waiting on approval/);
	assert.equal(r.state.goals[0].status, 'completed');
	assert.equal(r.reminders.length, 2);
	const b = run('block');
	assert.equal(b.state.goals[0].status, 'blocked');
	assert.equal(b.reminders.length, 1);
	assert.equal(b.calls[4].result.content[0].text, '[pending] #1 Standalone work');
	assert.deepEqual(b.state.tasks.map(t => t.status), ['completed', 'pending']);
	const u = run('unblock', 'block');
	assert.match(u.calls[0].result.content[0].text, /Waiting for data/);
	assert.equal(u.calls[2].result.content[0].text, '[pending] #2 Goal work');
	assert.equal(u.state.goals[0].status, 'completed');
	assert.equal(u.reminders.length, 3);
	const p = run('pause');
	assert.equal(p.state.goals[0].status, 'paused');
	assert.equal(p.state.tasks[0].status, 'pending');
	assert.equal(p.reminders.length, 0);
} finally {
	rmSync(home, { recursive: true, force: true });
}
