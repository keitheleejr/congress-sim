import { api, esc, hemicycle, fmtPos, ballotLabel } from './shared.js';

const $ = (id) => document.getElementById(id);
const BLUE = '#5B8BD6', RED = '#E0605A', NV = '#3A4856', PANEL = '#16212C';

async function refresh() {
  let v;
  try { v = await api('state'); } catch (err) { $('title').textContent = err.message; return; }

  const open = v.votes.find((x) => x.status === 'open' && !x.members);
  const last = [...v.votes].reverse().find((x) => x.status === 'closed' && !x.members);
  const shown = open ?? last;
  const bill = shown ? v.bills.find((b) => b.id === shown.billId) : null;

  $('eyebrow').textContent = `Cycle ${v.cycle} · ${v.phaseLabel}`;
  $('title').textContent = bill ? `${bill.num} ${bill.title}` : 'The House';

  const verdict = $('verdict');
  if (open) {
    verdict.className = 'verdict'; verdict.style.background = '#2A3947';
    verdict.textContent = `Voting open · ${v.openVoteCount ?? 0} students in`;
  } else if (last) {
    verdict.className = 'verdict';
    verdict.style.background = last.result.passed ? '#1E6B46' : '#7A2E0B';
    verdict.textContent = `${last.result.passed ? 'Passed' : 'Failed'} ${last.result.yes}–${last.result.no}`;
  } else verdict.className = 'verdict hidden';

  const f = v.funding ?? {};
  const sd = $('shutdown');
  if (f.status === 'shutdown') { sd.className = 'verdict'; sd.textContent = f.shutdownSessions ? `Government shutdown · session ${f.shutdownSessions}` : 'The government is shut down'; }
  else if (f.deadlineCycle !== null && f.deadlineCycle !== undefined && f.deadlineCycle <= v.cycle) { sd.className = 'verdict'; sd.style.background = '#8A5A00'; sd.textContent = 'Funding runs out after this floor session'; }
  else sd.className = 'verdict hidden';
  if (f.status === 'shutdown') sd.style.background = '#7A2E0B';
  const news = [...v.events].reverse().find((e) => !e.private && !e.targets?.length) ?? [...v.events].reverse().find((e) => !e.private);
  $('news').classList.toggle('hidden', !news);
  if (news) { $('news-title').textContent = news.title; $('news-text').textContent = news.text ?? ''; }

  const md = v.mood ?? {};
  const majName = v.majorityParty === 'R' ? 'R' : 'D';
  $('cm-pres-k').textContent = `President's approval (${md.presidentParty === 'D' ? 'D' : 'R'})`;
  $('cm-pres').textContent = `${md.president ?? '–'}%`;
  $('cm-maj').textContent = md.majority === undefined ? '–' : ballotLabel(md.majority, majName);
  const sen = v.senate;
  $('cm-senate').textContent = sen ? `Senate: ${sen.majorityParty === 'R' ? 'Republicans' : 'Democrats'} ${sen.seats[sen.majorityParty]}-${100 - sen.seats[sen.majorityParty]}${sen.filibuster ? ' · filibuster in place (60 votes)' : ' · no filibuster (51 votes)'}${sen.moodShift ? ` · mood leaning it toward ${sen.moodShift > 0 ? 'Republicans' : 'Democrats'}` : ''}` : '';
  const lastMood = (md.history ?? []).at(-1);
  $('cm-last').textContent = lastMood ? `This week: ${lastMood.title}` : '';

  // Order seats left to right by position (ideology once visible, else district lean).
  const pos = (s) => s.ideology ?? (s.lean / 40 + (s.party === 'R' ? 0.25 : -0.25));
  const seats = [...v.seats].sort((a, b) => pos(a) - pos(b));
  const ballots = !open && last ? last.result.ballots : null;
  const w = Math.min(840, window.innerWidth - 120);
  hemicycle($('hemi'), seats, (s) => {
    const color = s.party === 'R' ? RED : BLUE;
    const name = s.studentName ? `${s.studentName}, ${s.districtName}` : s.districtName;
    if (!ballots) return { fill: open ? PANEL : color, ring: color, title: name };
    const b = ballots[s.id];
    if (b === 'yes') return { fill: color, ring: color, title: `${name}: yes` };
    if (b === 'no') return { fill: PANEL, ring: color, title: `${name}: no` };
    return { fill: NV, ring: NV, title: `${name}: ${b ?? 'not voting'}` };
  }, { width: w, height: Math.round(w * 0.52) });
  for (const id of ['lg-vote', 'lg-no', 'lg-nv']) $(id).classList.toggle('hidden', !ballots);

  const r = ballots ? last.result : null;
  $('yes').textContent = r ? r.yes : '–';
  $('no').textContent = r ? r.no : '–';
  $('nv').textContent = r ? r.notVoting + r.present : '–';
  const count = (p) => v.seats.filter((s) => s.party === p).length;
  $('byparty').innerHTML = `<thead><tr><th>Party</th><th style="text-align:right">Yes</th><th style="text-align:right">No</th><th style="text-align:right">NV</th></tr></thead><tbody>
    ${['R', 'D'].map((p) => {
      const bp = r?.byParty?.[p];
      return `<tr><td>${p === 'R' ? 'Republicans' : 'Democrats'} (${count(p)})${p === v.majorityParty ? ' · majority' : ''}</td>
        <td style="text-align:right">${bp ? bp.yes : '–'}</td><td style="text-align:right">${bp ? bp.no : '–'}</td><td style="text-align:right">${bp ? bp.notVoting + bp.present : '–'}</td></tr>`;
    }).join('')}</tbody>`;

  // Centralization over time
  const pts = [...v.history.map((h) => h.centralization), v.centralization];
  const step = 440 / Math.max(pts.length - 1, 1);
  const xy = pts.map((c, i) => `${i * step},${88 - c * 0.8}`).join(' ');
  $('spark').innerHTML = `<line x1="0" y1="88" x2="440" y2="88" stroke="#2C3A48"/><polyline points="${xy}" fill="none" stroke="#F0A35E" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`;
  $('ci').textContent = v.centralization;
  $('spark-end').textContent = `Cycle ${v.cycle}`;

  $('laws').textContent = v.bills.filter((b) => b.cycle === v.cycle && b.stage === 'law').length;
  $('laws-total').textContent = v.bills.filter((b) => b.stage === 'law').length;
  const rules = [
    v.rules.cueSource === 'leader' ? 'Members follow party leaders' : 'Members follow committee chairs',
    v.rules.chairSelection === 'caucus' ? 'Caucus elects chairs' : 'Chairs by seniority',
    `${v.rules.defaultRule[0].toUpperCase() + v.rules.defaultRule.slice(1)} rules by default`,
    v.rules.earmarks ? 'Earmarks allowed' : 'Earmarks banned',
    ...v.adoptedReforms.map((x) => `Reform: ${x.label}`),
  ];
  $('rules').innerHTML = rules.map(esc).join('<br>');
  if (bill && shown) $('title').title = `Position ${fmtPos(bill.position)}`;
}

refresh();
let timer = setInterval(refresh, 4000);
window.addEventListener('resize', () => { clearInterval(timer); refresh(); timer = setInterval(refresh, 4000); });
