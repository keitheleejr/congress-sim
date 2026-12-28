import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newGame, advancePhase, introduceBill, setCue, setRule, openVote, closeVote, castBallot, setWeights,
  spendCapital, adoptReform, bypassCommittee, holdMidterm, viewFor, scoreFor, rollCallCsv, releaseEvent, GameError,
  addStudent, removeStudent, moveStudent,
} from '../src/game/game.js';

const roster = ['Ava', 'Ben', 'Cal', 'Dee', 'Eli', 'Fay', 'Gus', 'Hal', 'Ivy', 'Jo', 'Kai', 'Lu', 'Mo', 'Nia'];
const seatByRole = (g, role) => g.seats.find((s) => s.role === role).id;

function playCycle(g, { position = 0.1, studentVote = 'yes' } = {}) {
  g = advancePhase(g); // setup -> introduction (or outcomes -> next cycle)
  const sponsor = seatByRole(g, 'chair-agriculture');
  g = introduceBill(g, sponsor, { title: 'Farm Workforce Act', committee: 'agriculture', position });
  const bill = g.bills.at(-1);
  g = setCue(g, sponsor, bill.id, 1);
  g = setCue(g, seatByRole(g, 'speaker'), bill.id, 1);
  g = advancePhase(g); // committee
  g = openVote(g, { billId: bill.id, kind: 'committee' });
  const cv = g.votes.at(-1);
  const committeeBallots = Object.fromEntries(cv.members.filter((id) => g.seats.find((s) => s.id === id).controller === 'student').map((id) => [id, 'yes']));
  g = closeVote(g, cv.id, committeeBallots);
  g = advancePhase(g); // rules
  g = setRule(g, seatByRole(g, 'chair-rules'), bill.id, 'structured');
  g = advancePhase(g); // floor
  g = openVote(g, { billId: bill.id, kind: 'floor' });
  const fv = g.votes.at(-1);
  const ballots = Object.fromEntries(g.seats.filter((s) => s.controller === 'student').map((s) => [s.id, studentVote]));
  g = closeVote(g, fv.id, ballots);
  g = advancePhase(g); // outcomes
  return { g, billId: bill.id };
}

test('new game seats the roster and hands out unique join codes', () => {
  const g = newGame({ roster });
  assert.equal(Object.keys(g.students).length, 14);
  assert.equal(new Set(Object.values(g.students).map((s) => s.joinCode)).size, 14);
  assert.equal(g.phase, 'setup');
});

test('a short roster leaves the later roles with bots', () => {
  const g = newGame({ roster: roster.slice(0, 12) });
  assert.equal(g.seats.filter((s) => s.controller === 'student').length, 12);
  assert.ok(g.seats.find((s) => s.role === 'speaker').studentId, 'Speaker is filled first');
});

test('week-1 roster changes: add, remove, move', () => {
  let g = newGame({ roster });
  g = addStudent(g, 'Oz'); // 15th student takes the 15th role
  const oz = Object.values(g.students).find((s) => s.name === 'Oz');
  assert.equal(g.seats.find((s) => s.id === oz.seatId).role, 'majority-whip');
  const codes = Object.values(g.students).map((s) => s.joinCode);
  assert.equal(new Set(codes).size, codes.length);
  // A student drops: their seat goes to a bot, the others keep their codes.
  const ben = Object.values(g.students).find((s) => s.name === 'Ben');
  const benSeat = ben.seatId;
  g = removeStudent(g, ben.id);
  assert.equal(g.seats.find((s) => s.id === benSeat).controller, 'bot');
  assert.equal(Object.keys(g.students).length, 14);
  // Move Oz into Ben's old (more important) seat.
  g = moveStudent(g, oz.id, benSeat);
  assert.equal(g.students[oz.id].seatId, benSeat);
  assert.equal(g.seats.find((s) => s.id === oz.seatId).controller, 'bot');
  // The next add fills the lowest open role again.
  g = addStudent(g, 'Pat');
  const pat = Object.values(g.students).find((s) => s.name === 'Pat');
  assert.equal(g.seats.find((s) => s.id === pat.seatId).role, 'majority-whip');
  assert.throws(() => moveStudent(g, pat.id, benSeat), /already has a student/);
});

test('weights must be whole numbers, at least 2 each, totaling 10', () => {
  const g = newGame({ roster });
  const id = seatByRole(g, 'frontliner');
  assert.throws(() => setWeights(g, id, { reelection: 8, policy: 1, influence: 1 }), GameError);
  const g2 = setWeights(g, id, { reelection: 6, policy: 2, influence: 2 });
  assert.deepEqual(g2.students[g2.seats.find((s) => s.id === id).studentId].weights, { reelection: 6, policy: 2, influence: 2 });
});

test('one full cycle: centrist bill becomes law and the sponsor scores', () => {
  const { g, billId } = playCycle(newGame({ roster }));
  const bill = g.bills.find((b) => b.id === billId);
  assert.equal(bill.stage, 'law', bill.history.map((h) => h.text).join(' | '));
  assert.ok(g.scores[bill.sponsor].policy >= 20);
  assert.equal(g.phase, 'outcomes');
});

test('the Senate moderates and the President vetoes a far-right bill', () => {
  const { g, billId } = playCycle(newGame({ roster }), { position: 0.6 });
  const bill = g.bills.find((b) => b.id === billId);
  assert.ok(['vetoed', 'failed', 'tabled'].includes(bill.stage), bill.stage);
});

test('a vote can only be cast while open and only by the seat holder', () => {
  let g = newGame({ roster });
  g = advancePhase(g);
  const sponsor = seatByRole(g, 'chair-agriculture');
  g = introduceBill(g, sponsor, { title: 'Test', committee: 'agriculture', position: 0 });
  g = advancePhase(g);
  g = openVote(g, { billId: 'HR1', kind: 'committee' });
  const outsider = g.seats.find((s) => s.controller === 'student' && !s.committees.includes('agriculture')).id;
  assert.throws(() => castBallot(g, outsider, 'V1', 'yes'), /not on this committee/);
  assert.throws(() => castBallot(g, sponsor, 'V9', 'yes'), /not open/);
  assert.deepEqual(castBallot(g, sponsor, 'V1', 'yes'), { voteId: 'V1', seatId: sponsor, choice: 'yes' });
});

test('bill limit is 2 per member per cycle', () => {
  let g = advancePhase(newGame({ roster }));
  const id = seatByRole(g, 'frontliner');
  g = introduceBill(g, id, { title: 'A', committee: 'agriculture', position: 0 });
  g = introduceBill(g, id, { title: 'B', committee: 'appropriations', position: 0 });
  assert.throws(() => introduceBill(g, id, { title: 'C', committee: 'agriculture', position: 0 }), /Limit/);
});

test('spending capital records favors and charges the price', () => {
  let g = advancePhase(newGame({ roster }));
  const whip = seatByRole(g, 'speaker');
  g = introduceBill(g, whip, { title: 'A', committee: 'agriculture', position: 0.2 });
  const target = g.seats.find((s) => s.controller === 'bot' && s.price <= 10);
  const before = g.capital[whip];
  g = spendCapital(g, whip, { billId: 'HR1', targetSeat: target.id, steps: 1 });
  assert.equal(g.capital[whip], before - target.price);
  assert.equal(g.favors.HR1[target.id], 1);
});

test('reforms change rules, the index, and unlock bypass', () => {
  let g = newGame({ roster });
  g = adoptReform(g, 'leadership-bypass');
  assert.equal(g.rules.cueSource, 'leader');
  assert.equal(g.centralization, 40);
  g = advancePhase(g);
  g = introduceBill(g, seatByRole(g, 'speaker'), { title: 'Omnibus', committee: 'appropriations', position: 0.1 });
  g = bypassCommittee(g, seatByRole(g, 'speaker'), 'HR1');
  assert.equal(g.bills[0].stage, 'reported');
});

test('midterm keeps defeated students in the game', () => {
  let g = newGame({ roster });
  // Drive a frontliner's approval down so they likely lose.
  const front = seatByRole(g, 'frontliner');
  g = releaseEvent(g, { title: 'Scandal', targets: [front], approval: -40 });
  g = holdMidterm(g, { swingToMajority: -3 });
  assert.equal(g.seats.length, 100);
  const lost = Object.values(g.students).filter((s) => s.lostSeat);
  for (const s of lost) assert.equal(s.newRole, 'lobbyist');
});

test('views hide join codes, and bot parameters until cycle 2', () => {
  const g = newGame({ roster });
  const v = viewFor(g, null);
  assert.ok(!JSON.stringify(v).includes(g.students.st1.joinCode));
  const bot = v.seats.find((s) => s.controller === 'bot');
  assert.equal(bot.ideology, undefined);
  const mine = viewFor(g, g.students.st1.seatId);
  assert.ok(typeof mine.me.ideology === 'number');
});

test('score and roll-call export', () => {
  const { g } = playCycle(newGame({ roster }));
  const s = scoreFor(g, seatByRole(g, 'chair-agriculture'));
  assert.ok(s.total > 0);
  const csv = rollCallCsv(g);
  const lines = csv.split('\n');
  assert.equal(lines.length, 101);
  assert.ok(lines[0].includes('V2_HR1_floor'));
});

test('whip count projects the floor and prices persuadable members', async () => {
  const { whipCount, canWhip } = await import('../src/game/game.js');
  let g = advancePhase(newGame({ roster }));
  const speaker = seatByRole(g, 'speaker');
  g = introduceBill(g, speaker, { title: 'Close call', committee: 'agriculture', position: 0.35 });
  const w = whipCount(g, 'HR1');
  assert.equal(w.scope, 'committee');
  assert.equal(w.yes + w.no + w.students, w.members.length);
  assert.ok(canWhip(g, speaker, g.bills[0]));
  assert.ok(!canWhip(g, seatByRole(g, 'frontliner'), g.bills[0]));
  // Buying the cheapest persuadable no should turn it into a projected yes.
  g.bills[0].stage = 'floor';
  const before = whipCount(g, 'HR1');
  const target = before.members.filter((m) => m.vote === 'no' && m.steps > 0 && m.steps <= 5).sort((a, b) => a.cost - b.cost)[0];
  assert.ok(target, 'someone is gettable');
  g.capital[speaker] = 999;
  g = spendCapital(g, speaker, { billId: 'HR1', targetSeat: target.id, steps: target.steps });
  const after = whipCount(g, 'HR1');
  assert.equal(after.members.find((m) => m.id === target.id).vote, 'yes');
  assert.equal(after.yes, before.yes + 1);
});

test('prices are public from cycle 1; ideology is not', () => {
  const g = newGame({ roster });
  const bot = viewFor(g, null).seats.find((s) => s.controller === 'bot');
  assert.ok(bot.price > 0);
  assert.equal(bot.ideology, undefined);
});

test('sponsor can revise or withdraw a bill only before markup', async () => {
  const { editBill, withdrawBill } = await import('../src/game/game.js');
  let g = advancePhase(newGame({ roster }));
  const id = seatByRole(g, 'frontliner');
  const other = seatByRole(g, 'speaker');
  g = introduceBill(g, id, { title: 'A', committee: 'agriculture', position: 0.5 });
  g = introduceBill(g, id, { title: 'B', committee: 'agriculture', position: 0.1 });
  assert.throws(() => editBill(g, other, 'HR1', { position: 0 }), /Only the sponsor/);
  g = editBill(g, id, 'HR1', { title: 'A, revised', position: 0.2, committee: 'appropriations' });
  assert.deepEqual([g.bills[0].title, g.bills[0].position, g.bills[0].committee], ['A, revised', 0.2, 'appropriations']);
  // Withdrawing frees a slot.
  g = withdrawBill(g, id, 'HR2');
  assert.equal(g.bills[1].stage, 'withdrawn');
  g = introduceBill(g, id, { title: 'C', committee: 'agriculture', position: 0 });
  assert.equal(g.bills.length, 3);
  // Locked once markup starts.
  g = advancePhase(g);
  assert.throws(() => editBill(g, id, 'HR1', { position: 0 }), /before markup/);
  assert.throws(() => withdrawBill(g, id, 'HR1'), /before markup/);
});
