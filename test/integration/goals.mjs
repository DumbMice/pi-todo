import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const home = mkdtempSync(join(tmpdir(), 'pi-goals-'));
const loop = resolve(process.env.PI_LOOP_PATH ?? '../pi-todo-loop/src/index.ts');
function run(scenario, file = scenario) {
	const tools = scenario === 'noBlock' ? 'todo,goal' : 'goal,todo,todo_loop_block';
	let path = file.endsWith('.jsonl') ? file : join(home, `${file}.jsonl`);
	const dir = join(home, 'child');
	const session = scenario === 'fork'
		? ['--fork', path, '--session-dir', dir, '--session-id', JSON.parse(readFileSync(path, 'utf8').split('\n')[0]).id]
		: ['--session', path];
	const output = execFileSync(resolve('node_modules/.bin/pi'), ['--offline', '--no-extensions', '--mode', 'json',
		'-e', resolve('src/index.ts'), '-e', loop, '-e', resolve('test/integration/goal-provider.ts'),
		'--tools', tools, '--model', 'goal-test/mock', ...session, '-p', scenario], {
		cwd: home, encoding: 'utf8', timeout: 25000, maxBuffer: 8e6,
		env: { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: join(home, 'agent'), PI_OFFLINE: '1', PI_GOAL_CASE: scenario },
	});
	const events = output.trim().split('\n').map(line => JSON.parse(line));
	const calls = events.filter(e => e.type === 'tool_execution_end');
	for (const event of calls) assert.equal(event.isError, scenario === 'invalid', JSON.stringify(event.result));
	for (const event of events) assert.notEqual(event.message?.stopReason, 'error', event.message?.errorMessage);
	if (scenario === 'fork') path = join(dir, readdirSync(dir).find(name => name.endsWith('.jsonl')));
	const entries = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
	const snapshots = entries.filter(e => e.customType === 'rpiv-todo-state');
	const state = snapshots.at(-1)?.data;
	const reminders = entries.filter(e => e.customType === 'todo-loop:continue');
	assert.ok(reminders.every(e => !e.display && !e.content.includes('CSV export')));
	console.log(`${scenario}: ${calls.length} calls, ${reminders.length} cumulative reminders, ${state ? state.goals?.[0]?.status ?? 'standalone' : 'no snapshot'}`);
	return { state, snapshots, reminders, calls, path, id: entries[0].id };
}
// Feed both readers identical histories. Neither package imports the other at runtime.
async function replay() {
	const { restore } = await import(pathToFileURL(resolve('src/state.ts')));
	const { readSnapshot } = await import(pathToFileURL(join(dirname(loop), 'state.ts')));
	const goal = { id: 1, subject: 'CSV export', status: 'active', acceptanceCriteria: ['Tests pass'] };
	const base = { type: 'custom', customType: 'rpiv-todo-state', data: { sessionId: 's', tasks: [], goals: [goal] } };
	const task = { id: 7, subject: 'Test', status: 'pending' };
	const result = details => ({ type: 'message', message: { role: 'toolResult', toolName: 'todo', details } });
	const linked = result({ tasks: [{ ...task, goalId: 1 }], nextId: 20 });
	const read = entries => restore({}, { sessionManager: {
		getSessionId: () => 's', getBranch: () => entries, getEntries: () => entries,
		getHeader: () => undefined, getSessionFile: () => 'fixture.jsonl',
	} });
	const good = [base, linked, result({ tasks: [{ ...task, goalId: 1, status: 'completed' }] })];
	assert.equal(read(good).nextId, 20);
	assert.equal(readSnapshot(good).activeGoalId, read(good).goals[0].id);
	assert.equal(readSnapshot(good).open.length, 0);
	for (const entries of [[base, linked, result({ tasks: [task] })], [linked], [linked, result({ tasks: [task] })],
		[base, result({ tasks: [task] }), result({ tasks: [] }), linked],
		[{ ...base, data: { ...base.data, recoverId: 'missing' } }],
		[{ ...base, data: { ...base.data, forkMask: true } }],
		[base, result({ nextId: 20 })], [base, result({ goals: [] })], [base, result({ nextGoalId: 3 })],
		[base, result({ tasks: null })], [{ ...base, data: { ...base.data, goals: [goal, { ...goal, id: 2 }] } }]]) {
		assert.throws(() => read(entries), /Invalid/);
		assert.equal(readSnapshot(entries).invalidGoalScope, true);
	}
}
try {
	await replay();
	const invalid = run('invalid');
	assert.equal(invalid.snapshots.length, 0);
	assert.equal(invalid.reminders.length, 0);
	assert.deepEqual(invalid.calls.map(e => [e.toolName, e.result.content[0].text.split(':')[0]]), [
		['todo', 'Invalid argument /tasks'], ['goal', 'Invalid argument /tasks'],
		['todo', 'Invalid argument /tasks/1/subject'], ['goal', 'Invalid argument /tasks/1/subject'],
		['todo', 'Invalid argument /id'], ['goal', 'Invalid argument /id'],
	]);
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
	const fork = run('fork', 'wait');
	assert.equal(fork.id, w.id);
	assert.equal(fork.calls[0].result.content[0].text, 'No matching goals');
	assert.ok(fork.snapshots.some(e => e.data.forkMask));
	assert.equal(fork.state.tasks[0].goalId, undefined);
	const child = run('child', fork.path);
	assert.equal(child.calls[0].result.content[0].text, '[pending] #1 Child only');
	assert.equal(child.reminders.length, w.reminders.length);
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
	const noBlock = run('noBlock');
	assert.equal(noBlock.calls.length, 1);
	assert.equal(noBlock.state.goals[0].status, 'active');
	assert.deepEqual(noBlock.state.tasks, []);
	assert.equal(noBlock.reminders.length, 0);
} finally {
	rmSync(home, { recursive: true, force: true });
}
