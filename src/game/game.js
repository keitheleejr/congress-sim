// Game layer: turns player and instructor actions into a new game state.
// Every function takes the state and returns a new one (or throws a GameError).
// Storage, sign-in and HTTP live in netlify/functions; this file stays pure.

import {
  generateChamber, tallyVote, committeeVote, floorPasses, overridePasses, senateCheck, presidentCheck,
  approvalChange, applyReform, centralizationIndex, runMidterm, mulberry32, clamp, REFORMS,
  CAPITAL_PER_CYCLE, COMMITTEES, DEFAULT_SETTINGS, MAX_STUDENTS, whipProjection, speechEffects,
  generateSenate, senateOutcome, senateOverride, senateMoodShift, capitalFor, BILL_COMMITTEES, committeeMajority, placeIdleBots,
} from '../engine/engine.js';
import { generateAgenda, promiseFits, PROMISE_POINTS } from './agenda.js';

export class GameError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// The House has two states: organizing (students set their goals; the instructor hands out
// posts and committee seats) and in session, when anything can happen at any time: bills,
// markup votes, rules, floor votes. Time moves in weeks; the instructor ends each week.
export const PHASES = ['setup', 'session'];
export const PHASE_LABELS = {
  setup: 'Organizing the House',
  session: 'In session',
};
export const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
export const BILLS_PER_MEMBER_PER_CYCLE = 2;

const clone = (x) => structuredClone(x);
const seatOf = (state, seatId) => {
  const s = state.seats.find((x) => x.id === seatId);
  if (!s) throw new GameError(`No seat ${seatId}`, 404);
  return s;
};
const billOf = (state, billId) => {
  const b = state.bills.find((x) => x.id === billId);
  if (!b) throw new GameError(`No bill ${billId}`, 404);
  return b;
};
const log = (state, now, text) => state.log.push({ at: now, cycle: state.cycle, text });
const ctxFor = (state, extra = {}) => ({ settings: state.settings, rules: state.rules, ...extra });

// ---------- Setup ----------

function joinCode(rand) {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no look-alikes
  let s = '';
  for (let i = 0; i < 6; i++) s += alphabet[Math.floor(rand() * alphabet.length)];
  return s;
}

// roster: ['Ava', 'Ben', ...]. Names fill role seats in ROLE_ORDER (Speaker first).
export function newGame({ seed = 2027, roster = [], settings = {}, districts, now = 0 } = {}) {
  const s0 = { ...DEFAULT_SETTINGS, ...settings };
  if (!['R', 'D'].includes(s0.majorityParty)) throw new GameError('Majority party must be R or D');
  s0.majoritySeats = Math.floor(Number(s0.majoritySeats));
  if (!(s0.majoritySeats >= 51 && s0.majoritySeats <= 80)) throw new GameError('Majority size must be between 51 and 80 seats');
  if (settings.presidentParty) s0.presidentIdeal = settings.presidentParty === 'D' ? -0.3 : 0.3;
  s0.presidentApproval = clamp(Math.round(Number(settings.presidentApproval ?? 45)), 20, 80);
  s0.genericBallot = clamp(Math.round(Number(settings.genericBallot ?? 0)), -20, 20);
  s0.electionType = settings.electionType === 'general' ? 'general' : 'midterm'; // the House is elected with the President, so the first election is a midterm
  const senateMaj = ['R', 'D'].includes(settings.senateMajorityParty) ? settings.senateMajorityParty : s0.majorityParty;
  const senateSeats = Math.floor(Number(settings.senateMajoritySeats ?? 53));
  if (!(senateSeats >= 50 && senateSeats <= 80)) throw new GameError('Senate majority must be between 50 and 80 seats');
  s0.presidentParty = s0.presidentIdeal < 0 ? 'D' : 'R';
  const chamber = generateChamber({ seed, settings: s0, districts });
  if (roster.length > MAX_STUDENTS) throw new GameError(`At most ${MAX_STUDENTS} students`);
  const students = {};
  const capital = Object.fromEntries(chamber.seats.map((s) => [s.id, capitalFor(s.role)]));
  const state = {
    version: 1,
    seed,
    settings: chamber.settings,
    rules: chamber.rules,
    majorityParty: chamber.majorityParty,
    minorityParty: chamber.minorityParty,
    adoptedReforms: [],
    centralization: centralizationIndex([]),
    cycle: 1,
    phase: 'setup',
    seats: chamber.seats,
    students,
    nextStudent: 1,
    bills: [],
    votes: [],
    favors: {}, // { billId: { seatId: steps } }
    capital,
    scores: Object.fromEntries(chamber.seats.map((s) => [s.id, { policy: 0, influence: 0 }])),
    deals: [],
    amendments: [], // offered by students; the instructor opens votes on them
    speeches: [], // committee and floor speeches the instructor scores
    pressures: [], // temporary pushes from events on bills in a committee (see releaseEvent)
    funding: { status: 'funded', deadlineCycle: null, shutdownSessions: 0, log: [] },
    senate: generateSenate({ seed: seed + 3, majorityParty: senateMaj, majoritySeats: senateSeats, filibuster: settings.filibuster !== false }),
    // National mood: the President's approval (%) and the generic ballot (majority's lead, points).
    mood: { president: s0.presidentApproval ?? 45, majority: s0.genericBallot ?? 0, history: [], usedCards: [] },
    events: [],
    history: [{ cycle: 0, centralization: centralizationIndex([]), billsPassed: 0, publicApproval: 45 }],
    publicApproval: 45,
    log: [],
    congress: 1,
    elections: [],
  };
  // Shuffle the roster so parties and seat types land at random. Seats alternate parties,
  // so the class splits evenly and an odd student goes to the majority.
  const order = [...roster];
  const shuffle = mulberry32(seed * 13 + 7);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(shuffle() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  for (const name of order) seatStudent(state, name);
  log(state, now, 'Game created');
  return state;
}

// Put a student in the next open role seat (lowest roleOrder without a student).
function seatStudent(state, name) {
  const n = String(name ?? '').trim().slice(0, 40);
  if (!n) throw new GameError('Student needs a name');
  const open = state.seats.filter((s) => s.roleOrder !== null && s.roleOrder !== undefined && !s.studentId).sort((a, b) => a.roleOrder - b.roleOrder)[0];
  if (!open) throw new GameError(`All ${MAX_STUDENTS} student seats are taken`);
  const id = `st${state.nextStudent++}`;
  const rand = mulberry32(state.seed * 31 + state.nextStudent * 977);
  const used = new Set(Object.values(state.students).map((s) => s.joinCode));
  let code;
  do code = joinCode(rand); while (used.has(code));
  open.studentId = id;
  open.controller = 'student';
  state.students[id] = { id, name: n, seatId: open.id, joinCode: code, weights: null };
  open.agenda ??= generateAgenda(open, state.seed);
  // The bot that held this seat gives up its committee seats; the instructor assigns the student's.
  const had = open.committees;
  open.committees = [];
  if (state.settings) for (const k of had) rebalanceCommittee(state, k);
  return state.students[id];
}

// ---------- Committee assignments (the instructor makes them) ----------

// Put a member on a committee. A bot of the same party steps off to keep the ratio.
export function joinCommittee(state0, seatId, key, now = 0) {
  const state = clone(state0);
  const seat = seatOf(state, seatId);
  if (!COMMITTEES[key]) throw new GameError('No such committee');
  if (seat.committees.includes(key)) throw new GameError(`Already on ${COMMITTEES[key].name}`);
  seat.committees.push(key);
  rebalanceCommittee(state, key);
  log(state, now, `${describe(state, seat)} joins ${COMMITTEES[key].name}`);
  return state;
}

// Take a member off a committee (not the committee they chair or rank on). A bot fills in.
export function leaveCommittee(state0, seatId, key, now = 0) {
  const state = clone(state0);
  const seat = seatOf(state, seatId);
  if (!seat.committees.includes(key)) throw new GameError(`Not on ${COMMITTEES[key]?.name ?? key}`);
  if (seat.role === `chair-${key}` || seat.role === `ranking-${key}`) throw new GameError('Give the post to someone else first');
  seat.committees = seat.committees.filter((k) => k !== key);
  rebalanceCommittee(state, key);
  log(state, now, `${describe(state, seat)} leaves ${COMMITTEES[key].name}`);
  return state;
}

// Week-1 roster changes. Adding fills the next role in order; removing hands the seat to a bot.
export function addStudent(state0, name, now = 0) {
  const state = clone(state0);
  const st = seatStudent(state, name);
  const seat = seatOf(state, st.seatId);
  log(state, now, `${st.name} joined as ${seat.role}`);
  return state;
}

export function removeStudent(state0, studentId, now = 0) {
  const state = clone(state0);
  const st = state.students[studentId];
  if (!st) throw new GameError('No such student', 404);
  if (st.seatId) {
    const seat = seatOf(state, st.seatId);
    seat.studentId = null;
    seat.controller = 'bot';
  }
  delete state.students[studentId];
  log(state, now, `${st.name} removed from the roster`);
  return state;
}

// Move a student to a different open role seat (for balancing roles after adds and drops).
export function moveStudent(state0, studentId, toSeatId, now = 0) {
  const state = clone(state0);
  const st = state.students[studentId];
  if (!st) throw new GameError('No such student', 404);
  const to = seatOf(state, toSeatId);
  if (!to.role) throw new GameError('Students can only take role seats');
  if (to.studentId) throw new GameError('That seat already has a student');
  // The student keeps their committee seats (not posts); the seat they leave goes to a bot
  // with no committees, and the seat they take gives up its bot's committees.
  let keep = [];
  if (st.seatId) {
    const from = seatOf(state, st.seatId);
    keep = from.committees.filter((k) => from.role !== `chair-${k}` && from.role !== `ranking-${k}`);
    from.studentId = null;
    from.controller = 'bot';
    from.committees = from.committees.filter((k) => !keep.includes(k));
  }
  const had = to.committees;
  to.studentId = studentId;
  to.controller = 'student';
  to.committees = keep;
  st.seatId = to.id;
  to.agenda ??= generateAgenda(to, state.seed);
  for (const k of new Set([...had, ...keep])) rebalanceCommittee(state, k);
  log(state, now, `${st.name} moved to ${to.role}`);
  return state;
}

export function setWeights(state0, seatId, weights) {
  const state = clone(state0);
  const seat = seatOf(state, seatId);
  const w = { reelection: +weights.reelection, policy: +weights.policy, influence: +weights.influence };
  if (Object.values(w).some((v) => !Number.isInteger(v) || v < 2)) throw new GameError('Each weight must be a whole number, at least 2');
  if (w.reelection + w.policy + w.influence !== 10) throw new GameError('Weights must add up to 10');
  if (state.phase !== 'setup' || (state.congress ?? 1) > 1) throw new GameError('Goals lock when the House opens');
  state.students[seat.studentId].weights = w;
  return state;
}

// ---------- Phases ----------

// Setup -> session opens the House (week 1). In session, this ends the week: capital comes
// in, funding deadlines bite, and each student gets a summary of the week.
export function advancePhase(state0, now = 0) {
  const state = clone(state0);
  if (state.votes.some((v) => v.status === 'open')) throw new GameError('Close the open vote first');
  if (state.phase === 'setup') {
    state.phase = 'session';
    snapshotCycle(state);
    log(state, now, `The ${ordinal(state.congress ?? 1)} Congress opens (week ${state.cycle})`);
    return state;
  }
  checkFunding(state, 'floor', now);
  refreshPetitions(state, now);
  state.lastWeek = {
    cycle: state.cycle,
    summaries: Object.fromEntries(state.seats.filter((s) => s.studentId).map((s) => [s.id, cycleSummary(state, s.id)])),
  };
  endCycle(state);
  state.cycle += 1;
  snapshotCycle(state);
  log(state, now, `Week ${state.cycle} begins`);
  return state;
}
export const endWeek = advancePhase;

function endCycle(state) {
  for (const s of state.seats) state.capital[s.id] += capitalFor(s.role);
  const passed = state.bills.filter((b) => b.cycle === state.cycle && b.stage === 'law').length;
  state.history.push({ cycle: state.cycle, centralization: state.centralization, billsPassed: passed, publicApproval: state.publicApproval });
}

// At the end of a Congress, every bill that has not finished dies.
function endCongress(state) {
  for (const b of state.bills) if (!['law', 'vetoed-final', 'failed', 'tabled', 'withdrawn', 'died'].includes(b.stage)) {
    b.stage = 'died';
    b.history.push({ cycle: state.cycle, text: `Died at the end of the ${ordinal(state.congress ?? 1)} Congress` });
  }
  state.floorOrder = [];
  for (const p of state.petitions ?? []) if (['open', 'ripe'].includes(p.status)) p.status = 'expired';
}

// ---------- Bills ----------

export const BILL_KINDS = { regular: 'Bill', cr: 'Continuing resolution', appropriations: 'Full-year appropriations' };
export const DESCRIPTION_WORDS = 500;
export const AMENDMENT_CHARS = 140;
const wordCount = (t) => (String(t ?? '').trim().match(/\S+/g) ?? []).length;
const toPosition = (x) => {
  if (x === null || x === undefined || x === '') return null;
  const p = Math.round(clamp(Number(x), -1, 1) * 100) / 100;
  if (Number.isNaN(p)) throw new GameError('Position must be a number from -1 to +1');
  return p;
};

// Students write what a bill does; the instructor places it on the scale (scoreBill).
// position is accepted here only from trusted callers (tests, instructor tools).
export function introduceBill(state0, seatId, { title, committee, description = '', position = null, projects = [], kind = 'regular', crCycles = 1, force = false }, now = 0) {
  const state = clone(state0);

  const seat = seatOf(state, seatId);
  if (!BILL_COMMITTEES.includes(committee)) throw new GameError('Pick a committee (Rules does not take bills)');
  if (!BILL_KINDS[kind]) throw new GameError('Unknown kind of bill');
  if (kind !== 'regular') committee = 'appropriations'; // funding bills always go to Appropriations
  const mine = state.bills.filter((b) => b.sponsor === seatId && b.cycle === state.cycle && b.stage !== 'withdrawn').length;
  if (!force && mine >= BILLS_PER_MEMBER_PER_CYCLE) throw new GameError(`Limit is ${BILLS_PER_MEMBER_PER_CYCLE} bills per week`);
  const t = String(title ?? '').trim().slice(0, 80);
  if (!t) throw new GameError('Give the bill a title');
  const desc = String(description ?? '').trim().slice(0, 5000);
  if (wordCount(desc) > DESCRIPTION_WORDS) throw new GameError(`Keep the description to ${DESCRIPTION_WORDS} words`);
  // A continuing resolution keeps current funding, so it sits at the status quo by design.
  const pos = kind === 'cr' && position === null ? (state.settings.statusQuo?.appropriations ?? 0) : toPosition(position);
  const num = state.bills.length + 1;
  const bill = {
    id: `HR${num}`,
    num: `H.R. ${num}`,
    title: t,
    description: desc,
    sponsor: seatId,
    committee,
    cycle: state.cycle,
    position: pos, // null until the instructor scores it
    kind, // 'regular' | 'cr' (continuing resolution) | 'appropriations' (full-year spending)
    crCycles: kind === 'cr' ? Math.max(1, Math.min(3, Math.floor(Number(crCycles) || 1))) : null,
    statusQuo: state.settings.statusQuo?.[committee] ?? 0,
    stage: 'committee',
    rule: null,
    projects: [], // district projects are added in committee (see Earmarks)
    cues: { chair: {}, leader: {} },
    history: [{ cycle: state.cycle, text: `Introduced by ${seat.districtName}${pos === null ? '' : ` at ${pos}`}` }],
  };
  state.bills.push(bill);
  log(state, now, `${bill.num} ${bill.title} introduced`);
  return state;
}

// Sponsors may revise or pull their own bill until committee markup begins.
function sponsorEditable(state, seatId, billId) {
  const bill = billOf(state, billId);
  if (bill.sponsor !== seatId) throw new GameError('Only the sponsor can change this bill', 403);
  const marked = state.votes.some((v) => v.billId === billId) || (state.amendments ?? []).some((a) => a.billId === billId);
  if (bill.stage !== 'committee' || marked) throw new GameError('Bills can be changed only before markup starts (no votes or amendments yet). After that, use an amendment.');
  return bill;
}

export function editBill(state0, seatId, billId, { title, committee, description, position }, now = 0) {
  const state = clone(state0);
  const bill = sponsorEditable(state, seatId, billId);
  if (title !== undefined) {
    const t = String(title).trim().slice(0, 80);
    if (!t) throw new GameError('Give the bill a title');
    bill.title = t;
  }
  if (committee !== undefined) {
    if (!BILL_COMMITTEES.includes(committee)) throw new GameError('Pick a committee (Rules does not take bills)');
    bill.committee = committee;
    bill.statusQuo = state.settings.statusQuo?.[committee] ?? 0;
  }
  if (description !== undefined) {
    const d = String(description).trim().slice(0, 5000);
    if (wordCount(d) > DESCRIPTION_WORDS) throw new GameError(`Keep the description to ${DESCRIPTION_WORDS} words`);
    bill.description = d;
  }
  // A revised bill needs a fresh score (unless a trusted caller sets one) and fresh cues.
  // A CR stays at the status quo; funding bills stay in Appropriations.
  if (bill.kind && bill.kind !== 'regular') bill.committee = 'appropriations';
  bill.position = bill.kind === 'cr' && (position === null || position === undefined) ? (state.settings.statusQuo?.appropriations ?? 0) : toPosition(position);
  bill.cues = { chair: {}, leader: {} };
  delete state.favors[billId];
  bill.history.push({ cycle: state.cycle, text: 'Revised by sponsor' });
  log(state, now, `${bill.num} revised by its sponsor`);
  return state;
}

// Instructor places a bill on the -1..+1 scale. Allowed until the committee votes on it;
// after that, only amendments move it.
export function scoreBill(state0, billId, position, now = 0) {
  const state = clone(state0);
  const bill = billOf(state, billId);
  if (bill.stage !== 'committee') throw new GameError('Only bills still in committee can be scored; after markup, amendments move a bill');
  if (state.votes.some((v) => v.billId === billId && v.status === 'open')) throw new GameError('Close the open vote on this bill first');
  const pos = toPosition(position);
  if (pos === null) throw new GameError('Give a position from -1 to +1');
  bill.position = pos;
  bill.history.push({ cycle: state.cycle, text: `Scored at ${pos}` });
  log(state, now, `${bill.num} scored at ${pos}`);
  return state;
}

export function withdrawBill(state0, seatId, billId, now = 0) {
  const state = clone(state0);
  const bill = sponsorEditable(state, seatId, billId);
  bill.stage = 'withdrawn';
  bill.history.push({ cycle: state.cycle, text: 'Withdrawn by sponsor' });
  log(state, now, `${bill.num} withdrawn by its sponsor`);
  return state;
}

// ---------- Speeches ----------


// Scope follows where the bill is: committee speeches move committee votes, floor
// speeches move floor and override votes.
const scopeOf = (bill) => (bill.stage === 'committee' ? 'committee' : 'floor');

// A student asks to speak for or against a bill or an amendment; the request joins the
// instructor's speaker queue, and the instructor scores the speech when it is given.
export function requestToSpeak(state0, seatId, { billId, amendmentId = null, stance }, now = 0) {
  const state = clone(state0);
  const seat = seatOf(state, seatId);
  let bill;
  let am = null;
  if (amendmentId) {
    am = (state.amendments ?? []).find((x) => x.id === amendmentId);
    if (!am || !['pending', 'voting'].includes(am.status)) throw new GameError('That amendment is not up for debate');
    bill = billOf(state, am.billId);
  } else bill = billOf(state, billId);
  if (!['committee', 'floor', 'reported', 'vetoed'].includes(bill.stage)) throw new GameError('That bill is not being debated');
  if (bill.stage === 'committee' && !seat.committees.includes(bill.committee)) throw new GameError('Only committee members speak in markup', 403);
  const st = Number(stance);
  if (![1, -1].includes(st)) throw new GameError('Say whether you speak for or against');
  state.speeches ??= [];
  const scope = scopeOf(bill);
  if (state.speeches.some((x) => x.seatId === seatId && x.billId === bill.id && (x.amendmentId ?? null) === (am?.id ?? null) && x.status === 'pending')) throw new GameError('You are already in line to speak on that');
  state.speeches.push({ id: `SP${state.speeches.length + 1}`, billId: bill.id, amendmentId: am?.id ?? null, seatId, party: seat.party, scope, stance: st, kind: 'request', quality: null, status: 'pending', cycle: state.cycle, at: now });
  return state;
}

export function withdrawSpeechRequest(state0, seatId, speechId) {
  const state = clone(state0);
  const sp = (state.speeches ?? []).find((x) => x.id === speechId);
  if (!sp || sp.seatId !== seatId || sp.status !== 'pending') throw new GameError('No waiting request of yours');
  sp.status = 'withdrawn';
  return state;
}

// Recognition: the Speaker recognizes members on the floor, a committee's chair in markup.
// The instructor can do either. pass = true passes the member over.
export function recognizeSpeaker(state0, actor, speechId, { pass = false } = {}, now = 0) {
  const state = clone(state0);
  const sp = (state.speeches ?? []).find((x) => x.id === speechId);
  if (!sp || sp.status !== 'pending') throw new GameError('That member is not waiting to speak');
  const bill = billOf(state, sp.billId);
  if (actor !== 'instructor') {
    const seat = seatOf(state, actor);
    const ok = sp.scope === 'committee' ? seat.role === `chair-${bill.committee}` : seat.role === 'speaker';
    if (!ok) throw new GameError(sp.scope === 'committee' ? 'The committee chair recognizes members in markup' : 'The Speaker recognizes members on the floor', 403);
  }
  sp.status = pass ? 'not-called' : 'recognized';
  sp.recognizedBy = actor === 'instructor' ? 'instructor' : actor;
  const who = state.seats.find((s) => s.id === sp.seatId);
  log(state, now, `${who?.studentId ? state.students[who.studentId].name : sp.seatId} ${pass ? 'passed over' : 'recognized'} on ${bill.num}`);
  return state;
}

// The instructor scores a speech from the queue (or passes on it). A member need not be
// recognized first: the instructor can recognize and score in one step.
export function scoreSpeech(state0, { speechId, quality }, now = 0) {
  const state = clone(state0);
  const sp = (state.speeches ?? []).find((x) => x.id === speechId);
  if (!sp || !['pending', 'recognized'].includes(sp.status)) throw new GameError('That speaker is not waiting in the queue');
  if (quality === null || quality === 'skip') {
    sp.status = 'not-called';
    return state;
  }
  const q = Number(quality);
  if (![1, 2, 3, 4, 5].includes(q)) throw new GameError('Score the speech from 1 to 5');
  sp.quality = q;
  sp.status = 'scored';
  if (q >= 4) bump(state, sp.seatId, 'influence', q - 3, `speech scored ${q}`);
  const bill = billOf(state, sp.billId);
  const who = state.seats.find((s) => s.id === sp.seatId);
  log(state, now, `${who?.studentId ? state.students[who.studentId].name : sp.seatId} spoke ${sp.stance > 0 ? 'for' : 'against'} ${sp.amendmentId ? `amendment ${sp.amendmentId} to ` : ''}${bill.num}, scored ${q}`);
  return state;
}

// Utility nudges from scored speeches in a scope ('committee' | 'floor'), on the bill itself
// or, with amendmentId, on one amendment.
export function speechNudges(state, billId, scope, amendmentId = null) {
  const list = (state.speeches ?? []).filter((x) => x.billId === billId && x.scope === scope && x.status === 'scored' && (x.amendmentId ?? null) === amendmentId);
  return speechEffects(state.seats, list);
}

// ---------- Cues ----------

// The cues members actually follow on a bill. For each party: the chair (majority) or
// ranking member (minority) gives the committee cue, and the Speaker (majority) or
// Minority Leader gives the leadership cue. A post held by a student uses the cue that
// student set; a post held by a bot (or vacant) cues automatically: support if the bill
// moves policy toward the post-holder's position (or the party median), oppose if away.
// The instructor's overrides win over both.
const AUTO_BAND = 0.05;
function partyMedian(state, party) {
  const xs = state.seats.filter((s) => s.party === party).map((s) => s.ideology).sort((a, b) => a - b);
  return xs.length ? xs[Math.floor(xs.length / 2)] : 0;
}
function autoCue(ref, bill) {
  const gain = Math.abs((bill.statusQuo ?? 0) - ref) - Math.abs(bill.position - ref);
  // Leaders want the government funded: they back a funding bill unless it moves policy away from them.
  if (bill.kind === 'cr' || bill.kind === 'appropriations') return gain >= -AUTO_BAND ? 1 : -1;
  return gain > AUTO_BAND ? 1 : gain < -AUTO_BAND ? -1 : 0;
}
export function effectiveCues(state, bill, { forAmendment = false } = {}) {
  const out = { chair: {}, leader: {}, source: { chair: {}, leader: {} } };
  if (bill.position === null || bill.position === undefined) return out;
  for (const party of ['R', 'D']) {
    const isMaj = party === state.majorityParty;
    const posts = {
      chair: state.seats.find((s) => s.role === `${isMaj ? 'chair' : 'ranking'}-${bill.committee}`),
      leader: state.seats.find((s) => s.role === (isMaj ? 'speaker' : 'minority-leader')),
    };
    for (const kind of ['chair', 'leader']) {
      const holder = posts[kind];
      const override = bill.cueOverrides?.[kind]?.[party];
      if (override !== undefined && override !== null) { out[kind][party] = override; out.source[kind][party] = 'instructor'; continue; }
      if (holder?.controller === 'student' || holder?.controller === 'autopilot' && holder.studentId) {
        out[kind][party] = forAmendment ? 0 : bill.cues?.[kind]?.[party] ?? 0;
        out.source[kind][party] = 'student';
        continue;
      }
      const ref = kind === 'chair' && holder ? holder.ideology : partyMedian(state, party);
      out[kind][party] = autoCue(ref, bill);
      out.source[kind][party] = 'auto';
    }
  }
  return out;
}

export function overrideCue(state0, billId, kind, party, cue) {
  const state = clone(state0);
  const bill = billOf(state, billId);
  if (!['chair', 'leader'].includes(kind) || !['R', 'D'].includes(party)) throw new GameError('Bad cue');
  bill.cueOverrides ??= { chair: {}, leader: {} };
  bill.cueOverrides[kind] ??= {};
  if (cue === null || cue === 'auto' || cue === '') delete bill.cueOverrides[kind][party];
  else {
    const c = Number(cue);
    if (![-1, 0, 1].includes(c)) throw new GameError('Cue must be -1, 0 or 1');
    bill.cueOverrides[kind][party] = c;
  }
  return state;
}

// Who may set which cue. Chair cue for the minority comes from the ranking member,
// or the minority leader when the committee has no student ranking member.
export function cueAuthority(state, seat, bill) {
  const out = [];
  const maj = state.majorityParty;
  if (seat.role === `chair-${bill.committee}`) out.push(['chair', maj]);
  if (seat.role === `ranking-${bill.committee}`) out.push(['chair', state.minorityParty]);
  const hasRanking = state.seats.some((s) => s.role === `ranking-${bill.committee}` && s.controller === 'student');
  if (seat.role === 'minority-leader') {
    out.push(['leader', state.minorityParty]);
    if (!hasRanking) out.push(['chair', state.minorityParty]);
  }
  if (seat.role === 'speaker' || seat.role === 'majority-leader') out.push(['leader', maj]);
  return out;
}

export function setCue(state0, seatId, billId, cue) {
  const state = clone(state0);
  const seat = seatOf(state, seatId);
  const bill = billOf(state, billId);
  const c = Number(cue);
  if (![-1, 0, 1].includes(c)) throw new GameError('Cue must be -1, 0 or 1');
  const auth = cueAuthority(state, seat, bill);
  if (!auth.length) throw new GameError('Only chairs, ranking members and party leaders give cues', 403);
  for (const [kind, party] of auth) bill.cues[kind][party] = c;
  return state;
}

// A reported bill heads to the floor. Before the Speaker controls the Rules Committee it
// gets the default rule at once; after, it waits for leadership to choose one.
function lapseAmendments(state, bill, scope) {
  for (const x of state.amendments ?? []) if (x.billId === bill.id && x.status === 'pending' && x.scope === scope) x.status = 'lapsed';
}

function reportToFloor(state, bill) {
  lapseAmendments(state, bill, 'committee');
  // A student chairing Rules writes the rule for each bill, unless the Speaker has taken
  // control of the Rules Committee (a reform), in which case leadership does.
  const rulesChair = state.seats.find((s) => s.role === 'chair-rules');
  if (!state.rules.speakerControlsRules && rulesChair?.controller === 'student') {
    bill.stage = 'reported';
    bill.history.push({ cycle: state.cycle, text: 'Reported; waiting on the Rules Committee' });
    return;
  }
  if (state.rules.speakerControlsRules) {
    bill.stage = 'reported';
    const speaker = state.seats.find((s) => s.role === 'speaker');
    if (speaker?.controller === 'student') return; // a student Speaker chooses the rule
    // A bot Speaker uses the Rules Committee the way real Speakers do: protect bills
    // leadership likes with a closed rule, give neutral bills a structured rule, and sit on
    // bills it opposes (the instructor can still force a rule).
    const cue = effectiveCues(state, bill).leader[state.majorityParty] ?? 0;
    if (cue < 0) { bill.history.push({ cycle: state.cycle, text: 'Leadership has not scheduled it for the floor' }); return; }
    bill.rule = cue > 0 ? 'closed' : 'structured';
    bill.stage = 'floor';
    bill.history.push({ cycle: state.cycle, text: `${bill.rule} rule (set by leadership)` });
    return;
  }
  bill.rule = state.rules.defaultRule;
  bill.stage = 'floor';
  bill.history.push({ cycle: state.cycle, text: `${bill.rule} rule (default)` });
}

export function setRule(state0, seatId, billId, rule) {
  const state = clone(state0);
  const seat = seatId === 'instructor' ? null : seatOf(state, seatId);
  const bill = billOf(state, billId);
  if (seat) {
    const ok = state.rules.speakerControlsRules ? ['speaker', 'majority-leader', 'chair-rules'] : ['chair-rules'];
    if (!ok.includes(seat.role)) throw new GameError(state.rules.speakerControlsRules ? 'Leadership and the Rules chair set rules' : 'The Rules Committee chair sets rules', 403);
  }
  if (!['open', 'structured', 'closed'].includes(rule)) throw new GameError('Rule must be open, structured or closed');
  if (bill.stage !== 'reported') throw new GameError('Only reported bills get a rule');
  bill.rule = rule;
  bill.stage = 'floor';
  bill.history.push({ cycle: state.cycle, text: `${rule} rule` });
  return state;
}

// Instructor: send a bill still in committee straight to the floor (the default rule, or
// leadership's choice once the Speaker controls the Rules Committee).
export function sendToFloor(state0, billId, now = 0) {
  const state = clone(state0);
  const bill = billOf(state, billId);
  if (bill.stage !== 'committee') throw new GameError('Only a bill in committee can be sent to the floor');
  if (bill.position === null || bill.position === undefined) throw new GameError(`Score ${bill.num} first`);
  bill.history.push({ cycle: state.cycle, text: 'Sent to the floor by the instructor' });
  reportToFloor(state, bill);
  log(state, now, `${bill.num} sent to the floor`);
  return state;
}

// Leadership bypass: straight to the floor, skipping committee.
export function bypassCommittee(state0, seatId, billId) {
  const state = clone(state0);
  const seat = seatOf(state, seatId);
  if (!state.rules.leadershipBypass) throw new GameError('The bypass reform has not passed');
  if (!['speaker', 'majority-leader'].includes(seat.role)) throw new GameError('Only majority leaders can bypass committee', 403);
  const bill = billOf(state, billId);
  if (bill.stage !== 'committee') throw new GameError('Bill is not in committee');
  bill.history.push({ cycle: state.cycle, text: 'Leadership bypassed committee' });
  reportToFloor(state, bill);
  return state;
}

// ---------- Floor schedule (Majority Leader) ----------

// Bills on the floor (or waiting on a rule) in the order the Majority Leader set; any not yet
// placed follow in bill order.
export function floorSchedule(state) {
  const order = state.floorOrder ?? [];
  const onFloor = state.bills.filter((b) => b.stage === 'floor' || b.stage === 'reported');
  const rank = (b) => { const i = order.indexOf(b.id); return i === -1 ? 1e6 + state.bills.indexOf(b) : i; };
  return onFloor.sort((a, b) => rank(a) - rank(b)).map((b) => b.id);
}

export function setFloorOrder(state0, actor, billIds, now = 0) {
  const state = clone(state0);
  if (actor !== 'instructor' && seatOf(state, actor).role !== 'majority-leader') throw new GameError('The Majority Leader sets the floor schedule', 403);
  const current = floorSchedule(state);
  const ids = (billIds ?? []).filter((id) => current.includes(id));
  state.floorOrder = [...ids, ...current.filter((id) => !ids.includes(id))];
  log(state, now, `Floor schedule: ${state.floorOrder.map((id) => billOf(state, id).num).join(', ')}`);
  return state;
}

// ---------- Motion to recommit (Minority Leader) ----------

// Once per bill, before the passage vote, the Minority Leader can move to send a floor bill
// back to committee. The instructor then opens a 'recommit' vote.
export function moveToRecommit(state0, actor, billId, now = 0) {
  const state = clone(state0);
  if (actor !== 'instructor' && seatOf(state, actor).role !== 'minority-leader') throw new GameError('Only the Minority Leader offers the motion to recommit', 403);
  const bill = billOf(state, billId);
  if (bill.stage !== 'floor') throw new GameError('Only a bill on the floor can be recommitted');
  if (bill.recommit) throw new GameError(`A motion to recommit ${bill.num} has already been made`);
  if (state.votes.some((v) => v.billId === billId && v.kind === 'floor')) throw new GameError('The passage vote has already been taken');
  bill.recommit = { status: 'pending', by: actor };
  bill.history.push({ cycle: state.cycle, text: 'Minority Leader moves to recommit' });
  log(state, now, `Motion to recommit ${bill.num}`);
  return state;
}

// ---------- Capital ----------

export function spendCapital(state0, seatId, { billId, targetSeat, steps = 1 }) {
  const state = clone(state0);
  seatOf(state, seatId);
  const target = seatOf(state, targetSeat);
  billOf(state, billId);
  const n = Math.max(1, Math.min(5, Math.floor(steps)));
  const cost = target.price * n;
  if (state.capital[seatId] < cost) throw new GameError(`That costs ${cost} capital; you have ${state.capital[seatId]}`);
  state.capital[seatId] -= cost;
  note(state, seatId, 'capital', -cost, `Leaned on ${target.districtName} (${target.party}) for ${billOf(state, billId).num}, ${n} step${n > 1 ? 's' : ''}`);
  state.favors[billId] ??= {};
  state.favors[billId][targetSeat] = (state.favors[billId][targetSeat] ?? 0) + n;
  refreshPetitions(state); // leaning on a member can win their signature on a discharge petition
  return state;
}

// ---------- Votes ----------

// kind: 'committee' | 'floor' | 'amendment' | 'override'
// Whether a bill can take an amendment right now, and who may offer one.
export function amendable(state, bill) {
  if (bill.stage === 'committee') return { ok: true, scope: 'committee' };
  if (bill.stage === 'floor') {
    if (bill.rule === 'closed') return { ok: false, why: 'Closed rule: no floor amendments' };
    const used = state.votes.filter((v) => v.billId === bill.id && v.kind === 'amendment' && v.stage === 'floor').length;
    if (bill.rule === 'structured' && used >= 2) return { ok: false, why: 'Structured rule: both amendment votes are used' };
    return { ok: true, scope: 'floor' };
  }
  return { ok: false, why: 'Only bills in committee or on the floor can be amended' };
}

export function offerAmendment(state0, seatId, billId, { position = null, note }, now = 0) {
  const state = clone(state0);
  const seat = seatOf(state, seatId);
  const bill = billOf(state, billId);
  const a = amendable(state, bill);
  if (!a.ok) throw new GameError(a.why);
  if (a.scope === 'committee' && !seat.committees.includes(bill.committee)) throw new GameError('Only committee members amend a bill in markup', 403);
  const text = String(note ?? '').trim();
  if (!text) throw new GameError('Say what the amendment does');
  if (text.length > AMENDMENT_CHARS) throw new GameError(`Keep it to ${AMENDMENT_CHARS} characters`);
  const pos = toPosition(position); // the instructor sets it when opening the vote
  if (pos !== null && pos === bill.position) throw new GameError('That is where the bill already sits');
  state.amendments ??= [];
  if (state.amendments.some((x) => x.billId === billId && x.author === seatId && x.status === 'pending')) throw new GameError('You already have an amendment waiting on this bill');
  const am = { id: `A${state.amendments.length + 1}`, billId, author: seatId, position: pos, from: bill.position, scope: a.scope, note: text, status: 'pending', cycle: state.cycle, at: now };
  state.amendments.push(am);
  log(state, now, `${seatDescribe(state, seat)} offered an amendment to ${bill.num}`);
  return state;
}

export function withdrawAmendment(state0, seatId, amendmentId) {
  const state = clone(state0);
  const am = (state.amendments ?? []).find((x) => x.id === amendmentId);
  if (!am || am.author !== seatId) throw new GameError('No such amendment of yours', 404);
  if (am.status !== 'pending') throw new GameError('Only a waiting amendment can be withdrawn');
  am.status = 'withdrawn';
  return state;
}

const seatDescribe = (state, seat) => (seat.studentId ? state.students[seat.studentId].name : seat.districtName);

export function openVote(state0, { billId, kind, amendment, amendmentId, position }, now = 0) {
  const state = clone(state0);
  if (state.phase !== 'session') throw new GameError('Open the House before holding votes');
  if (state.votes.some((v) => v.status === 'open')) throw new GameError('Another vote is open');
  if (kind === 'vacate') {
    const p = (state.petitions ?? []).find((x) => x.kind === 'vacate' && x.status === 'ripe');
    if (!p) throw new GameError('No motion to vacate has the signatures it needs');
    state.votes.push({ id: `V${state.votes.length + 1}`, billId: null, kind: 'vacate', petitionId: p.id, stage: 'floor', cycle: state.cycle, status: 'open', openedAt: now, amendment: null, members: null, result: null });
    p.status = 'voting';
    log(state, now, 'Vote opened on the motion to vacate the chair');
    return state;
  }
  if (amendmentId) {
    const am = (state.amendments ?? []).find((x) => x.id === amendmentId);
    if (!am || am.status !== 'pending') throw new GameError('That amendment is not waiting for a vote');
    const pos = toPosition(position ?? am.position);
    if (pos === null) throw new GameError('Set where the amendment moves the bill');
    am.position = pos;
    am.from = state.bills.find((b) => b.id === am.billId)?.position ?? am.from;
    billId = am.billId;
    kind = 'amendment';
    amendment = { position: pos, author: am.author, id: am.id };
  }
  const bill = billOf(state, billId);
  const need = { committee: 'committee', floor: 'floor', amendment: ['committee', 'floor'], override: 'vetoed', recommit: 'floor' }[kind];
  if (!need) throw new GameError('Unknown vote kind');
  if (![need].flat().includes(bill.stage)) throw new GameError(`${bill.num} is not at a stage for a ${kind} vote`);
  if (bill.position === null || bill.position === undefined) throw new GameError(`Score ${bill.num} on the left-right scale before any vote`);
  if (kind === 'recommit' && bill.recommit?.status !== 'pending') throw new GameError(`No motion to recommit ${bill.num} is pending`);
  if (kind === 'floor' && bill.recommit?.status === 'pending') throw new GameError('Vote on the motion to recommit first');
  if (kind === 'amendment') {
    if (bill.stage === 'floor' && bill.rule === 'closed') throw new GameError('Closed rule: no floor amendments');
    const used = state.votes.filter((v) => v.billId === billId && v.kind === 'amendment' && v.stage === 'floor').length;
    if (bill.stage === 'floor' && bill.rule === 'structured' && used >= 2) throw new GameError('Structured rule allows 2 amendments');
    if (!amendment || Number.isNaN(Number(amendment.position))) throw new GameError('Amendment needs a new position');
  }
  const vote = {
    id: `V${state.votes.length + 1}`,
    billId,
    kind,
    stage: bill.stage,
    cycle: state.cycle,
    status: 'open',
    openedAt: now,
    amendment: kind === 'amendment' ? { position: clamp(Number(amendment.position), -1, 1), author: amendment.author ?? null, id: amendment.id ?? null } : null,
    members: kind === 'committee' || (kind === 'amendment' && bill.stage === 'committee')
      ? state.seats.filter((s) => s.committees.includes(bill.committee)).map((s) => s.id)
      : null,
    result: null,
  };
  // Floor votes taken ahead of the Majority Leader's schedule are flagged.
  if (!vote.members) {
    const next = floorSchedule(state0)[0];
    if (bill.stage === 'floor' && next && next !== billId) { vote.outOfOrder = true; log(state, now, `${bill.num} taken up out of order (the schedule had ${billOf(state, next).num} next)`); }
  }
  state.votes.push(vote);
  if (vote.amendment?.id) state.amendments.find((x) => x.id === vote.amendment.id).status = 'voting';
  log(state, now, `Vote ${vote.id} opened: ${kind} on ${bill.num}`);
  return state;
}

// ---------- Earmarks: district projects ----------
// A project belongs to a district (a seat), not a person: if the seat changes hands, the
// project stays with it. Members ask for projects in their own district; the committee's
// chair (Appropriations' chair for funding bills) approves them or adds their own for any
// member, up to MAX_PROJECTS per bill. A simulated member with a project leans toward yes;
// a student gains approval when a bill with their project becomes law, and loses it for
// voting against their own project.
export const MAX_PROJECTS = 5;
export const PROJECT_POINTS = { law: 3, votedAgainst: -2 };
const projectChairRole = (bill) => `chair-${bill.kind && bill.kind !== 'regular' ? 'appropriations' : bill.committee}`;
function syncProjects(state, bill) {
  bill.projects = (state.projects ?? []).filter((p) => p.billId === bill.id && p.status === 'approved').map((p) => p.seatId);
}
function projectText(text) {
  const t = String(text ?? '').trim().slice(0, 100);
  if (!t) throw new GameError('Say what the project is');
  return t;
}
function earmarkableBill(state, billId) {
  if (!state.rules.earmarks) throw new GameError('Earmarks are banned under the current rules');
  const bill = billOf(state, billId);
  if (bill.stage !== 'committee') throw new GameError('Projects go into a bill while it is in committee');
  return bill;
}

export function requestProject(state0, seatId, billId, text, now = 0) {
  const state = clone(state0);
  const seat = seatOf(state, seatId);
  const bill = earmarkableBill(state, billId);
  state.projects ??= [];
  if (state.projects.some((p) => p.billId === billId && p.seatId === seatId && ['requested', 'approved'].includes(p.status))) throw new GameError('Your district already has a request on this bill');
  state.projects.push({ id: `E${state.projects.length + 1}`, billId, seatId, text: projectText(text), requestedBy: seatId, status: 'requested', cycle: state.cycle });
  log(state, now, `${describe(state, seat)} requests a project in ${bill.num}`);
  return state;
}

export function decideProject(state0, actor, projectId, approve, now = 0) {
  const state = clone(state0);
  const p = (state.projects ?? []).find((x) => x.id === projectId);
  if (!p) throw new GameError('No such project', 404);
  const bill = billOf(state, p.billId);
  if (actor !== 'instructor' && seatOf(state, actor).role !== projectChairRole(bill)) throw new GameError('Only the chair writing this bill decides its projects', 403);
  if (approve) {
    if (!state.rules.earmarks) throw new GameError('Earmarks are banned under the current rules');
    if (p.status !== 'requested') throw new GameError('That request has already been decided');
    if (state.projects.filter((x) => x.billId === bill.id && x.status === 'approved').length >= MAX_PROJECTS) throw new GameError(`A bill can carry at most ${MAX_PROJECTS} projects`);
    p.status = 'approved';
  } else {
    if (!['requested', 'approved'].includes(p.status)) throw new GameError('That project is not pending');
    p.status = p.status === 'approved' ? 'removed' : 'declined';
  }
  syncProjects(state, bill);
  log(state, now, `Project in ${bill.num} for ${describe(state, seatOf(state, p.seatId))}: ${p.status}`);
  return state;
}

// The chair puts a project into the bill for any member's district, no request needed.
export function addProject(state0, actor, billId, targetSeatId, text, now = 0) {
  const state = clone(state0);
  const bill = earmarkableBill(state, billId);
  if (actor !== 'instructor' && seatOf(state, actor).role !== projectChairRole(bill)) throw new GameError('Only the chair writing this bill adds projects', 403);
  const target = seatOf(state, targetSeatId);
  state.projects ??= [];
  if (state.projects.some((p) => p.billId === billId && p.seatId === targetSeatId && p.status === 'approved')) throw new GameError('That district already has a project in this bill');
  if (state.projects.filter((x) => x.billId === billId && x.status === 'approved').length >= MAX_PROJECTS) throw new GameError(`A bill can carry at most ${MAX_PROJECTS} projects`);
  state.projects.push({ id: `E${state.projects.length + 1}`, billId, seatId: target.id, text: projectText(text), requestedBy: actor === 'instructor' ? null : actor, status: 'approved', cycle: state.cycle });
  syncProjects(state, bill);
  log(state, now, `Project added to ${bill.num} for ${describe(state, target)}`);
  return state;
}

// Students: approval for bringing a project home, and a hit for voting against your own.
function projectPayoffs(state, bill, ballots, when) {
  for (const p of (state.projects ?? []).filter((x) => x.billId === bill.id && x.status === 'approved')) {
    const seat = state.seats.find((x) => x.id === p.seatId);
    if (!seat?.studentId) continue;
    const before = seat.approval;
    if (when === 'law') {
      seat.approval = clamp(seat.approval + PROJECT_POINTS.law, 0, 100);
      note(state, seat.id, 'approval', seat.approval - before, `Brought a project home: ${p.text} (${bill.num})`);
    } else if (ballots?.[seat.id] === 'no') {
      seat.approval = clamp(seat.approval + PROJECT_POINTS.votedAgainst, 0, 100);
      note(state, seat.id, 'approval', seat.approval - before, `Voted against ${bill.num}, which carries your own project`);
    }
  }
}

// ---------- Petitions: discharge and the motion to vacate ----------
// Both work by public signatures. Students sign or remove their own; simulated members
// decide for themselves and look again whenever someone signs and at the end of each week.

export function petitionNeeded(state, p) {
  if (p.kind === 'discharge') return state.rules.dischargeThreshold ?? 51;
  const rule = state.rules.motionToVacate ?? 'majority-caucus';
  if (rule === 'one-member') return 1;
  if (rule === 'nine-members') return 9;
  return Math.floor(state.seats.filter((s) => s.party === state.majorityParty).length / 2) + 1; // a majority of the majority
}
const vacateMajorityOnly = (state) => (state.rules.motionToVacate ?? 'majority-caucus') !== 'one-member';
const PETITION_KINDS = { discharge: 'discharge petition', vacate: 'motion to vacate the chair' };

function botSignsDischarge(state, seat, bill) {
  if (bill.position === null || bill.position === undefined) return false;
  const cued = { ...bill, cues: effectiveCues(state, bill) };
  const p = whipProjection(seat, cued, ctxFor(state, { favors: state.favors[bill.id] ?? {}, pressure: pressureOn(state, bill) }));
  if (p.vote !== 'yes') return false;
  if (seat.party !== state.majorityParty) return true;
  // Majority members rarely go around their own committee: only the exposed or the restless.
  return (seat.vulnerability >= 0.6 && p.margin > 0.05) || seat.loyalty < 0.5;
}

function botSignsVacate(state, seat) {
  const speaker = state.seats.find((x) => x.role === 'speaker');
  if (!speaker || seat.id === speaker.id || seat.party !== state.majorityParty) return false;
  const dir = state.majorityParty === 'R' ? 1 : -1;
  // The hardline faction: the majority's six most extreme simulated members, if they sit
  // well to the Speaker's flank.
  const faction = state.seats.filter((x) => x.party === state.majorityParty && !x.studentId && x.id !== speaker.id)
    .sort((a, b) => dir * (b.ideology - a.ideology)).slice(0, 6).map((x) => x.id);
  return faction.includes(seat.id) && dir * (seat.ideology - speaker.ideology) > 0.05;
}

function refreshPetitions(state, now = 0) {
  for (const p of state.petitions ?? []) {
    if (p.status !== 'open') continue;
    if (p.kind === 'discharge') {
      const bill = state.bills.find((b) => b.id === p.billId);
      if (!bill || bill.stage !== 'committee') { p.status = 'moot'; continue; }
      for (const seat of state.seats) if (!seat.studentId && !p.botSigners.includes(seat.id) && botSignsDischarge(state, seat, bill)) p.botSigners.push(seat.id);
      if (p.signers.length + p.botSigners.length >= petitionNeeded(state, p)) {
        p.status = 'succeeded';
        bill.stage = 'floor';
        bill.rule = 'open';
        bill.history.push({ cycle: state.cycle, text: `Discharged from committee by petition (${p.signers.length + p.botSigners.length} signatures)` });
        state.floorOrder = [bill.id, ...(state.floorOrder ?? []).filter((id) => id !== bill.id)];
        bump(state, p.filedBy, 'influence', 5, `your discharge petition freed ${bill.num}`);
        log(state, now, `Discharge petition succeeds: ${bill.num} goes to the floor`);
      }
    } else if (p.kind === 'vacate') {
      if (!state.seats.some((x) => x.role === 'speaker')) { p.status = 'moot'; continue; }
      for (const seat of state.seats) if (!seat.studentId && !p.botSigners.includes(seat.id) && botSignsVacate(state, seat)) p.botSigners.push(seat.id);
      if (p.signers.length + p.botSigners.length >= petitionNeeded(state, p)) {
        p.status = 'ripe';
        log(state, now, 'The motion to vacate has the signatures it needs: the House must vote on removing the Speaker');
      }
    }
  }
}

export function fileDischarge(state0, actor, billId, now = 0) {
  const state = clone(state0);
  if (state.phase !== 'session') throw new GameError('The House is not in session');
  const bill = billOf(state, billId);
  if (bill.stage !== 'committee') throw new GameError('Only a bill stuck in committee can be discharged');
  if (bill.cycle >= state.cycle) throw new GameError('A bill must sit in committee at least a week before a discharge petition');
  if (bill.position === null || bill.position === undefined) throw new GameError('The instructor has to score the bill first');
  if ((state.petitions ?? []).some((p) => p.kind === 'discharge' && p.billId === billId && p.status === 'open')) throw new GameError(`There is already a petition on ${bill.num}`);
  state.petitions ??= [];
  const filer = actor === 'instructor' ? null : seatOf(state, actor);
  const p = { id: `P${state.petitions.length + 1}`, kind: 'discharge', billId, filedBy: filer?.id ?? null, cycle: state.cycle, signers: filer ? [filer.id] : [], botSigners: [], status: 'open' };
  state.petitions.push(p);
  log(state, now, `Discharge petition filed on ${bill.num}`);
  refreshPetitions(state, now);
  return state;
}

export function fileVacate(state0, actor, now = 0) {
  const state = clone(state0);
  if (state.phase !== 'session') throw new GameError('The House is not in session');
  const speaker = state.seats.find((x) => x.role === 'speaker');
  if (!speaker) throw new GameError('The chair is already vacant');
  if ((state.petitions ?? []).some((p) => p.kind === 'vacate' && ['open', 'ripe'].includes(p.status))) throw new GameError('A motion to vacate is already pending');
  if (actor === 'instructor') throw new GameError('Only a member of the House can move to vacate the chair', 403);
  const filer = seatOf(state, actor);
  if (!filer.studentId) throw new GameError('Only a member of the House can move to vacate the chair', 403);
  if (filer && filer.id === speaker.id) throw new GameError('The Speaker cannot move to vacate the chair');
  if (filer && vacateMajorityOnly(state) && filer.party !== state.majorityParty) throw new GameError('Under the current rules only members of the majority can move to vacate');
  state.petitions ??= [];
  const p = { id: `P${state.petitions.length + 1}`, kind: 'vacate', billId: null, target: speaker.id, filedBy: filer?.id ?? null, cycle: state.cycle, signers: filer ? [filer.id] : [], botSigners: [], status: 'open', minorityStance: 'yes' };
  state.petitions.push(p);
  log(state, now, 'Motion to vacate the chair filed');
  refreshPetitions(state, now);
  return state;
}

export function signPetition(state0, seatId, petitionId, now = 0) {
  const state = clone(state0);
  const seat = seatOf(state, seatId);
  const p = (state.petitions ?? []).find((x) => x.id === petitionId);
  if (!p || p.status !== 'open') throw new GameError('That petition is not open');
  if (p.signers.includes(seatId)) throw new GameError('You have already signed');
  if (p.kind === 'vacate') {
    if (seat.role === 'speaker') throw new GameError('The Speaker cannot sign');
    if (vacateMajorityOnly(state) && seat.party !== state.majorityParty) throw new GameError('Under the current rules only members of the majority can sign');
  }
  p.signers.push(seatId);
  refreshPetitions(state, now);
  return state;
}

export function unsignPetition(state0, seatId, petitionId) {
  const state = clone(state0);
  const p = (state.petitions ?? []).find((x) => x.id === petitionId);
  if (!p || p.status !== 'open') throw new GameError('That petition is not open');
  if (!p.signers.includes(seatId)) throw new GameError('You have not signed it');
  p.signers = p.signers.filter((x) => x !== seatId);
  return state;
}

// The Minority Leader decides how the minority votes on removing the Speaker.
export function setVacateStance(state0, actor, stance) {
  const state = clone(state0);
  if (actor !== 'instructor' && seatOf(state, actor).role !== 'minority-leader') throw new GameError('Only the Minority Leader sets the minority\'s position', 403);
  if (!['yes', 'no', 'present'].includes(stance)) throw new GameError('Choose yes, no or present');
  const p = (state.petitions ?? []).find((x) => x.kind === 'vacate' && ['open', 'ripe'].includes(x.status));
  if (!p) throw new GameError('No motion to vacate is pending');
  p.minorityStance = stance;
  return state;
}

// ---------- Who calls votes ----------

// The chair calls votes in their committee's markup; the Speaker calls every floor vote.
// The instructor can always call or close any vote.
export function voteCaller(bill, kind) {
  const inCommittee = kind === 'committee' || (kind === 'amendment' && bill.stage === 'committee');
  return inCommittee ? `chair-${bill.committee}` : 'speaker';
}

export function scoreAmendment(state0, amendmentId, position, now = 0) {
  const state = clone(state0);
  const am = (state.amendments ?? []).find((x) => x.id === amendmentId);
  if (!am || am.status !== 'pending') throw new GameError('That amendment is not waiting for a vote');
  const pos = toPosition(position);
  if (pos === null) throw new GameError('Set where the amendment moves the bill');
  am.position = pos;
  am.from = state.bills.find((b) => b.id === am.billId)?.position ?? am.from;
  log(state, now, `Amendment ${am.id} scored at ${pos}`);
  return state;
}

export function openVoteAs(state0, seatId, { billId, kind, amendmentId }, now = 0) {
  const seat = seatOf(state0, seatId);
  let bill;
  if (amendmentId) {
    const am = (state0.amendments ?? []).find((x) => x.id === amendmentId);
    if (!am) throw new GameError('No such amendment', 404);
    if (am.position === null || am.position === undefined) throw new GameError('Your instructor has not scored that amendment yet');
    bill = billOf(state0, am.billId);
    kind = 'amendment';
  } else bill = billOf(state0, billId);
  const need = voteCaller(bill, kind);
  if (seat.role !== need) throw new GameError(need === 'speaker' ? 'The Speaker calls floor votes' : `The ${COMMITTEES[bill.committee].name} chair calls votes in markup`, 403);
  const state = openVote(state0, amendmentId ? { amendmentId } : { billId, kind }, now);
  state.votes.at(-1).calledBy = seatId;
  return state;
}

export function closeVoteAs(state0, seatId, voteId, ballots = {}, now = 0) {
  const seat = seatOf(state0, seatId);
  const vote = state0.votes.find((v) => v.id === voteId);
  if (!vote || vote.status !== 'open') throw new GameError('That vote is not open');
  const bill = billOf(state0, vote.billId);
  const need = vote.members ? `chair-${bill.committee}` : 'speaker';
  if (seat.role !== need) throw new GameError('Only the member who presides can close this vote', 403);
  return closeVote(state0, voteId, ballots, now);
}

export function castBallot(state, seatId, voteId, choice) {
  const vote = state.votes.find((v) => v.id === voteId);
  if (!vote || vote.status !== 'open') throw new GameError('That vote is not open');
  if (!['yes', 'no', 'present'].includes(choice)) throw new GameError('Vote yes, no or present');
  const seat = seatOf(state, seatId);
  if (seat.controller !== 'student') throw new GameError('This seat does not vote by hand', 403);
  if (vote.members && !vote.members.includes(seatId)) throw new GameError('You are not on this committee', 403);
  return { voteId, seatId, choice }; // caller stores it under ballots/<voteId>/<seatId>
}

// ballots: { seatId: 'yes' | 'no' | 'present' }
export function closeVote(state0, voteId, ballots = {}, now = 0) {
  const state = clone(state0);
  const vote = state.votes.find((v) => v.id === voteId);
  if (!vote || vote.status !== 'open') throw new GameError('That vote is not open');
  if (vote.kind === 'vacate') return closeVacate(state, vote, ballots, now);
  const bill = billOf(state, vote.billId);
  const favors = state.favors[bill.id] ?? {};
  // Speeches argue for or against the bill, so they count on the bill's own votes, not amendments.
  const scopeNow = vote.members ? 'committee' : 'floor';
  const speech = vote.kind === 'amendment'
    ? (vote.amendment.id ? speechNudges(state, bill.id, scopeNow, vote.amendment.id) : {})
    : speechNudges(state, bill.id, scopeNow);
  const pressure = pressureOn(state, bill);
  const ctx = ctxFor(state, { voteId: vote.id, favors, speech, pressure });
  const base = vote.kind === 'amendment'
    ? { ...bill, position: vote.amendment.position, statusQuo: bill.position } // amendment vs the bill as it stands
    : vote.kind === 'recommit'
      ? { ...bill, position: bill.statusQuo ?? 0, statusQuo: bill.position } // yes = keep current policy for now
      : bill;
  let cues = effectiveCues(state, vote.kind === 'recommit' ? bill : base, { forAmendment: vote.kind === 'amendment' });
  if (vote.kind === 'recommit') {
    // Each party reads the motion as a vote against the bill: cues flip.
    const flip = (o) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k, -v]));
    cues = { ...cues, chair: flip(cues.chair), leader: flip(cues.leader) };
  }
  const subject = { ...base, cues };

  let tally;
  if (vote.members) tally = { ...committeeVote({ seats: state.seats }, subject, ctx, ballots) };
  else tally = tallyVote(state.seats, subject, ctx, ballots);
  vote.result = { yes: tally.yes, no: tally.no, present: tally.present, notVoting: tally.notVoting, byParty: tally.byParty, ballots: tally.ballots };
  vote.status = 'closed';
  vote.closedAt = now;

  const passed = vote.kind === 'floor' ? floorPasses(tally, state.settings)
    : vote.kind === 'override' ? overridePasses(tally, state.settings)
    : tally.yes > tally.no;
  vote.result.passed = passed;

  if (vote.kind === 'committee') {
    bill.history.push({ cycle: state.cycle, text: passed ? `Reported ${tally.yes}-${tally.no}` : `Tabled ${tally.yes}-${tally.no}` });
    if (passed) reportToFloor(state, bill); else { bill.stage = 'tabled'; lapseAmendments(state, bill, 'committee'); }
    if (passed) { bump(state, roleSeat(state, `chair-${bill.committee}`), 'influence', 3, `${bill.num} reported`); bump(state, bill.sponsor, 'influence', 3, `your ${bill.num} cleared committee`); }
  } else if (vote.kind === 'amendment') {
    if (passed) {
      bill.position = Math.round(vote.amendment.position * 100) / 100;
      if (vote.amendment.author) { bump(state, vote.amendment.author, 'policy', 8, `your amendment to ${bill.num} was adopted`); bump(state, vote.amendment.author, 'influence', 4, `your amendment to ${bill.num} was adopted`); }
    }
    bill.history.push({ cycle: state.cycle, text: `Amendment to ${vote.amendment.position} ${passed ? 'adopted' : 'rejected'} ${tally.yes}-${tally.no}` });
    const am = vote.amendment.id && state.amendments.find((x) => x.id === vote.amendment.id);
    if (am) am.status = passed ? 'adopted' : 'rejected';
    // Other waiting amendments were written against the old text; they stay, measured from the new position.
    if (passed) for (const x of state.amendments ?? []) if (x.billId === bill.id && x.status === 'pending') x.from = bill.position;
  } else if (vote.kind === 'floor') {
    lapseAmendments(state, bill, 'floor');
    applyApproval(state, bill, tally.ballots, 2);
    checkPromises(state, bill, tally.ballots, 'floor');
    projectPayoffs(state, bill, tally.ballots, 'floor');
    if (!passed) {
      bill.stage = 'failed';
      bill.history.push({ cycle: state.cycle, text: `Failed on the floor ${tally.yes}-${tally.no}` });
    } else {
      bill.history.push({ cycle: state.cycle, text: `Passed the House ${tally.yes}-${tally.no}` });
      bump(state, bill.sponsor, 'influence', 4, `your ${bill.num} passed the House`);
      resolveSenateAndPresident(state, bill);
      creditLeaders(state, bill, tally);
    }
  } else if (vote.kind === 'recommit') {
    bill.recommit.status = passed ? 'adopted' : 'rejected';
    if (passed) {
      bill.stage = 'committee';
      bill.rule = null;
      lapseAmendments(state, bill, 'floor');
      bill.history.push({ cycle: state.cycle, text: `Recommitted to committee ${tally.yes}-${tally.no}` });
      bump(state, roleSeat(state, 'minority-leader'), 'influence', 4, `the House recommitted ${bill.num}`);
    } else bill.history.push({ cycle: state.cycle, text: `Motion to recommit failed ${tally.yes}-${tally.no}` });
  } else if (vote.kind === 'override') {
    applyApproval(state, bill, tally.ballots, 3);
    // An override needs two-thirds of the Senate as well.
    const sen = passed && state.senate ? senateOverride(bill, state.senate) : { passed };
    const both = passed && sen.passed;
    bill.stage = both ? 'law' : 'vetoed-final';
    bill.history.push({ cycle: state.cycle, text: !passed ? `House override failed ${tally.yes}-${tally.no}` : both ? `Veto overridden: House ${tally.yes}-${tally.no}, and two-thirds of the Senate agreed` : `House overrode ${tally.yes}-${tally.no}, but the Senate fell short of two-thirds` });
    vote.result.passed = both;
    if (both) enactLaw(state, bill);
  }
  log(state, now, `Vote ${vote.id} closed: ${tally.yes}-${tally.no}${passed ? ' (passed)' : ' (failed)'}`);
  refreshPetitions(state, now);
  return state;
}

// Removing the Speaker. Majority bots stand by their Speaker unless they signed the motion;
// minority bots follow the Minority Leader's call (yes by default).
function closeVacate(state, vote, ballots, now) {
  const p = state.petitions.find((x) => x.id === vote.petitionId);
  const result = { yes: 0, no: 0, present: 0, notVoting: 0, byParty: {}, ballots: {} };
  for (const seat of state.seats) {
    let v;
    if (seat.controller === 'student') v = ballots[seat.id] ?? 'not-voting';
    else if (seat.role === 'speaker') v = 'no';
    else if (seat.party === state.majorityParty) v = p.botSigners.includes(seat.id) || p.signers.includes(seat.id) ? 'yes' : 'no';
    else v = p.minorityStance ?? 'yes';
    result.ballots[seat.id] = v;
    const key = v === 'not-voting' ? 'notVoting' : v;
    result[key]++;
    result.byParty[seat.party] ??= { yes: 0, no: 0, present: 0, notVoting: 0 };
    result.byParty[seat.party][key]++;
  }
  vote.result = { ...result, passed: result.yes > result.no };
  vote.status = 'closed';
  vote.closedAt = now;
  const speaker = state.seats.find((x) => x.role === 'speaker');
  if (vote.result.passed) {
    p.status = 'succeeded';
    if (speaker) speaker.role = speaker.kind ?? 'member';
    log(state, now, `The House vacates the chair ${result.yes}-${result.no}. The speakership is open until the House elects a new Speaker.`);
  } else {
    p.status = 'failed';
    if (speaker) bump(state, speaker.id, 'influence', 5, 'you survived a motion to vacate');
    log(state, now, `Motion to vacate fails ${result.yes}-${result.no}`);
  }
  return state;
}

function resolveSenateAndPresident(state, bill) {
  if (state.senate) {
    const sen = senateOutcome(bill, state.senate, { shift: senateShift(state) });
    bill.senate = sen;
    if (sen.outcome === 'blocked') {
      bill.stage = 'died';
      bill.history.push({ cycle: state.cycle, text: 'The Senate majority leader would not bring it up' });
      return;
    }
    if (sen.outcome === 'amended') {
      // The House accepts the Senate's version automatically.
      bill.history.push({ cycle: state.cycle, text: `The Senate amended it to ${sen.position} to reach ${sen.needed} votes, then passed it` });
      bill.position = sen.position;
    } else bill.history.push({ cycle: state.cycle, text: `Passed the Senate (cleared ${sen.needed} votes)` });
  } else {
    const senate = senateCheck(bill, state.settings);
    if (senate.outcome === 'amended') {
      bill.history.push({ cycle: state.cycle, text: `Senate moderated it to ${senate.position}` });
      bill.position = senate.position;
    }
  }
  const pres = presidentCheck(bill, state.settings);
  if (pres === 'sign') {
    bill.stage = 'law';
    bill.history.push({ cycle: state.cycle, text: 'Signed into law' });
    enactLaw(state, bill);
  } else {
    bill.stage = 'vetoed';
    bill.history.push({ cycle: state.cycle, text: 'Vetoed' });
  }
}

// Promises: voting against a bill that delivers on your promise costs you at home; voting for
// one that becomes law earns Good policy points and a bump at home.
function checkPromises(state, bill, ballots, when) {
  for (const seat of state.seats) {
    if (!seat.studentId || !seat.agenda) continue;
    for (const p of seat.agenda.promises) {
      if (!promiseFits(p, bill)) continue;
      const v = ballots?.[seat.id];
      if (when === 'floor' && v === 'no') {
        p.broken += 1;
        const before = seat.approval;
        seat.approval = clamp(seat.approval + PROMISE_POINTS.brokenApproval, 0, 100);
        note(state, seat.id, 'approval', seat.approval - before, `Voted against ${bill.num}, which delivers on your promise: ${p.text}`);
      }
      if (when === 'law' && (v === 'yes' || bill.sponsor === seat.id)) {
        p.kept += 1;
        bump(state, seat.id, 'policy', PROMISE_POINTS.keptPolicy, `kept your promise (${p.text}) with ${bill.num}`);
        const before = seat.approval;
        seat.approval = clamp(seat.approval + PROMISE_POINTS.keptApproval, 0, 100);
        note(state, seat.id, 'approval', seat.approval - before, `${bill.num} delivers on your promise: ${p.text}`);
      }
    }
  }
}

function enactLaw(state, bill) {
  const lastVote = state.votes.filter((v) => v.billId === bill.id && ['floor', 'override'].includes(v.kind) && v.status === 'closed').at(-1);
  checkPromises(state, bill, lastVote?.result?.ballots ?? {}, 'law');
  projectPayoffs(state, bill, null, 'law');
  bump(state, bill.sponsor, 'policy', 20, `your ${bill.num} became law`);
  bump(state, bill.sponsor, 'influence', 5, `your ${bill.num} became law`);
  // A CR keeps current funding; everything else moves the committee's status quo.
  if (bill.kind !== 'cr') state.settings.statusQuo = { ...(state.settings.statusQuo ?? {}), [bill.committee]: bill.position };
  if (bill.kind === 'cr' || bill.kind === 'appropriations') fundGovernment(state, bill);
}

// ---------- National mood ----------

// card: { id?, title, text, president: points, majority: points }
// Moves the mood and nudges district approval: the President's party feels presidential
// news, the majority party feels generic-ballot news (half the move, rounded).
export function applyMood(state0, card, now = 0) {
  const state = clone(state0);
  const m = (state.mood ??= { president: 45, majority: 0, history: [], usedCards: [] });
  const dp = Math.round(Number(card.president) || 0);
  const dm = Math.round(Number(card.majority) || 0);
  m.president = clamp(m.president + dp, 15, 85);
  m.majority = clamp(m.majority + dm, -25, 25);
  const presParty = presidentParty(state);
  for (const seat of state.seats) {
    let d = 0;
    if (seat.party === presParty) d += Math.round(dp / 2);
    if (seat.party === state.majorityParty) d += Math.round(dm / 2);
    if (d) { const b = seat.approval; seat.approval = clamp(seat.approval + d, 0, 100); note(state, seat.id, 'approval', seat.approval - b, `National mood: ${card.title}`); }
  }
  m.history.push({ cycle: state.cycle, phase: state.phase, title: card.title, text: card.text ?? '', president: m.president, majority: m.majority, dp, dm, ...(card.fromEvent ? { fromEvent: true } : {}) });
  if (card.id) m.usedCards.push(card.id);
  log(state, now, `Mood: ${card.title} (President ${m.president}%, majority ${m.majority >= 0 ? '+' : ''}${m.majority})`);
  return state;
}

export const presidentParty = (state) => state.settings.presidentParty ?? (state.settings.presidentIdeal < 0 ? 'D' : 'R');

export const MIDTERM_PENALTY = 2; // points the President's party typically gives up in a midterm
// Two elections per game: the setup names the first, and they alternate (a midterm, then a
// general election, or the other way round). electionType is the next one to be held.
export const electionsHeld = (state) => (state.elections?.length ?? 0) + (state.midterm && !state.elections?.length ? 1 : 0);
export const MAX_ELECTIONS = 2;
const otherType = (t) => (t === 'general' ? 'midterm' : 'general');
export const electionTypeAt = (state, i) => (i % 2 === 0 ? (state.settings.electionType ?? 'midterm') : otherType(state.settings.electionType ?? 'midterm'));
export const electionType = (state) => electionTypeAt(state, Math.min(electionsHeld(state), MAX_ELECTIONS - 1));
export const electionName = (state) => (electionType(state) === 'general' ? 'general election' : 'midterm');
export const isFinalElection = (state) => electionsHeld(state) === MAX_ELECTIONS - 1;

// The election swing (toward the majority) suggested by the mood: half the generic-ballot lead,
// plus the President's approval relative to 50 (a fifth of it), counted for the majority if
// it is the President's party and against it if not. In a midterm the President's party also
// starts MIDTERM_PENALTY points behind.
export function suggestedSwing(state) {
  const m = state.mood ?? { president: 45, majority: 0 };
  const presTerm = (m.president - 50) / 5;
  const same = presidentParty(state) === state.majorityParty;
  const penalty = electionType(state) === 'midterm' ? (same ? -MIDTERM_PENALTY : MIDTERM_PENALTY) : 0;
  const raw = m.majority / 2 + (same ? presTerm : -presTerm) + penalty;
  return Math.round(clamp(raw, -10, 10) * 2) / 2;
}

// How far the national mood leans the Senate (positive = toward Republicans).
export function senateShift(state) {
  const m = state.mood ?? { president: 45, majority: 0 };
  return senateMoodShift({ genericLead: m.majority, houseMajority: state.majorityParty, approval: m.president, presidentParty: presidentParty(state) });
}

// ---------- Funding and shutdowns ----------

function fundGovernment(state, bill) {
  const f = (state.funding ??= { status: 'funded', deadlineCycle: null, shutdownSessions: 0, log: [] });
  const wasShut = f.status === 'shutdown';
  f.status = 'funded';
  if (bill.kind === 'cr') {
    f.deadlineCycle = state.cycle + bill.crCycles;
    f.log.push({ cycle: state.cycle, text: `${bill.num} (CR) funds the government through week ${f.deadlineCycle}` });
  } else {
    f.deadlineCycle = null;
    f.log.push({ cycle: state.cycle, text: `${bill.num} funds the government for the full year` });
  }
  if (wasShut) f.log.push({ cycle: state.cycle, text: `Shutdown ends after ${f.shutdownSessions} session(s)` });
  f.shutdownSessions = 0;
}

// Funding runs out at the end of the given cycle's floor session.
export function setFundingDeadline(state0, cycle, now = 0) {
  const state = clone(state0);
  const c = cycle === null || cycle === '' ? null : Math.floor(Number(cycle));
  if (c !== null && (Number.isNaN(c) || c < state.cycle)) throw new GameError('Pick this week or a later one');
  state.funding ??= { status: 'funded', deadlineCycle: null, shutdownSessions: 0, log: [] };
  state.funding.deadlineCycle = c;
  state.funding.log.push({ cycle: state.cycle, text: c === null ? 'Funding deadline cleared' : `Funding runs out at the end of week ${c}` });
  log(state, now, c === null ? 'Funding deadline cleared' : `Funding deadline set: end of week ${c}`);
  return state;
}

export const SHUTDOWN_PENALTY = { majority: 2, minority: 1, publicApproval: 2 };

// Called on every phase change: start a shutdown when the deadline passes, and charge
// every member (the majority more) for each session the government stays closed.
function checkFunding(state, leavingPhase, now) {
  const f = state.funding;
  if (!f) return;
  if (f.status === 'funded' && f.deadlineCycle !== null && leavingPhase === 'floor' && state.cycle >= f.deadlineCycle) {
    f.status = 'shutdown';
    f.shutdownSessions = 0;
    f.log.push({ cycle: state.cycle, text: 'Funding lapsed: the government is shut down' });
    log(state, now, 'Funding lapsed: government shutdown begins');
    return;
  }
  if (f.status === 'shutdown') {
    f.shutdownSessions += 1;
    for (const seat of state.seats) {
      const hit = seat.party === state.majorityParty ? SHUTDOWN_PENALTY.majority : SHUTDOWN_PENALTY.minority;
      const b = seat.approval;
      seat.approval = clamp(seat.approval - hit, 0, 100);
      note(state, seat.id, 'approval', seat.approval - b, 'Government shutdown');
    }
    state.publicApproval = clamp(state.publicApproval - SHUTDOWN_PENALTY.publicApproval, 0, 100);
  }
}

function creditLeaders(state, bill, tally) {
  const maj = state.majorityParty;
  if ((bill.cues.leader?.[maj] ?? 0) > 0) {
    bump(state, roleSeat(state, 'speaker'), 'influence', 4);
    bump(state, roleSeat(state, 'majority-leader'), 'influence', 4);
  }
  // Problem Solvers score when a bill passes with votes from both parties.
  const bothParties = Object.values(tally.byParty).every((p) => p.yes > 0);
  if (bothParties) for (const s of state.seats.filter((x) => (x.kind ?? x.role) === 'problem-solver')) bump(state, s.id, 'influence', 3, `${bill.num} passed with votes from both parties`);
}

function applyApproval(state, bill, ballots, visibility) {
  for (const seat of state.seats) {
    const v = ballots[seat.id];
    const before = seat.approval;
    seat.approval = clamp(seat.approval + approvalChange(seat, bill, v, visibility), 0, 100);
    note(state, seat.id, 'approval', seat.approval - before, `Voted ${v} on ${bill.num} ${bill.title} (${seat.approval >= before ? 'matched' : 'went against'} your district)`);
  }
}

// ---------- Cycle ledger (what changed for each student, for the outcomes summary) ----------

function note(state, seatId, kind, amount, reason) {
  if (!amount) return;
  const seat = state.seats.find((s) => s.id === seatId);
  if (!seat?.studentId) return;
  (state.ledger ??= []).push({ cycle: state.cycle, seatId, kind, amount, reason });
}

function snapshotCycle(state) {
  state.cycleStart = {
    cycle: state.cycle,
    seats: Object.fromEntries(state.seats.filter((s) => s.studentId).map((s) => [s.id, {
      approval: s.approval,
      capital: state.capital[s.id],
      scores: { ...state.scores[s.id] },
      total: scoreFor(state, s.id).total,
    }])),
  };
}

// The outcomes summary a student sees at the end of a cycle.
export function cycleSummary(state, seatId) {
  const seat = state.seats.find((s) => s.id === seatId);
  if (!seat) return null;
  const c = state.cycle;
  const start = state.cycleStart?.cycle === c ? state.cycleStart.seats[seatId] : null;
  const mine = (state.ledger ?? []).filter((x) => x.cycle === c && x.seatId === seatId);
  const now = scoreFor(state, seatId);
  const bills = state.bills.filter((b) => b.cycle === c);
  const billName = (id) => { const b = state.bills.find((x) => x.id === id); return b ? `${b.num} ${b.title}` : id; };
  const sponsorName = (b) => { const sp = state.seats.find((x) => x.id === b.sponsor); return sp?.studentId ? state.students[sp.studentId].name : sp ? `${sp.districtName} (${sp.party})` : ''; };
  const floorVotes = state.votes.filter((v) => v.cycle === c && v.status === 'closed' && !v.members);
  return {
    cycle: c,
    approval: { start: start?.approval ?? null, now: seat.approval, items: mine.filter((x) => x.kind === 'approval') },
    capital: { start: start?.capital ?? null, now: state.capital[seatId], items: mine.filter((x) => x.kind === 'capital'), nextIncome: capitalFor(seat.role) },
    score: { start: start ? { ...start.scores, reelection: start.approval, total: start.total } : null, now: { ...now.goals, total: now.total }, weights: now.weights, items: mine.filter((x) => x.kind === 'score') },
    myBills: bills.filter((b) => b.sponsor === seatId).map((b) => ({ num: b.num, title: b.title, stage: b.stage, position: b.position, last: b.history.at(-1)?.text })),
    myAmendments: (state.amendments ?? []).filter((a) => a.cycle === c && a.author === seatId).map((a) => ({ bill: billName(a.billId), note: a.note, status: a.status })),
    mySpeeches: (state.speeches ?? []).filter((x) => x.cycle === c && x.seatId === seatId && x.status === 'scored').map((x) => ({ target: billName(x.billId), amendment: !!x.amendmentId, stance: x.stance, quality: x.quality })),
    myVotes: floorVotes.map((v) => ({ bill: billName(v.billId), kind: v.kind, vote: v.result.ballots[seatId] ?? null, passed: v.result.passed, tally: `${v.result.yes}-${v.result.no}` })),
    laws: bills.filter((b) => b.stage === 'law').map((b) => ({ num: b.num, title: b.title, sponsor: sponsorName(b) })),
    failed: bills.filter((b) => ['failed', 'tabled', 'vetoed', 'vetoed-final'].includes(b.stage)).map((b) => ({ num: b.num, title: b.title, stage: b.stage })),
    events: state.events.filter((e) => e.cycle === c && (!e.private || e.targets?.includes(seatId))).map((e) => ({ title: e.title, hitMe: !!e.targets?.includes(seatId) })),
    reforms: state.log.filter((l) => l.cycle === c && l.text.startsWith('Reform adopted')).map((l) => l.text.replace('Reform adopted: ', '')),
    funding: state.funding ?? null,
    mood: { president: state.mood?.president ?? null, majority: state.mood?.majority ?? null, weeks: (state.mood?.history ?? []).filter((h) => h.cycle === c).map((h) => h.title) },
  };
}

const roleSeat = (state, role) => state.seats.find((s) => s.role === role)?.id ?? null;
const BUMP_REASONS = { policy: 'Good policy', influence: 'Influence' };
function bump(state, seatId, key, n, reason) {
  if (!seatId) return;
  const before = state.scores[seatId][key];
  state.scores[seatId][key] = clamp(before + n, 0, 100);
  note(state, seatId, 'score', state.scores[seatId][key] - before, `${BUMP_REASONS[key]}: ${reason ?? ''}`.trim());
}

// ---------- Instructor tools ----------

export function setAutopilot(state0, seatId, on) {
  const state = clone(state0);
  const seat = seatOf(state, seatId);
  if (!seat.studentId) throw new GameError('Only student seats switch to autopilot');
  seat.controller = on ? 'autopilot' : 'student';
  return state;
}

export function adoptReform(state0, reformId, now = 0) {
  const state = clone(state0);
  if (!REFORMS[reformId]) throw new GameError('Unknown reform');
  state.rules = applyReform(state.rules, reformId);
  state.adoptedReforms.push(reformId);
  if (!state.rules.earmarks) {
    // A ban strips every project out of bills still moving.
    for (const p of state.projects ?? []) {
      const b = state.bills.find((x) => x.id === p.billId);
      if (['requested', 'approved'].includes(p.status) && b && !['law', 'vetoed-final', 'failed', 'tabled', 'died', 'withdrawn'].includes(b.stage)) p.status = 'struck';
    }
    for (const b of state.bills) syncProjects(state, b);
  }
  state.centralization = centralizationIndex(state.adoptedReforms);
  log(state, now, `Reform adopted: ${REFORMS[reformId].label}`);
  return state;
}

// card: { title, text, targets: [seatId], approval?: n, capital?: n, publicApproval?: n }
// card: { title, text, targets: [seatId], approval?, capital?, publicApproval?,
//         partyApproval?: { majority?, minority? }, pressure?: { committee?, kind?, amount },
//         statusQuo?: { committee, shift }, private?, prompt?, deckId? }
export function releaseEvent(state0, card, now = 0) {
  const state = clone(state0);
  for (const id of card.targets ?? []) {
    const seat = seatOf(state, id);
    if (card.approval) { const b = seat.approval; seat.approval = clamp(seat.approval + card.approval, 0, 100); note(state, id, 'approval', seat.approval - b, `Event: ${card.title}`); }
    if (card.capital) { state.capital[id] += card.capital; note(state, id, 'capital', card.capital, `Event: ${card.title}`); }
  }
  if (card.partyApproval) {
    for (const seat of state.seats) {
      const d = seat.party === state.majorityParty ? card.partyApproval.majority : card.partyApproval.minority;
      if (d) { const b = seat.approval; seat.approval = clamp(seat.approval + d, 0, 100); note(state, seat.id, 'approval', seat.approval - b, `Event: ${card.title}`); }
    }
  }
  if (card.publicApproval) state.publicApproval = clamp(state.publicApproval + card.publicApproval, 0, 100);
  if (card.statusQuo && COMMITTEES[card.statusQuo.committee]) {
    const cur = state.settings.statusQuo?.[card.statusQuo.committee] ?? 0;
    state.settings.statusQuo = { ...(state.settings.statusQuo ?? {}), [card.statusQuo.committee]: clamp(Math.round((cur + card.statusQuo.shift) * 100) / 100, -1, 1) };
    for (const b of state.bills) if (b.committee === card.statusQuo.committee && ['committee', 'reported', 'floor'].includes(b.stage)) b.statusQuo = state.settings.statusQuo[card.statusQuo.committee];
  }
  if (card.pressure?.amount) {
    state.pressures ??= [];
    // Pressure lasts through the end of this cycle. With targets, only those bots feel it.
    state.pressures.push({
      cycle: state.cycle, committee: card.pressure.committee ?? null, kind: card.pressure.kind ?? null,
      amount: card.pressure.amount, targets: card.pressure.onTargets ? card.targets ?? [] : null, title: card.title,
      // A demand is met once a bill moves this far toward the majority's side of the status quo.
      satisfiedBy: card.pressure.satisfiedBy ?? null, side: state.majorityParty === 'R' ? 1 : -1,
    });
  }
  state.events.push({ ...card, cycle: state.cycle, at: now });
  if (card.deckId) (state.usedCards ??= []).push(card.deckId);
  log(state, now, `Event: ${card.title}`);
  // National news can move the national mood too.
  const dp = Math.round(Number(card.mood?.president) || 0);
  const dm = Math.round(Number(card.mood?.majority) || 0);
  if (dp || dm) return applyMood(state, { title: card.title, text: card.text ?? '', president: dp, majority: dm, fromEvent: true }, now);
  return state;
}

// On a funding bill, voting no means risking a shutdown, not keeping current policy. Bots
// dislike that: mildly early on, more as the deadline arrives, most during a shutdown.
// The most ideological members (the hardliners) care least.
export const SHUTDOWN_AVERSION = { early: 0.05, deadline: 0.15, shutdown: 0.25 };
function shutdownAversion(state, bill) {
  if (bill.kind !== 'cr' && bill.kind !== 'appropriations') return 0;
  const f = state.funding ?? {};
  if (f.status === 'shutdown') return SHUTDOWN_AVERSION.shutdown;
  if (f.deadlineCycle !== null && f.deadlineCycle !== undefined && f.deadlineCycle <= state.cycle) return SHUTDOWN_AVERSION.deadline;
  return SHUTDOWN_AVERSION.early;
}

// Per-seat utility push from this cycle's events on one bill (bots only; students decide for themselves).
export function pressureOn(state, bill) {
  const out = {};
  const aversion = shutdownAversion(state, bill);
  if (aversion) for (const seat of state.seats) if (seat.controller !== 'student') out[seat.id] = aversion * (1 - 0.6 * Math.abs(seat.ideology));
  const list = (state.pressures ?? []).filter((p) => p.cycle === state.cycle
    && (!p.committee || p.committee === bill.committee)
    && (!p.kind || p.kind === bill.kind || (p.kind === 'funding' && ['cr', 'appropriations'].includes(bill.kind)))
    && !(p.satisfiedBy && p.side * (bill.position - (bill.statusQuo ?? 0)) >= p.satisfiedBy - 1e-9));
  if (!list.length) return out;
  for (const seat of state.seats) {
    if (seat.controller === 'student') continue;
    let t = 0;
    for (const p of list) if (!p.targets || p.targets.includes(seat.id)) t += p.amount;
    if (t) out[seat.id] = (out[seat.id] ?? 0) + clamp(t, -1, 1);
  }
  return out;
}

export const ELECTION_BONUS = 10; // reelection score: +10 for each win, -10 for each loss

// Hold the next election. The first one (mid-semester) opens a new Congress: students who
// lose come back as freshmen in a seat their party picked up, and lose any post. The second
// one ends the game: losers leave the House with their scores locked.
export function holdElection(state0, { swingToMajority = -2 } = {}, now = 0) {
  const state = clone(state0);
  const held = electionsHeld(state);
  if (held >= MAX_ELECTIONS) throw new GameError('Both elections have been held');
  const final = held === MAX_ELECTIONS - 1;
  const type = electionTypeAt(state, held);
  const name = type === 'general' ? 'general election' : 'midterm';
  // Election-day snapshot of every seated student, before any seat changes hands.
  const before = Object.fromEntries(Object.values(state.students).filter((st) => st.seatId).map((st) => {
    const seat = state.seats.find((x) => x.id === st.seatId);
    return [st.id, { seatId: seat.id, districtName: seat.districtName, party: seat.party, role: seat.role, kind: seat.kind, committees: [...seat.committees], approval: seat.approval, scores: { ...state.scores[seat.id] }, capital: state.capital[seat.id] }];
  }));
  const { chamber, results, counts } = runMidterm(
    { seats: state.seats, majorityParty: state.majorityParty },
    { swingToMajority, seed: state.seed + state.cycle * 17 + held },
  );
  const oldMajority = state.majorityParty;
  state.seats = chamber.seats.map((x) => (x.formerStudentId && !x.studentId ? { ...x, kind: null, roleOrder: null, agenda: null } : x));
  state.majorityParty = chamber.majorityParty;
  state.minorityParty = chamber.minorityParty;
  const flippedTo = (party) => results.filter((r) => !r.won && r.party !== party).map((r) => r.seat);
  const taken = new Set();
  const moves = [];
  for (const [stId, b] of Object.entries(before)) {
    const st = state.students[stId];
    const r = results.find((x) => x.seat === b.seatId);
    const record = { won: r.won, odds: r.p, type, districtName: b.districtName, party: b.party, role: b.role, approvalOnElectionDay: b.approval, cycle: state.cycle };
    (st.elections ??= []).push(record);
    st.election = record; // the latest, for older screens
    if (r.won) continue;
    // The losing seat is now held by a bot of the other party, with a clean slate.
    state.scores[b.seatId] = { policy: 0, influence: 0 };
    state.capital[b.seatId] = capitalFor(null);
    if (final) {
      st.seatId = null;
      st.lostSeat = b.seatId;
      st.newRole = 'former member';
      st.final = { approval: b.approval, scores: b.scores };
      continue;
    }
    // Comeback: a seat the student's party just won (else an open seat the party holds).
    const pool = [
      ...flippedTo(b.party).map((id) => state.seats.find((x) => x.id === id)),
      ...state.seats.filter((x) => x.party === b.party && x.controller === 'bot' && !x.role && x.roleOrder == null),
    ].filter((x) => x && x.party === b.party && !x.studentId && !taken.has(x.id) && !x.role)
      // Prefer seats no student held, so two defeated students don't just trade districts.
      .sort((x, y) => (x.formerStudentId ? 1 : 0) - (y.formerStudentId ? 1 : 0));
    const seat = pool[0] ?? state.seats.find((x) => x.party === b.party && !x.studentId && !taken.has(x.id) && !(x.role ?? '').match(/^(speaker|majority-leader|minority-leader|chair-|ranking-)/));
    if (!seat) { st.seatId = null; st.final = { approval: b.approval, scores: b.scores }; continue; }
    taken.add(seat.id);
    seat.studentId = stId;
    seat.controller = 'student';
    seat.kind = seat.vulnerability >= 0.6 ? 'frontliner' : 'member';
    seat.role = seat.kind;
    seat.approval = 55;
    // They keep their committee seats (not their posts) and what they have earned.
    seat.committees = b.committees.filter((k) => b.role !== `chair-${k}` && b.role !== `ranking-${k}`);
    seat.agenda = generateAgenda(seat, state.seed + held + 1);
    state.scores[seat.id] = { ...b.scores };
    state.capital[seat.id] = b.capital;
    st.seatId = seat.id;
    record.newDistrict = seat.districtName;
    moves.push(`${st.name} lost in ${b.districtName} and comes back as the freshman member for ${seat.districtName}`);
  }
  if (!final) endCongress(state);
  const changes = organizeHouse(state, oldMajority);
  if (!final) {
    changes.push(...applyTermLimits(state));
    // The new Congress organizes before it opens; with the caucus reform, each party's
    // students elect their own leaders, chairs and ranking members.
    state.phase = 'setup';
    state.caucus = state.rules.chairSelection === 'caucus' ? { open: true, ballots: {} } : null;
    if (state.caucus) changes.push('The party caucuses will elect their leaders, chairs and ranking members');
  }
  const entry = { n: held + 1, type, cycle: state.cycle, results, counts, swingToMajority, flipped: oldMajority !== state.majorityParty, changes: [...moves, ...changes], final };
  (state.elections ??= []).push(entry);
  state.midterm = entry; // the latest, for older screens
  if (final) state.gameOver = true;
  else state.congress = (state.congress ?? 1) + 1;
  const title = name[0].toUpperCase() + name.slice(1);
  log(state, now, `${title} held: R ${counts.R ?? 0}, D ${counts.D ?? 0}${oldMajority !== state.majorityParty ? ` — majority flips to ${state.majorityParty}` : ''}`);
  for (const c of entry.changes) log(state, now, c);
  if (!final) log(state, now, `The ${ordinal(state.congress)} Congress convenes`);
  return state;
}
export const holdMidterm = holdElection; // older name

// ---------- Term limits and caucus elections ----------

// With term limits, nobody keeps the same gavel into the next Congress. Students' posts go
// vacant for reassignment (or the caucus); a simulated member's post passes to another
// simulated member of the same party on that committee.
function applyTermLimits(state) {
  if (!state.rules.chairTermLimits) return [];
  const out = [];
  const rand = mulberry32(state.seed + state.cycle * 7);
  for (const seat of state.seats.filter((x) => /^(chair|ranking)-/.test(x.role ?? ''))) {
    const role = seat.role;
    const key = role.replace(/^(chair|ranking)-/, '');
    seat.role = seat.studentId ? seat.kind ?? 'member' : null;
    if (seat.studentId) { out.push(`Term limits: ${describe(state, seat)} gives up the gavel (${titleOf(role)})`); continue; }
    const pool = state.seats.filter((x) => x.id !== seat.id && !x.studentId && !x.role && x.party === seat.party && x.committees.includes(key));
    const next = pool[Math.floor(rand() * pool.length)];
    if (next) next.role = role;
  }
  return out;
}

export function caucusPosts(state, party) {
  const lead = party === state.majorityParty ? ['speaker', 'majority-leader'] : ['minority-leader'];
  return [...lead, ...Object.keys(COMMITTEES).map((c) => `${party === state.majorityParty ? 'chair' : 'ranking'}-${c}`)];
}

// A student's caucus ballot: { post: seatId } for posts of their own party, each choosing a
// fellow student of that party (or leaving the post to a simulated member by omitting it).
export function castCaucusBallot(state0, seatId, votes = {}) {
  const state = clone(state0);
  if (!state.caucus?.open) throw new GameError('No caucus election is open');
  const seat = seatOf(state, seatId);
  const posts = caucusPosts(state, seat.party);
  const clean = {};
  for (const [post, choice] of Object.entries(votes ?? {})) {
    if (!posts.includes(post) || !choice) continue;
    const c = seatOf(state, choice);
    if (!c.studentId || c.party !== seat.party) throw new GameError('Vote for students of your own party');
    clean[post] = choice;
  }
  state.caucus.ballots[seat.studentId] = clean;
  return state;
}

// Count the caucus vote. Posts are filled in order (leaders first, then committees), each
// going to the student with the most votes who doesn't already hold a post. Posts nobody
// voted on stay as they are.
export function countCaucus(state0, now = 0) {
  let state = clone(state0);
  if (!state.caucus?.open) throw new GameError('No caucus election is open');
  const results = [];
  for (const party of ['R', 'D']) {
    const voters = Object.values(state.students).filter((st) => st.seatId && seatOf(state, st.seatId).party === party);
    const taken = new Set();
    for (const post of caucusPosts(state, party)) {
      const tally = {};
      for (const st of voters) { const c = state.caucus.ballots[st.id]?.[post]; if (c) tally[c] = (tally[c] ?? 0) + 1; }
      const winner = Object.entries(tally).sort((a, b) => b[1] - a[1]).map(([id]) => id).find((id) => !taken.has(id));
      if (!winner) continue;
      taken.add(winner);
      state = assignRole(state, winner, post, now);
      results.push(`${describe(state, seatOf(state, winner))} elected ${titleOf(post)} (${tally[winner]} vote${tally[winner] === 1 ? '' : 's'})`);
    }
  }
  state.caucus = { ...state.caucus, open: false, results };
  for (const r of results) log(state, now, `Caucus: ${r}`);
  if (!results.length) log(state, now, 'Caucus: no votes cast; posts stay as they are');
  return state;
}

// ---------- Organizing a new Congress ----------

const LEADERSHIP = { maj: ['speaker', 'majority-leader'], min: ['minority-leader'] };
const MAJ_ROLES = new Set([...LEADERSHIP.maj, ...Object.keys(COMMITTEES).map((c) => `chair-${c}`)]);
const MIN_ROLES = new Set([...LEADERSHIP.min, ...Object.keys(COMMITTEES).map((c) => `ranking-${c}`)]);
const describe = (state, seat) => (seat.studentId ? state.students[seat.studentId].name : `${seat.districtName} (bot)`);

// After an election: each party keeps its leaders in rank order under the titles that fit
// its new status (a minority leader whose party wins becomes Speaker), chairs and ranking
// members trade places if the majority flipped, leaders who lost are replaced by the next
// in line, and committee party ratios are rebalanced. Returns a list of what changed.
export function organizeHouse(state, oldMajority) {
  const changes = [];
  const newMajority = state.majorityParty;
  for (const party of ['R', 'D']) {
    const was = party === oldMajority ? 'maj' : 'min';
    const now = party === newMajority ? 'maj' : 'min';
    // Survivors who held a leadership post in this party, in rank order.
    const holders = LEADERSHIP[was]
      .map((role) => state.seats.find((s) => s.role === role && s.party === party))
      .filter(Boolean);
    for (const h of holders) h.role = null;
    LEADERSHIP[now].forEach((title, i) => {
      const h = holders[i];
      if (!h) { changes.push(`${titleOf(title)} is vacant until the instructor assigns it`); return; }
      h.role = title;
      changes.push(`${describe(state, h)} is now ${titleOf(title)}`);
    });
    for (const extra of holders.slice(LEADERSHIP[now].length)) {
      extra.role = extra.kind ?? 'member';
      changes.push(`${describe(state, extra)} leaves leadership`);
    }
  }
  for (const c of Object.keys(COMMITTEES)) {
    const chair = state.seats.find((s) => s.role === `chair-${c}`);
    const ranking = state.seats.find((s) => s.role === `ranking-${c}`);
    if (chair && chair.party !== newMajority) { chair.role = `ranking-${c}`; changes.push(`${describe(state, chair)} becomes ranking member, ${COMMITTEES[c].name}`); }
    if (ranking && ranking.party === newMajority) { ranking.role = `chair-${c}`; changes.push(`${describe(state, ranking)} becomes chair, ${COMMITTEES[c].name}`); }
    if (!state.seats.some((s) => s.role === `chair-${c}`)) changes.push(`${COMMITTEES[c].name} chair is vacant until the instructor assigns it`);
    rebalanceCommittee(state, c);
  }
  return changes;
}

function rebalanceCommittee(state, key) {
  const c = COMMITTEES[key];
  const maj = state.majorityParty;
  const min = maj === 'R' ? 'D' : 'R';
  const share = state.seats.filter((x) => x.party === maj).length / state.seats.length;
  const majCount = committeeMajority(c.size, share, key);
  const want = { [maj]: majCount, [min]: c.size - majCount };
  const rand = mulberry32(state.seed + state.cycle * 101 + key.length);
  for (const party of [maj, min]) {
    const members = state.seats.filter((s) => s.committees.includes(key) && s.party === party);
    // Too many: drop bot members without a post here, the ones on the most committees first,
    // and never a bot's only committee.
    let extra = members.length - want[party];
    for (const m of members.filter((x) => !x.studentId && !x.role?.endsWith(`-${key}`) && x.committees.length > 1).sort((a, b) => b.committees.length - a.committees.length)) {
      if (extra <= 0) break;
      m.committees = m.committees.filter((k) => k !== key);
      extra--;
    }
    // Too few: add bots of that party, the ones on the fewest committees first.
    let short = want[party] - members.length;
    const pool = state.seats.filter((x) => x.party === party && !x.committees.includes(key) && !x.studentId);
    while (short > 0 && pool.length) {
      const fewest = Math.min(...pool.map((x) => x.committees.length));
      const light = pool.filter((x) => x.committees.length === fewest);
      const pick = light[Math.floor(rand() * light.length)];
      pool.splice(pool.indexOf(pick), 1);
      pick.committees.push(key);
      short--;
    }
  }
  // Post-holders always sit on their committee.
  for (const s of state.seats) if (s.role?.endsWith(`-${key}`) && !s.committees.includes(key)) s.committees.push(key);
  placeIdleBots(state.seats);
}

const TITLES = {
  speaker: 'Speaker', 'majority-leader': 'Majority Leader', 'minority-leader': 'Minority Leader',
};
const titleOf = (role) => TITLES[role] ?? (role?.startsWith('chair-') ? `${COMMITTEES[role.slice(6)]?.name ?? role} chair` : role?.startsWith('ranking-') ? `ranking member, ${COMMITTEES[role.slice(8)]?.name ?? role}` : role);

// Instructor: give a post to a seat (party leadership elections, filling a vacancy).
// The post's current holder, if any, becomes a rank-and-file member.
export function assignRole(state0, seatId, role, now = 0) {
  const state = clone(state0);
  const seat = seatOf(state, seatId);
  const valid = ['member', 'hardliner', 'frontliner', 'problem-solver', ...MAJ_ROLES, ...MIN_ROLES];
  if (!valid.includes(role)) throw new GameError('Unknown role');
  if (MAJ_ROLES.has(role) && seat.party !== state.majorityParty) throw new GameError('That post belongs to the majority party');
  if (MIN_ROLES.has(role) && seat.party === state.majorityParty) throw new GameError('That post belongs to the minority party');
  const unique = MAJ_ROLES.has(role) || MIN_ROLES.has(role);
  if (unique) {
    const current = state.seats.find((s) => s.role === role && s.id !== seatId);
    if (current) current.role = current.kind ?? 'member';
  }
  seat.role = role === 'member' ? seat.kind ?? 'member' : role;
  const committee = role.match(/^(?:chair|ranking)-(.+)$/)?.[1];
  if (committee && !seat.committees.includes(committee)) { seat.committees.push(committee); rebalanceCommittee(state, committee); }
  log(state, now, `${describe(state, seat)} assigned ${titleOf(role)}`);
  return state;
}

// ---------- Views ----------

// What a student (or the public chamber screen, seatId = null) may see.
export function viewFor(state, seatId) {
  const seats = state.seats.map((s) => {
    // Every member's ideology, loyalty, vulnerability and price (capital per step) are public.
    // Only the instructor sees the projected count (the whip count).
    const pub = { id: s.id, districtName: s.districtName, lean: s.lean, party: s.party, role: s.role, kind: s.kind ?? null, controller: s.controller, committees: s.committees, approval: s.approval, price: s.price, ideology: s.ideology, loyalty: s.loyalty, vulnerability: s.vulnerability };
    const st = s.studentId ? state.students[s.studentId] : null;
    if (st) pub.studentName = st.name;
    return pub;
  });
  const me = seatId ? state.seats.find((s) => s.id === seatId) : null;
  const myStudent = me?.studentId ? state.students[me.studentId] : null;
  return {
    cycle: state.cycle,
    phase: state.phase,
    phaseLabel: PHASE_LABELS[state.phase] ?? state.phase,
    rules: state.rules,
    adoptedReforms: state.adoptedReforms.map((id) => ({ id, label: REFORMS[id].label })),
    centralization: state.centralization,
    publicApproval: state.publicApproval,
    history: state.history,
    majorityParty: state.majorityParty,
    congress: state.congress ?? 1,
    floorSchedule: floorSchedule(state),
    caucus: state.caucus ? { open: !!state.caucus.open, voted: Object.keys(state.caucus.ballots ?? {}).length, results: state.caucus.results ?? null } : null,
    projects: state.projects ?? [],
    petitions: (state.petitions ?? []).map((p) => ({ ...p, needed: petitionNeeded(state, p), count: p.signers.length + p.botSigners.length, botCount: p.botSigners.length, botSigners: undefined })),
    elections: { held: electionsHeld(state), next: electionsHeld(state) < MAX_ELECTIONS ? electionType(state) : null, gameOver: !!state.gameOver },
    settings: { passThreshold: state.settings.passThreshold, overrideThreshold: state.settings.overrideThreshold, presidentParty: state.settings.presidentParty ?? (state.settings.presidentIdeal < 0 ? 'D' : 'R'), electionType: state.settings.electionType ?? 'midterm' },
    seats,
    bills: state.bills.map((b) => ({ ...b, effectiveCues: effectiveCues(state, b) })),
    votes: state.votes.map((v) => ({ ...v, result: v.status === 'closed' ? v.result : null })),
    events: state.events.filter((e) => !e.private || (seatId && e.targets?.includes(seatId))),
    deals: state.deals,
    amendments: state.amendments ?? [],
    funding: state.funding ?? { status: 'funded', deadlineCycle: null, shutdownSessions: 0, log: [] },
    senate: state.senate ? { majorityParty: state.senate.majorityParty, seats: state.senate.seats, filibuster: state.senate.filibuster, moodShift: senateShift(state) } : null,
    mood: { president: state.mood?.president ?? 45, majority: state.mood?.majority ?? 0, history: (state.mood?.history ?? []).slice(-12), count: (state.mood?.history ?? []).length, presidentParty: presidentParty(state) },
    // Statement text is public; scores are shown only to their authors.
    speeches: (state.speeches ?? []).map((x) => (x.seatId === seatId ? x : { ...x, quality: null })),
    me: me ? {
      seatId: me.id,
      name: myStudent?.name,
      weights: myStudent?.weights,
      capital: state.capital[me.id],
      score: state.scores[me.id],
      ideology: me.ideology,
      loyalty: me.loyalty,
      vulnerability: me.vulnerability,
      kind: me.kind ?? null,
      agenda: me.agenda ?? null,
      elections: myStudent?.elections ?? [],
      whipBills: whipBillsFor(state, me.id),
      caucusBallot: myStudent && state.caucus?.open ? state.caucus.ballots?.[myStudent.id] ?? null : null,
      caucusPosts: state.caucus?.open ? caucusPosts(state, me.party) : [],
      favors: Object.fromEntries(Object.entries(state.favors).map(([b, f]) => [b, f])),
      outcomes: state.lastWeek?.summaries?.[me.id] ?? null,
    } : null,
  };
}

// ---------- Whip count ----------

export const WHIP_ROLES = ['speaker', 'majority-leader', 'minority-leader']; // leaders whip the floor

// Who sees a bill's whip count: the three party leaders while it is headed for (or on) the
// floor, and the committee's chair and ranking member while it is in committee.
export function canWhip(state, seatId, bill) {
  const seat = seatOf(state, seatId);
  if (bill.stage === 'committee') return seat.role === `chair-${bill.committee}` || seat.role === `ranking-${bill.committee}`;
  if (['reported', 'floor', 'vetoed'].includes(bill.stage)) return WHIP_ROLES.includes(seat.role);
  return false;
}

// The bills a seat may whip right now.
export function whipBillsFor(state, seatId) {
  return state.bills.filter((b) => b.position !== null && b.position !== undefined && canWhip(state, seatId, b)).map((b) => b.id);
}

// Projected floor (or committee, while the bill is in committee) count for one bill.
// Students are listed as uncounted: only they know how they will vote.
export function whipCount(state, billId) {
  const bill = billOf(state, billId);
  if (bill.position === null || bill.position === undefined) return { billId, unscored: true };
  const inCommittee = bill.stage === 'committee';
  const cued = { ...bill, cues: effectiveCues(state, bill) };
  const ctx = ctxFor(state, { favors: state.favors[billId] ?? {}, speech: speechNudges(state, billId, inCommittee ? 'committee' : 'floor'), pressure: pressureOn(state, bill), ...(inCommittee ? { rules: { ...state.rules, cueSource: state.rules.committeeStaff === 'half' ? 'leader' : 'chair' } } : {}) });
  const pool = inCommittee ? state.seats.filter((s) => s.committees.includes(bill.committee)) : state.seats;
  const members = pool.map((seat) => {
    const base = { id: seat.id, districtName: seat.districtName, party: seat.party, lean: seat.lean, price: seat.price, ideology: seat.ideology, role: seat.role };
    if (seat.controller === 'student') {
      const st = state.students[seat.studentId];
      return { ...base, student: true, name: st?.name, role: seat.role, vote: 'student' };
    }
    const p = whipProjection(seat, cued, ctx);
    return { ...base, student: false, vote: p.vote, firm: p.firm, margin: p.margin, steps: p.steps, cost: p.cost, favors: (state.favors[billId] ?? {})[seat.id] ?? 0 };
  });
  const count = (v) => members.filter((m) => m.vote === v).length;
  const need = inCommittee ? Math.floor(pool.length / 2) + 1 : state.settings.passThreshold;
  const senate = state.senate ? senateOutcome(bill, state.senate, { shift: senateShift(state) }) : null;
  return {
    billId, stage: bill.stage, scope: inCommittee ? 'committee' : 'floor', need, senate,
    yes: count('yes'), no: count('no'), students: count('student'),
    leanYes: members.filter((m) => m.vote === 'yes' && !m.firm).length,
    gettable: members.filter((m) => m.vote === 'no' && m.steps <= 5).length,
    members,
  };
}

// Fenno score on a 0..100 scale per goal. Reelection = approval.
export function scoreFor(state, seatId) {
  const seat = seatOf(state, seatId);
  const st = seat.studentId ? state.students[seat.studentId] : null;
  if (st) return scoreForStudent(state, st.id);
  const w = { reelection: 4, policy: 3, influence: 3 };
  const g = { reelection: seat.approval, policy: state.scores[seatId].policy, influence: state.scores[seatId].influence };
  return { goals: g, weights: w, total: Math.round(g.reelection * w.reelection + g.policy * w.policy + g.influence * w.influence) };
}

// A student's score, seated or not. After the midterm, a win adds ELECTION_BONUS to the
// reelection goal; a loss sets it to election-day approval minus ELECTION_BONUS.
export function scoreForStudent(state, studentId) {
  const st = state.students[studentId];
  if (!st) throw new GameError('No such student', 404);
  const w = st.weights ?? { reelection: 4, policy: 3, influence: 3 };
  let g;
  const results = st.elections ?? (st.election ? [st.election] : []);
  const bonus = results.reduce((t, e) => t + (e.won ? ELECTION_BONUS : -ELECTION_BONUS), 0);
  if (st.seatId) {
    const seat = seatOf(state, st.seatId);
    g = { reelection: clamp(seat.approval + bonus, 0, 100), policy: state.scores[seat.id].policy, influence: state.scores[seat.id].influence };
  } else if (st.final) {
    g = { reelection: clamp(st.final.approval + bonus, 0, 100), policy: st.final.scores.policy, influence: st.final.scores.influence };
  } else {
    g = { reelection: 0, policy: 0, influence: 0 };
  }
  return { goals: g, weights: w, total: Math.round(g.reelection * w.reelection + g.policy * w.policy + g.influence * w.influence), election: st.election ?? null, elections: results };
}

export function finalScoresCsv(state) {
  const rows = [['name', 'party', 'role', 'district', 'weights', 'reelection', 'policy', 'influence', 'total', 'elections']];
  for (const st of Object.values(state.students)) {
    const sc = scoreForStudent(state, st.id);
    const seat = st.seatId ? state.seats.find((s) => s.id === st.seatId) : null;
    const e = st.election;
    rows.push([
      `"${st.name.replace(/"/g, '""')}"`, seat?.party ?? e?.party ?? '', seat?.role ?? e?.role ?? '', seat?.districtName ?? e?.districtName ?? '',
      st.weights ? `${st.weights.reelection}-${st.weights.policy}-${st.weights.influence}` : 'not set',
      sc.goals.reelection, sc.goals.policy, sc.goals.influence, sc.total,
      (st.elections ?? (e ? [e] : [])).map((x) => (x.won ? 'won' : 'lost')).join(' / ') || 'not held',
    ]);
  }
  return rows.map((r) => r.join(',')).join('\n');
}

// Roll-call matrix: one row per seat, one column per closed floor/override vote.
export function rollCallCsv(state) {
  const votes = state.votes.filter((v) => v.status === 'closed' && ['floor', 'override', 'amendment'].includes(v.kind) && !v.members);
  const code = { yes: 1, no: 6, present: 7, 'not-voting': 9 }; // NOMINATE-style codes
  const header = ['seat', 'district', 'party', 'controller', ...votes.map((v) => `${v.id}_${v.billId}_${v.kind}`)];
  const rows = state.seats.map((s) => [s.id, s.districtName, s.party, s.controller, ...votes.map((v) => code[v.result.ballots[s.id]] ?? 9)]);
  return [header, ...rows].map((r) => r.join(',')).join('\n');
}
