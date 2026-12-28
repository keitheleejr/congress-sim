import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newGame, advancePhase, introduceBill, setCue, setRule, openVote, closeVote, castBallot, setWeights,
  spendCapital, adoptReform, bypassCommittee, holdMidterm, viewFor, scoreFor, rollCallCsv, releaseEvent, GameError,
  addStudent, removeStudent, moveStudent,
} from '../src/game/game.js';

const roster = ['Ava', 'Ben', 'Cal', 'Dee', 'Eli', 'Fay', 'Gus', 'Hal', 'Ivy', 'Jo', 'Kai', 'Lu', 'Mo', 'Nia'];
// A student-held seat with this role if there is one, else whoever holds it.
const seatByRole = (g, role) => (g.seats.find((s) => s.role === role && s.studentId) ?? g.seats.find((s) => s.role === role)).id;
const studentOn = (g, committee, party) => g.seats.find((s) => s.studentId && s.committees.includes(committee) && (!party || s.party === party)).id;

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
  g = advancePhase(g); // rules: under starting rules the bill already has the default open rule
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
  assert.equal(g.seats.find((s) => s.role === 'speaker').controller, 'bot', 'leaders are bots');
  assert.equal(g.seats.find((s) => s.studentId === 'st1').role, 'frontliner');
});

test('week-1 roster changes: add, remove, move', () => {
  let g = newGame({ roster });
  g = addStudent(g, 'Oz'); // 15th student takes the 15th role
  const oz = Object.values(g.students).find((s) => s.name === 'Oz');
  assert.equal(g.seats.find((s) => s.id === oz.seatId).role, 'problem-solver');
  assert.ok(g.seats.find((s) => s.id === oz.seatId).committees.length, 'joins a committee');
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

test('views hide join codes and bots\' loyalty', () => {
  const g = newGame({ roster });
  const v = viewFor(g, null);
  assert.ok(!JSON.stringify(v).includes(g.students.st1.joinCode));
  const bot = v.seats.find((s) => s.controller === 'bot');
  assert.equal(bot.loyalty, undefined);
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

test('ideology and price are public from cycle 1; loyalty and vulnerability are not', () => {
  const g = newGame({ roster });
  const bot = viewFor(g, null).seats.find((s) => s.controller === 'bot');
  assert.ok(bot.price > 0);
  assert.equal(typeof bot.ideology, 'number');
  assert.equal(bot.loyalty, undefined);
  assert.equal(bot.vulnerability, undefined);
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
  assert.equal(ap.length, 13);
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

test('rules are automatic until the Speaker controls the Rules Committee', () => {
  let g = advancePhase(newGame({ roster }));
  const speaker = seatByRole(g, 'speaker');
  const chair = seatByRole(g, 'chair-foreign-affairs');
  g = introduceBill(g, chair, { title: 'Tariff relief', committee: 'foreign-affairs', position: 0.1 });
  g = setCue(g, chair, 'HR1', 1);
  g = advancePhase(g);
  g = openVote(g, { billId: 'HR1', kind: 'committee' });
  g = closeVote(g, 'V1', { [chair]: 'yes' });
  assert.equal(g.bills[0].stage, 'floor');
  assert.equal(g.bills[0].rule, 'open');
  assert.throws(() => setRule(g, speaker, 'HR1', 'closed'), /default rule/);
  // After the reform, a bot Speaker picks rules by leadership's view of each bill:
  // closed for bills it likes, and bills it opposes stay off the floor.
  g = adoptReform(g, 'speaker-names-rules');
  g = advancePhase(advancePhase(advancePhase(advancePhase(g)))); // rules, floor, outcomes, next cycle intro
  const rMedian = [...g.seats.filter((s) => s.party === g.majorityParty).map((s) => s.ideology)].sort((a, b) => a - b)[27];
  const toward = Math.max(-1, Math.min(1, rMedian));
  g = introduceBill(g, chair, { title: 'Leadership likes it', committee: 'foreign-affairs', position: toward });
  g = introduceBill(g, chair, { title: 'Leadership hates it', committee: 'foreign-affairs', position: -toward });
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
  assert.throws(() => setRule(g, chair, 'HR3', 'closed'), /Speaker and Majority Leader|reported/);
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

test('scored speeches move bots the way the speaker argued', async () => {
  const { submitStatement, scoreSpeech, whipCount } = await import('../src/game/game.js');
  let g = advancePhase(newGame({ roster }));
  const sponsor = studentOn(g, 'agriculture');
  g = introduceBill(g, sponsor, { title: 'Tariff relief', committee: 'agriculture', position: 0.1 });
  g.bills[0].stage = 'floor'; g.bills[0].rule = 'open';
  const before = whipCount(g, 'HR1');
  // A student's written statement waits for a score and changes nothing until scored.
  g = submitStatement(g, sponsor, 'HR1', { stance: 1, text: 'Farmers in my district lost their markets.' });
  assert.equal(g.speeches[0].status, 'pending');
  assert.equal(whipCount(g, 'HR1').yes, before.yes);
  assert.throws(() => submitStatement(g, sponsor, 'HR1', { stance: 1, text: 'Again' }), /already have a statement/);
  g = scoreSpeech(g, { speechId: 'SP1', quality: 5 });
  // A spoken speech recorded by the instructor from another student, also for the bill.
  const other = g.seats.find((s) => s.studentId && s.id !== sponsor).id;
  g = scoreSpeech(g, { seatId: other, billId: 'HR1', stance: 1, quality: 5 });
  const after = whipCount(g, 'HR1');
  assert.ok(after.yes >= before.yes, `yes ${before.yes} -> ${after.yes}`);
  const margin = (w, id) => w.members.find((m) => m.id === id)?.margin;
  const bot = after.members.find((m) => !m.student);
  assert.ok(margin(after, bot.id) > margin(before, bot.id), 'bots move toward yes');
  assert.ok(g.scores[sponsor].influence >= 2, 'a 5 earns influence');
  assert.throws(() => scoreSpeech(g, { speechId: 'SP1', quality: 3 }), /not waiting/);
  // Speeches against push the other way, and one member's total is capped.
  let h = g;
  for (let i = 0; i < 6; i++) h = scoreSpeech(h, { seatId: other, billId: 'HR1', stance: -1, quality: 5 });
  assert.ok(margin(whipCount(h, 'HR1'), bot.id) < margin(after, bot.id));
});
