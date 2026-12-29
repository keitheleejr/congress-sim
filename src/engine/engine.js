// Congress Sim engine.
// Pure functions shared by the Netlify Functions (server) and the browser.
// No network, no storage, no clock: same inputs always give the same outputs.

// ---------- Settings ----------

export const DEFAULT_SETTINGS = {
  seats: 100,
  majorityParty: 'R',
  majoritySeats: 54,
  passThreshold: 51, // yes votes needed on the floor
  overrideThreshold: 67, // yes votes needed to override a veto
  senatePivots: [-0.35, 0.35], // filibuster pivots on the -1..+1 scale
  presidentIdeal: 0.3, // the simulated President's ideal point (+0.3 Republican, -0.3 Democrat)
  vetoDistance: 0.6, // President vetoes bills farther than this from the ideal
  shock: 0.05, // size of the random shock in each bot vote
  favorUnit: 0.1, // utility one "step" of whip spending buys
  projectBonus: 0.15, // utility of a district project in the bill
  districtWeight: 1.0, // how strongly district risk bites, scaled by vulnerability
};

// Starting rules: committee government, about 1970.
export const STARTING_RULES = {
  cueSource: 'chair', // 'chair' (committee government) or 'leader' (party government)
  chairSelection: 'seniority', // 'seniority' | 'caucus'
  chairTermLimits: false,
  speakerControlsRules: false,
  defaultRule: 'open', // 'open' | 'structured' | 'closed'
  leadershipBypass: false,
  committeeStaff: 'full', // 'full' | 'half'
  earmarks: true,
  dischargeThreshold: 51, // signatures to pull a bill out of committee: a majority of the House, like the real 218 of 435
  motionToVacate: 'majority-caucus', // who can force a vote to remove the Speaker: 'one-member' | 'nine-members' | 'majority-caucus'
};

// ---------- Small helpers ----------

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const round2 = (x) => Math.round(x * 100) / 100;

// Normal draw from a uniform source (Box-Muller).
function normal(rand, sd = 1) {
  const u = Math.max(rand(), 1e-9);
  const v = rand();
  return sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// District lean (points, + = Republican) to a position on the -1..+1 scale.
export const leanToIdeal = (lean) => clamp(lean / 40, -1, 1);

// ---------- Districts ----------

// Synthetic districts whose safe/lean/toss-up mix roughly matches the House.
// Replace with real data via districtsFromRows() once a sample is chosen.
export function syntheticDistricts(n, seed, tilt = 2) {
  const rand = mulberry32(seed);
  const leans = [];
  for (let i = 0; i < n; i++) {
    // Two-humped distribution: most seats safe, a thin band of toss-ups.
    const side = rand() < 0.5 ? -1 : 1;
    const lean = tilt + side * (3 + Math.abs(normal(rand, 13))) + normal(rand, 2.5);
    leans.push(Math.round(clamp(lean, -40, 40)));
  }
  leans.sort((a, b) => a - b);
  return leans.map((lean, i) => ({
    id: `D${String(i + 1).padStart(3, '0')}`,
    name: `District ${i + 1}`,
    lean,
    region: null,
  }));
}

// rows: [{ district: 'GA-08', lean: 16, region: 'South' }, ...]
export function districtsFromRows(rows) {
  return [...rows]
    .map((r) => ({ id: r.district, name: r.district, lean: Number(r.lean), region: r.region ?? null }))
    .sort((a, b) => a.lean - b.lean);
}

// ---------- Roles ----------

// Every role seat, in the order students fill them. A class of N students takes the first N;
// the rest stay with bots (a bot Speaker or chair gives no cues). Up to 30 students.
// Leadership and committee posts. Bots hold them by default, with automatic cues; the
// instructor can override any cue or hand a post to a student later (assignRole).
// The eleven committees in the game. Rules hears no bills: its chair sets the rule each
// reported bill gets on the floor. Appropriations also does the budget; Armed Services and
// Foreign Affairs folds in Veterans' Affairs.
export const COMMITTEES = {
  agriculture: { name: 'Agriculture', size: 11 },
  appropriations: { name: 'Appropriations', size: 11 },
  'armed-services': { name: 'Armed Services and Foreign Affairs', size: 11 },
  'education-workforce': { name: 'Education and Workforce', size: 11 },
  'energy-commerce': { name: 'Energy and Commerce', size: 11 },
  'homeland-security': { name: 'Homeland Security', size: 11 },
  rules: { name: 'Rules', size: 11, noBills: true },
  science: { name: 'Science, Space, and Technology', size: 11 },
  'small-business': { name: 'Small Business', size: 11 },
  transportation: { name: 'Transportation and Infrastructure', size: 11 },
  'ways-and-means': { name: 'Ways and Means', size: 11 },
};
export const BILL_COMMITTEES = Object.keys(COMMITTEES).filter((k) => !COMMITTEES[k].noBills);

// Leadership and committee posts: 3 leaders plus a chair and ranking member for each
// committee, 25 in all. Bots hold them to start; the instructor hands them to students.
export const POSTS = [
  { role: 'speaker', party: 'maj', pick: 'safe' },
  { role: 'majority-leader', party: 'maj', pick: 'safe' },
  { role: 'minority-leader', party: 'min', pick: 'safe' },
  ...Object.keys(COMMITTEES).flatMap((c) => [
    { role: `chair-${c}`, party: 'maj', pick: 'safe', committee: c },
    { role: `ranking-${c}`, party: 'min', pick: 'safe', committee: c },
  ]),
];

// Student seats, in the order students fill them. Parties alternate, so a class splits
// evenly with any extra student in the majority; newGame shuffles the roster first. The
// seat's kind (frontliner, hardliner, ...) stays with it when a student takes a post.
const STUDENT_KINDS = [
  ['frontliner', 'maj', 'vulnerable'], ['frontliner', 'min', 'vulnerable'],
  ['hardliner', 'maj', 'extreme'], ['hardliner', 'min', 'extreme'],
  ['problem-solver', 'maj', 'moderate'], ['problem-solver', 'min', 'moderate'],
  ['member', 'maj', 'safe'], ['member', 'min', 'safe'],
  ['frontliner', 'maj', 'vulnerable'], ['frontliner', 'min', 'vulnerable'],
  ['hardliner', 'maj', 'extreme'], ['member', 'min', 'safe'],
  ['member', 'maj', 'safe'], ['hardliner', 'min', 'extreme'],
  ['problem-solver', 'maj', 'moderate'], ['member', 'min', 'safe'],
  ['member', 'maj', 'safe'], ['problem-solver', 'min', 'moderate'],
  ['frontliner', 'maj', 'vulnerable'], ['frontliner', 'min', 'vulnerable'],
  ['member', 'maj', 'safe'], ['member', 'min', 'safe'],
  ['hardliner', 'maj', 'extreme'], ['member', 'min', 'safe'],
  ['member', 'maj', 'safe'], ['member', 'min', 'safe'],
  ['member', 'maj', 'safe'], ['member', 'min', 'safe'],
  ['member', 'maj', 'safe'], ['member', 'min', 'safe'],
];
export const ROLE_ORDER = STUDENT_KINDS.map(([role, party, pick]) => ({ role, party, pick, student: true }));
export const MAX_STUDENTS = ROLE_ORDER.length;
export const DEFAULT_ROLES = ROLE_ORDER; // kept for older imports

// The majority's seats on a committee: its share of the House, and a lopsided ratio on Rules.
export function committeeMajority(size, share, key) {
  return Math.min(size - 1, Math.ceil(size * share) + (key === 'rules' ? 2 : 0));
}

// ---------- Chamber ----------

export function generateChamber({ seed = 2027, settings = DEFAULT_SETTINGS, roles = ROLE_ORDER, posts = POSTS, districts } = {}) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const rand = mulberry32(seed);
  // The district map leans slightly toward whichever party holds the majority.
  const ds = districts ?? syntheticDistricts(s.seats, seed + 1, s.majorityParty === 'D' ? -2 : 2);
  if (ds.length !== s.seats) throw new Error(`Need ${s.seats} districts, got ${ds.length}`);
  const maj = s.majorityParty;
  const min = maj === 'R' ? 'D' : 'R';

  // The most Republican districts go to Republicans, so the majority size is exact.
  const rSeats = maj === 'R' ? s.majoritySeats : s.seats - s.majoritySeats;
  const seats = ds.map((d, i) => {
    const party = i >= s.seats - rSeats ? 'R' : 'D';
    const partyPull = party === 'R' ? 0.25 : -0.25;
    const ideology = round2(clamp(leanToIdeal(d.lean) * 0.75 + partyPull + normal(rand, 0.08), -1, 1));
    const margin = party === 'R' ? d.lean : -d.lean; // how safe the seat is for its party
    const vulnerability = round2(clamp(1 - Math.max(margin, 0) / 15, 0, 1));
    const loyalty = round2(clamp(0.55 + 0.3 * (1 - vulnerability) + normal(rand, 0.06), 0.3, 0.95));
    const price = 2 + Math.round(4 * loyalty + 2 * (1 - vulnerability));
    return {
      id: `S${String(i + 1).padStart(3, '0')}`,
      district: d.id,
      districtName: d.name,
      lean: d.lean,
      region: d.region,
      party,
      ideology,
      loyalty,
      vulnerability,
      price,
      approval: vulnerability > 0.6 ? 50 : 60,
      controller: 'bot', // 'bot' | 'student' | 'autopilot'
      studentId: null,
      role: null,
      committees: [],
    };
  });

  // Assign posts (bots) first, then student seats in order.
  const taken = new Set();
  let order = 0;
  for (const r of [...posts, ...roles]) {
    const party = r.party === 'maj' ? maj : min;
    const pool = seats.filter((x) => x.party === party && !taken.has(x.id));
    if (!pool.length) throw new Error(`No ${party} seat left for ${r.role}`);
    const sign = party === 'R' ? 1 : -1;
    const safety = (x) => sign * x.lean;
    let pickFrom;
    if (r.pick === 'vulnerable') pickFrom = [...pool].sort((a, b) => b.vulnerability - a.vulnerability);
    else if (r.pick === 'extreme') pickFrom = [...pool].sort((a, b) => sign * b.ideology - sign * a.ideology);
    else if (r.pick === 'moderate') pickFrom = [...pool].sort((a, b) => Math.abs(a.ideology) - Math.abs(b.ideology));
    else {
      // Safe but not the most extreme seats: skip the top fifth by safety.
      const bySafety = [...pool].sort((a, b) => safety(b) - safety(a));
      const safe = bySafety.filter((x) => x.vulnerability < 0.2);
      const from = safe.length >= 6 ? safe : bySafety;
      pickFrom = from.slice(Math.floor(from.length / 5));
    }
    const seat = r.pick === 'safe' ? pickFrom[Math.floor(rand() * pickFrom.length)] : pickFrom[0];
    taken.add(seat.id);
    seat.role = r.role;
    if (r.student) seat.kind = r.role; // frontliner, hardliner, problem-solver or member
    seat.roleOrder = r.student ? order++ : null; // students fill student seats in this order
    // Posts sit on their committee. Student seats start with none: the instructor assigns them.
    if (r.committee) seat.committees.push(r.committee);
  }

  // Fill committees to their party ratio with bots, spreading bots across committees.
  for (const [key, c] of Object.entries(COMMITTEES)) {
    const majCount = committeeMajority(c.size, s.majoritySeats / s.seats, key);
    const members = seats.filter((x) => x.committees.includes(key));
    const need = { [maj]: majCount, [min]: c.size - majCount };
    for (const m of members) need[m.party]--;
    for (const party of [maj, min]) {
      const pool = seats.filter((x) => x.party === party && !x.committees.includes(key));
      for (let k = 0; k < need[party] && pool.length; k++) {
        const fewest = Math.min(...pool.map((x) => x.committees.length));
        const light = pool.filter((x) => x.committees.length === fewest);
        const pick = light[Math.floor(rand() * light.length)];
        pool.splice(pool.indexOf(pick), 1);
        pick.committees.push(key);
      }
    }
  }

  placeIdleBots(seats);
  return { seats, settings: s, rules: { ...STARTING_RULES }, majorityParty: maj, minorityParty: min };
}

// Every bot sits on at least one committee: a bot left without one joins the smallest
// committee that hears bills (a committee may run a seat or two over its size).
export function placeIdleBots(seats) {
  const size = (k) => seats.filter((x) => x.committees.includes(k)).length;
  for (const x of seats) {
    if (x.studentId || x.committees.length) continue;
    const k = BILL_COMMITTEES.reduce((a, b) => (size(b) < size(a) ? b : a));
    x.committees.push(k);
  }
}

// ---------- Voting ----------

// cues for a bill: values -1 (oppose), 0 (silent), +1 (support)
// { chair: { R, D }, leader: { R, D } } where chair.min is the ranking member's cue.
export function cueFor(seat, bill, rules) {
  const src = rules.cueSource === 'leader' ? bill.cues?.leader : bill.cues?.chair;
  return src?.[seat.party] ?? 0;
}

// Utility terms for one member on one bill. Exposed so the dashboard can explain a vote.
export function voteUtility(seat, bill, ctx) {
  const s = { ...DEFAULT_SETTINGS, ...ctx.settings };
  const rules = ctx.rules ?? STARTING_RULES;
  const b = bill.position;
  const q = bill.statusQuo ?? 0;
  const x = seat.ideology;
  const d = leanToIdeal(seat.lean);
  const cue = ctx.cueOverride ?? cueFor(seat, bill, rules);
  const favors = (ctx.favors?.[seat.id] ?? 0) * s.favorUnit;
  const project = rules.earmarks && bill.projects?.includes(seat.id) ? s.projectBonus : 0;
  // District risk: positive when yes moves policy away from what the district wants.
  const districtRisk = Math.abs(b - d) - Math.abs(q - d);
  const shockRand = mulberry32(hashString(`${ctx.voteId ?? bill.id}:${seat.id}`));
  const shock = (shockRand() * 2 - 1) * s.shock;
  const speech = ctx.speech?.[seat.id] ?? 0; // persuasion from scored speeches (see speechEffects)
  const pressure = ctx.pressure?.[seat.id] ?? 0; // pressure from events (public outcry, demands)
  const uYes = -Math.abs(b - x) + seat.loyalty * cue + favors + project + speech + pressure - seat.vulnerability * s.districtWeight * districtRisk + shock;
  const uNo = -Math.abs(q - x);
  return { uYes, uNo, terms: { distance: -Math.abs(b - x), cue: seat.loyalty * cue, favors, project, speech, pressure, districtRisk: -seat.vulnerability * s.districtWeight * districtRisk, shock, statusQuo: uNo } };
}

export function botVote(seat, bill, ctx) {
  const { uYes, uNo } = voteUtility(seat, bill, ctx);
  return uYes > uNo ? 'yes' : 'no';
}

// Whip projection for one member: the lean without the random shock (so it can miss by a
// few votes on the night), and how many favor steps it would take to bring a no to yes.
export function whipProjection(seat, bill, ctx) {
  const s = { ...DEFAULT_SETTINGS, ...ctx.settings };
  const { uYes, uNo, terms } = voteUtility(seat, bill, { ...ctx, settings: { ...s, shock: 0 } });
  const margin = uYes - uNo;
  const vote = margin > 0 ? 'yes' : 'no';
  const firm = Math.abs(margin) > 0.25;
  const steps = vote === 'no' ? Math.ceil((-margin + 0.01) / s.favorUnit) : 0;
  return { vote, margin: Math.round(margin * 100) / 100, firm, steps, cost: steps * seat.price, terms };
}

// ballots: { [seatId]: 'yes' | 'no' | 'present' } from students. Students who have not
// voted when the vote closes are counted as not voting, unless their seat is on autopilot.
export function tallyVote(seats, bill, ctx, ballots = {}, { members } = {}) {
  const voters = members ? seats.filter((x) => members.includes(x.id)) : seats;
  const result = { yes: 0, no: 0, present: 0, notVoting: 0, byParty: {}, ballots: {} };
  for (const seat of voters) {
    let v;
    if (seat.controller === 'student') v = ballots[seat.id] ?? 'not-voting';
    else v = botVote(seat, bill, ctx); // bots and autopilot seats
    result.ballots[seat.id] = v;
    const key = v === 'not-voting' ? 'notVoting' : v;
    result[key]++;
    result.byParty[seat.party] ??= { yes: 0, no: 0, present: 0, notVoting: 0 };
    result.byParty[seat.party][key]++;
  }
  return result;
}

export function floorPasses(tally, settings = DEFAULT_SETTINGS) {
  return tally.yes >= settings.passThreshold && tally.yes > tally.no;
}

// Committee markup: simple majority of members voting, bots cue off the chair.
export function committeeVote(chamber, bill, ctx, ballots = {}) {
  const members = chamber.seats.filter((x) => x.committees.includes(bill.committee)).map((x) => x.id);
  // Markup follows the chair, unless committees have lost their staff to the leadership.
  const cueSource = ctx.rules?.committeeStaff === 'half' ? 'leader' : 'chair';
  const tally = tallyVote(chamber.seats, bill, { ...ctx, rules: { ...ctx.rules, cueSource } }, ballots, { members });
  return { ...tally, members, reported: tally.yes > tally.no };
}

// ---------- Speeches ----------

// A scored speech nudges bot votes the way the speaker argued. Quality 1 does nothing;
// 5 is the most persuasive. Members of the speaker's party feel it fully, the other party
// less, and the total any one member feels on a bill is capped.
export const SPEECH_WEIGHT = [0, 0, 0.03, 0.06, 0.09, 0.12]; // by quality 0..5
export const SPEECH_CROSS_PARTY = 0.4;
export const SPEECH_CAP = 0.25;

// speeches: [{ seatParty, stance: +1 | -1, quality }]; returns { [seatId]: utility }
export function speechEffects(seats, speeches) {
  const out = {};
  if (!speeches.length) return out;
  for (const seat of seats) {
    let total = 0;
    for (const sp of speeches) {
      const w = SPEECH_WEIGHT[sp.quality] ?? 0;
      total += sp.stance * w * (sp.party === seat.party ? 1 : SPEECH_CROSS_PARTY);
    }
    out[seat.id] = clamp(total, -SPEECH_CAP, SPEECH_CAP);
  }
  return out;
}

// ---------- Senate and President ----------

export function senateCheck(bill, settings = DEFAULT_SETTINGS) {
  const [lo, hi] = settings.senatePivots;
  const b = bill.position;
  if (b >= lo && b <= hi) return { outcome: 'passed', position: b };
  return { outcome: 'amended', position: round2(clamp(b, lo, hi)) };
}

// ---------- The Senate ----------

// 100 senators on the -1..+1 scale. Each party clusters around +/-0.45, with a handful of
// moderates; the majority party holds `majoritySeats`.
export function generateSenate({ seed = 7, majorityParty = 'R', majoritySeats = 53, filibuster = true } = {}) {
  const rand = mulberry32(seed);
  const maj = majorityParty;
  const min = maj === 'R' ? 'D' : 'R';
  const n = { [maj]: clamp(Math.floor(majoritySeats), 50, 80), [min]: 0 };
  n[min] = 100 - n[maj];
  const members = [];
  for (const party of ['R', 'D']) {
    const sign = party === 'R' ? 1 : -1;
    for (let i = 0; i < n[party]; i++) {
      const moderate = i < 4; // a few senators from the other party's states
      const center = moderate ? 0.12 : 0.45;
      members.push({ party, ideology: round2(clamp(sign * (center + normal(rand, moderate ? 0.06 : 0.13)), -1, 1)) });
    }
  }
  members.sort((a, b) => a.ideology - b.ideology);
  // 50-50: the Vice President breaks ties, so the President's party organizes it (set by caller).
  return { majorityParty: maj, seats: { R: n.R, D: n.D }, filibuster: !!filibuster, members };
}

const senateMedian = (senate, party) => {
  const xs = senate.members.filter((m) => !party || m.party === party).map((m) => m.ideology);
  return xs.length ? xs[Math.floor(xs.length / 2)] : 0;
};

export const SENATE = { blockBand: 0.08 }; // the majority leader blocks bills that move policy this far from the majority

// The range of positions the Senate will pass, from the senators themselves.
//   filibuster on   between the 41st and 60th senators (60 votes from either side)
//   filibuster off  between the median senator and the majority party's median
//   shift           the national mood nudges the whole range left or right (see senateMoodShift)
export function senateWindow(senate, shift = 0) {
  const xs = senate.members.map((m) => m.ideology);
  if (senate.filibuster) return [xs[40] + shift, xs[59] + shift];
  const med = xs[50];
  const party = senateMedian(senate, senate.majorityParty);
  return [Math.min(med, party) + shift, Math.max(med, party) + shift];
}

// Senators answer to the same voters. The mood leans the Senate toward the party it favors:
// rLean is the Republican edge in points (half the generic-ballot lead plus a fifth of the
// President's approval above or below 50, credited to the President's party). Each point
// moves the Senate MOOD_PER_POINT on the ideology scale, capped at MOOD_SHIFT_CAP.
export const SENATE_MOOD = { perPoint: 0.008, cap: 0.06 };
export function senateMoodShift({ genericLead = 0, houseMajority = 'R', approval = 50, presidentParty = 'R' } = {}) {
  const rLean = (houseMajority === 'R' ? genericLead : -genericLead) / 2 + (presidentParty === 'R' ? 1 : -1) * (approval - 50) / 5;
  return round2(clamp(rLean * SENATE_MOOD.perPoint, -SENATE_MOOD.cap, SENATE_MOOD.cap));
}

// How the Senate handles a House-passed bill.
//   passed   it sits inside the window (a clean CR always does)
//   amended  the Senate moves it to the nearest edge of the window
//   blocked  the Senate majority leader won't bring it up: it moves policy away from the majority
export function senateOutcome(bill, senate, { shift = 0 } = {}) {
  const b = bill.position;
  const q = bill.statusQuo ?? 0;
  const [lo, hi] = senateWindow(senate, shift);
  const cleanCr = bill.kind === 'cr' && Math.abs(b - q) < 0.005;
  let position = b;
  let outcome = 'passed';
  if (!cleanCr && (b < lo || b > hi)) {
    const edge = b < lo ? lo : hi;
    if (Math.sign(b - q) !== Math.sign(edge - q)) outcome = 'blocked'; // heads away from anything the Senate would pass
    else if (Math.abs(b - edge) < Math.abs(q - edge) && Math.abs(b - q) < Math.abs(edge - q)) outcome = 'passed'; // a partial step toward the window
    else { position = round2(edge); outcome = 'amended'; } // too far: cut back to the window's edge
  }
  const leader = senateMedian(senate, senate.majorityParty) + shift;
  if (outcome !== 'blocked' && Math.abs(position - leader) - Math.abs(q - leader) > SENATE.blockBand) outcome = 'blocked';
  return { outcome, position: outcome === 'blocked' ? b : position, window: [round2(lo), round2(hi)], needed: senate.filibuster ? 60 : 51, shift };
}

// A veto override needs two-thirds: the bill must sit between the 34th and 67th senators.
export function senateOverride(bill, senate) {
  const xs = senate.members.map((m) => m.ideology);
  const passed = bill.position >= xs[33] && bill.position <= xs[66];
  return { passed, window: [round2(xs[33]), round2(xs[66])] };
}

export function presidentCheck(bill, settings = DEFAULT_SETTINGS) {
  const dist = Math.abs(bill.position - settings.presidentIdeal);
  return dist > settings.vetoDistance ? 'veto' : 'sign';
}

export function overridePasses(tally, settings = DEFAULT_SETTINGS) {
  return tally.yes >= settings.overrideThreshold;
}

// ---------- Scoring ----------

// How a recorded vote moves district approval. visibility: 1 (routine) to 3 (headline vote).
export function approvalChange(seat, bill, vote, visibility = 1) {
  if (vote !== 'yes' && vote !== 'no') return 0;
  const d = leanToIdeal(seat.lean);
  const q = bill.statusQuo ?? 0;
  const districtWantsYes = Math.abs(bill.position - d) < Math.abs(q - d);
  const matched = (vote === 'yes') === districtWantsYes;
  const v = clamp(visibility, 1, 3);
  return matched ? v : -(1 + Math.round(v * 4 / 3));
}

// Weighted Fenno score. weights sum to 10, each goal scored 0..100.
export function fennoScore({ reelection, policy, influence }, weights) {
  return Math.round(reelection * weights.reelection + policy * weights.policy + influence * weights.influence);
}

// Capital each cycle, by post. Chairs and leaders get more to work with.
export const CAPITAL_PER_CYCLE = { speaker: 10, 'majority-leader': 8, 'minority-leader': 8, chair: 8, ranking: 7, default: 6 };
export function capitalFor(role) {
  if (CAPITAL_PER_CYCLE[role]) return CAPITAL_PER_CYCLE[role];
  if (role?.startsWith('chair-')) return CAPITAL_PER_CYCLE.chair;
  if (role?.startsWith('ranking-')) return CAPITAL_PER_CYCLE.ranking;
  return CAPITAL_PER_CYCLE.default;
}

// ---------- Rules regimes ----------

// Each reform's effect on the rules object. The engine reads only the rules object,
// so a reform changes behavior from the next vote on.
export const REFORMS = {
  'caucus-chairs': { label: 'Party caucuses elect leaders, chairs and ranking members (from the next Congress)', apply: (r) => ({ ...r, chairSelection: 'caucus' }), centralization: 10 },
  'chair-term-limits': { label: 'Term limits: no one keeps the same gavel in the next Congress', apply: (r) => ({ ...r, chairTermLimits: true }), centralization: 5 },
  'speaker-names-rules': { label: 'Speaker controls the Rules Committee (leaders choose each bill\'s rule)', apply: (r) => ({ ...r, speakerControlsRules: true, cueSource: 'leader' }), centralization: 20 },
  'closed-rules-default': { label: 'Closed or structured rules by default', apply: (r) => ({ ...r, defaultRule: 'structured' }), centralization: 15 },
  'open-rules-default': { label: 'Open rules by default', apply: (r) => ({ ...r, defaultRule: 'open' }), centralization: -15 },
  'leadership-bypass': { label: 'Leadership may bypass committee', apply: (r) => ({ ...r, leadershipBypass: true, cueSource: 'leader' }), centralization: 20 },
  // Without their own staff, committees lean on party leaders: members take cues from the
  // Speaker and the Minority Leader, even in markup.
  'cut-committee-staff': { label: 'Cut committee staff by half (members follow party leaders, even in markup)', apply: (r) => ({ ...r, committeeStaff: 'half', cueSource: 'leader' }), centralization: 10 },
  'restore-committee-staff': { label: 'Restore committee staff', apply: (r) => ({ ...r, committeeStaff: 'full', cueSource: r.speakerControlsRules || r.leadershipBypass ? 'leader' : 'chair' }), centralization: -10 },
  'ban-earmarks': { label: 'Ban earmarks', apply: (r) => ({ ...r, earmarks: false }), centralization: 5 },
  'restore-earmarks': { label: 'Restore earmarks', apply: (r) => ({ ...r, earmarks: true }), centralization: -5 },
  'discharge-easier': { label: 'Discharge petition at a simple majority (51 signatures)', apply: (r) => ({ ...r, dischargeThreshold: 51 }), centralization: -10 },
  'discharge-harder': { label: 'Discharge petition at 60 signatures', apply: (r) => ({ ...r, dischargeThreshold: 60 }), centralization: 10 },
  'vacate-one-member': { label: 'Motion to vacate: any one member', apply: (r) => ({ ...r, motionToVacate: 'one-member' }), centralization: -10 },
  'vacate-nine-members': { label: 'Motion to vacate: nine members of the majority', apply: (r) => ({ ...r, motionToVacate: 'nine-members' }), centralization: -5 },
  'vacate-caucus': { label: 'Motion to vacate: only with the majority caucus', apply: (r) => ({ ...r, motionToVacate: 'majority-caucus' }), centralization: 10 },
};

export const BASE_CENTRALIZATION = 20;

export function applyReform(rules, reformId) {
  const reform = REFORMS[reformId];
  if (!reform) throw new Error(`Unknown reform: ${reformId}`);
  return reform.apply(rules);
}

export function centralizationIndex(adoptedReformIds) {
  const total = adoptedReformIds.reduce((sum, id) => sum + (REFORMS[id]?.centralization ?? 0), BASE_CENTRALIZATION);
  return clamp(total, 0, 100);
}

// ---------- Midterm ----------

// Win probability from approval, district lean and a national swing (+ helps majority).
export function winProbability(seat, swingToMajority, majorityParty) {
  const sign = seat.party === 'R' ? 1 : -1;
  const partySwing = seat.party === majorityParty ? swingToMajority : -swingToMajority;
  const z = 0.8 + (seat.approval - 50) / 10 + (sign * seat.lean) / 5 + partySwing / 4; // 0.8 = incumbency
  return 1 / (1 + Math.exp(-z));
}

export function runMidterm(chamber, { swingToMajority = -2, seed = 9 } = {}) {
  const rand = mulberry32(seed);
  const results = [];
  const seats = chamber.seats.map((seat) => {
    const p = winProbability(seat, swingToMajority, chamber.majorityParty);
    const won = rand() < p;
    results.push({ seat: seat.id, party: seat.party, controller: seat.controller, p: round2(p), won });
    if (won) return seat;
    const party = seat.party === 'R' ? 'D' : 'R';
    const partyPull = party === 'R' ? 0.25 : -0.25;
    return {
      ...seat,
      party,
      ideology: round2(clamp(leanToIdeal(seat.lean) * 0.75 + partyPull, -1, 1)),
      approval: 55,
      controller: 'bot',
      studentId: null,
      role: null,
      formerStudentId: seat.studentId,
      formerRole: seat.role,
      committees: [],
    };
  });
  const counts = seats.reduce((c, x) => ((c[x.party] = (c[x.party] ?? 0) + 1), c), {});
  // In a 50-50 tie the sitting majority keeps control.
  const majorityParty = (counts.R ?? 0) > (counts.D ?? 0) ? 'R' : (counts.D ?? 0) > (counts.R ?? 0) ? 'D' : chamber.majorityParty;
  return { chamber: { ...chamber, seats, majorityParty, minorityParty: majorityParty === 'R' ? 'D' : 'R' }, results, counts };
}
