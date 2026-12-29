// The event deck: ready-made cards the instructor releases with one click.
// National cards move the whole chamber (public approval, party approval, pressure on a
// committee's bills). Targeted cards hit specific seats, always including at least one
// student. All scenarios are fictional and written for class.
//
// target:
//   { type: 'all' }                                  national news, no seat targets
//   { type: 'random', count, students }              count seats, at least `students` students
//   { type: 'lean', party, min }                     districts leaning `party` by at least `min`
//   { type: 'frontliners' }                          vulnerability >= 0.6
//   { type: 'hardliners', bots }                     hardliner seats plus the `bots` most extreme majority bots
//   { type: 'committee', committee }
// when: 'any' | 'deadline' (a funding deadline is set) | 'shutdown' (government is shut down)

import { mulberry32, hashString } from '../engine/engine.js';

const BASE_DECK = [
  // ---------- National ----------
  {
    id: 'strike-cuba', scope: 'national', title: 'The President orders strikes on targets in Cuba',
    text: 'Overnight strikes hit military sites in Cuba. The White House cites an imminent threat; critics say Congress was never consulted. Calls for a war powers vote grow.',
    target: { type: 'all' }, publicApproval: -2, pressure: { committee: 'armed-services', amount: 0.1 },
    prompt: 'Does the House authorize, restrain, or stay silent? Someone may want to introduce a war powers resolution.',
  },
  {
    id: 'iran-outcry', scope: 'national', title: 'Public outcry over the Iran crisis',
    text: 'Protests spread after a week of escalation with Iran. Polls show most voters want Congress to weigh in, but they split on which way.',
    target: { type: 'all' }, publicApproval: -3, pressure: { committee: 'armed-services', amount: 0.1 },
    prompt: 'Members feel pressure to act on Foreign Affairs bills this cycle. Which direction will the House move?',
  },
  {
    id: 'china-retaliation', scope: 'national', title: 'China retaliates with tariffs on U.S. farm goods',
    text: 'Beijing announces 25 percent tariffs on American soybeans, cotton and pork. Farm-state members scramble.',
    target: { type: 'all' }, publicApproval: -1, pressure: { committee: 'agriculture', amount: 0.12 },
    prompt: 'Agriculture bills get a push this cycle. Relief payments, tariff rollbacks, or new trade deals?',
  },
  {
    id: 'markets-tumble', scope: 'national', title: 'Markets tumble as the tariff war widens',
    text: 'Stocks fall for a fifth straight day. Voters blame whoever is in charge.',
    target: { type: 'all' }, publicApproval: -4,
    pressure: { committee: 'ways-and-means', amount: 0.05 },
    prompt: 'The majority takes the hit. Does leadership change course?',
  },
  {
    id: 'court-tariffs', scope: 'national', title: 'Court strikes down the emergency tariffs',
    text: 'A federal appeals court rules the President exceeded his emergency trade powers. Unless Congress acts, the tariffs end in 30 days.',
    target: { type: 'all' }, statusQuo: { committee: 'ways-and-means', shift: -0.15 },
    prompt: 'The status quo on trade just moved left. Should Congress write the tariffs into law, or let them lapse?',
  },
  {
    id: 'record-low', scope: 'national', title: 'Congressional approval hits a record low',
    text: 'A new poll puts approval of Congress at 14 percent. Late-night hosts have material for a week.',
    target: { type: 'all' }, publicApproval: -5,
    prompt: 'Is this gridlock or drift? Who gets the blame, and does anyone change behavior?',
  },
  {
    id: 'farm-coalition', scope: 'national', title: 'Bipartisan farm coalition demands action',
    text: 'Forty farm groups sign a letter asking Congress to pass tariff relief before planting season.',
    target: { type: 'all' }, pressure: { committee: 'agriculture', amount: 0.08 },
    prompt: 'Cross-party pressure on Agriculture bills. Who claims credit?',
  },
  {
    id: 'prices-rise', scope: 'national', title: 'Prices jump on imported goods',
    text: 'The monthly inflation report shows prices on imported goods up sharply. Grocery and hardware bills lead the news.',
    target: { type: 'all' }, publicApproval: -2,
    prompt: 'Who owns the price increases: the President, the majority, or the tariff policy itself?',
  },
  {
    id: 'ally-aid', scope: 'national', title: 'An ally requests emergency military aid',
    text: 'A treaty ally asks for an emergency aid package after border clashes. The request lands on Foreign Affairs.',
    target: { type: 'all' }, pressure: { committee: 'armed-services', amount: 0.08 },
    prompt: 'Aid packages often ride on must-pass bills. Will anyone attach it to a funding bill?',
  },
  {
    id: 'watchdog-waste', scope: 'national', title: 'Watchdog report finds billions in wasted spending',
    text: 'An inspector general report details duplicate programs and unspent funds across agencies.',
    target: { type: 'all' }, pressure: { committee: 'appropriations', amount: -0.06 },
    prompt: 'Spending bills get harder to pass this cycle. Fiscal hawks have new ammunition.',
  },
  {
    id: 'deficit-jump', scope: 'national', title: 'Budget office projects a deficit jump',
    text: 'The nonpartisan budget office says lower tariff revenue and higher interest costs will push the deficit up sharply.',
    target: { type: 'all' }, pressure: { committee: 'appropriations', amount: -0.05 },
    prompt: 'Does this change the math on a full-year spending bill versus a short CR?',
  },
  {
    id: 'disaster-fund-dry', scope: 'national', title: 'Disaster relief fund running dry',
    text: 'Federal emergency managers warn the disaster fund will run out within weeks after a string of storms and fires.',
    target: { type: 'all' }, pressure: { committee: 'appropriations', amount: 0.1 },
    prompt: 'A disaster supplemental is the classic bipartisan vote. Who tries to attach something to it?',
  },
  {
    id: 'farmer-video', scope: 'national', title: 'Viral video: a farmer auctions off his land',
    text: 'A third-generation farmer selling his land after losing his export market draws millions of views.',
    target: { type: 'all' }, publicApproval: -1, pressure: { committee: 'agriculture', amount: 0.06 },
    prompt: 'A human story moves members. Does anyone give a floor speech about it?',
  },
  {
    id: 'port-cyberattack', scope: 'national', title: 'Cyberattack shuts down major ports',
    text: 'A cyberattack halts operations at three major ports for four days. Officials suspect a foreign government.',
    target: { type: 'all' }, publicApproval: -2,
    pressure: { committee: 'homeland-security', amount: 0.06 },
    prompt: 'Sanctions, retaliation, or defense spending? Foreign Affairs and Appropriations both have a claim.',
  },
  // ---------- National: funding ----------
  {
    id: 'deadline-looms', scope: 'national', when: 'deadline', title: 'Funding deadline looms; markets nervous',
    text: 'With the government set to run out of money, agencies begin shutdown planning and markets wobble.',
    target: { type: 'all' }, pressure: { kind: 'funding', amount: 0.08 }, publicApproval: -1,
    prompt: 'Bots feel pressure to pass a funding bill. A CR or a full-year bill?',
  },
  {
    id: 'paychecks-missed', scope: 'national', when: 'shutdown', title: 'Federal workers miss their first paycheck',
    text: 'Air traffic controllers, park rangers and soldiers miss paychecks. Lines form at food banks near military bases.',
    target: { type: 'all' }, publicApproval: -3,
    pressure: { kind: 'funding', amount: 0.12 },
    prompt: 'The shutdown is now personal for voters. Who breaks first?',
  },
  // ---------- Targeted ----------
  {
    id: 'hurricane', scope: 'targeted', title: 'Hurricane hits coastal districts',
    text: 'A Category 3 hurricane makes landfall, flooding homes and farms across several districts. Constituents want federal aid now.',
    target: { type: 'random', count: 20, students: 1 }, approval: -4,
    pressure: { committee: 'appropriations', amount: 0.12, onTargets: true },
    prompt: 'Hit members lose approval unless they deliver relief. Will they back a disaster supplemental?',
  },
  {
    id: 'plant-closing', scope: 'targeted', title: 'Factories close, citing tariff costs',
    text: 'Manufacturers close plants in ten districts and blame the cost of imported steel. Thousands lose their jobs.',
    target: { type: 'random', count: 10, students: 1 }, approval: -3,
    prompt: 'Affected members need something to show their districts. A district project? A tariff exemption amendment?',
  },
  {
    id: 'soybean-districts', scope: 'targeted', title: 'Retaliatory tariffs hit soybean country',
    text: 'Grain elevators stop buying as export orders collapse. Rural districts feel it first.',
    target: { type: 'lean', party: 'R', min: 12 }, approval: -3,
    pressure: { committee: 'agriculture', amount: 0.1, onTargets: true },
    prompt: 'Rural members are torn between party loyalty on trade and their farmers. Watch the Agriculture votes.',
  },
  {
    id: 'urban-prices', scope: 'targeted', title: 'Urban districts protest rising prices',
    text: 'Rallies in several cities target tariffs on consumer goods. Organizers promise to remember in November.',
    target: { type: 'lean', party: 'D', min: 15 }, approval: -2,
    pressure: { committee: 'ways-and-means', amount: 0.05, onTargets: true },
    prompt: 'Safe-seat members face a mobilized base. Does that make them more or less willing to deal?',
  },
  {
    id: 'primary-challenger', scope: 'targeted', title: 'Primary challengers announce',
    text: 'Well-funded challengers announce primary campaigns against several incumbents, accusing them of going soft.',
    target: { type: 'random', count: 10, students: 1 }, approval: -2,
    prompt: 'Targeted members may move toward their party\'s base. Does the threat change how they vote?',
  },
  {
    id: 'ethics-complaint', scope: 'targeted', title: 'Ethics complaints filed',
    text: 'A watchdog group files ethics complaints against ten members over their stock trades. All of them deny wrongdoing.',
    target: { type: 'random', count: 10, students: 0 }, approval: -6,
    prompt: 'Distracted members. Do leaders keep them close or keep their distance?',
  },
  {
    id: 'town-hall', scope: 'targeted', title: 'Town halls go viral',
    text: 'A string of members win praise for calm, candid town halls about the tariff fight.',
    target: { type: 'random', count: 10, students: 2 }, approval: 3, capital: 2,
    prompt: 'Rewarded members get approval and capital. How will they spend it?',
  },
  {
    id: 'base-expansion', scope: 'targeted', title: 'Pentagon announces base expansions',
    text: 'The Defense Department picks ten districts for base expansions worth thousands of jobs.',
    target: { type: 'random', count: 10, students: 1 }, approval: 3,
    pressure: { committee: 'armed-services', amount: 0.06, onTargets: true },
    prompt: 'These members now have a stake in defense and foreign policy votes.',
  },
  {
    id: 'frontliners-ads', scope: 'targeted', title: 'Outside groups run ads against frontliners',
    text: 'Super PACs launch ads in swing districts tying incumbents to gridlock and rising prices.',
    target: { type: 'frontliners' }, approval: -2,
    pressure: { kind: 'funding', amount: 0.1, onTargets: true },
    prompt: 'Swing-seat members want to avoid blame for a shutdown. They lean toward any funding deal.',
  },
  {
    id: 'hardliner-demands', scope: 'targeted', when: 'deadline', private: true, title: 'Your caucus names its price on funding',
    text: 'Your faction has agreed: no vote for a continuing resolution or spending bill unless it includes one of your priorities (spending cuts, a policy rider, or protection for a program you care about). Hold the line, or negotiate.',
    target: { type: 'hardliners', bots: 6 },
    pressure: { kind: 'funding', amount: -1.0, onTargets: true, satisfiedBy: 0.1 },
    prompt: 'Private to hardliners. Bots in the faction vote no on funding bills until one is amended at least 0.1 toward their side. A rider can win them back but may cost votes on the other side.',
  },
];

export const deckCard = (id) => DECK.find((c) => c.id === id);

function eligible(state, card) {
  const f = state.funding ?? {};
  if (card.when === 'deadline') return f.deadlineCycle !== null && f.deadlineCycle !== undefined && f.status !== 'shutdown';
  if (card.when === 'shutdown') return f.status === 'shutdown';
  return true;
}

// Pick the seats a card hits. Deterministic for a given game, cycle and card.
export function resolveTargets(state, card) {
  const t = card.target ?? { type: 'all' };
  const rand = mulberry32(hashString(`${state.seed}:${state.cycle}:${card.id}:${(state.usedCards ?? []).length}`));
  const pick = (pool, n) => {
    const p = [...pool];
    const out = [];
    while (out.length < n && p.length) out.push(p.splice(Math.floor(rand() * p.length), 1)[0]);
    return out;
  };
  const seats = state.seats;
  if (t.type === 'all') return [];
  if (t.type === 'random') {
    const studs = pick(seats.filter((s) => s.studentId), t.students ?? 0);
    const rest = pick(seats.filter((s) => !studs.includes(s)), Math.max(0, t.count - studs.length));
    return [...studs, ...rest].map((s) => s.id);
  }
  if (t.type === 'lean') {
    const sign = t.party === 'R' ? 1 : -1;
    return seats.filter((s) => sign * s.lean >= t.min).map((s) => s.id);
  }
  if (t.type === 'frontliners') return seats.filter((s) => s.vulnerability >= 0.6).map((s) => s.id);
  if (t.type === 'hardliners') {
    const maj = state.majorityParty;
    const sign = maj === 'R' ? 1 : -1;
    const named = seats.filter((s) => (s.kind ?? s.role) === 'hardliner' && s.party === maj);
    const extreme = seats.filter((s) => s.party === maj && !s.studentId && !named.includes(s))
      .sort((a, b) => sign * b.ideology - sign * a.ideology).slice(0, t.bots ?? 0);
    return [...named, ...extreme].map((s) => s.id);
  }
  if (t.type === 'committee') return seats.filter((s) => s.committees.includes(t.committee)).map((s) => s.id);
  return [];
}

// The card as releaseEvent expects it.
export function cardToEvent(state, card) {
  const { id, scope, when, target, ...rest } = card;
  return { ...rest, deckId: id, scope, targets: resolveTargets(state, card) };
}

// Deal one national and one targeted card that have not been used and fit the moment.
export function dealCards(state) {
  const used = new Set(state.usedCards ?? []);
  const rand = mulberry32(hashString(`${state.seed}:deal:${state.cycle}:${used.size}`));
  const pickOne = (scope) => {
    const pool = DECK.filter((c) => c.scope === scope && !used.has(c.id) && eligible(state, c));
    return pool.length ? pool[Math.floor(rand() * pool.length)] : null;
  };
  return [pickOne('national'), pickOne('targeted')].filter(Boolean);
}

export function deckStatus(state) {
  const used = new Set(state.usedCards ?? []);
  return DECK.map((c) => ({ ...c, used: used.has(c.id), eligible: eligible(state, c) }));
}

// ---------- Weekly mood cards ----------
// Each card moves the national mood: the President's approval (points) and the generic
// ballot (the majority party's lead over the minority, in points). Written to work no
// matter which party holds the White House or the House.
export const MOOD_DECK = [
  { id: 'mood-approval-slips', title: 'Poll: the President\'s approval slips amid the tariff fight', text: 'A new national poll shows the President losing ground with independents over trade.', president: -3, majority: 0 },
  { id: 'mood-jobs', title: 'Strong jobs report lifts the President', text: 'Unemployment ticks down and wages rise. The White House takes a victory lap.', president: 3, majority: 1 },
  { id: 'mood-gas', title: 'Prices at the pump climb', text: 'Gas prices jump for the third straight week. Voters notice.', president: -2, majority: -1 },
  { id: 'mood-rally', title: 'A rally-around-the-flag bump', text: 'After a foreign crisis, voters rally behind the President, at least for now.', president: 4, majority: 0 },
  { id: 'mood-crisis-drags', title: 'Approval sinks as the foreign crisis drags on', text: 'With no end in sight, support for the President\'s handling of the crisis falls.', president: -4, majority: -1 },
  { id: 'mood-sour-majority', title: 'Generic ballot: voters sour on the majority', text: 'Asked which party they want running the House, voters lean away from the party in charge.', president: 0, majority: -3 },
  { id: 'mood-message-lands', title: 'The majority\'s trade message lands with swing voters', text: 'Focus groups in swing districts respond well to the majority\'s case on trade.', president: 0, majority: 2 },
  { id: 'mood-gridlock', title: 'Gridlock fatigue: voters blame the majority', text: 'Most voters say Congress is getting nothing done, and they blame the party in charge.', president: 0, majority: -2 },
  { id: 'mood-markets', title: 'Markets rebound', text: 'Stocks recover their losses from the tariff scare.', president: 2, majority: 1 },
  { id: 'mood-scandal', title: 'Scandal rocks the administration', text: 'A senior official resigns amid reports of misuse of office. The story dominates the week.', president: -5, majority: -1 },
  { id: 'mood-address', title: 'The President\'s address gets good reviews', text: 'A prime-time address on the economy draws strong ratings and favorable coverage.', president: 2, majority: 0 },
  { id: 'mood-farm-backlash', title: 'Farm-state backlash grows', text: 'Farm groups in safe and swing seats alike say the trade war is costing them dearly.', president: -2, majority: -2 },
  { id: 'mood-independents', title: 'Independents drift toward the minority', text: 'Independent voters break toward the minority party in a string of polls.', president: -1, majority: -3 },
  { id: 'mood-minority-stumbles', title: 'The minority party stumbles', text: 'A messaging misfire and an internal feud give the minority a bad week.', president: 0, majority: 2 },
  { id: 'mood-steady', title: 'A quiet week: the mood holds steady', text: 'Little movement in the polls. Voters are tuned out.', president: 0, majority: 0 },
  { id: 'mood-confidence', title: 'Consumer confidence falls', text: 'Americans say they feel worse about the economy than they did a month ago.', president: -3, majority: -1 },
  { id: 'mood-deal', title: 'A bipartisan deal earns praise', text: 'Voters reward signs that Washington can still work together.', president: 1, majority: 2 },
  { id: 'mood-shutdown-blame', when: 'shutdown', title: 'Shutdown poll: voters blame the majority', text: 'By a wide margin, voters say the party running the House is responsible for the shutdown.', president: -2, majority: -4 },
];

// Suggested mood shifts for the national event cards (President's approval, generic ballot
// for the majority). The instructor can change them before releasing a card.
const EVENT_MOOD = {
  'strike-cuba': { president: -1, majority: 0 },
  'iran-outcry': { president: -2, majority: 0 },
  'china-retaliation': { president: -2, majority: 0 },
  'markets-tumble': { president: -3, majority: -2 },
  'court-tariffs': { president: -1, majority: 0 },
  'record-low': { president: 0, majority: -2 },
  'farm-coalition': { president: 0, majority: 0 },
  'prices-rise': { president: -2, majority: -1 },
  'ally-aid': { president: 0, majority: 0 },
  'watchdog-waste': { president: 0, majority: -1 },
  'deficit-jump': { president: -1, majority: -1 },
  'disaster-fund-dry': { president: -1, majority: 0 },
  'farmer-video': { president: -1, majority: 0 },
  'port-cyberattack': { president: -1, majority: 0 },
  'deadline-looms': { president: 0, majority: -1 },
  'paychecks-missed': { president: -2, majority: -2 },
};

// The full deck: the event cards plus the mood stories as national cards. Every national
// card carries a suggested mood shift.
export const DECK = [
  ...BASE_DECK.map((c) => (c.scope === 'national' ? { ...c, mood: EVENT_MOOD[c.id] ?? { president: 0, majority: 0 } } : c)),
  ...MOOD_DECK.map(({ president, majority, ...c }) => ({ ...c, scope: 'national', target: { type: 'all' }, mood: { president, majority } })),
];

// Draw this week's mood card: unused and eligible; when the deck runs out, it reshuffles.
export function drawMood(state) {
  const used = new Set(state.mood?.usedCards ?? []);
  const fits = (c) => !c.when || (c.when === 'shutdown' && state.funding?.status === 'shutdown');
  let pool = MOOD_DECK.filter((c) => !used.has(c.id) && fits(c));
  if (!pool.length) pool = MOOD_DECK.filter(fits);
  const rand = mulberry32(hashString(`${state.seed}:mood:${state.cycle}:${(state.mood?.history ?? []).length}`));
  return pool[Math.floor(rand() * pool.length)];
}
