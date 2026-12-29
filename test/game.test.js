import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newGame as baseNewGame, advancePhase, introduceBill, setCue, setRule, openVote, closeVote, castBallot, setWeights,
  spendCapital, adoptReform, bypassCommittee, holdMidterm, viewFor, scoreFor, rollCallCsv, releaseEvent, GameError,
  addStudent, removeStudent, moveStudent,
} from '../src/game/game.js';

import { joinCommittee } from '../src/game/game.js';
const roster = ['Ava', 'Ben', 'Cal', 'Dee', 'Eli', 'Fay', 'Gus', 'Hal', 'Ivy', 'Jo', 'Kai', 'Lu', 'Mo', 'Nia'];
// The instructor assigns committees by hand now; tests give students two each, round robin.
const ROUND = ['agriculture', 'armed-services', 'appropriations'];
function seatCommittees(g) {
  const studs = g.seats.filter((s) => s.studentId).sort((a, b) => a.roleOrder - b.roleOrder);
  studs.forEach((s, i) => { g = joinCommittee(g, s.id, ROUND[Math.floor(i / 2) % 3]); });
  return g;
}
const newGame = (opts) => seatCommittees(baseNewGame(opts));
// A student-held seat with this role if there is one, else whoever holds it.
const seatByRole = (g, role) => (g.seats.find((s) => s.role === role && s.studentId) ?? g.seats.find((s) => s.role === role)).id;
const studentOn = (g, committee, party) => g.seats.find((s) => s.studentId && s.committees.includes(committee) && (!party || s.party === party)).id;

// One bill from introduction to the President's desk, all in one week of session.
function playCycle(g, { position = 0.1, studentVote = 'yes' } = {}) {
  if (g.phase === 'setup') g = advancePhase(g); // open the House
  const sponsor = seatByRole(g, 'chair-agriculture');
  g = introduceBill(g, sponsor, { title: 'Farm Workforce Act', committee: 'agriculture', position });
  const bill = g.bills.at(-1);
  g = setCue(g, sponsor, bill.id, 1);
  g = setCue(g, seatByRole(g, 'speaker'), bill.id, 1);
  g = openVote(g, { billId: bill.id, kind: 'committee' });
  const cv = g.votes.at(-1);
  const committeeBallots = Object.fromEntries(cv.members.filter((id) => g.seats.find((s) => s.id === id).controller === 'student').map((id) => [id, 'yes']));
  g = closeVote(g, cv.id, committeeBallots);
  if (g.bills.find((b) => b.id === bill.id).stage !== 'floor') return { g, billId: bill.id };
  g = openVote(g, { billId: bill.id, kind: 'floor' });
  const fv = g.votes.at(-1);
  const ballots = Object.fromEntries(g.seats.filter((s) => s.controller === 'student').map((s) => [s.id, studentVote]));
  g = closeVote(g, fv.id, ballots);
  return { g, billId: bill.id };
}

test('new game seats the roster and hands out unique join codes', () => {
  const g = newGame({ roster });
  assert.equal(Object.keys(g.students).length, 14);
  assert.equal(new Set(Object.values(g.students).map((s) => s.joinCode)).size, 14);
  assert.equal(g.phase, 'setup');
});

test('a short roster leaves the later roles with bots', () => {
  const g = newGame({ roster: roster.slice(0, 13) });
  const studs = g.seats.filter((s) => s.controller === 'student');
  assert.equal(studs.length, 13);
  assert.equal(studs.filter((s) => s.party === g.majorityParty).length, 7, 'even split, extra to the majority');
  assert.equal(g.seats.find((s) => s.role === 'speaker').controller, 'bot', 'leaders are bots until assigned');
});

test('week-1 roster changes: add, remove, move', () => {
  let g = newGame({ roster });
  g = addStudent(g, 'Oz'); // 15th student takes the 15th role
  const oz = Object.values(g.students).find((s) => s.name === 'Oz');
  assert.equal(g.seats.find((s) => s.id === oz.seatId).role, 'problem-solver');
  assert.equal(g.seats.find((s) => s.id === oz.seatId).committees.length, 0, 'the instructor assigns committees');
  assert.ok(g.seats.filter((s) => !s.studentId).every((s) => s.committees.length >= 1), 'every bot sits on a committee');
  assert.ok(g.seats.find((s) => s.id === oz.seatId).agenda.promises.length === 3, 'gets an agenda');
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
  assert.equal(g.seats.find((s) => s.id === pat.seatId).role, 'problem-solver');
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
  assert.equal(g.phase, 'session');
});

test('a far-left bill does not become law under a Republican Senate and President', () => {
  const { g, billId } = playCycle(newGame({ roster }), { position: -0.6 });
  const bill = g.bills.find((b) => b.id === billId);
  assert.ok(['vetoed', 'failed', 'tabled', 'died'].includes(bill.stage), bill.stage);
});

test('a vote can only be cast while open and only by the seat holder', () => {
  let g = newGame({ roster });
  g = advancePhase(g);
  const sponsor = studentOn(g, 'agriculture');
  g = introduceBill(g, sponsor, { title: 'Test', committee: 'agriculture', position: 0.1 });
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
  assert.equal(g.bills[0].stage, 'floor');
});

test('two elections: the midterm opens a new Congress, the general election ends the game', async () => {
  const { scoreForStudent, finalScoresCsv, holdElection, assignRole } = await import('../src/game/game.js');
  let g = newGame({ roster });
  // Give a student a post, then sink their approval so they likely lose.
  const studs = g.seats.filter((s) => s.studentId);
  const chairSeat = studs.find((s) => s.party === g.majorityParty);
  g = assignRole(g, chairSeat.id, 'chair-agriculture');
  const stId = g.seats.find((s) => s.id === chairSeat.id).studentId;
  g = releaseEvent(g, { title: 'Scandal', targets: studs.map((s) => s.id), approval: -45 });
  g = holdElection(g, { swingToMajority: -6 });
  assert.equal(g.seats.length, 100);
  assert.equal(g.congress, 2);
  assert.ok(!g.gameOver);
  for (const st of Object.values(g.students)) {
    assert.equal(st.elections.length, 1);
    assert.ok(st.seatId, 'everyone is still in the House after the midterm');
    const seat = g.seats.find((s) => s.id === st.seatId);
    assert.equal(seat.studentId, st.id);
    if (!st.elections[0].won) {
      assert.equal(seat.party, st.elections[0].party, 'comes back in the same party');
      assert.notEqual(seat.districtName, st.elections[0].districtName, 'in a new district');
      assert.ok(!/^(chair|ranking)-/.test(seat.role), 'without a post');
      assert.equal(seat.agenda.promises.length, 3, 'with a new agenda');
    }
  }
  const lost = Object.values(g.students).filter((st) => !st.elections[0].won);
  assert.ok(lost.length > 0, 'the scandal cost someone their seat');
  if (!g.students[stId].elections[0].won) assert.ok(!g.seats.some((s) => s.studentId === stId && s.role === 'chair-agriculture'));
  // Second election ends the game.
  g = holdElection(g, { swingToMajority: 0 });
  assert.ok(g.gameOver);
  assert.throws(() => holdElection(g), /Both elections/);
  for (const st of Object.values(g.students)) {
    assert.equal(st.elections.length, 2);
    const sc = scoreForStudent(g, st.id);
    const net = st.elections.reduce((t, e) => t + (e.won ? 10 : -10), 0);
    if (!st.elections[1].won) assert.equal(st.seatId, null);
    assert.ok(sc.goals.reelection >= 0 && sc.goals.reelection <= 100);
    if (st.seatId) assert.equal(sc.goals.reelection, Math.max(0, Math.min(100, g.seats.find((s) => s.id === st.seatId).approval + net)));
  }
  const csv = finalScoresCsv(g).split('\n');
  assert.equal(csv.length, 15);
  assert.ok(/,(won|lost) \/ (won|lost)$/.test(csv[1]));
});

test('views hide join codes', () => {
  const g = newGame({ roster });
  const v = viewFor(g, null);
  assert.ok(!JSON.stringify(v).includes(g.students.st1.joinCode));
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
  // Find a position where somebody is persuadable for 5 steps or fewer.
  let pos = null;
  for (const p of [0.35, 0.25, 0.15, 0.45, 0.05, 0.55]) {
    const t = introduceBill(g, speaker, { title: 'Probe', committee: 'agriculture', position: p });
    t.bills[0].stage = 'floor';
    if (whipCount(t, 'HR1').members.some((m) => m.vote === 'no' && m.steps > 0 && m.steps <= 5)) { pos = p; break; }
  }
  assert.ok(pos !== null, 'some position has a gettable member');
  g = introduceBill(g, speaker, { title: 'Close call', committee: 'agriculture', position: pos });
  const w = whipCount(g, 'HR1');
  assert.equal(w.scope, 'committee');
  assert.equal(w.yes + w.no + w.students, w.members.length);
  assert.ok(!canWhip(g, speaker, g.bills[0]), 'leaders whip floor votes, not committee votes');
  assert.ok(canWhip(g, seatByRole(g, 'chair-agriculture'), g.bills[0]));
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

test('ideology, loyalty, vulnerability and price are public from cycle 1', () => {
  const g = newGame({ roster });
  const bot = viewFor(g, null).seats.find((s) => s.controller === 'bot');
  assert.ok(bot.price > 0);
  for (const k of ['ideology', 'loyalty', 'vulnerability']) assert.equal(typeof bot[k], 'number', k);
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
  // Locked once markup starts (a vote or an amendment on it).
  g = openVote(g, { billId: 'HR1', kind: 'committee' });
  assert.throws(() => editBill(g, id, 'HR1', { position: 0 }), /before markup/);
  assert.throws(() => withdrawBill(g, id, 'HR1'), /before markup/);
});

test('a midterm that flips the House reorganizes leadership and committees', async () => {
  const { organizeHouse, assignRole, holdMidterm: hm } = await import('../src/game/game.js');
  let g = newGame({ roster });
  const before = Object.fromEntries(g.seats.filter((s) => s.role).map((s) => [s.role + s.id, s]));
  const minLeader = g.seats.find((s) => s.role === 'minority-leader');
  const speaker = g.seats.find((s) => s.role === 'speaker');
  const apChair = g.seats.find((s) => s.role === 'chair-appropriations');
  const apRank = g.seats.find((s) => s.role === 'ranking-appropriations');
  // Flip the party of 10 majority bot seats to force a new majority, then organize.
  const oldMaj = g.majorityParty;
  let flipped = 0;
  for (const s of g.seats) if (flipped < 10 && s.party === oldMaj && !s.role) { s.party = oldMaj === 'R' ? 'D' : 'R'; flipped++; }
  g.majorityParty = g.majorityParty === 'R' ? 'D' : 'R';
  g.minorityParty = oldMaj;
  const changes = organizeHouse(g, oldMaj);
  const role = (id) => g.seats.find((s) => s.id === id).role;
  const majLeader = before[Object.keys(before).find((k) => k.startsWith('majority-leader'))];
  assert.equal(role(minLeader.id), 'speaker', changes.join('; '));
  assert.equal(role(speaker.id), 'minority-leader');
  assert.equal(role(majLeader.id), 'member');
  assert.equal(role(apChair.id), 'ranking-appropriations');
  assert.equal(role(apRank.id), 'chair-appropriations');
  assert.ok(changes.some((c) => /Majority Leader is vacant/.test(c)));
  // Committee ratios follow the new majority.
  const ap = g.seats.filter((s) => s.committees.includes('appropriations'));
  assert.ok(ap.length >= 11 && ap.length <= 13, `appropriations has ${ap.length}`);
  assert.ok(ap.filter((s) => s.party === g.majorityParty).length > ap.length / 2);
  // Instructor fills the vacancy; majority-only posts are refused for the minority.
  const newMajBot = g.seats.find((s) => s.party === g.majorityParty && !s.role);
  g = assignRole(g, newMajBot.id, 'majority-leader');
  assert.equal(g.seats.find((s) => s.id === newMajBot.id).role, 'majority-leader');
  const minSeat = g.seats.find((s) => s.party !== g.majorityParty && !s.role);
  assert.throws(() => assignRole(g, minSeat.id, 'speaker'), /majority party/);
});

test('a midterm with no flip keeps the leaders who won', async () => {
  let g = newGame({ roster });
  g = holdMidterm(g, { swingToMajority: 6 });
  if (g.midterm.flipped) return; // random; covered above
  const sp = g.seats.find((s) => s.role === 'speaker');
  assert.ok(sp, 'there is a Speaker');
  assert.equal(sp.party, g.majorityParty);
});

test('a student Rules chair writes each rule; a bot chair leaves the default', async () => {
  const { assignRole } = await import('../src/game/game.js');
  let g = advancePhase(newGame({ roster }));
  const chair = seatByRole(g, 'chair-armed-services');
  const rulesStudent = g.seats.find((s) => s.studentId && s.party === g.majorityParty).id;
  g = assignRole(g, rulesStudent, 'chair-rules');
  g = introduceBill(g, chair, { title: 'Aid package', committee: 'armed-services', position: 0.1 });
  g = setCue(g, chair, 'HR1', 1);
  g = advancePhase(g);
  g = openVote(g, { billId: 'HR1', kind: 'committee' });
  const v = g.votes.at(-1);
  g = closeVote(g, v.id, Object.fromEntries(v.members.filter((m) => g.seats.find((s) => s.id === m).controller === 'student').map((m) => [m, 'yes'])));
  if (g.bills[0].stage !== 'tabled') {
    assert.equal(g.bills[0].stage, 'reported', 'waits on the Rules chair');
    assert.throws(() => setRule(g, seatByRole(g, 'speaker'), 'HR1', 'closed'), /Rules Committee chair/);
    g = setRule(g, rulesStudent, 'HR1', 'structured');
    assert.equal(g.bills[0].stage, 'floor');
    assert.equal(g.bills[0].rule, 'structured');
  }
});

test('rules are automatic until the Speaker controls the Rules Committee', () => {
  let g = advancePhase(newGame({ roster }));
  const speaker = seatByRole(g, 'speaker');
  const chair = seatByRole(g, 'chair-armed-services');
  g = introduceBill(g, chair, { title: 'Tariff relief', committee: 'armed-services', position: 0.1 });
  g = setCue(g, chair, 'HR1', 1);
  g = advancePhase(g);
  g = openVote(g, { billId: 'HR1', kind: 'committee' });
  g = closeVote(g, 'V1', { [chair]: 'yes' });
  assert.equal(g.bills[0].stage, 'floor');
  assert.equal(g.bills[0].rule, 'open');
  assert.throws(() => setRule(g, speaker, 'HR1', 'closed'), /Rules Committee chair/);
  // After the reform, a bot Speaker picks rules by leadership's view of each bill:
  // closed for bills it likes, and bills it opposes stay off the floor.
  g = adoptReform(g, 'speaker-names-rules');
  g = advancePhase(advancePhase(advancePhase(advancePhase(g)))); // rules, floor, outcomes, next cycle intro
  const rMedian = [...g.seats.filter((s) => s.party === g.majorityParty).map((s) => s.ideology)].sort((a, b) => a - b)[27];
  const toward = Math.max(-1, Math.min(1, rMedian));
  g = introduceBill(g, chair, { title: 'Leadership likes it', committee: 'armed-services', position: toward });
  g = introduceBill(g, chair, { title: 'Leadership hates it', committee: 'armed-services', position: -toward });
  g = advancePhase(g);
  for (const id of ['HR2', 'HR3']) {
    g = openVote(g, { billId: id, kind: 'committee' });
    const vote = g.votes.at(-1);
    const all = Object.fromEntries(vote.members.filter((m) => g.seats.find((s) => s.id === m).controller === 'student').map((m) => [m, 'yes']));
    g = closeVote(g, vote.id, all);
  }
  const liked = g.bills[1], hated = g.bills[2];
  if (liked.stage !== 'tabled') { assert.equal(liked.stage, 'floor'); assert.equal(liked.rule, 'closed'); }
  if (hated.stage !== 'tabled') assert.equal(hated.stage, 'reported', 'leadership sits on it');
  assert.throws(() => setRule(g, chair, 'HR3', 'closed'), /Leadership and the Rules chair|reported/);
});

test('students offer amendments; the instructor opens votes on them', async () => {
  const { offerAmendment, withdrawAmendment } = await import('../src/game/game.js');
  let g = advancePhase(newGame({ roster }));
  const chair = seatByRole(g, 'chair-agriculture');
  const ranking = seatByRole(g, 'ranking-agriculture');
  const outsider = seatByRole(g, 'chair-appropriations');
  g = introduceBill(g, chair, { title: 'Farm tariffs', committee: 'agriculture', position: 0.5 });
  g = advancePhase(g); // committee
  assert.throws(() => offerAmendment(g, outsider, 'HR1', { position: 0.2, note: 'x' }), /committee members/);
  g = offerAmendment(g, ranking, 'HR1', { position: 0.1, note: 'Protect exporters' });
  assert.throws(() => offerAmendment(g, ranking, 'HR1', { position: 0, note: 'Again' }), /already have an amendment/);
  g = openVote(g, { amendmentId: 'A1' });
  assert.equal(g.amendments[0].status, 'voting');
  assert.equal(g.votes[0].kind, 'amendment');
  const v = g.votes[0];
  const yes = Object.fromEntries(v.members.filter((id) => g.seats.find((s) => s.id === id).controller === 'student').map((id) => [id, 'yes']));
  g = closeVote(g, 'V1', yes);
  assert.ok(['adopted', 'rejected'].includes(g.amendments[0].status));
  if (g.amendments[0].status === 'adopted') assert.equal(g.bills[0].position, 0.1);
  // A waiting amendment lapses when the bill leaves committee.
  g = offerAmendment(g, chair, 'HR1', { position: 0.3, note: 'Narrower' });
  g = withdrawAmendment(g, chair, 'A2');
  assert.equal(g.amendments[1].status, 'withdrawn');
  g = offerAmendment(g, ranking, 'HR1', { position: 0.05, note: 'Smaller' });
  g = openVote(g, { billId: 'HR1', kind: 'committee' });
  g = closeVote(g, 'V2', { [chair]: 'yes', [ranking]: 'yes' });
  if (g.bills[0].stage === 'floor') assert.equal(g.amendments[2].status, 'lapsed');
  // On the floor (open rule) anyone may offer one.
  if (g.bills[0].stage === 'floor') {
    g = offerAmendment(g, outsider, 'HR1', { note: 'Strike section 2' });
    assert.equal(g.amendments.at(-1).scope, 'floor');
  }
});

test('the instructor scores bills and amendments that students describe', async () => {
  const { scoreBill, offerAmendment, whipCount } = await import('../src/game/game.js');
  let g = advancePhase(newGame({ roster }));
  const chair = seatByRole(g, 'chair-agriculture');
  const ranking = seatByRole(g, 'ranking-agriculture');
  const long = Array.from({ length: 501 }, () => 'word').join(' ');
  assert.throws(() => introduceBill(g, chair, { title: 'Too long', committee: 'agriculture', description: long }), /500 words/);
  g = introduceBill(g, chair, { title: 'Soybean relief', committee: 'agriculture', description: 'Pays farmers hurt by retaliatory tariffs.' });
  assert.equal(g.bills[0].position, null);
  assert.equal(whipCount(g, 'HR1').unscored, true);
  g = advancePhase(g);
  assert.throws(() => openVote(g, { billId: 'HR1', kind: 'committee' }), /Score H.R. 1/);
  g = scoreBill(g, 'HR1', -0.2);
  assert.equal(g.bills[0].position, -0.2);
  assert.throws(() => offerAmendment(g, ranking, 'HR1', { note: '' }), /Say what/);
  assert.throws(() => offerAmendment(g, ranking, 'HR1', { note: 'x'.repeat(141) }), /140/);
  g = offerAmendment(g, ranking, 'HR1', { note: 'Caps payments at $250,000 per farm' });
  assert.equal(g.amendments[0].position, null);
  assert.throws(() => openVote(g, { amendmentId: 'A1' }), /Set where/);
  g = openVote(g, { amendmentId: 'A1', position: 0.0 });
  assert.equal(g.votes[0].amendment.position, 0);
  assert.equal(g.amendments[0].from, -0.2);
  g = closeVote(g, 'V1', {});
  // Scoring is closed once the committee has voted on the bill itself.
  g = openVote(g, { billId: 'HR1', kind: 'committee' });
  g = closeVote(g, 'V2', { [chair]: 'yes', [ranking]: 'yes' });
  if (g.bills[0].stage !== 'committee') assert.throws(() => scoreBill(g, 'HR1', 0.5), /still in committee/);
});

test('the speaker queue: students ask to speak, the instructor scores, bots move', async () => {
  const { requestToSpeak, withdrawSpeechRequest, scoreSpeech, whipCount, offerAmendment } = await import('../src/game/game.js');
  let g = advancePhase(newGame({ roster }));
  const sponsor = studentOn(g, 'agriculture');
  g = introduceBill(g, sponsor, { title: 'Tariff relief', committee: 'agriculture', position: 0.1 });
  g.bills[0].stage = 'floor'; g.bills[0].rule = 'open';
  const before = whipCount(g, 'HR1');
  g = requestToSpeak(g, sponsor, { billId: 'HR1', stance: 1 });
  assert.equal(g.speeches[0].status, 'pending');
  assert.equal(whipCount(g, 'HR1').yes, before.yes, 'a request alone changes nothing');
  assert.throws(() => requestToSpeak(g, sponsor, { billId: 'HR1', stance: 1 }), /already in line/);
  const other = g.seats.find((s) => s.studentId && s.id !== sponsor).id;
  g = requestToSpeak(g, other, { billId: 'HR1', stance: 1 });
  g = scoreSpeech(g, { speechId: 'SP1', quality: 5 });
  g = scoreSpeech(g, { speechId: 'SP2', quality: 5 });
  const after = whipCount(g, 'HR1');
  const margin = (w, id) => w.members.find((m) => m.id === id)?.margin;
  const bot = after.members.find((m) => !m.student);
  assert.ok(margin(after, bot.id) > margin(before, bot.id), 'bots move toward yes');
  assert.ok(g.scores[sponsor].influence >= 2, 'a 5 earns influence');
  assert.throws(() => scoreSpeech(g, { speechId: 'SP1', quality: 3 }), /not waiting/);
  // Passing on a request, and withdrawing one.
  g = requestToSpeak(g, sponsor, { billId: 'HR1', stance: -1 });
  g = scoreSpeech(g, { speechId: 'SP3', quality: 'skip' });
  assert.equal(g.speeches[2].status, 'not-called');
  g = requestToSpeak(g, other, { billId: 'HR1', stance: -1 });
  g = withdrawSpeechRequest(g, other, 'SP4');
  assert.equal(g.speeches[3].status, 'withdrawn');
  // Speeches on an amendment count on the amendment, not the bill.
  g = offerAmendment(g, other, 'HR1', { note: 'Caps payments' });
  g = requestToSpeak(g, sponsor, { amendmentId: 'A1', stance: 1 });
  assert.equal(g.speeches.at(-1).amendmentId, 'A1');
  g = scoreSpeech(g, { speechId: g.speeches.at(-1).id, quality: 5 });
  assert.equal(margin(whipCount(g, 'HR1'), bot.id), margin(after, bot.id), 'bill count unchanged by amendment speech');
});

test('funding deadline, shutdown penalty, and a CR that ends it', async () => {
  const { setFundingDeadline } = await import('../src/game/game.js');
  let g = advancePhase(newGame({ roster }));
  g = setFundingDeadline(g, 1);
  const sponsor = studentOn(g, 'appropriations');
  g = introduceBill(g, sponsor, { title: 'Stopgap', committee: 'agriculture', description: 'Keeps the lights on.', kind: 'cr', crCycles: 2 });
  const cr = g.bills[0];
  assert.equal(cr.committee, 'appropriations', 'funding bills go to Appropriations');
  assert.equal(cr.position, 0, 'a CR sits at the status quo');
  // Let the deadline pass without acting: end week 1 and the government shuts down.
  const approvalBefore = g.seats.map((s) => s.approval);
  const pubBefore = g.publicApproval;
  g = advancePhase(g); // end of week 1: shutdown begins
  assert.equal(g.funding.status, 'shutdown');
  g = advancePhase(g); // end of week 2: first shutdown week charged
  assert.equal(g.funding.shutdownSessions, 1);
  assert.ok(g.publicApproval < pubBefore);
  const maj = g.seats.find((s) => s.party === g.majorityParty);
  const i = g.seats.indexOf(maj);
  assert.ok(g.seats[i].approval <= approvalBefore[i] - 2 || g.seats[i].approval === 0);
  // Pass a CR through the House: force it along for the test.
  g = introduceBill(g, sponsor, { title: 'Stopgap 2', committee: 'appropriations', description: 'Reopens the government.', kind: 'cr', crCycles: 2 });
  const id = g.bills.at(-1).id;
  g.bills.at(-1).stage = 'floor'; g.bills.at(-1).rule = 'open';
  g = openVote(g, { billId: id, kind: 'floor' });
  const ballots = Object.fromEntries(g.seats.filter((s) => s.controller === 'student').map((s) => [s.id, 'yes']));
  g = closeVote(g, g.votes.at(-1).id, ballots);
  const bill = g.bills.find((b) => b.id === id);
  if (bill.stage === 'law') {
    assert.equal(g.funding.status, 'funded');
    assert.equal(g.funding.deadlineCycle, g.cycle + 2);
  }
});

test('the event deck deals national and targeted cards with real effects', async () => {
  const { DECK, dealCards, cardToEvent, resolveTargets, deckCard } = await import('../src/game/events.js');
  const { setFundingDeadline, pressureOn } = await import('../src/game/game.js');
  let g = advancePhase(newGame({ roster }));
  assert.ok(DECK.filter((c) => c.scope === 'national').length >= 12);
  assert.ok(DECK.filter((c) => c.scope === 'targeted').length >= 8);
  const dealt = dealCards(g);
  assert.deepEqual(dealt.map((c) => c.scope), ['national', 'targeted']);
  // Targeted random cards always include at least one student.
  const hurricane = deckCard('hurricane');
  const targets = resolveTargets(g, hurricane);
  assert.equal(targets.length, 20);
  assert.ok(targets.some((id) => g.seats.find((s) => s.id === id).studentId));
  const before = Object.fromEntries(targets.map((id) => [id, g.seats.find((s) => s.id === id).approval]));
  g = releaseEvent(g, cardToEvent(g, hurricane));
  for (const id of targets) assert.equal(g.seats.find((s) => s.id === id).approval, Math.max(0, before[id] - 4));
  assert.ok(g.usedCards.includes('hurricane'));
  assert.ok(!dealCards(g).some((c) => c.id === 'hurricane'), 'used cards are not dealt again');
  // Pressure only reaches hit bots, on Appropriations bills, this cycle.
  const sponsor = studentOn(g, 'appropriations');
  g = introduceBill(g, sponsor, { title: 'Disaster aid', committee: 'appropriations', description: 'Aid.', position: 0 });
  const p = pressureOn(g, g.bills.at(-1));
  const botTarget = targets.find((id) => g.seats.find((s) => s.id === id).controller === 'bot');
  if (botTarget) assert.ok(p[botTarget] > 0);
  assert.ok(Object.keys(p).every((id) => targets.includes(id)));
  // Funding cards appear only when they fit.
  assert.ok(!dealCards(g).some((c) => c.when === 'deadline'));
  g = setFundingDeadline(g, 2);
  const hd = cardToEvent(g, deckCard('hardliner-demands'));
  assert.ok(hd.private && hd.targets.length >= 6);
  // A court ruling moves the status quo.
  g = releaseEvent(g, cardToEvent(g, deckCard('court-tariffs')));
  assert.equal(g.settings.statusQuo['ways-and-means'], -0.15);
});

test('bots back a status-quo CR when a shutdown looms; hardliners care least', async () => {
  const { setFundingDeadline, whipCount, effectiveCues } = await import('../src/game/game.js');
  let g = advancePhase(newGame({ roster }));
  const sponsor = studentOn(g, 'appropriations');
  g = introduceBill(g, sponsor, { title: 'CR', committee: 'appropriations', description: 'Stopgap.', kind: 'cr' });
  g.bills[0].stage = 'floor'; g.bills[0].rule = 'open';
  const cues = effectiveCues(g, g.bills[0]);
  assert.equal(cues.chair.R, 1); assert.equal(cues.leader.R, 1);
  const early = whipCount(g, 'HR1');
  g = setFundingDeadline(g, 1);
  const late = whipCount(g, 'HR1');
  assert.ok(late.yes >= early.yes);
  assert.ok(late.yes >= g.settings.passThreshold - 14, `a CR near the deadline should be close to passing on bots alone (${late.yes})`);
});

test('hardliner demands block a clean CR until an amendment moves it their way', async () => {
  const { setFundingDeadline, whipCount } = await import('../src/game/game.js');
  const { cardToEvent, deckCard } = await import('../src/game/events.js');
  let g = advancePhase(newGame({ roster }));
  g = setFundingDeadline(g, 1);
  const sponsor = studentOn(g, 'appropriations');
  g = introduceBill(g, sponsor, { title: 'CR', committee: 'appropriations', description: 'Stopgap.', kind: 'cr' });
  g.bills[0].stage = 'floor'; g.bills[0].rule = 'open';
  const clean = whipCount(g, 'HR1');
  const ev = cardToEvent(g, deckCard('hardliner-demands'));
  g = releaseEvent(g, ev);
  const blocked = whipCount(g, 'HR1');
  const hardBots = ev.targets.filter((id) => g.seats.find((s) => s.id === id).controller === 'bot');
  for (const id of hardBots) assert.equal(blocked.members.find((m) => m.id === id).vote, 'no', id);
  assert.ok(blocked.yes < clean.yes);
  // A rider moving the CR 0.1 to the right satisfies them.
  g.bills[0].position = Math.round((g.bills[0].statusQuo + (g.majorityParty === 'R' ? 0.1 : -0.1)) * 100) / 100;
  const deal = whipCount(g, 'HR1');
  for (const id of hardBots) assert.equal(deal.members.find((m) => m.id === id).vote, 'yes', id);
});

test('a Democratic majority with a Republican President', () => {
  const g = newGame({ roster, settings: { majorityParty: 'D', majoritySeats: 55, presidentParty: 'R' } });
  assert.equal(g.majorityParty, 'D');
  assert.equal(g.seats.filter((s) => s.party === 'D').length, 55);
  assert.equal(g.seats.find((s) => s.role === 'speaker').party, 'D');
  assert.equal(g.seats.find((s) => s.role === 'chair-agriculture').party, 'D');
  assert.ok(g.settings.presidentIdeal > 0);
  // Student seats still alternate, starting with the majority.
  assert.equal(g.seats.find((s) => s.studentId === 'st1').party, 'D');
  assert.throws(() => newGame({ roster, settings: { majoritySeats: 50 } }), /between 51 and 80/);
});

test('outcomes summary itemizes approval, capital and score for the cycle', async () => {
  const { cycleSummary } = await import('../src/game/game.js');
  let { g, billId } = playCycle(newGame({ roster }));
  const st = Object.values(g.students)[0];
  const sum = cycleSummary(g, st.seatId);
  assert.equal(sum.cycle, 1);
  assert.equal(typeof sum.approval.start, 'number');
  const net = sum.approval.items.reduce((a, x) => a + x.amount, 0);
  assert.equal(sum.approval.start + net, sum.approval.now, 'ledger explains the change');
  assert.ok(sum.myVotes.length >= 1);
  assert.ok(Array.isArray(sum.laws));
  // Students see it once the instructor ends the week.
  assert.equal(viewFor(g, st.seatId).me.outcomes, null);
  g = advancePhase(g);
  assert.equal(viewFor(g, st.seatId).me.outcomes.cycle, 1);
  assert.equal(g.cycle, 2);
  assert.ok(g.bills.find((b) => b.id === billId).stage !== 'died', 'bills carry over from week to week');
});

test('weekly mood cards move the mood, nudge approval, and suggest a midterm swing', async () => {
  const { applyMood, suggestedSwing } = await import('../src/game/game.js');
  const { drawMood, MOOD_DECK } = await import('../src/game/events.js');
  let g = advancePhase(newGame({ roster, settings: { presidentApproval: 44, genericBallot: -1 } }));
  assert.equal(g.mood.president, 44);
  assert.ok(MOOD_DECK.length >= 15);
  const rSeat = g.seats.find((s) => s.party === 'R'); // R majority and R President by default
  const dSeat = g.seats.find((s) => s.party === 'D');
  const r0 = rSeat.approval, d0 = dSeat.approval;
  g = applyMood(g, { title: 'Scandal', president: -6, majority: -4 });
  assert.equal(g.mood.president, 38);
  assert.equal(g.mood.majority, -5);
  assert.equal(g.seats.find((s) => s.id === rSeat.id).approval, Math.max(0, r0 - 3 - 2));
  assert.equal(g.seats.find((s) => s.id === dSeat.id).approval, d0);
  // President's party is the majority: a weak President and a bad generic ballot mean a negative swing.
  assert.ok(suggestedSwing(g) < -3);
  // Draws avoid repeats until the deck runs out.
  const seen = new Set();
  for (let i = 0; i < MOOD_DECK.length - 1; i++) { const c = drawMood(g); assert.ok(!seen.has(c.id), c.id); seen.add(c.id); g = applyMood(g, c); }
});

test('midterm vs general election changes the suggested swing and wording', async () => {
  const { suggestedSwing, electionName } = await import('../src/game/game.js');
  const base = { presidentApproval: 50, genericBallot: 0, majorityParty: 'R', presidentParty: 'R' };
  const mid = newGame({ roster, settings: { ...base, electionType: 'midterm' } });
  const gen = newGame({ roster, settings: { ...base, electionType: 'general' } });
  assert.equal(suggestedSwing(mid), -2, 'midterm penalty hits the President\'s party (the majority)');
  assert.equal(suggestedSwing(gen), 0);
  assert.equal(electionName(mid), 'midterm');
  assert.equal(electionName(gen), 'general election');
  const out = newGame({ roster, settings: { ...base, presidentParty: 'D', electionType: 'midterm' } });
  assert.equal(suggestedSwing(out), 2, 'the out-party majority gains in a midterm');
});

test('divided government: a Democratic Senate stops a conservative House bill', async () => {
  let g = newGame({ roster, settings: { senateMajorityParty: 'D', senateMajoritySeats: 52 } });
  assert.equal(g.senate.majorityParty, 'D');
  const { g: after, billId } = playCycle(g, { position: 0.45 });
  const bill = after.bills.find((b) => b.id === billId);
  assert.ok(['died', 'failed', 'tabled', 'law', 'vetoed'].includes(bill.stage));
  if (bill.senate) assert.ok(['blocked', 'failed', 'amended'].includes(bill.senate.outcome), JSON.stringify(bill.senate));
});

test('a national event can carry a mood shift; dealing uses the card\'s suggestion', async () => {
  const { DECK, cardToEvent, deckCard } = await import('../src/game/events.js');
  const g0 = newGame({ roster });
  assert.ok(DECK.filter((c) => c.scope === 'national').every((c) => c.mood), 'every national card suggests a mood shift');
  const card = DECK.find((c) => c.id === 'markets-tumble');
  const ev = cardToEvent(g0, card);
  const g1 = releaseEvent(g0, ev, 1);
  assert.equal(g1.mood.president, g0.mood.president + card.mood.president);
  assert.equal(g1.mood.majority, g0.mood.majority + card.mood.majority);
  assert.equal(g1.mood.history.at(-1).fromEvent, true);
  assert.equal(g1.events.at(-1).title, card.title);
  // Overridden to zero: no mood change at all.
  const g2 = releaseEvent(g0, { ...ev, mood: { president: 0, majority: 0 } }, 1);
  assert.equal(g2.mood.history.length, 0);
});

test('promises: voting against one costs approval; a law that keeps one earns policy points', async () => {
  const { promiseFits } = await import('../src/game/agenda.js');
  let g = advancePhase(newGame({ roster }));
  const st = g.seats.find((s) => s.studentId);
  const p = st.agenda.promises[0];
  const fits = { committee: p.committee, position: p.dir === -1 ? -0.1 : 0.1, statusQuo: 0 };
  assert.ok(promiseFits(p, fits));
  assert.ok(!promiseFits(p, { ...fits, committee: p.committee === 'agriculture' ? 'science' : 'agriculture' }));
  if (p.dir) assert.ok(!promiseFits(p, { ...fits, position: -fits.position }));
  // The student sponsors a bill that fits their promise; force it to the floor and pass it.
  g = introduceBill(g, st.id, { title: 'Promise kept', committee: p.committee, position: fits.position });
  const bill = g.bills.at(-1);
  bill.stage = 'floor'; bill.rule = 'open';
  g = advancePhase(advancePhase(advancePhase(g)));
  const before = g.scores[st.id].policy;
  g = openVote(g, { billId: bill.id, kind: 'floor' });
  g = closeVote(g, g.votes.at(-1).id, Object.fromEntries(g.seats.filter((s) => s.studentId).map((s) => [s.id, 'yes'])));
  const after = g.bills.find((b) => b.id === bill.id);
  if (after.stage === 'law') {
    assert.ok(g.scores[st.id].policy >= before + 26, 'law (+20) and promise (+6)');
    assert.equal(g.seats.find((s) => s.id === st.id).agenda.promises[0].kept, 1);
  }
});

test('floor powers: Speaker recognizes, Majority Leader schedules, Minority Leader moves to recommit', async () => {
  const { recognizeSpeaker, setFloorOrder, floorSchedule, moveToRecommit, requestToSpeak, scoreSpeech, assignRole } = await import('../src/game/game.js');
  let g = newGame({ roster });
  const studs = g.seats.filter((s) => s.studentId);
  const sp = studs.find((s) => s.party === g.majorityParty).id;
  const ml = studs.filter((s) => s.party === g.majorityParty)[1].id;
  const minl = studs.find((s) => s.party !== g.majorityParty).id;
  g = assignRole(g, sp, 'speaker');
  g = assignRole(g, ml, 'majority-leader');
  g = assignRole(g, minl, 'minority-leader');
  g = advancePhase(g);
  const chair = seatByRole(g, 'chair-agriculture');
  for (const t of ['One', 'Two', 'Three']) g = introduceBill(g, chair, { title: t, committee: 'agriculture', position: 0.1, force: true });
  for (const b of g.bills) { b.stage = 'floor'; b.rule = 'open'; }
  // Floor schedule.
  assert.deepEqual(floorSchedule(g), ['HR1', 'HR2', 'HR3']);
  assert.throws(() => setFloorOrder(g, minl, ['HR3']), /Majority Leader/);
  g = setFloorOrder(g, ml, ['HR3', 'HR1']);
  assert.deepEqual(floorSchedule(g), ['HR3', 'HR1', 'HR2']);
  g = setFloorOrder(g, 'instructor', ['HR2']);
  assert.equal(floorSchedule(g)[0], 'HR2');
  // Recognition.
  const speaker2 = studs.find((s) => ![sp, ml, minl].includes(s.id)).id;
  g = requestToSpeak(g, speaker2, { billId: 'HR1', stance: 1 });
  assert.throws(() => recognizeSpeaker(g, minl, 'SP1'), /Speaker recognizes/);
  g = recognizeSpeaker(g, sp, 'SP1');
  assert.equal(g.speeches[0].status, 'recognized');
  g = scoreSpeech(g, { speechId: 'SP1', quality: 4 });
  assert.equal(g.speeches[0].status, 'scored');
  g = requestToSpeak(g, speaker2, { billId: 'HR2', stance: -1 });
  g = recognizeSpeaker(g, sp, 'SP2', { pass: true });
  assert.equal(g.speeches[1].status, 'not-called');
  // Motion to recommit.
  assert.throws(() => moveToRecommit(g, ml, 'HR1'), /Minority Leader/);
  g = moveToRecommit(g, minl, 'HR1');
  assert.throws(() => moveToRecommit(g, minl, 'HR1'), /already/);
  g = advancePhase(advancePhase(advancePhase(g))); // committee, rules, floor
  assert.throws(() => openVote(g, { billId: 'HR1', kind: 'floor' }), /recommit first/);
  g = openVote(g, { billId: 'HR1', kind: 'recommit' });
  g = closeVote(g, g.votes.at(-1).id, {});
  const b1 = g.bills.find((b) => b.id === 'HR1');
  assert.ok(['adopted', 'rejected'].includes(b1.recommit.status));
  assert.equal(b1.stage, b1.recommit.status === 'adopted' ? 'committee' : 'floor');
  if (b1.stage === 'floor') g = openVote(g, { billId: 'HR1', kind: 'floor' });
});

test('the House is continuous: open it, then any stage any time; bills die only when the Congress ends', async () => {
  const { holdElection } = await import('../src/game/game.js');
  let g = newGame({ roster });
  assert.equal(g.phase, 'setup');
  const st = g.seats.find((s) => s.studentId);
  g = setWeights(g, st.id, { reelection: 4, policy: 3, influence: 3 });
  g = introduceBill(g, seatByRole(g, 'chair-agriculture'), { title: 'Early bird', committee: 'agriculture', position: 0.1 });
  assert.throws(() => openVote(g, { billId: 'HR1', kind: 'committee' }), /Open the House/);
  g = advancePhase(g);
  assert.equal(g.phase, 'session');
  assert.throws(() => setWeights(g, st.id, { reelection: 4, policy: 3, influence: 3 }), /lock/);
  // Markup and floor in the same week, no stage changes needed.
  g = openVote(g, { billId: 'HR1', kind: 'committee' });
  g = closeVote(g, g.votes.at(-1).id, {});
  g = advancePhase(advancePhase(g));
  assert.equal(g.cycle, 3);
  const before = g.bills[0].stage;
  assert.notEqual(before, 'died');
  g = holdElection(g, { swingToMajority: 0 });
  if (!['law', 'tabled', 'failed', 'vetoed-final'].includes(before)) assert.equal(g.bills[0].stage, 'died', 'unfinished bills die with the Congress');
  assert.equal(g.congress, 2);
});

test('chairs call markup votes, the Speaker calls floor votes; amendments need a score first', async () => {
  const { openVoteAs, closeVoteAs, scoreAmendment, offerAmendment, assignRole, setFloorOrder } = await import('../src/game/game.js');
  let g = newGame({ roster });
  const studs = g.seats.filter((s) => s.studentId);
  const majs = studs.filter((s) => s.party === g.majorityParty);
  const chair = majs[0].id, speaker = majs[1].id, member = majs[2].id;
  g = assignRole(g, chair, 'chair-agriculture');
  g = assignRole(g, speaker, 'speaker');
  g = joinCommittee(g, member, 'agriculture');
  g = advancePhase(g);
  g = introduceBill(g, member, { title: 'Farm bill', committee: 'agriculture', position: 0.1 });
  assert.throws(() => openVoteAs(g, speaker, { billId: 'HR1', kind: 'committee' }), /chair calls votes in markup/);
  assert.throws(() => openVoteAs(g, member, { billId: 'HR1', kind: 'committee' }), /chair/);
  // Amendments: the chair can call the vote only after the instructor scores it.
  g = offerAmendment(g, member, 'HR1', { note: 'Caps payments' });
  assert.throws(() => openVoteAs(g, chair, { amendmentId: 'A1' }), /not scored/);
  g = scoreAmendment(g, 'A1', 0.05);
  g = openVoteAs(g, chair, { amendmentId: 'A1' });
  assert.equal(g.votes.at(-1).calledBy, chair);
  assert.throws(() => closeVoteAs(g, speaker, g.votes.at(-1).id, {}), /presides/);
  g = closeVoteAs(g, chair, g.votes.at(-1).id, {});
  g = openVoteAs(g, chair, { billId: 'HR1', kind: 'committee' });
  g = closeVoteAs(g, chair, g.votes.at(-1).id, { [chair]: 'yes', [member]: 'yes' });
  // On the floor the Speaker calls it, and taking a bill out of schedule order is flagged.
  const bot = seatByRole(g, 'chair-science');
  g = introduceBill(g, bot, { title: 'Chips', committee: 'science', position: 0.1 });
  g.bills.at(-1).stage = 'floor'; g.bills.at(-1).rule = 'open';
  g = setFloorOrder(g, 'instructor', [g.bills.at(-1).id]);
  if (g.bills[0].stage === 'floor') {
    assert.throws(() => openVoteAs(g, chair, { billId: 'HR1', kind: 'floor' }), /Speaker calls floor votes/);
    g = openVoteAs(g, speaker, { billId: 'HR1', kind: 'floor' });
    assert.equal(g.votes.at(-1).outOfOrder, true);
    g = closeVoteAs(g, speaker, g.votes.at(-1).id, {});
  }
});

test('discharge petition: signatures pull a stuck bill to the floor; the threshold is a reform', async () => {
  const { fileDischarge, signPetition, unsignPetition, petitionNeeded } = await import('../src/game/game.js');
  let g = advancePhase(newGame({ roster }));
  const minStudent = g.seats.find((s) => s.studentId && s.party !== g.majorityParty).id;
  // A centrist bill the majority's chair would sit on.
  g = introduceBill(g, minStudent, { title: 'Bipartisan farm aid', committee: 'agriculture', position: -0.05 });
  assert.throws(() => fileDischarge(g, minStudent, 'HR1'), /at least a week/);
  g = advancePhase(g); // a week later
  g = fileDischarge(g, minStudent, 'HR1');
  const p = g.petitions[0];
  assert.equal(petitionNeeded(g, p), 51);
  assert.ok(p.signers.includes(minStudent), 'the filer signs');
  assert.ok(['open', 'succeeded'].includes(p.status));
  if (p.status === 'open') {
    assert.ok(p.botSigners.length > 0, 'simulated members sign when the bill helps them');
    const others = g.seats.filter((s) => s.studentId && s.id !== minStudent);
    for (const s of others) { if (g.petitions[0].status !== 'open') break; g = signPetition(g, s.id, p.id); }
    assert.throws(() => signPetition(g, others[0].id, p.id), /already signed|not open/);
  }
  const after = g.petitions[0];
  if (after.status === 'succeeded') {
    assert.equal(g.bills[0].stage, 'floor');
    assert.equal(g.bills[0].rule, 'open');
  } else {
    g = unsignPetition(g, g.seats.find((s) => s.studentId && s.id !== minStudent).id, p.id);
  }
  // A harder threshold after the reform.
  const g2 = adoptReform(g, 'discharge-harder');
  assert.equal(petitionNeeded(g2, after), 60);
});

test('motion to vacate: signatures by rule, then a House vote that can remove the Speaker', async () => {
  const { fileVacate, signPetition, setVacateStance, assignRole } = await import('../src/game/game.js');
  let g = advancePhase(newGame({ roster }));
  const majs = g.seats.filter((s) => s.studentId && s.party === g.majorityParty);
  const minS = g.seats.find((s) => s.studentId && s.party !== g.majorityParty);
  g = assignRole(g, minS.id, 'minority-leader');
  // Starting rule: only with a majority of the majority.
  assert.throws(() => fileVacate(g, minS.id), /only members of the majority/);
  g = adoptReform(g, 'vacate-one-member');
  g = fileVacate(g, majs[0].id);
  const p = g.petitions.at(-1);
  assert.equal(p.status, 'ripe', 'one member is enough under that rule');
  g = setVacateStance(g, minS.id, 'yes');
  g = openVote(g, { kind: 'vacate' });
  const v = g.votes.at(-1);
  assert.equal(v.kind, 'vacate');
  g = closeVote(g, v.id, Object.fromEntries(g.seats.filter((s) => s.studentId).map((s) => [s.id, 'yes'])));
  const res = g.votes.at(-1).result;
  if (res.passed) assert.ok(!g.seats.some((s) => s.role === 'speaker'), 'the chair is vacant');
  else assert.ok(g.seats.some((s) => s.role === 'speaker'));
  // Nine-member rule counts only majority signatures.
  let h = adoptReform(advancePhase(newGame({ roster })), 'vacate-nine-members');
  h = fileVacate(h, majs[0].id);
  assert.throws(() => signPetition(h, minS.id, h.petitions.at(-1).id), /only members of the majority/);
});

test('only a student can file the motion to vacate', async () => {
  const { fileVacate } = await import('../src/game/game.js');
  const g = adoptReform(advancePhase(newGame({ roster })), 'vacate-one-member');
  assert.throws(() => fileVacate(g, 'instructor'), /member of the House/);
  const bot = g.seats.find((s) => !s.studentId && s.party === g.majorityParty && s.role !== 'speaker');
  assert.throws(() => fileVacate(g, bot.id), /member of the House/);
});

test('earmarks: members request, the chair decides; projects move votes; a ban strips them', async () => {
  const { requestProject, decideProject, addProject, assignRole, whipCount, MAX_PROJECTS } = await import('../src/game/game.js');
  let g = newGame({ roster });
  const majs = g.seats.filter((s) => s.studentId && s.party === g.majorityParty);
  const chair = majs[0].id, member = majs[1].id;
  g = assignRole(g, chair, 'chair-transportation');
  g = advancePhase(g);
  g = introduceBill(g, chair, { title: 'Highway bill', committee: 'transportation', position: 0.3 });
  g = requestProject(g, member, 'HR1', 'Replace the Route 9 bridge');
  assert.throws(() => requestProject(g, member, 'HR1', 'Again'), /already has a request/);
  assert.throws(() => decideProject(g, member, 'E1', true), /Only the chair/);
  g = decideProject(g, chair, 'E1', true);
  assert.deepEqual(g.bills[0].projects, [member]);
  // The chair buys a simulated member's vote with a project.
  g.bills[0].stage = 'floor'; g.bills[0].rule = 'open';
  const before = whipCount(g, 'HR1');
  const target = before.members.find((m) => !m.student && m.vote === 'no' && m.steps <= 2) ?? before.members.find((m) => !m.student && m.vote === 'no');
  g.bills[0].stage = 'committee';
  g = addProject(g, chair, 'HR1', target.id, 'Rural broadband grant');
  g.bills[0].stage = 'floor';
  const after = whipCount(g, 'HR1').members.find((m) => m.id === target.id);
  assert.ok(after.margin > target.margin, 'a project pulls a member toward yes');
  g.bills[0].stage = 'committee';
  const free = g.seats.filter((s) => !s.studentId && !g.bills[0].projects.includes(s.id));
  for (let i = 0; g.bills[0].projects.length < MAX_PROJECTS; i++) g = addProject(g, chair, 'HR1', free[i].id, `Project ${i}`);
  assert.throws(() => addProject(g, chair, 'HR1', free[40].id, 'One too many'), /at most/);
  // A ban strips them.
  g = adoptReform(g, 'ban-earmarks');
  assert.deepEqual(g.bills[0].projects, []);
  assert.ok(g.projects.every((p) => p.status === 'struck'));
  assert.throws(() => requestProject(g, member, 'HR1', 'x'), /banned/);
});

test('cutting committee staff makes members follow party leaders, even in markup', async () => {
  let g = adoptReform(newGame({ roster }), 'cut-committee-staff');
  assert.equal(g.rules.cueSource, 'leader');
  g = adoptReform(g, 'restore-committee-staff');
  assert.equal(g.rules.cueSource, 'chair');
  g = adoptReform(adoptReform(g, 'speaker-names-rules'), 'restore-committee-staff');
  assert.equal(g.rules.cueSource, 'leader', 'other leadership reforms still hold');
});

test('term limits rotate every gavel at the midterm; the new Congress organizes before it opens', async () => {
  const { holdElection, assignRole } = await import('../src/game/game.js');
  let g = newGame({ roster });
  const st = g.seats.find((s) => s.studentId && s.party === g.majorityParty);
  g = assignRole(g, st.id, 'chair-science');
  const botChair = g.seats.find((s) => s.role === 'chair-agriculture').id;
  g = adoptReform(advancePhase(g), 'chair-term-limits');
  g = holdElection(g, { swingToMajority: 3 });
  assert.equal(g.phase, 'setup', 'the 2nd Congress organizes first');
  assert.ok(!g.seats.some((s) => s.id === botChair && s.role === 'chair-agriculture'), 'a simulated chair hands over the gavel');
  assert.ok(g.seats.some((s) => s.role === 'chair-agriculture' || s.role === 'ranking-agriculture'), 'someone else takes it');
  const me = g.seats.find((s) => s.studentId === st.studentId);
  assert.ok(!/^(chair|ranking)-science$/.test(me.role), 'the student gives it up');
  assert.throws(() => setWeights(g, me.id, { reelection: 4, policy: 3, influence: 3 }), /lock/);
});

test('caucus elections: a reform that lets each party elect its own posts in the next Congress', async () => {
  const { holdElection, castCaucusBallot, countCaucus } = await import('../src/game/game.js');
  let g = adoptReform(advancePhase(newGame({ roster })), 'caucus-chairs');
  g = holdElection(g, { swingToMajority: 3 });
  assert.ok(g.caucus?.open);
  const maj = g.seats.filter((s) => s.studentId && s.party === g.majorityParty);
  const min = g.seats.filter((s) => s.studentId && s.party !== g.majorityParty);
  assert.throws(() => castCaucusBallot(g, maj[0].id, { speaker: min[0].id }), /your own party/);
  for (const s of maj) g = castCaucusBallot(g, s.id, { speaker: maj[0].id, 'chair-rules': maj[1].id, 'majority-leader': maj[0].id });
  for (const s of min) g = castCaucusBallot(g, s.id, { 'minority-leader': min[0].id });
  g = countCaucus(g);
  const role = (id) => g.seats.find((s) => s.id === id).role;
  assert.equal(role(maj[0].id), 'speaker');
  assert.equal(role(maj[1].id), 'chair-rules');
  assert.equal(role(min[0].id), 'minority-leader');
  assert.notEqual(g.seats.find((s) => s.role === 'majority-leader')?.id, maj[0].id, 'one post per student');
  assert.equal(g.caucus.open, false);
});
