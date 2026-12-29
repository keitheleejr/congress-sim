import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/server/api.js';
import { memoryStore } from '../src/server/stores.js';

const env = { INSTRUCTOR_KEY: 'k' };
const roster = ['Ava', 'Ben', 'Cal', 'Dee', 'Eli', 'Fay', 'Gus', 'Hal', 'Ivy', 'Jo', 'Kai', 'Lu', 'Mo', 'Nia'];

function client(store) {
  const call = async (method, path, body, headers = {}) => {
    const req = new Request(`http://x/api/${path}`, {
      method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined,
    });
    const res = await handle(req, { store, env, now: 1 });
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data };
  };
  return {
    admin: (body) => call('POST', 'admin', body, { 'x-instructor-key': 'k' }),
    adminGet: (p) => call('GET', `admin/${p}`, null, { 'x-instructor-key': 'k' }),
    act: (code, body) => call('POST', 'action', body, { 'x-join-code': code }),
    state: (code) => call('GET', 'state', null, code ? { 'x-join-code': code } : {}),
    join: (code) => call('POST', 'join', { code }),
  };
}

test('instructor routes need the key', async () => {
  const store = memoryStore();
  const res = await handle(new Request('http://x/api/admin', { method: 'POST', body: '{}' }), { store, env });
  assert.equal(res.status, 401);
});

test('a full cycle over HTTP, with simultaneous bill introductions', async () => {
  const store = memoryStore();
  const c = client(store);
  assert.equal((await c.admin({ type: 'new-game', roster })).status, 200);
  assert.equal((await c.admin({ type: 'new-game', roster })).status, 409); // no accidental wipe

  const roster2 = (await c.adminGet('roster')).data;
  const byRole = (role) => roster2.find((r) => r.role === role);
  const chair = roster2[0];
  assert.equal((await c.admin({ type: 'committee-add', seatId: chair.seatId, committee: 'agriculture' })).status, 200);
  assert.equal((await c.admin({ type: 'committee-add', seatId: chair.seatId, committee: 'agriculture' })).status, 400);
  assert.equal((await c.join(chair.joinCode)).data.name, chair.name);
  assert.equal((await c.join('NOPE00')).status, 401);

  await c.admin({ type: 'advance' }); // introduction

  // Six students introduce bills at the same moment; none may be lost.
  const intro = roster2.slice(0, 6).map((r, i) => c.act(r.joinCode, { type: 'introduce', bill: { title: `Bill ${i}`, committee: 'agriculture', position: 0.05 * i } }));
  const results = await Promise.all(intro);
  assert.ok(results.every((r) => r.status === 200), JSON.stringify(results.map((r) => r.data.error)));
  const st = (await c.state()).data;
  assert.equal(st.bills.length, 6);
  // Students cannot set positions; the instructor scores each bill.
  assert.ok(st.bills.every((b) => b.position === null));
  for (const [i, b] of st.bills.entries()) assert.equal((await c.admin({ type: 'score', billId: b.id, position: 0.05 * i })).status, 200);

  const billId = st.bills[2].id; // position 0.1; a bill at the status quo gains nobody anything
  await c.act(chair.joinCode, { type: 'cue', billId, cue: 1 });
  await c.admin({ type: 'advance' }); // committee
  await c.admin({ type: 'open-vote', billId, kind: 'committee' });
  const v1 = (await c.state()).data.votes.at(-1).id;
  const ballot = await c.act(chair.joinCode, { type: 'ballot', voteId: v1, choice: 'yes' });
  assert.equal(ballot.status, 200);
  const mine = (await c.state(chair.joinCode)).data;
  assert.equal(mine.myBallot, 'yes');
  assert.equal((await c.admin({ type: 'close-vote', voteId: v1 })).status, 200);
  assert.equal((await c.state()).data.bills[2].stage, 'floor'); // default open rule under starting rules
  await c.admin({ type: 'advance' }); // rules
  await c.admin({ type: 'advance' }); // floor
  assert.equal((await c.admin({ type: 'open-vote', billId, kind: 'floor' })).status, 200);
  const v2 = (await c.state()).data.votes.at(-1).id;
  await Promise.all(roster2.map((r) => c.act(r.joinCode, { type: 'ballot', voteId: v2, choice: 'yes' })));
  const closed = await c.admin({ type: 'close-vote', voteId: v2 });
  assert.equal(closed.status, 200);
  const after = (await c.state()).data;
  const fv = after.votes.find((v) => v.id === v2);
  assert.equal(fv.result.notVoting, 0);
  assert.ok(['law', 'vetoed', 'failed'].includes(after.bills[2].stage), after.bills[2].stage);

  const csv = await c.adminGet('export');
  assert.equal(csv.status, 200);
  assert.ok(String(csv.data).startsWith('seat,district'));
});

test('student cannot use an instructor-only action', async () => {
  const store = memoryStore();
  const c = client(store);
  await c.admin({ type: 'new-game', roster });
  const code = (await c.adminGet('roster')).data[0].joinCode;
  const r = await c.act(code, { type: 'advance' });
  assert.equal(r.status, 400);
});

test('students cannot see the whip count', async () => {
  const store = memoryStore();
  const c = client(store);
  await c.admin({ type: 'new-game', roster });
  const code = (await c.adminGet('roster')).data[0].joinCode;
  const r = await handle(new Request('http://x/api/whip?bill=HR1', { headers: { 'x-join-code': code } }), { store, env });
  assert.equal(r.status, 404);
});

test('instructor files a bill for a bot, scored, straight to the floor', async () => {
  const store = memoryStore();
  const c = client(store);
  await c.admin({ type: 'new-game', roster });
  await c.admin({ type: 'advance' });
  const st = (await c.adminGet('state')).data;
  const speaker = st.seats.find((s) => s.role === 'speaker');
  const r = await c.admin({ type: 'introduce', sponsor: speaker.id, startAt: 'floor', bill: { title: 'Leadership trade bill', committee: 'armed-services', description: 'From the Speaker.', position: 0.3 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const b = (await c.state()).data.bills.at(-1);
  assert.equal(b.sponsor, speaker.id);
  assert.equal(b.position, 0.3);
  assert.equal(b.stage, 'floor');
  const student = st.seats.find((s) => s.studentId);
  assert.equal((await c.admin({ type: 'introduce', sponsor: student.id, bill: { title: 'x', committee: 'agriculture' } })).status, 400);
});
