// Helpers shared by the three pages. No framework, no build step.

export async function api(path, { method = 'GET', body, code, key } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (code) headers['x-join-code'] = code;
  if (key) headers['x-instructor-key'] = key;
  const res = await fetch(`/api/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const type = res.headers.get('content-type') ?? '';
  const data = type.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
  return data;
}

export function toast(msg, isErr = false) {
  const t = document.createElement('div');
  t.className = `toast${isErr ? ' err' : ''}`;
  t.setAttribute('role', 'status');
  t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), 3500);
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fmtPos = (p) => (p === null || p === undefined ? '—' : (p > 0 ? `+${Number(p).toFixed(2)}` : Number(p).toFixed(2)).replace('-', '−'));
export const wordCount = (t) => (String(t ?? '').trim().match(/\S+/g) ?? []).length;

export const ROLE_LABELS = {
  speaker: 'Speaker', 'majority-leader': 'Majority Leader', 'majority-whip': 'Majority Whip',
  'chair-appropriations': 'Appropriations Chair', 'chair-rules': 'Rules Chair', 'chair-agriculture': 'Agriculture Chair', 'chair-foreign-affairs': 'Foreign Affairs Chair',
  'minority-leader': 'Minority Leader', 'minority-whip': 'Minority Whip',
  'ranking-appropriations': 'Ranking Member, Appropriations', 'ranking-agriculture': 'Ranking Member, Agriculture', 'ranking-rules': 'Ranking Member, Rules', 'ranking-foreign-affairs': 'Ranking Member, Foreign Affairs',
  hardliner: 'Hardline faction', frontliner: 'Frontliner', 'problem-solver': 'Problem Solvers bloc', member: 'Member',
};
export const roleLabel = (r) => ROLE_LABELS[r] ?? 'Member';
export const COMMITTEE_LABELS = { appropriations: 'Appropriations', agriculture: 'Agriculture', 'foreign-affairs': 'Foreign Affairs', rules: 'Rules' };
export const STAGE_LABELS = {
  committee: 'In committee', reported: 'Reported', floor: 'On the floor', law: 'Law', failed: 'Failed', tabled: 'Tabled',
  vetoed: 'Vetoed', 'vetoed-final': 'Veto sustained', died: 'Died', withdrawn: 'Withdrawn',
};

// Semicircle seating chart. seats: array in left-to-right order. style(seat) -> { fill, ring }
export function hemicycle(el, seats, style, { width = 840, height = 440, dot = 18 } = {}) {
  const rows = [[0.43, 13], [0.55, 16], [0.67, 20], [0.79, 24], [0.91, 27]];
  const total = rows.reduce((a, r) => a + r[1], 0);
  const cx = width / 2, cy = height - 20, R = Math.min(width / 2, height) - 10;
  const spots = [];
  rows.forEach(([rf, n0]) => {
    const n = Math.round((n0 / total) * seats.length);
    for (let i = 0; i < n; i++) {
      const t = Math.PI - ((i + 0.5) / n) * Math.PI;
      spots.push({ t, x: cx + rf * R * Math.cos(t), y: cy - rf * R * Math.sin(t) });
    }
  });
  while (spots.length < seats.length) spots.push(spots.at(-1));
  spots.length = seats.length;
  spots.sort((a, b) => b.t - a.t);
  el.style.position = 'relative';
  el.style.width = `${width}px`;
  el.style.height = `${height}px`;
  el.innerHTML = '';
  seats.forEach((seat, i) => {
    const { fill, ring, title } = style(seat);
    const d = document.createElement('div');
    d.style.cssText = `position:absolute;left:${spots[i].x - dot / 2}px;top:${spots[i].y - dot / 2}px;width:${dot}px;height:${dot}px;border-radius:999px;box-sizing:border-box;background:${fill};border:3px solid ${ring}`;
    if (title) d.title = title;
    el.append(d);
  });
}

// Generic ballot as "D +4" (the leading party) or "Even", from the majority's lead.
export function ballotLabel(majorityLead, majorityParty) {
  if (!majorityLead) return 'Even';
  const leader = majorityLead > 0 ? majorityParty : majorityParty === 'R' ? 'D' : 'R';
  return `${leader} +${Math.abs(majorityLead)}`;
}
