// Member agendas: where a student's member stands and what they promised the district.
// Fenno's home style meets hill style: the stances say how the member votes in Washington,
// the promises say what they owe the folks back home.

import { mulberry32, clamp } from '../engine/engine.js';

// A district's character, from its partisan lean.
export function districtType(lean) {
  if (lean <= -15) return 'urban';
  if (lean >= 15) return 'rural';
  if (lean <= -5) return 'inner-suburban';
  if (lean >= 5) return 'exurban';
  return 'suburban';
}
export const DISTRICT_TYPE_LABELS = {
  urban: 'Urban: a dense city district',
  'inner-suburban': 'Inner suburbs: older suburbs close to the city',
  suburban: 'Suburban: a swing district of subdivisions and office parks',
  exurban: 'Exurban: fast-growing towns at the edge of the metro',
  rural: 'Rural: small towns and farm country',
};

export const STANCE_LABELS = ['Very liberal', 'Liberal', 'Moderate', 'Conservative', 'Very conservative'];
function stanceLabel(x) {
  if (x < -0.6) return STANCE_LABELS[0];
  if (x < -0.2) return STANCE_LABELS[1];
  if (x <= 0.2) return STANCE_LABELS[2];
  if (x <= 0.6) return STANCE_LABELS[3];
  return STANCE_LABELS[4];
}

// Campaign promises. dir: +1 the promise is kept by laws that move policy right, -1 left,
// 0 either way (a district project). party: who runs on it (null = anyone). types: the
// districts where it plays best (null = anywhere).
export const PROMISES = [
  { committee: 'agriculture', dir: 0, party: null, types: ['rural', 'exurban'], text: 'Get tariff relief for local farmers' },
  { committee: 'agriculture', dir: 1, party: 'R', types: ['rural', 'exurban'], text: 'Cut regulations on family farms' },
  { committee: 'agriculture', dir: -1, party: 'D', types: null, text: 'Protect food assistance for working families' },
  { committee: 'appropriations', dir: 1, party: 'R', types: null, text: 'Cut wasteful federal spending' },
  { committee: 'appropriations', dir: -1, party: 'D', types: null, text: 'Fund local schools, clinics and food banks' },
  { committee: 'appropriations', dir: 0, party: null, types: null, text: 'Bring federal dollars home for a district project' },
  { committee: 'armed-services', dir: 1, party: 'R', types: null, text: 'Rebuild the military and stand up to our rivals' },
  { committee: 'armed-services', dir: -1, party: 'D', types: null, text: 'Put diplomacy first and keep troops out of new wars' },
  { committee: 'armed-services', dir: 0, party: null, types: null, text: 'Take care of veterans when they come home' },
  { committee: 'education-workforce', dir: 1, party: 'R', types: ['suburban', 'exurban', 'rural'], text: 'Give parents school choice' },
  { committee: 'education-workforce', dir: -1, party: 'D', types: null, text: 'Make college and job training affordable' },
  { committee: 'education-workforce', dir: -1, party: 'D', types: ['urban', 'inner-suburban'], text: 'Raise wages and protect workers' },
  { committee: 'energy-commerce', dir: 1, party: 'R', types: null, text: 'Lower energy prices by producing more at home' },
  { committee: 'energy-commerce', dir: -1, party: 'D', types: null, text: 'Lower prescription drug prices' },
  { committee: 'energy-commerce', dir: -1, party: 'D', types: ['urban', 'inner-suburban', 'suburban'], text: 'Create clean energy jobs' },
  { committee: 'energy-commerce', dir: 0, party: null, types: ['rural', 'exurban'], text: 'Bring high-speed internet to every home' },
  { committee: 'homeland-security', dir: 1, party: 'R', types: null, text: 'Secure the border' },
  { committee: 'homeland-security', dir: -1, party: 'D', types: ['urban', 'inner-suburban'], text: 'Fix the immigration system humanely' },
  { committee: 'homeland-security', dir: 0, party: null, types: null, text: 'Protect our ports and power grid from attack' },
  { committee: 'science', dir: 0, party: null, types: ['suburban', 'inner-suburban'], text: 'Bring research and tech jobs to the district' },
  { committee: 'science', dir: -1, party: 'D', types: null, text: 'Fund climate science and disaster forecasting' },
  { committee: 'science', dir: 1, party: 'R', types: null, text: 'Beat China in the race for new technology' },
  { committee: 'small-business', dir: 1, party: 'R', types: null, text: 'Cut red tape for small businesses' },
  { committee: 'small-business', dir: -1, party: 'D', types: null, text: 'Expand loans for new and minority-owned businesses' },
  { committee: 'small-business', dir: 0, party: null, types: null, text: 'Help Main Street shops hurt by tariffs' },
  { committee: 'transportation', dir: 0, party: null, types: null, text: 'Fix the district\'s roads and bridges' },
  { committee: 'transportation', dir: -1, party: 'D', types: ['urban', 'inner-suburban'], text: 'Expand public transit' },
  { committee: 'transportation', dir: 1, party: 'R', types: ['exurban', 'rural', 'suburban'], text: 'Speed up permits for highway projects' },
  { committee: 'ways-and-means', dir: 1, party: 'R', types: null, text: 'Cut taxes for working families' },
  { committee: 'ways-and-means', dir: -1, party: 'D', types: null, text: 'Make the wealthy pay their fair share' },
  { committee: 'ways-and-means', dir: -1, party: 'D', types: null, text: 'Protect Social Security and Medicare' },
  { committee: 'ways-and-means', dir: 0, party: null, types: ['suburban', 'exurban', 'rural'], text: 'End the tariffs raising prices back home' },
];

const normal = (rand, sd) => {
  const u = 1 - rand();
  const v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) * sd;
};

// seat: { id, party, ideology, lean }. Three promises on three different committees: one
// for the district (fits its character) and two from the member's party.
export function generateAgenda(seat, seed = 1) {
  const rand = mulberry32(seed * 7919 + Number(String(seat.id).replace(/\D/g, '')) * 104729);
  const fiscal = clamp(seat.ideology + normal(rand, 0.15), -1, 1);
  const social = clamp(seat.ideology + normal(rand, 0.15), -1, 1);
  const type = districtType(seat.lean);
  const pick = (list, used) => {
    const ok = list.filter((p) => !used.has(p.committee));
    return ok.length ? ok[Math.floor(rand() * ok.length)] : null;
  };
  const used = new Set();
  const promises = [];
  const home = pick(PROMISES.filter((p) => (p.party === null || p.party === seat.party) && p.types?.includes(type)), used);
  if (home) { promises.push(home); used.add(home.committee); }
  for (let i = 0; promises.length < 3 && i < 2; i++) {
    const p = pick(PROMISES.filter((x) => x.party === seat.party), used);
    if (p) { promises.push(p); used.add(p.committee); }
  }
  while (promises.length < 3) {
    const p = pick(PROMISES.filter((x) => x.party === null || x.party === seat.party), used);
    if (!p) break;
    promises.push(p);
    used.add(p.committee);
  }
  return {
    districtType: type,
    fiscal: { label: stanceLabel(fiscal) },
    social: { label: stanceLabel(social) },
    promises: promises.map((p, i) => ({ id: `p${i + 1}`, committee: p.committee, dir: p.dir, text: p.text, kept: 0, broken: 0 })),
  };
}

// Does this bill deliver on the promise? Same committee, and it moves policy the promised way.
export function promiseFits(promise, bill) {
  if (bill.committee !== promise.committee || bill.position === null || bill.position === undefined) return false;
  if (!promise.dir) return true;
  const move = bill.position - (bill.statusQuo ?? 0);
  return Math.sign(Math.round(move * 100)) === promise.dir;
}

export const PROMISE_POINTS = { keptPolicy: 6, keptApproval: 2, brokenApproval: -2 };
