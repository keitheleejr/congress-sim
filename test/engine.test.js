import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateChamber, tallyVote, floorPasses, botVote, committeeVote, senateCheck, presidentCheck,
  applyReform, centralizationIndex, runMidterm, approvalChange, STARTING_RULES, DEFAULT_SETTINGS,
} from '../src/engine/engine.js';

const chamber = generateChamber({ seed: 2027 });
const ctx = (extra = {}) => ({ settings: chamber.settings, rules: chamber.rules, ...extra });

test('chamber has 100 seats, exact majority, bot posts and 30 student seats', () => {
  assert.equal(chamber.seats.length, 100);
  assert.equal(chamber.seats.filter((s) => s.party === 'R').length, 54);
  const posts = chamber.seats.filter((s) => s.role && s.roleOrder === null);
  assert.equal(posts.length, 25);
  assert.ok(posts.some((s) => s.role === 'speaker' && s.party === 'R'));
  const student = chamber.seats.filter((s) => s.roleOrder !== null && s.roleOrder !== undefined).sort((a, b) => a.roleOrder - b.roleOrder);
  assert.equal(student.length, 30);
  assert.ok(student.every((s) => ['frontliner', 'hardliner', 'problem-solver', 'member'].includes(s.role)));
  const first13 = student.slice(0, 13);
  assert.equal(first13.filter((s) => s.party === 'R').length, 7, 'an odd class tips to the majority');
  assert.ok(chamber.seats.every((s) => s.committees.length >= 1), 'every seat (bots, for now) sits on a committee');
});

test('every committee has its chair and the right size', async () => {
  const { COMMITTEES } = await import('../src/engine/engine.js');
  assert.equal(Object.keys(COMMITTEES).length, 11);
  for (const [key, size] of Object.keys(COMMITTEES).map((k) => [k, 11])) {
    const members = chamber.seats.filter((s) => s.committees.includes(key));
    assert.equal(members.length, size, key);
    assert.ok(members.some((s) => s.role === `chair-${key}`), `${key} chair`);
  }
});

test('frontliners sit in vulnerable seats, hardliners at the extreme', () => {
  const front = chamber.seats.filter((s) => s.role === 'frontliner');
  for (const s of front) assert.ok(s.vulnerability > 0.5, `frontliner vulnerability ${s.vulnerability}`);
  const hard = chamber.seats.filter((s) => s.role === 'hardliner');
  const mean = (p) => { const xs = chamber.seats.filter((s) => s.party === p); return xs.reduce((a, s) => a + s.ideology, 0) / xs.length; };
  for (const s of hard) {
    const sign = s.party === 'R' ? 1 : -1;
    assert.ok(sign * s.ideology > sign * mean(s.party), 'hardliner more extreme than party mean');
  }
});

test('votes are deterministic for the same vote id', () => {
  const bill = { id: 'HR1', position: 0.2, statusQuo: 0, cues: { chair: { R: 1, D: -1 } } };
  const a = tallyVote(chamber.seats, bill, ctx({ voteId: 'v1' }));
  const b = tallyVote(chamber.seats, bill, ctx({ voteId: 'v1' }));
  assert.deepEqual(a, b);
});

test('a centrist bill backed by both sides passes; an extreme one fails', () => {
  const mid = { id: 'HR2', position: 0.05, statusQuo: -0.2, cues: { chair: { R: 1, D: 1 } } };
  const t1 = tallyVote(chamber.seats, mid, ctx());
  assert.ok(floorPasses(t1, DEFAULT_SETTINGS), `centrist yes=${t1.yes}`);
  const far = { id: 'HR3', position: 0.95, statusQuo: 0, cues: { chair: { R: 0, D: -1 } } };
  const t2 = tallyVote(chamber.seats, far, ctx());
  assert.ok(!floorPasses(t2, DEFAULT_SETTINGS), `extreme yes=${t2.yes}`);
});

test('students who do not vote count as not voting; autopilot seats vote', () => {
  const bill = { id: 'HR4', position: 0.1, statusQuo: 0, cues: {} };
  const withStudents = chamber.seats.map((s) => (s.roleOrder !== null && s.roleOrder !== undefined && s.roleOrder < 14 ? { ...s, controller: 'student' } : s));
  const t = tallyVote(withStudents, bill, ctx());
  assert.equal(t.notVoting, 14);
  const auto = { ...chamber, seats: withStudents.map((s) => (s.controller === 'student' ? { ...s, controller: 'autopilot' } : s)) };
  const t2 = tallyVote(auto.seats, bill, ctx());
  assert.equal(t2.notVoting, 0);
});

test('the cue source switch changes bot behavior', () => {
  // Chair supports, party leader opposes: same bill, different outcomes by regime.
  const bill = { id: 'HR5', position: 0.15, statusQuo: 0, cues: { chair: { R: 1, D: 1 }, leader: { R: -1, D: -1 } } };
  const before = tallyVote(chamber.seats, bill, ctx());
  const rules = applyReform(STARTING_RULES, 'speaker-names-rules');
  const after = tallyVote(chamber.seats, bill, { settings: chamber.settings, rules });
  assert.ok(before.yes > after.yes + 20, `before ${before.yes}, after ${after.yes}`);
});

test('favors move a persuadable bot', () => {
  const bill = { id: 'HR6', position: 0.3, statusQuo: 0, cues: { chair: { R: 0, D: 0 } } };
  const flip = chamber.seats.find((s) => s.controller === 'bot' && botVote(s, bill, ctx()) === 'no'
    && botVote(s, bill, ctx({ favors: { [s.id]: 10 } })) === 'yes');
  assert.ok(flip, 'at least one bot can be bought');
});

test('committee markup uses committee members only', () => {
  const bill = { id: 'HR7', committee: 'agriculture', position: 0.2, statusQuo: 0, cues: { chair: { R: 1, D: -1 } } };
  const t = committeeVote(chamber, bill, ctx());
  assert.equal(t.members.length, 11);
  assert.equal(t.yes + t.no + t.notVoting + t.present, 11);
});

test('Senate moderates bills outside the pivots; President vetoes far bills', () => {
  assert.deepEqual(senateCheck({ position: 0.1 }, DEFAULT_SETTINGS), { outcome: 'passed', position: 0.1 });
  assert.deepEqual(senateCheck({ position: 0.7 }, DEFAULT_SETTINGS), { outcome: 'amended', position: 0.35 });
  // Default President is Republican (+0.3): vetoes bills more than 0.6 away.
  assert.equal(presidentCheck({ position: 0.35 }, DEFAULT_SETTINGS), 'sign');
  assert.equal(presidentCheck({ position: -0.35 }, DEFAULT_SETTINGS), 'veto');
  assert.equal(presidentCheck({ position: 0.0 }, DEFAULT_SETTINGS), 'sign');
  assert.equal(presidentCheck({ position: 0.35 }, { ...DEFAULT_SETTINGS, presidentIdeal: -0.3 }), 'veto');
});

test('centralization index rises with leadership reforms', () => {
  assert.equal(centralizationIndex([]), 20);
  assert.equal(centralizationIndex(['speaker-names-rules', 'closed-rules-default']), 55);
  assert.equal(centralizationIndex(['open-rules-default', 'discharge-easier', 'restore-committee-staff']), 0);
});

test('approval rewards votes that match the district', () => {
  const rSafe = chamber.seats.find((s) => s.lean > 20);
  const rightBill = { position: 0.6, statusQuo: 0 };
  assert.ok(approvalChange(rSafe, rightBill, 'yes', 2) > 0);
  assert.ok(approvalChange(rSafe, rightBill, 'no', 2) < 0);
});

test('midterm flips some seats and keeps 100 members', () => {
  const { chamber: after, results, counts } = runMidterm(chamber, { swingToMajority: -3 });
  assert.equal(after.seats.length, 100);
  assert.equal((counts.R ?? 0) + (counts.D ?? 0), 100);
  assert.ok(results.some((r) => !r.won), 'some incumbents lose');
  assert.ok(results.filter((r) => !r.won).length < 25, 'not a wipeout');
});

test('an election tie leaves the sitting majority in control', async () => {
  const { runMidterm } = await import('../src/engine/engine.js');
  // Build a chamber that is already 50-50 and make everyone win.
  const seats = chamber.seats.map((s, i) => ({ ...s, party: i < 50 ? 'D' : 'R', approval: 100, lean: i < 50 ? -40 : 40 }));
  const { chamber: after } = runMidterm({ seats, majorityParty: 'R' }, { swingToMajority: 0 });
  assert.equal(after.majorityParty, 'R');
});

test('the Senate: window from the senators, amendment to its edge, majority-leader blocking, overrides', async () => {
  const { generateSenate, senateOutcome, senateOverride, senateWindow } = await import('../src/engine/engine.js');
  const rSenate = generateSenate({ seed: 3, majorityParty: 'R', majoritySeats: 53, filibuster: true });
  assert.equal(rSenate.seats.R, 53);
  const [lo, hi] = senateWindow(rSenate);
  assert.ok(lo < 0 && hi > 0, `filibuster window spans the center: ${lo}..${hi}`);
  assert.equal(senateOutcome({ position: 0.1, statusQuo: 0 }, rSenate).outcome, 'passed');
  const right = senateOutcome({ position: 0.8, statusQuo: 0 }, rSenate);
  assert.equal(right.outcome, 'amended');
  assert.ok(Math.abs(right.position - hi) < 0.011);
  // A liberal bill is blocked by a Republican majority leader.
  assert.equal(senateOutcome({ position: -0.3, statusQuo: 0 }, rSenate).outcome, 'blocked');
  // Without the filibuster the window shifts toward the majority.
  const noFil = generateSenate({ seed: 3, majorityParty: 'R', majoritySeats: 53, filibuster: false });
  const [lo2, hi2] = senateWindow(noFil);
  assert.ok(hi2 > hi && lo2 > lo);
  assert.equal(senateOutcome({ position: 0.4, statusQuo: 0 }, noFil).outcome, 'passed');
  assert.equal(senateOutcome({ position: 0.05, statusQuo: 0 }, noFil).outcome, 'passed', 'a modest step toward the majority passes as written');
  assert.equal(senateOutcome({ position: -0.2, statusQuo: 0 }, noFil).outcome, 'blocked');
  // A clean CR passes; overrides need the two-thirds window.
  assert.equal(senateOutcome({ position: 0, statusQuo: 0, kind: 'cr' }, rSenate).outcome, 'passed');
  assert.equal(senateOverride({ position: 0.9, statusQuo: 0 }, rSenate).passed, false);
  assert.equal(senateOverride({ position: 0.0, statusQuo: -0.5 }, rSenate).passed, true);
});

test('the national mood nudges the Senate a little, never a lot', async () => {
  const { generateSenate, senateWindow, senateMoodShift, senateOutcome } = await import('../src/engine/engine.js');
  assert.equal(senateMoodShift({ genericLead: 0, approval: 50 }), 0);
  // A Democratic wave (House R majority trailing by 10, R President at 38%) leans it left.
  const left = senateMoodShift({ genericLead: -10, houseMajority: 'R', approval: 38, presidentParty: 'R' });
  assert.ok(left < 0 && left >= -0.06, String(left));
  assert.equal(senateMoodShift({ genericLead: 40, approval: 90 }), 0.06, 'capped');
  const s = generateSenate({ seed: 3, majorityParty: 'R', majoritySeats: 53 });
  const [lo, hi] = senateWindow(s);
  const [lo2, hi2] = senateWindow(s, left);
  assert.ok(lo2 < lo && hi2 < hi);
  // A bill just past the right edge passes as amended either way, but lands further left in a Democratic mood.
  const calm = senateOutcome({ position: 0.6, statusQuo: 0 }, s);
  const wave = senateOutcome({ position: 0.6, statusQuo: 0 }, s, { shift: left });
  assert.ok(wave.position < calm.position);
});
