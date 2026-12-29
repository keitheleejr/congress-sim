import { api, toast, esc, fmtPos, roleLabel, seatTitle, ordinal, COMMITTEE_LABELS, ALL_POSTS, STAGE_LABELS, ballotLabel } from './shared.js';

const $ = (id) => document.getElementById(id);
let key = sessionStorage.getItem('cs-key');
let state = null;
let pub = null;
let settingUp = false; // true while the 'new game' form replaces a running game

// Only a field someone is typing in or choosing from blocks a redraw; a clicked button does not.
const inUse = (el) => { const a = document.activeElement; return !!a && el.contains(a) && ['INPUT', 'SELECT', 'TEXTAREA'].includes(a.tagName) && a.type !== 'file'; };

async function admin(body, ok) {
  try {
    const r = await api('admin', { method: 'POST', key, body });
    if (ok) toast(ok);
    document.activeElement?.blur();
    lastTyped = 0;
    await refresh();
    return r;
  } catch (err) { toast(err.message, true); }
}

async function download(path, name) {
  const res = await fetch(`/api/admin/${path}`, { headers: { 'x-instructor-key': key } });
  if (!res.ok) return toast('Download failed', true);
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

// What you've typed into number fields survives the 6-second refresh until you act on it.
// (Safari doesn't focus a number field when you click its arrows, so checking focus wasn't enough.)
const drafts = {};
let lastTyped = 0;
document.addEventListener('input', (e) => {
  if (e.target.matches?.('input[type=number][id]')) { drafts[e.target.id] = e.target.value; lastTyped = Date.now(); }
});
function restoreDrafts() {
  for (const [id, v] of Object.entries(drafts)) {
    const el = document.getElementById(id);
    // Gone, or the saved value now matches (you submitted it): forget the draft.
    if (!el || (el.value !== '' && Number(el.value) === Number(v))) delete drafts[id];
    else el.value = v;
  }
}

async function refresh() {
  if (settingUp) return;
  try {
    state = await api('admin/state', { key });
    pub = await api('state');
    if (window.__build && pub.build && pub.build !== window.__build && !settingUp && !document.querySelector('dialog[open]') && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) { location.reload(); return; }
    window.__build ??= pub.build;
  } catch (err) {
    if (/instructor key/i.test(err.message)) { sessionStorage.removeItem('cs-key'); location.reload(); return; }
    if (/No game yet/.test(err.message)) { state = null; }
    else { toast(err.message, true); return; }
  }
  render();
  restoreDrafts();
}

function seatLabel(s) {
  const st = s.studentId ? state.students[s.studentId] : null;
  return `${st ? st.name + ' · ' : ''}${s.districtName} (${s.party})`;
}

function render() {
  $('no-game').style.display = state ? 'none' : 'flex';
  $('game').style.display = state ? 'flex' : 'none';
  if (!state) { $('status').textContent = 'No game yet'; return; }

  const pres = state.settings.presidentParty ?? (state.settings.presidentIdeal < 0 ? 'D' : 'R');
  $('status').textContent = `${ordinal(state.congress ?? 1)} Congress · ${state.phase === 'setup' ? pub.phaseLabel : `Week ${state.cycle}`} · R ${state.seats.filter((s) => s.party === 'R').length}, D ${state.seats.filter((s) => s.party === 'D').length} · ${state.majorityParty === 'R' ? 'Republican' : 'Democratic'} majority · ${pres === 'R' ? 'Republican' : 'Democratic'} President${state.senate ? ` · Senate ${state.senate.majorityParty} ${state.senate.seats[state.senate.majorityParty]}-${100 - state.senate.seats[state.senate.majorityParty]}${state.senate.filibuster ? '' : ', no filibuster'}` : ''}`;
  const held = electionsHeld();
  const etype = nextElectionType();
  const ename = etype === 'general' ? 'general election' : 'midterm';
  const final = held === 1;
  $('election-title').textContent = held >= 2 ? 'Elections' : `${etype === 'general' ? 'General election' : 'Midterm election'} (${held === 0 ? 'first of two' : 'final'})`;
  $('midterm').textContent = `Hold the ${ename}`;
  $('midterm').closest('.row').classList.toggle('hidden', held >= 2);
  $('swing').closest('.card').querySelector('label[for="swing"]')?.classList.toggle('hidden', held >= 2);
  $('swing').classList.toggle('hidden', held >= 2);
  $('midterm-context').textContent = held >= 2 ? 'Both elections are done and the game is over. Download final scores below.' : `${final ? `This election ends the game: students who lose leave the House with their scores locked.` : `This election opens the ${ordinal((state.congress ?? 1) + 1)} Congress. Students who lose come back as freshmen in a seat their party picked up, and lose any post; you reassign posts and committees afterward.`} ${state.majorityParty === 'R' ? 'Republicans' : 'Democrats'} hold the majority; the President is a ${pres === 'R' ? 'Republican' : 'Democrat'}. ${etype === 'midterm' ? `In a midterm the President's party usually loses ground, so the suggested swing starts 2 points against the ${pres === state.majorityParty ? 'majority' : 'minority'}.` : 'In a presidential year the President\'s approval carries the swing, with no built-in penalty.'} Adjust it for real-world news if you like.`;
  $('phase-line').textContent = state.phase === 'setup'
    ? 'The House is organizing. Students set their goals; you hand out posts and committee seats. Bills can be filed now; votes wait until the House opens.'
    : `Week ${state.cycle} of the ${ordinal(state.congress ?? 1)} Congress. Committee markup, rules and floor votes can all happen at any time. End the week to pay out capital, check the funding deadline and send each student a summary.`;
  $('advance').textContent = state.phase === 'setup' ? `Open the ${ordinal(state.congress ?? 1)} Congress` : `End week ${state.cycle}`;

  renderVotePanel();
  renderFloorSchedule();
  renderPetitionsPanel();
  renderSpeeches();
  renderWhip();
  renderFunding();
  renderMood();
  renderDeck();
  renderRoster();
  renderBills();
  renderBotForm();

  // Reforms
  if (!inUse($('reform'))) {
    $('reform').innerHTML = Object.entries(state.reforms).map(([id, label]) => `<option value="${id}">${esc(label)}</option>`).join('');
  }
  $('adopted').innerHTML = state.adoptedReforms.length
    ? `Adopted: ${state.adoptedReforms.map((id) => esc(state.reforms[id])).join('; ')}`
    : `No reforms yet`;

  // Event targets
  if (!inUse($('event-form'))) {
    const sorted = [...state.seats].sort((a, b) => (b.studentId ? 1 : 0) - (a.studentId ? 1 : 0) || a.lean - b.lean);
    $('ev-targets').innerHTML = sorted.map((s) => `<option value="${s.id}">${esc(seatLabel(s))}</option>`).join('');
  }

  renderPosts();
  const m = state.midterm;
  const last = (state.elections ?? []).at(-1) ?? m;
  $('midterm-result').innerHTML = last
    ? `<b>${(last.type ?? state.settings.electionType ?? 'midterm') === 'general' ? 'General election' : 'Midterm'} (week ${last.cycle}):</b> R ${last.counts.R ?? 0}, D ${last.counts.D ?? 0}${last.flipped ? ` — majority flipped to ${state.majorityParty}` : (last.counts.R === last.counts.D ? ' — a tie; the sitting majority keeps control' : ' — no change in majority')}. ${last.results.filter((r) => !r.won).length} seats changed hands.<br>
      <b>Students:</b> ${Object.values(state.students).filter((st) => st.election).map((st) => `${esc(st.name)} ${st.election.won ? 'reelected' : `<b style="color:var(--warn)">defeated</b>${st.election.newDistrict ? ` (back as freshman, ${esc(st.election.newDistrict)})` : ''}`} (${Math.round(st.election.odds * 100)}% odds)`).join('; ')}<br>
      <button class="btn small" type="button" id="dl-scores" style="margin-top:8px">${held >= 2 ? 'Final scores' : 'Scores'} (CSV)</button><br>${(last.changes ?? []).map(esc).join('<br>')}`
    : '';

  if ($('dl-scores')) $('dl-scores').onclick = () => download('scores', 'congress-sim-final-scores.csv');
  $('log').innerHTML = [...state.log].reverse().slice(0, 60).map((l) => `<div>Week ${l.cycle}: ${esc(l.text)}</div>`).join('');
}

const POSTS = {
  maj: ALL_POSTS.filter((r) => r === 'speaker' || r === 'majority-leader' || r.startsWith('chair-')),
  min: ALL_POSTS.filter((r) => r === 'minority-leader' || r.startsWith('ranking-')),
};
const electionsHeld = () => (state.elections?.length ?? (state.midterm ? 1 : 0));
const nextElectionType = () => { const first = state.settings.electionType ?? 'midterm'; return electionsHeld() % 2 === 0 ? first : first === 'general' ? 'midterm' : 'general'; };

function renderPosts() {
  const card = $('ar-post').closest('.card');
  const holder = (role) => state.seats.find((s) => s.role === role);
  const vacant = [...POSTS.maj, ...POSTS.min].filter((r) => !holder(r));
  const cc = pub.caucus;
  $('caucus-box').innerHTML = cc?.open ? `<div class="card notice" style="margin:0 0 10px;padding:12px 14px"><b>Caucus election open.</b> ${cc.voted} of ${Object.values(state.students).filter((x) => x.seatId).length} students have voted. Counting fills each post with the classmate who got the most votes in their party (one post per student); posts nobody voted on stay as they are.<div class="row" style="margin-top:8px"><button class="btn primary small" type="button" id="caucus-count">Count the caucus vote</button></div></div>` : cc?.results?.length ? `<p class="muted" style="margin:0 0 8px"><b>Caucus results:</b> ${cc.results.map(esc).join('; ')}</p>` : '';
  if ($('caucus-count')) $('caucus-count').onclick = () => { if (confirm('Count the caucus vote and assign the posts?')) admin({ type: 'caucus-count' }, 'Caucus vote counted'); };
  $('vacancies').innerHTML = vacant.length ? `<b>Vacant:</b> ${vacant.map((r) => esc(roleLabel(r))).join(', ')}` : 'Every leadership and committee post is filled.';
  if (inUse(card)) return;
  const all = ALL_POSTS;
  $('ar-post').innerHTML = all.map((r) => {
    const h = holder(r);
    return `<option value="${r}">${esc(roleLabel(r))} — ${h ? esc(seatLabel(h)) : 'vacant'}</option>`;
  }).join('');
  fillSeatChoices();
}

function fillSeatChoices() {
  const role = $('ar-post').value;
  const party = POSTS.maj.includes(role) ? state.majorityParty : state.majorityParty === 'R' ? 'D' : 'R';
  const seats = state.seats.filter((s) => s.party === party).sort((a, b) => (b.studentId ? 1 : 0) - (a.studentId ? 1 : 0) || Math.abs(b.lean) - Math.abs(a.lean));
  $('ar-seat').innerHTML = seats.map((s) => `<option value="${s.id}">${esc(seatLabel(s))}${s.studentId || ALL_POSTS.includes(s.role) ? ` · ${esc(seatTitle(s))}` : ''}</option>`).join('');
}

async function renderMood() {
  let m;
  try { m = await api('admin/mood', { key }); } catch { return; }
  const mood = m.mood ?? { president: 45, majority: 0, history: [] };
  const partyWord = m.presidentParty === 'R' ? 'Republican' : 'Democratic';
  $('mood-pres-k').textContent = `President's approval (${partyWord})`;
  $('mood-pres').textContent = `${mood.president}%`;
  $('mood-maj').textContent = ballotLabel(mood.majority, state.majorityParty);
  $('mood-swing').innerHTML = `${m.electionType === 'general' ? 'General election' : 'Midterm'} swing suggested by the mood: <b>${m.suggestedSwing > 0 ? '+' : ''}${m.suggestedSwing}</b> toward the majority.`;
  if (!inUse($('midterm').closest('.card')) && !state.midterm) $('swing').value = m.suggestedSwing;
  $('mood-history').innerHTML = (mood.history ?? []).slice(-8).reverse().map((h) => `Week ${h.cycle}: ${esc(h.title)} <span style="white-space:nowrap">(Pres ${h.dp >= 0 ? '+' : ''}${h.dp}, maj ${h.dm >= 0 ? '+' : ''}${h.dm})</span>`).join('<br>');
}

function renderFunding() {
  const f = state.funding ?? { status: 'funded', deadlineCycle: null, shutdownSessions: 0, log: [] };
  $('funding-status').innerHTML = f.status === 'shutdown'
    ? `<b style="color:var(--warn)">Government shut down</b> · ${f.shutdownSessions} session(s) so far. Each session: majority −2, minority −1 district approval.`
    : f.deadlineCycle !== null && f.deadlineCycle !== undefined
      ? `<b>Funded</b> through the end of week ${f.deadlineCycle}.`
      : '<b>Funded</b> · no deadline set.';
  if (!inUse($('funding-panel'))) $('fund-cycle').value = f.deadlineCycle ?? state.cycle;
  $('funding-log').innerHTML = (f.log ?? []).slice(-4).reverse().map((l) => `Week ${l.cycle}: ${esc(l.text)}`).join('<br>');
}

let deckCache = null;
const sgn = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '±0');
let openCard = null; // national card whose mood editor is open
const moodDraft = {}; // edits in that editor survive the panel's refresh
async function renderDeck() {
  const box = $('deck');
  if (inUse(box)) return;
  try { deckCache = await api('admin/deck', { key }); } catch (err) { box.textContent = err.message; return; }
  const keep = box.scrollTop;
  const effect = (c) => [
    c.approval ? `approval ${c.approval > 0 ? '+' : ''}${c.approval}` : '',
    c.capital ? `capital +${c.capital}` : '',
    c.partyApproval?.majority ? `majority ${c.partyApproval.majority}` : '',
    c.pressure ? `${c.pressure.amount > 0 ? 'push for' : 'push against'} ${c.pressure.kind === 'funding' ? 'funding bills' : COMMITTEE_LABELS[c.pressure.committee] + ' bills'}${c.pressure.onTargets ? ' (hit members)' : ''}` : '',
    c.statusQuo ? `${COMMITTEE_LABELS[c.statusQuo.committee]} status quo ${c.statusQuo.shift > 0 ? '+' : ''}${c.statusQuo.shift}` : '',
    c.mood ? `mood: President ${sgn(c.mood.president)}, generic ballot ${sgn(c.mood.majority)}` : '',
  ].filter(Boolean).join(' · ');
  const hits = (c) => ({ all: 'everyone', random: `${c.target.count} random seats`, lean: `${c.target.party}+${c.target.min} districts`, frontliners: 'swing seats', hardliners: 'majority hardliners', committee: COMMITTEE_LABELS[c.target.committee] }[c.target.type]);
  box.innerHTML = ['national', 'targeted'].map((scope) => `<h3 style="margin:10px 0 4px">${scope === 'national' ? 'National' : 'Targeted'}</h3>` + deckCache.filter((c) => c.scope === scope).map((c) => `
    <div style="border-top:1px solid var(--line-soft);padding:8px 0;${c.used ? 'opacity:.5' : ''}">
      <div class="between"><b style="font-size:14px">${esc(c.title)}</b>
        ${c.used ? '<span class="muted">used</span>' : `<button class="btn small" type="button" data-card="${c.id}" ${c.eligible ? '' : 'disabled title="Needs a funding deadline or shutdown"'}>Release</button>`}</div>
      <div class="muted">Hits ${hits(c)}${effect(c) ? ` · ${effect(c)}` : ''}${c.private ? ' · private' : ''}${c.when && c.when !== 'any' ? ` · only ${c.when === 'deadline' ? 'with a deadline' : 'during a shutdown'}` : ''}</div>
      ${openCard === c.id ? `<div class="row" style="margin-top:8px;align-items:flex-end;background:var(--line-soft);padding:10px;border-radius:8px">
        <div style="width:150px"><label for="mood-p-${c.id}" style="margin-top:0">President's approval ±</label><input id="mood-p-${c.id}" type="number" value="${moodDraft[c.id]?.president ?? c.mood.president}"></div>
        <div style="width:150px"><label for="mood-m-${c.id}" style="margin-top:0">Generic ballot ±</label><input id="mood-m-${c.id}" type="number" value="${moodDraft[c.id]?.majority ?? c.mood.majority}"></div>
        <button class="btn primary small" type="button" data-go="${c.id}">Release</button><button class="btn small" type="button" data-cancel>Cancel</button></div>` : ''}
    </div>`).join('')).join('');
  box.scrollTop = keep;
  box.querySelectorAll('[data-card]').forEach((b) => (b.onclick = () => {
    const c = deckCache.find((x) => x.id === b.dataset.card);
    if (c.scope === 'national') { openCard = c.id; renderDeck(); return; }
    if (confirm(`Release "${c.title}"?`)) admin({ type: 'release-card', cardId: c.id }, 'Event released');
  }));
  box.querySelectorAll('[id^="mood-p-"], [id^="mood-m-"]').forEach((inp) => (inp.oninput = () => {
    const id = inp.id.slice(7);
    moodDraft[id] = { president: +$(`mood-p-${id}`).value || 0, majority: +$(`mood-m-${id}`).value || 0 };
  }));
  box.querySelectorAll('[data-cancel]').forEach((b) => (b.onclick = () => { delete moodDraft[openCard]; openCard = null; renderDeck(); }));
  box.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => {
    const id = b.dataset.go;
    const mood = { president: +$(`mood-p-${id}`).value || 0, majority: +$(`mood-m-${id}`).value || 0 };
    openCard = null;
    delete moodDraft[id];
    admin({ type: 'release-card', cardId: id, mood }, 'Event released');
  }));
}

let whipBill = null;
let whipFilter = 'all';
const WHIP_FILTERS = {
  all: { label: 'All members', test: () => true },
  yes: { label: 'Projected yes', test: (m) => m.vote === 'yes' },
  no: { label: 'Projected no', test: (m) => m.vote === 'no' },
  soft: { label: 'Soft: lean yes or lean no', test: (m) => (m.vote === 'yes' && !m.firm) || (m.vote === 'no' && m.steps > 0 && m.steps <= 5) },
  students: { label: 'Students', test: (m) => m.student },
};
function senateLine(s) {
  const lean = Math.abs(s.shift ?? 0) >= 0.02 ? ` The national mood is leaning the Senate ${Math.abs(s.shift) >= 0.04 ? 'noticeably' : 'slightly'} toward ${s.shift > 0 ? 'Republicans' : 'Democrats'} (${s.shift > 0 ? '+' : ''}${s.shift}).` : '';
  return senateCore(s) + lean;
}
function senateCore(s) {
  if (s.outcome === 'passed') return `passes as written (needs ${s.needed}; the Senate will pass anything from ${fmtPos(s.window[0])} to ${fmtPos(s.window[1])}).`;
  if (s.outcome === 'amended') return `the Senate cuts it back to ${fmtPos(s.position)} to reach ${s.needed} votes, and the House accepts that version.`;
  return 'the Senate majority leader won\'t bring it up; it dies there.';
}
async function renderWhip() {
  const sel = $('whip-bill');
  const bills = state.bills.filter((b) => b.position !== null && ['committee', 'reported', 'floor', 'vetoed'].includes(b.stage));
  const body = $('whip-body');
  if (!bills.length) { sel.innerHTML = '<option>No scored bill in play</option>'; body.innerHTML = '<p class="muted">Score a bill to see its count.</p>'; return; }
  if (!bills.some((b) => b.id === whipBill)) whipBill = bills[0].id;
  if (!inUse(sel)) {
    sel.innerHTML = bills.map((b) => `<option value="${b.id}" ${b.id === whipBill ? 'selected' : ''}>${esc(b.num)} ${esc(b.title)} (${b.stage === 'committee' ? 'committee' : 'floor'})</option>`).join('');
    sel.onchange = () => { whipBill = sel.value; sel.blur(); renderWhip(); };
  }
  let w;
  try { w = await api(`admin/whip?bill=${whipBill}`, { key }); } catch (err) { body.textContent = err.message; return; }
  if (w.unscored) { body.innerHTML = '<p class="muted">Not scored yet.</p>'; return; }
  const bill = state.bills.find((b) => b.id === whipBill);
  const sponsorParty = state.seats.find((s) => s.id === bill.sponsor)?.party;
  const studs = w.members.filter((m) => m.student);
  const cross = w.members.filter((m) => !m.student && m.vote === 'yes' && m.party !== sponsorParty);
  const defect = w.members.filter((m) => !m.student && m.vote === 'no' && m.party === sponsorParty);
  const soft = w.members.filter((m) => !m.student && m.vote === 'yes' && !m.firm);
  const gettable = w.members.filter((m) => m.vote === 'no' && m.steps > 0 && m.steps <= 5).sort((a, b) => a.cost - b.cost);
  const short = w.need - w.yes;
  const lean = (l) => (l > 0 ? `R+${l}` : l < 0 ? `D+${-l}` : 'even');
  const names = (list) => list.map((m) => `${esc(m.districtName)} (${m.party})`).join(', ') || '<span class="muted">none</span>';
  body.innerHTML = `
    <div class="stat-grid" style="grid-template-columns:repeat(4,minmax(0,1fr))">
      <div class="stat"><div class="k">Bots yes</div><div class="v">${w.yes}</div></div>
      <div class="stat"><div class="k">Bots no</div><div class="v">${w.no}</div></div>
      <div class="stat"><div class="k">Students</div><div class="v">${w.students}</div></div>
      <div class="stat"><div class="k">Needed (${w.scope})</div><div class="v">${w.need}</div></div>
    </div>
    <p style="margin:10px 0 0">${short > 0 ? `<b>Short ${short}</b> before counting students.` : short === 0 ? '<b>Exactly enough</b> before students.' : `<b>${-short} to spare</b> before students.`} Projections leave out the last-minute wobble, so call it within two or three votes.</p>
    ${w.senate ? `<p style="margin:8px 0 0"><b>Senate if it passes the House:</b> ${senateLine(w.senate)}</p>` : ''}
    <p style="margin:8px 0 0"><b>Other-party members already yes (${cross.length}):</b> ${names(cross)}</p>
    <p style="margin:6px 0 0"><b>Sponsor's party voting no (${defect.length}):</b> ${names(defect)}</p>
    <p style="margin:6px 0 0"><b>Soft yes (${soft.length}):</b> ${names(soft)}</p>
    <p style="margin:6px 0 0"><b>Students:</b> ${studs.map((m) => `${esc(m.name)} (${m.party})`).join(', ') || '<span class="muted">none on this vote</span>'}</p>
    <div class="scroll" style="margin-top:10px"><table><thead><tr><th>Gettable no votes</th><th>Party</th><th>Steps</th><th>Cost</th></tr></thead><tbody>
      ${gettable.slice(0, 12).map((m) => `<tr><td>${esc(m.districtName)} <span class="muted">${lean(m.lean)}</span>${m.favors ? ` <span class="muted">· ${m.favors} bought</span>` : ''}</td><td class="party-${m.party}">${m.party}</td><td>${m.steps}</td><td>${m.cost}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No one within five steps.</td></tr>'}
    </tbody></table></div>
    <div class="between" style="margin-top:16px"><h3>Every member</h3>
      <select id="whip-filter" aria-label="Show members" style="width:auto">${Object.entries(WHIP_FILTERS).map(([k, f]) => `<option value="${k}" ${k === whipFilter ? 'selected' : ''}>${f.label}</option>`).join('')}</select></div>
    <p class="muted" style="margin:4px 0 0">${['R', 'D'].map((p) => { const ms = w.members.filter((m) => m.party === p); return `${p === 'R' ? 'Republicans' : 'Democrats'}: ${ms.filter((m) => m.vote === 'yes').length} yes, ${ms.filter((m) => m.vote === 'no').length} no, ${ms.filter((m) => m.student).length} students`; }).join(' · ')}</p>
    <div class="scroll whip-all" style="max-height:420px;overflow:auto;margin-top:6px"><table><thead><tr><th>Member</th><th>Party</th><th>Ideology</th><th>Projected</th><th>To flip</th></tr></thead><tbody>
      ${w.members.filter(WHIP_FILTERS[whipFilter].test).sort((a, b) => (a.ideology ?? 0) - (b.ideology ?? 0)).map((m) => `<tr>
        <td>${m.student ? `<b>${esc(m.name)}</b> · ` : ''}${esc(m.districtName)} <span class="muted">${lean(m.lean)}${m.role && m.role !== 'member' && !m.student ? ` · ${esc(roleLabel(m.role))}` : ''}</span></td>
        <td class="party-${m.party}">${m.party}</td><td>${fmtPos(m.ideology)}</td>
        <td>${m.student ? '<span class="muted">student</span>' : m.vote === 'yes' ? (m.firm ? '<b>Yes</b>' : 'Lean yes') : m.steps > 0 && m.steps <= 5 ? 'Lean no' : '<b>No</b>'}</td>
        <td class="muted">${m.student ? 'whip in person' : m.vote === 'no' ? (m.steps > 0 && m.steps <= 5 ? `${m.steps} step${m.steps === 1 ? '' : 's'} · ${m.cost}` : 'out of reach') : '—'}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No one.</td></tr>'}
    </tbody></table></div>`;
  $('whip-filter').onchange = (e) => { whipFilter = e.target.value; e.target.blur(); renderWhip(); };
}

function renderSpeeches() {
  const speeches = state.speeches ?? [];
  const name = (id) => { const s = state.seats.find((x) => x.id === id); return s ? seatLabel(s) : id; };
  const target = (x) => {
    const b = state.bills.find((y) => y.id === x.billId);
    if (!x.amendmentId) return `${b?.num ?? ''} ${b?.title ?? ''}`;
    const a = (state.amendments ?? []).find((y) => y.id === x.amendmentId);
    return `amendment to ${b?.num ?? ''} (“${a?.note ?? ''}”)`;
  };
  const queue = speeches.filter((x) => x.status === 'pending' || x.status === 'recognized').sort((a, b) => (a.status === 'recognized' ? 0 : 1) - (b.status === 'recognized' ? 0 : 1) || (a.at ?? 0) - (b.at ?? 0));
  const q = $('speech-queue');
  q.innerHTML = queue.length ? queue.map((x, i) => `
    <div style="border-top:1px solid var(--line-soft);padding:10px 0;${x.status === 'recognized' ? 'background:#EAF2FC;margin:0 -8px;padding:10px 8px;border-radius:8px' : ''}">
      <div><span class="muted">${i + 1}.</span> <b>${esc(name(x.seatId))}</b> · <b style="color:${x.stance > 0 ? 'var(--good)' : 'var(--warn)'}">${x.stance > 0 ? 'for' : 'against'}</b> ${esc(target(x))} <span class="muted">· ${x.scope}</span>
        ${x.status === 'recognized' ? `<span class="pill reported" style="margin-left:6px">Recognized${x.recognizedBy && x.recognizedBy !== 'instructor' ? ` by ${esc(name(x.recognizedBy))}` : ''}</span>` : ''}</div>
      <div class="row" style="margin-top:6px" data-speech="${x.id}">
        ${x.status === 'pending' ? '<button class="btn small" type="button" data-recognize="1">Recognize</button>' : ''}
        <span class="muted" style="margin:0 2px 0 6px">Score:</span>
        ${[1, 2, 3, 4, 5].map((n) => `<button class="btn small" type="button" data-q="${n}" aria-label="Score ${n}">${n}</button>`).join('')}
        <button class="btn small" type="button" data-skip="1">${x.status === 'pending' ? 'Pass over' : 'Not called'}</button>
      </div>
    </div>`).join('') : '<p class="muted">No one is waiting to speak.</p>';
  q.querySelectorAll('[data-speech]').forEach((row) => {
    row.querySelectorAll('[data-q]').forEach((b) => (b.onclick = () => admin({ type: 'score-speech', speechId: row.dataset.speech, quality: +b.dataset.q }, `Scored ${b.dataset.q}`)));
    row.querySelector('[data-skip]').onclick = () => admin({ type: 'score-speech', speechId: row.dataset.speech, quality: 'skip' }, 'Removed from the queue');
    const rec = row.querySelector('[data-recognize]');
    if (rec) rec.onclick = () => admin({ type: 'recognize', speechId: row.dataset.speech }, 'Recognized');
  });
  const recent = speeches.filter((x) => x.status === 'scored').slice(-6).reverse();
  $('speech-recent').innerHTML = recent.length ? `<b>Recent:</b><br>${recent.map((x) => `${esc(name(x.seatId))} ${x.stance > 0 ? 'for' : 'against'} ${esc(target(x))} · ${x.quality}/5`).join('<br>')}` : '';
}

function renderFloorSchedule() {
  const box = $('floor-list');
  const ids = pub.floorSchedule ?? [];
  $('floor-panel').classList.toggle('hidden', !ids.length);
  if (!ids.length || inUse(box)) return;
  const ml = state.seats.find((s) => s.role === 'majority-leader');
  const minl = state.seats.find((s) => s.role === 'minority-leader');
  box.innerHTML = `<p class="muted" style="margin:0 0 6px">Majority Leader: ${ml ? esc(seatLabel(ml)) : 'vacant'} · Minority Leader: ${minl ? esc(seatLabel(minl)) : 'vacant'}</p>` + ids.map((id, i) => {
    const b = state.bills.find((x) => x.id === id);
    const mtr = b.recommit ? `<span class="pill ${b.recommit.status === 'adopted' ? 'failed' : b.recommit.status === 'rejected' ? 'withdrawn' : 'reported'}">Motion to recommit ${b.recommit.status === 'pending' ? 'pending' : b.recommit.status}</span>` : '';
    return `<div class="between" style="border-top:1px solid var(--line-soft);padding:8px 0;align-items:center">
      <div><span class="muted">${i + 1}.</span> <b>${esc(b.num)}</b> ${esc(b.title)} <span class="muted">· ${b.stage === 'reported' ? 'waiting on a rule' : `${b.rule ?? ''} rule`}</span> ${mtr}</div>
      <div class="row" style="flex-wrap:nowrap">
        <button class="btn small" type="button" data-up="${id}" ${i === 0 ? 'disabled' : ''} aria-label="Move ${esc(b.num)} up">▲</button>
        <button class="btn small" type="button" data-down="${id}" ${i === ids.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(b.num)} down">▼</button>
        ${b.stage === 'floor' && !b.recommit ? `<button class="btn small" type="button" data-mtr="${id}">Motion to recommit</button>` : ''}
      </div></div>`;
  }).join('');
  const move = (id, d) => { const o = [...ids]; const i = o.indexOf(id); [o[i], o[i + d]] = [o[i + d], o[i]]; admin({ type: 'floor-order', billIds: o }, 'Schedule updated'); };
  box.querySelectorAll('[data-up]').forEach((b) => (b.onclick = () => move(b.dataset.up, -1)));
  box.querySelectorAll('[data-down]').forEach((b) => (b.onclick = () => move(b.dataset.down, 1)));
  box.querySelectorAll('[data-mtr]').forEach((b) => (b.onclick = () => {
    if (confirm('Offer a motion to recommit on behalf of the minority? The House votes on it before passage.')) admin({ type: 'recommit', billId: b.dataset.mtr }, 'Motion to recommit offered');
  }));
}

function renderPetitionsPanel() {
  const box = $('petition-list');
  if (inUse(box.closest('.card'))) return;
  const ps = state.petitions ?? [];
  const live = ps.filter((p) => ['open', 'ripe', 'voting'].includes(p.status));
  const name = (id) => { const s = state.seats.find((x) => x.id === id); return s ? seatLabel(s) : id; };
  const need = (p) => (pub.petitions ?? []).find((x) => x.id === p.id)?.needed ?? '?';
  const stuck = state.bills.filter((b) => b.stage === 'committee' && b.cycle < state.cycle && b.position !== null && !live.some((p) => p.billId === b.id));
  box.innerHTML = `${live.map((p) => {
    const b = state.bills.find((x) => x.id === p.billId);
    return `<div style="border-top:1px solid var(--line-soft);padding:8px 0">
      <div class="between"><b>${p.kind === 'vacate' ? `Motion to vacate (Speaker ${esc(name(p.target))})` : `Discharge ${esc(b?.num ?? '')} ${esc(b?.title ?? '')}`}</b><span class="muted">${p.signers.length + p.botSigners.length} of ${need(p)}${p.status === 'ripe' ? ' · ready for a vote' : p.status === 'voting' ? ' · voting' : ''}</span></div>
      <div class="muted">Students: ${p.signers.map((id) => esc(name(id))).join(', ') || 'none'} · simulated members: ${p.botSigners.length}${p.kind === 'vacate' ? ` · minority votes ${p.minorityStance}` : ''}</div>
      ${p.kind === 'vacate' && p.status !== 'voting' ? `<div class="row" style="margin-top:6px"><label for="iv-stance" style="margin:0">Minority votes</label><select id="iv-stance" style="width:auto;min-height:32px">${['yes', 'no', 'present'].map((x) => `<option value="${x}" ${p.minorityStance === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>` : ''}
    </div>`;
  }).join('') || '<p class="muted" style="margin:0">No petitions are circulating.</p>'}
  <div class="row" style="margin-top:10px">
    ${stuck.length ? `<select id="ip-bill" aria-label="Bill to discharge" style="width:auto;max-width:260px">${stuck.map((b) => `<option value="${b.id}">${esc(b.num)} ${esc(b.title)}</option>`).join('')}</select><button class="btn small" type="button" id="ip-file">File discharge petition</button>` : ''}

  </div>`;
  if ($('ip-file')) $('ip-file').onclick = () => admin({ type: 'discharge', billId: $('ip-bill').value }, 'Petition filed');
  if ($('iv-stance')) $('iv-stance').onchange = (e) => admin({ type: 'vacate-stance', stance: e.target.value }, 'Minority position set');
}

function renderVotePanel() {
  const panel = $('vote-panel');
  const open = state.votes.find((v) => v.status === 'open');
  if (open) {
    const b = open.kind === 'vacate' ? { num: 'Motion to vacate the chair', title: '' } : state.bills.find((x) => x.id === open.billId);
    const eligible = state.seats.filter((s) => s.controller === 'student' && (!open.members || open.members.includes(s.id))).length;
    panel.innerHTML = `<h2>Vote open</h2>
      <p style="margin:8px 0 0;font-weight:600">${esc(b.num)} ${esc(b.title)}</p>
      <p class="muted">${open.kind === 'recommit' ? 'motion to recommit' : open.kind}${open.amendment ? ` to ${fmtPos(open.amendment.position)}` : ''} · ${pub.openVoteCount ?? 0} of ${eligible} students have voted${open.calledBy ? ` · called by ${esc(seatLabel(state.seats.find((x) => x.id === open.calledBy)))}` : ''}${open.outOfOrder ? ' · <b>taken out of schedule order</b>' : ''}</p>
      <div class="row" style="margin-top:10px"><button class="btn primary" id="close-vote" type="button">Close the vote</button></div>`;
    $('close-vote').onclick = () => admin({ type: 'close-vote', voteId: open.id }, 'Vote closed');
    return;
  }
  if (inUse(panel)) return;
  // The House is continuous: any bill can get the vote its stage calls for, once the House is open.
  const inSession = state.phase === 'session';
  const waiting = inSession ? (state.amendments ?? []).filter((a) => a.status === 'pending') : [];
  const waitingHtml = waiting.length ? `<h3 style="margin-top:4px">Amendments waiting</h3>
    ${waiting.map((a) => {
      const b = state.bills.find((x) => x.id === a.billId);
      const who = state.seats.find((x) => x.id === a.author);
      return `<div style="border-top:1px solid var(--line-soft);padding:10px 0">
        <div><b>${esc(b.num)}</b> ${esc(b.title)}</div>
        <div class="muted">${esc(who ? seatLabel(who) : a.author)} · ${a.scope} · bill now at ${fmtPos(b.position)} · ${a.position === null || a.position === undefined ? '<b>not scored yet</b>' : `scored ${fmtPos(a.position)}; the ${a.scope === 'committee' ? 'chair' : 'Speaker'} can call it`}</div>
        <div style="font-size:14px;margin-top:2px">“${esc(a.note)}”</div>
        <div class="row" style="margin-top:6px;flex-wrap:nowrap">
          <label for="ampos-${a.id}" style="margin:0;white-space:nowrap">Moves it to</label>
          <input id="ampos-${a.id}" type="number" min="-1" max="1" step="0.05" value="${a.position ?? b.position}" style="width:90px;min-height:34px">
          <button class="btn small ${a.position === null || a.position === undefined ? 'primary' : ''}" type="button" data-score-am="${a.id}">${a.position === null || a.position === undefined ? 'Score' : 'Rescore'}</button>
          <button class="btn small" type="button" data-open-am="${a.id}">Open vote</button>
        </div>
      </div>`;
    }).join('')}<hr style="border:none;border-top:1px solid var(--line);margin:12px 0">` : '';
  const kindsFor = (b) => {
    if (!inSession) return [];
    if (b.stage === 'committee') return ['committee', 'amendment'];
    if (b.stage === 'floor') return b.recommit?.status === 'pending' ? ['recommit', 'amendment'] : ['floor', 'amendment'];
    return b.stage === 'vetoed' ? ['override'] : [];
  };
  const unscored = state.bills.filter((b) => b.position === null && b.stage === 'committee');
  const sched = pub.floorSchedule ?? [];
  const rank = (b) => { const i = sched.indexOf(b.id); return i === -1 ? 1e6 + state.bills.indexOf(b) : i; };
  const KIND_LABEL = { recommit: 'motion to recommit', floor: 'passage', committee: 'committee vote' };
  const options = state.bills.filter((b) => kindsFor(b).length && b.position !== null).sort((a, b) => rank(a) - rank(b)).flatMap((b) => kindsFor(b).map((k) => `<option value="${b.id}|${k}">${esc(b.num)} ${esc(b.title)} · ${KIND_LABEL[k] ?? k}</option>`));
  if (inSession && (state.petitions ?? []).some((p) => p.kind === 'vacate' && p.status === 'ripe')) options.unshift('<option value="|vacate">Motion to vacate the chair (privileged: vote now)</option>');
  panel.innerHTML = `${waitingHtml}<h2>Open a vote</h2>
    ${options.length ? `<p class="muted">Pick "amendment" to offer one yourself on a student's behalf.</p>` : ''}${inSession && unscored.length ? `<p class="muted">${unscored.length} bill${unscored.length > 1 ? 's need' : ' needs'} a score before a vote (see Bills).</p>` : ''}
    ${options.length ? `<form id="vote-form">
      <label for="vf-pick">Bill and vote</label><select id="vf-pick">${options.join('')}</select>
      <div id="amend-fields" class="hidden">
        <label for="vf-pos">Amendment moves the bill to</label><input id="vf-pos" type="number" min="-1" max="1" step="0.05" value="0">
        <label for="vf-author">Offered by</label><select id="vf-author"><option value="">(no credit)</option>${state.seats.filter((s) => s.studentId).map((s) => `<option value="${s.id}">${esc(seatLabel(s))}</option>`).join('')}</select>
      </div>
      <div class="row" style="margin-top:12px"><button class="btn primary" type="submit">Open the vote</button></div>
    </form>` : '<p class="muted">No bill is at a stage for a vote.</p>'}`;
  panel.querySelectorAll('[data-score-am]').forEach((b) => (b.onclick = () =>
    admin({ type: 'score-amendment', amendmentId: b.dataset.scoreAm, position: +$(`ampos-${b.dataset.scoreAm}`).value }, 'Amendment scored')));
  panel.querySelectorAll('[data-open-am]').forEach((b) => (b.onclick = () =>
    admin({ type: 'open-vote', amendmentId: b.dataset.openAm, position: +$(`ampos-${b.dataset.openAm}`).value }, 'Amendment vote opened')));
  const f = $('vote-form');
  if (!f) return;
  const sync = () => $('amend-fields').classList.toggle('hidden', !$('vf-pick').value.endsWith('|amendment'));
  $('vf-pick').addEventListener('change', sync); sync();
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const [billId, kind] = $('vf-pick').value.split('|');
    const body = kind === 'vacate' ? { type: 'open-vote', kind } : { type: 'open-vote', billId, kind };
    if (kind === 'amendment') body.amendment = { position: +$('vf-pos').value, author: $('vf-author').value || null };
    admin(body, 'Vote opened');
  });
}

function renderRoster() {
  const t = $('roster-table');
  if (inUse(t)) return;
  const students = Object.values(state.students);
  $('roster-count').textContent = `${students.length} students`;
  const openSeats = state.seats.filter((s) => s.roleOrder !== null && s.roleOrder !== undefined && !s.studentId).sort((a, b) => a.roleOrder - b.roleOrder);
  const rows = students.map((st) => {
    const s = state.seats.find((x) => x.id === st.seatId);
    const ss = state.studentScores?.[st.id];
    const sc = ss ? ss.goals : { reelection: 0, policy: 0, influence: 0 };
    return `<tr>
      <td style="min-width:150px"><b>${esc(st.name)}</b><div class="muted">${s ? `${esc(s.districtName)} · lean ${s.lean > 0 ? 'R+' + s.lean : 'D+' + -s.lean}` : `Lost ${esc(st.election?.districtName ?? 'their seat')} in the ${st.election?.type === 'general' ? 'general election' : 'midterm'}`}</div></td>
      <td style="font-family:ui-monospace,monospace;font-size:15px">${esc(st.joinCode)}</td>
      <td style="min-width:220px">${s ? `<span class="party-${s.party}">${s.party}</span> · ${esc(seatTitle(s))}
        <div style="margin-top:4px">${s.committees.map((c) => `<span class="pill" style="display:inline-flex;gap:4px;align-items:center;margin:2px 4px 2px 0">${esc(COMMITTEE_LABELS[c])}${s.role === `chair-${c}` ? ' (chair)' : s.role === `ranking-${c}` ? ' (ranking)' : `<button type="button" data-cm-remove="${c}" data-seat="${s.id}" aria-label="Take ${esc(st.name)} off ${esc(COMMITTEE_LABELS[c])}" style="border:none;background:none;cursor:pointer;padding:0 2px;font-weight:700;color:var(--muted)">×</button>`}</span>`).join('') || '<span class="muted">No committees yet</span>'}</div>
        <select data-cm-add="${s.id}" aria-label="Add ${esc(st.name)} to a committee" style="min-height:32px;margin-top:4px;font-size:13px;padding:4px 8px"><option value="">Add to committee…</option>${Object.entries(COMMITTEE_LABELS).filter(([k]) => !s.committees.includes(k)).map(([k, n]) => `<option value="${k}">${esc(n)}</option>`).join('')}</select>` : '—'}</td>
      <td>${sc.reelection} / ${sc.policy} / ${sc.influence} · <b>${ss?.total ?? 0}</b><div class="muted">${st.weights ? `${st.weights.reelection}-${st.weights.policy}-${st.weights.influence}` : 'weights not set'}${(st.elections ?? (st.election ? [st.election] : [])).map((e) => ` · ${e.won ? 'won' : 'lost'} ${e.type === 'general' ? 'general' : 'midterm'}`).join('')}</div></td>
      <td>${state.capital[st.seatId] ?? '—'}</td>
      <td style="min-width:150px"><div class="row" style="flex-direction:column;align-items:stretch;gap:6px">
        ${s ? `<button class="btn small ${s.controller === 'autopilot' ? 'on' : ''}" data-auto="${s.id}" data-on="${s.controller !== 'autopilot'}" type="button">${s.controller === 'autopilot' ? 'Autopilot on' : 'Autopilot'}</button>` : ''}
        <select class="small" data-move="${st.id}" aria-label="Move ${esc(st.name)} to another role" style="min-height:34px;font-size:13px;padding:4px 8px"><option value="">Move to…</option>${openSeats.map((o) => `<option value="${o.id}">${esc(roleLabel(o.role))} (${o.party}, ${o.districtName})</option>`).join('')}</select>
        <button class="btn small danger" data-remove="${st.id}" data-name="${esc(st.name)}" type="button">Remove</button>
      </div></td></tr>`;
  });
  t.innerHTML = `<thead><tr><th>Student</th><th>Join code</th><th>Post and committees</th><th>Reelection / policy / influence · total</th><th>Capital</th><th></th></tr></thead><tbody>${rows.join('')}</tbody>`;
  t.querySelectorAll('[data-auto]').forEach((b) => (b.onclick = () => admin({ type: 'autopilot', seatId: b.dataset.auto, on: b.dataset.on === 'true' }, 'Updated')));
  t.querySelectorAll('[data-remove]').forEach((b) => (b.onclick = () => {
    if (confirm(`Remove ${b.dataset.name}? Their seat goes to a bot.`)) admin({ type: 'remove-student', studentId: b.dataset.remove }, 'Student removed');
  }));
  t.querySelectorAll('[data-cm-add]').forEach((sel) => (sel.onchange = () => {
    if (sel.value) admin({ type: 'committee-add', seatId: sel.dataset.cmAdd, committee: sel.value }, 'Committee added');
  }));
  t.querySelectorAll('[data-cm-remove]').forEach((b) => (b.onclick = () => admin({ type: 'committee-remove', seatId: b.dataset.seat, committee: b.dataset.cmRemove }, 'Committee removed')));
  t.querySelectorAll('[data-move]').forEach((sel) => (sel.onchange = () => {
    if (sel.value) admin({ type: 'move-student', studentId: sel.dataset.move, toSeatId: sel.value }, 'Student moved');
  }));
}

function renderBotForm() {
  const form = $('bot-form');
  if (inUse(form)) return;
  if (!$('bb-committee').options.length) $('bb-committee').innerHTML = Object.entries(COMMITTEE_LABELS).filter(([k]) => k !== 'rules').map(([k, n]) => `<option value="${k}">${esc(n)}</option>`).join('');
  const keep = $('bb-sponsor').value;
  const posts = ALL_POSTS;
  const bots = state.seats.filter((s) => s.controller !== 'student' && !s.studentId);
  const leaders = posts.map((r) => bots.find((s) => s.role === r)).filter(Boolean);
  const rest = bots.filter((s) => !leaders.includes(s)).sort((a, b) => a.ideology - b.ideology);
  $('bb-sponsor').innerHTML = `<optgroup label="Leaders and committee posts">${leaders.map((s) => `<option value="${s.id}">${esc(roleLabel(s.role))} · ${esc(s.districtName)} (${s.party})</option>`).join('')}</optgroup>
    <optgroup label="Other members">${rest.map((s) => `<option value="${s.id}">${esc(s.districtName)} (${s.party}) · ${fmtPos(s.ideology)}</option>`).join('')}</optgroup>`;
  if (keep) $('bb-sponsor').value = keep;
}

function projectsCell(b) {
  const ps = (state.projects ?? []).filter((p) => p.billId === b.id && ['approved', 'requested'].includes(p.status));
  const who = (id) => { const s = state.seats.find((x) => x.id === id); return s ? seatLabel(s) : id; };
  const open = state.rules.earmarks && b.stage === 'committee';
  if (!ps.length && !open) return '';
  return `<div style="margin-top:6px;font-size:13px">${ps.length ? `<b>Projects:</b>${ps.map((p) => `<div style="margin-top:2px">${esc(who(p.seatId))}: ${esc(p.text)}${p.status === 'requested' ? ' <span class="muted">(requested)</span>' : ''}
      ${p.status === 'requested' ? `<button class="btn-link" type="button" data-pyes="${p.id}">approve</button>` : ''}<button class="btn-link" type="button" data-pno="${p.id}">${p.status === 'requested' ? 'decline' : 'remove'}</button></div>`).join('')}` : ''}
    ${open && ps.filter((p) => p.status === 'approved').length < 5 ? `<details style="margin-top:4px"><summary class="muted" style="cursor:pointer">Add a project (as the chair)</summary><div class="row" style="margin-top:4px">
      <select id="ia-seat-${b.id}" style="width:auto;max-width:220px;min-height:32px">${state.seats.map((x) => `<option value="${x.id}">${esc(seatLabel(x))}</option>`).join('')}</select>
      <input type="text" maxlength="100" id="ia-text-${b.id}" placeholder="What the project is" style="min-width:150px;min-height:32px"><button class="btn small" type="button" data-padd="${b.id}">Add</button></div></details>` : ''}</div>`;
}

function renderBills() {
  const t = $('bills');
  if (inUse(t)) return;
  const stud = (id) => { const s = state.seats.find((x) => x.id === id); return s ? seatLabel(s) : id; };
  const sq = (b) => state.settings.statusQuo?.[b.committee] ?? 0;
  const kind = state.rules.cueSource === 'leader' ? 'leader' : 'chair';
  const live = (b) => b.position !== null && ['committee', 'reported', 'floor', 'vetoed'].includes(b.stage);
  const cueWord = (c) => (c === 1 ? 'supports' : c === -1 ? 'opposes' : 'silent');
  const cueCell = (b) => {
    if (!live(b)) return '<span class="muted">—</span>';
    const eff = b.effectiveCues ?? {};
    return ['R', 'D'].map((p) => {
      const ov = b.cueOverrides?.[kind]?.[p];
      const auto = eff[kind]?.[p];
      return `<label class="muted" style="margin:0 0 4px;font-weight:400" for="cue-${b.id}-${p}">${p}: ${cueWord(auto)}${eff.source?.[kind]?.[p] === 'instructor' ? ' (you)' : eff.source?.[kind]?.[p] === 'student' ? ' (student)' : ' (auto)'}</label>
        <select id="cue-${b.id}-${p}" data-cue-bill="${b.id}" data-cue-party="${p}" style="min-height:32px;width:130px;margin-bottom:6px">
          <option value="auto" ${ov === undefined ? 'selected' : ''}>Automatic</option>
          <option value="1" ${ov === 1 ? 'selected' : ''}>Support</option>
          <option value="0" ${ov === 0 ? 'selected' : ''}>Silent</option>
          <option value="-1" ${ov === -1 ? 'selected' : ''}>Oppose</option></select>`;
    }).join('');
  };
  t.innerHTML = `<thead><tr><th>Bill</th><th>Committee</th><th>Stage</th><th>Position</th><th>${kind === 'leader' ? 'Party leader cues' : 'Chair / ranking cues'}</th></tr></thead><tbody>
    ${[...state.bills].reverse().map((b) => `<tr>
      <td><b>${esc(b.num)}</b> ${esc(b.title)}${b.kind === 'cr' ? ` <span class="pill">CR · ${b.crCycles}</span>` : b.kind === 'appropriations' ? ' <span class="pill">Full-year</span>' : ''}<div class="muted">${esc(stud(b.sponsor))} · week ${b.cycle}</div>
        ${b.description ? `<details ${b.position === null ? 'open' : ''} style="margin-top:4px"><summary class="muted" style="cursor:pointer">What it does</summary><p style="margin:6px 0 0;white-space:pre-line;font-size:14px">${esc(b.description)}</p></details>` : ''}
        ${projectsCell(b)}
        ${b.stage === 'reported' ? `<div class="row" style="margin-top:6px">${['open', 'structured', 'closed'].map((r) => `<button class="btn small" data-rule="${r}" data-bill="${b.id}" type="button">${r} rule</button>`).join('')}</div>` : ''}
      </td>
      <td>${COMMITTEE_LABELS[b.committee]}</td>
      <td><span class="pill ${b.stage}">${STAGE_LABELS[b.stage] ?? b.stage}</span>${b.rule ? `<div class="muted">${b.rule} rule</div>` : ''}</td>
      <td style="min-width:190px">${b.stage === 'committee' ? `
        <div class="row" style="flex-wrap:nowrap"><input type="number" min="-1" max="1" step="0.05" id="score-${b.id}" value="${b.position ?? ''}" placeholder="−1 to +1" aria-label="Score for ${esc(b.num)}" style="width:90px;min-height:34px">
        <button class="btn small ${b.position === null ? 'primary' : ''}" type="button" data-score="${b.id}">${b.position === null ? 'Score' : 'Rescore'}</button></div>
        ${b.position !== null ? `<button class="btn small" type="button" data-floor="${b.id}" style="margin-top:6px">Send to floor</button>` : ''}
        <div class="muted">−1 liberal · +1 conservative · status quo ${fmtPos(sq(b))}</div>`
        : fmtPos(b.position)}</td>
      <td>${cueCell(b)}</td>
    </tr>`).join('') || '<tr><td colspan="5" class="muted">No bills yet.</td></tr>'}</tbody>`;
  t.querySelectorAll('[data-cue-bill]').forEach((sel) => (sel.onchange = () =>
    admin({ type: 'cue-override', billId: sel.dataset.cueBill, kind, party: sel.dataset.cueParty, cue: sel.value === 'auto' ? null : +sel.value }, 'Cue updated')));
  t.querySelectorAll('[data-rule]').forEach((b) => (b.onclick = () => admin({ type: 'rule', billId: b.dataset.bill, rule: b.dataset.rule }, 'Rule set')));
  t.querySelectorAll('[data-pyes]').forEach((b) => (b.onclick = () => admin({ type: 'decide-project', projectId: b.dataset.pyes, approve: true }, 'Project approved')));
  t.querySelectorAll('[data-pno]').forEach((b) => (b.onclick = () => admin({ type: 'decide-project', projectId: b.dataset.pno, approve: false }, 'Project removed')));
  t.querySelectorAll('[data-padd]').forEach((b) => (b.onclick = () => admin({ type: 'add-project', billId: b.dataset.padd, seatId: $(`ia-seat-${b.dataset.padd}`).value, text: $(`ia-text-${b.dataset.padd}`).value }, 'Project added')));
  t.querySelectorAll('[data-floor]').forEach((b) => (b.onclick = () => {
    if (confirm('Skip committee and send this bill to the floor?')) admin({ type: 'send-to-floor', billId: b.dataset.floor }, 'Sent to the floor');
  }));
  t.querySelectorAll('[data-score]').forEach((b) => (b.onclick = () => {
    const v = $(`score-${b.dataset.score}`).value;
    if (v === '') return toast('Enter a score from -1 to +1', true);
    admin({ type: 'score', billId: b.dataset.score, position: +v }, 'Bill scored');
  }));
}

// ---------- Wiring ----------

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  key = $('key').value;
  try {
    await api('admin/state', { key }).catch((err) => { if (!/No game yet/.test(err.message)) throw err; });
    sessionStorage.setItem('cs-key', key);
    start();
  } catch (err) { toast(err.message, true); }
});
$('signout').onclick = () => { sessionStorage.removeItem('cs-key'); location.reload(); };
$('advance').onclick = () => admin({ type: 'advance' }, state?.phase === 'setup' ? 'The House is open' : 'Week ended');
$('adopt').onclick = () => {
  const label = $('reform').selectedOptions[0]?.textContent;
  if (confirm(`Adopt "${label}"? This changes how members vote from now on.`)) admin({ type: 'reform', reformId: $('reform').value }, 'Reform adopted');
};
$('ar-post').onchange = () => fillSeatChoices();
$('ar-go').onclick = () => {
  const post = $('ar-post').selectedOptions[0]?.textContent.split(' — ')[0];
  const who = $('ar-seat').selectedOptions[0]?.textContent.split(' · ')[0];
  if (confirm(`Make ${who} the ${post}?`)) admin({ type: 'assign-role', seatId: $('ar-seat').value, role: $('ar-post').value }, 'Post assigned');
};
const syncBotKind = () => {
  const k = $('bb-kind').value;
  $('bb-cr-wrap').classList.toggle('hidden', k !== 'cr');
  if (k !== 'regular') $('bb-committee').value = 'appropriations';
  $('bb-committee').disabled = k !== 'regular';
  $('bb-pos').placeholder = k === 'cr' ? 'status quo' : '';
};
$('bb-kind').onchange = syncBotKind; syncBotKind();
$('bot-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const pos = $('bb-pos').value;
  const bill = { title: $('bb-title').value, committee: $('bb-committee').value, description: $('bb-desc').value, kind: $('bb-kind').value, crCycles: +$('bb-cr').value, position: pos === '' ? null : +pos };
  if ($('bb-start').value === 'floor' && bill.position === null && bill.kind !== 'cr') return toast('Give the bill a score to send it straight to the floor', true);
  api('admin', { method: 'POST', key, body: { type: 'introduce', sponsor: $('bb-sponsor').value, startAt: $('bb-start').value, bill } })
    .then(() => { toast('Bill filed'); $('bot-form').reset(); syncBotKind(); document.activeElement?.blur(); refresh(); })
    .catch((err) => toast(err.message, true));
});
$('deal').onclick = () => { if (confirm('Deal one national and one targeted event now?')) admin({ type: 'deal' }, 'Events dealt'); };
$('fund-set').onclick = () => admin({ type: 'funding-deadline', cycle: +$('fund-cycle').value }, 'Deadline set');
$('fund-clear').onclick = () => admin({ type: 'funding-deadline', cycle: null }, 'Deadline cleared');
$('lcr-file').onclick = () => {
  const n = +$('lcr-cycles').value;
  if (confirm(`File a ${n}-week continuing resolution from the Appropriations chair?`))
    admin({ type: 'introduce', bill: { title: `Continuing Appropriations Act (${n} week${n > 1 ? 's' : ''})`, committee: 'appropriations', kind: 'cr', crCycles: n, description: `Keeps the government funded at current levels for ${n} week${n > 1 ? 's' : ''}. Offered by the Appropriations chair at the request of leadership.` } }, 'CR filed');
};
$('midterm').onclick = () => {
  const ename = nextElectionType() === 'general' ? 'general election' : 'midterm';
  const final = electionsHeld() === 1;
  if (confirm(final ? `Hold the ${ename} now? This ends the game: defeated students lose their seats for good.` : `Hold the ${ename} now? Seats will change hands. Defeated students come back as freshmen in new districts and lose their posts; then you reorganize the House.`)) admin({ type: 'midterm', swingToMajority: +$('swing').value }, `${ename[0].toUpperCase() + ename.slice(1)} held`);
};
$('export').onclick = () => download('export', `congress-sim-roll-calls-week${state.cycle}.csv`);
$('scores-csv').onclick = () => download('scores', `congress-sim-scores-week${state.cycle}.csv`);
$('backup').onclick = () => download('backup', `congress-sim-backup-week${state.cycle}.json`);
$('restore').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file || !confirm(`Replace the current game with ${file.name}?`)) return;
  try { await admin({ type: 'restore', state: JSON.parse(await file.text()) }, 'Backup restored'); }
  catch { toast('That file is not a valid backup', true); }
};
$('reset').onclick = () => {
  if (!confirm('Start a new game? Download a backup first. The current game will be replaced.')) return;
  settingUp = true;
  state = null; render();
  $('new-form').dataset.replace = 'true';
  $('cancel-new').classList.remove('hidden');
};
$('cancel-new').onclick = () => {
  settingUp = false;
  $('new-form').dataset.replace = '';
  $('cancel-new').classList.add('hidden');
  refresh();
};
$('new-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const roster = $('roster').value.split('\n').map((s) => s.trim()).filter(Boolean);
  const confirmReplace = $('new-form').dataset.replace === 'true';
  const settings = { majorityParty: $('maj-party').value, majoritySeats: +$('maj-size').value, presidentParty: $('pres-party').value, presidentApproval: +$('pres-approval').value, genericBallot: +$('generic-ballot').value, electionType: $('election-type').value, senateMajorityParty: $('sen-party').value, senateMajoritySeats: +$('sen-size').value, filibuster: $('filibuster').value === 'on' };
  api('admin', { method: 'POST', key, body: { type: 'new-game', roster, seed: +$('seed').value || 2027, confirmReplace, settings } })
    .then(() => {
      settingUp = false;
      $('new-form').dataset.replace = '';
      $('cancel-new').classList.add('hidden');
      toast('Game created');
      refresh();
    })
    .catch((err) => toast(err.message, true)); // stay on the form so nothing typed is lost
});
$('add-form').addEventListener('submit', (e) => {
  e.preventDefault();
  admin({ type: 'add-student', name: $('add-name').value }, 'Student added').then(() => ($('add-name').value = ''));
});
$('event-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const card = {
    title: $('ev-title').value, text: $('ev-text').value,
    targets: [...$('ev-targets').selectedOptions].map((o) => o.value),
    approval: +$('ev-appr').value || 0, capital: +$('ev-cap').value || 0,
    mood: { president: +$('ev-dp').value || 0, majority: +$('ev-dm').value || 0 },
  };
  admin({ type: 'event', card }, 'Event released').then(() => $('event-form').reset());
});

function start() {
  $('login').classList.add('hidden');
  $('app').classList.remove('hidden');
  refresh();
  setInterval(() => { if (!document.hidden && !inUse($('app')) && Date.now() - lastTyped > 20000) refresh(); }, 6000);
}

if (key) start();
else $('login').classList.remove('hidden');
