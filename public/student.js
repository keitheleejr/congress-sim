import { api, toast, esc, fmtPos, wordCount, roleLabel, COMMITTEE_LABELS, STAGE_LABELS } from './shared.js';

const $ = (id) => document.getElementById(id);
let code = localStorage.getItem('cs-code');
let view = null;
// A form someone is typing in is never redrawn under them.
// Only a field someone is typing in or choosing from blocks a redraw; a clicked button does not.
const inUse = (el) => { const a = document.activeElement; return !!a && el.contains(a) && ['INPUT', 'SELECT', 'TEXTAREA'].includes(a.tagName) && a.type !== 'file'; };

async function join(c) {
  const r = await api('join', { method: 'POST', body: { code: c } });
  code = c.toUpperCase();
  localStorage.setItem('cs-code', code);
  toast(`Welcome, ${r.name}`);
  start();
}

$('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  join($('code').value.trim()).catch((err) => toast(err.message, true));
});
$('signout').addEventListener('click', () => { localStorage.removeItem('cs-code'); location.reload(); });

async function act(body, okMsg) {
  try {
    await api('action', { method: 'POST', code, body });
    if (okMsg) toast(okMsg);
    document.activeElement?.blur();
    await refresh();
  } catch (err) { toast(err.message, true); }
}

async function refresh() {
  try {
    view = await api('state', { code });
    render();
  } catch (err) {
    if (/join code/.test(err.message)) { localStorage.removeItem('cs-code'); location.reload(); }
    else toast(err.message, true);
  }
}

function seatName(id) {
  const s = view.seats.find((x) => x.id === id);
  if (!s) return id;
  return s.studentName ? `${s.studentName} (${s.party})` : `${s.districtName} (${s.party})`;
}

function render() {
  const me = view.me;
  const mySeat = me ? view.seats.find((s) => s.id === me.seatId) : null;
  $('phase').textContent = `Cycle ${view.cycle} · ${view.phaseLabel}`;
  $('rules-chip').textContent = view.rules.cueSource === 'leader' ? 'Party government rules' : 'Committee government rules';
  $('who').textContent = me ? `${me.name} · ${roleLabel(mySeat?.role)}` : '';

  // Seat
  if (!me) {
    $('seat-card').innerHTML = '<h2>You lost your seat</h2><p class="muted">You are still in the game. Your instructor will tell you your new role (lobbyist or leadership staff).</p>';
  }
  if (mySeat) {
    $('seat-card').innerHTML = `
      <div class="between"><h2>My seat</h2><span class="muted">${esc(roleLabel(mySeat.role))}</span></div>
      <p style="margin:8px 0 0;font-weight:600">${esc(mySeat.districtName)} · <span class="party-${mySeat.party}">${mySeat.party === 'R' ? 'Republican' : 'Democrat'}</span></p>
      <p class="muted" style="margin:4px 0 0">District lean ${mySeat.lean > 0 ? 'R+' + mySeat.lean : mySeat.lean < 0 ? 'D+' + -mySeat.lean : 'even'}${mySeat.committees.length ? ' · ' + mySeat.committees.map((c) => COMMITTEE_LABELS[c]).join(', ') : ''}</p>
      <div class="stat-grid">
        <div class="stat"><div class="k">Ideology</div><div class="v">${fmtPos(me.ideology)}</div></div>
        <div class="stat"><div class="k">Loyalty</div><div class="v">${me.loyalty.toFixed(2)}</div></div>
        <div class="stat"><div class="k">Capital</div><div class="v">${me.capital}</div></div>
      </div>
      <div style="margin-top:14px"><div class="between" style="font-size:13px"><b>District approval</b><span>${mySeat.approval} / 100</span></div>
      <div class="bar"><div style="width:${mySeat.approval}%"></div></div></div>`;
  }

  // Weights (cycle 1 only, until set)
  const wc = $('weights-card');
  if (me && !me.weights && view.cycle === 1) {
    wc.classList.remove('hidden');
    if (inUse(wc)) return renderRest();
    wc.innerHTML = `<h2>Choose your career strategy</h2>
      <p class="muted">Split 10 points across your three goals, at least 2 each. Only you and the instructor see this, and it locks after the first session.</p>
      <form id="wform"><div class="stat-grid">
        <div><label for="w1">Reelection</label><input id="w1" type="number" min="2" max="6" value="4"></div>
        <div><label for="w2">Good policy</label><input id="w2" type="number" min="2" max="6" value="3"></div>
        <div><label for="w3">Influence</label><input id="w3" type="number" min="2" max="6" value="3"></div>
      </div><div class="row" style="margin-top:12px"><button class="btn primary" type="submit">Lock in my weights</button></div></form>`;
    $('wform').addEventListener('submit', (e) => {
      e.preventDefault();
      act({ type: 'weights', weights: { reelection: +$('w1').value, policy: +$('w2').value, influence: +$('w3').value } }, 'Weights saved');
    });
  } else wc.classList.add('hidden');
  renderRest();
}

function renderRest() {
  const me = view.me;
  const mySeat = me ? view.seats.find((s) => s.id === me.seatId) : null;

  // Score
  if (me?.scoreDetail) {
    const sd = me.scoreDetail;
    const goal = (k, label) => `<div style="margin-top:10px"><div class="between" style="font-size:13px"><span><b>${label}</b> <span class="muted">× ${sd.weights[k]}</span></span><span>${sd.goals[k]}</span></div><div class="bar" style="height:8px"><div style="width:${sd.goals[k]}%;background:#3E6FB0"></div></div></div>`;
    $('score-card').innerHTML = `<div class="between"><h2>My score</h2><span class="muted">${me.weights ? 'Weights are private' : 'Weights not set yet'}</span></div>
      ${goal('reelection', 'Reelection')}${goal('policy', 'Good policy')}${goal('influence', 'Influence')}
      <p style="margin:12px 0 0;font-size:13px"><b>Weighted total:</b> ${sd.total} of 1,000</p>`;
  }

  // Events that hit me, newest first
  const mine = view.events.filter((e) => !e.targets?.length || e.targets.includes(me?.seatId)).slice(-2).reverse();
  $('events').innerHTML = mine.map((e) => `<div class="card alert" style="margin-bottom:12px"><div class="muted" style="color:var(--warn);font-weight:700;text-transform:uppercase;letter-spacing:.06em">Event · cycle ${e.cycle}</div><h3 style="margin-top:4px">${esc(e.title)}</h3><p style="margin:6px 0 0">${esc(e.text ?? '')}</p></div>`).join('');

  renderIntro(mySeat);
  renderAmend(mySeat);
  renderSpeech(mySeat);
  renderSpend();
  renderVote(mySeat);
  renderWhip(mySeat);
  renderScale(me);
  renderBills(mySeat);
  renderResults();
}

let editing = null; // bill id the sponsor is revising

function renderIntro(mySeat) {
  const card = $('intro-card');
  if (view.phase !== 'introduction' || !mySeat) { card.classList.add('hidden'); editing = null; return; }
  card.classList.remove('hidden');
  if (inUse(card) && card.dataset.mode === (editing ?? 'new')) return;
  const bill = editing ? view.bills.find((b) => b.id === editing && b.stage === 'committee') : null;
  if (editing && !bill) editing = null;
  card.dataset.mode = editing ?? 'new';
  const mineCount = view.bills.filter((b) => b.sponsor === mySeat.id && b.cycle === view.cycle && b.stage !== 'withdrawn').length;
  const v = bill ?? { title: '', committee: 'agriculture', description: '' };
  card.innerHTML = `<h2>${bill ? `Revise ${esc(bill.num)}` : 'Introduce a bill'}</h2>
    <p class="muted">${bill ? 'Revising clears the score and the cues, so the instructor rescores it and leaders weigh in again.' : `${mineCount} of 2 used this cycle. Say what the bill does; your instructor places it on the left-right scale.`}</p>
    <form id="iform">
      <label for="bt">Title</label><input id="bt" type="text" maxlength="80" required value="${esc(v.title)}">
      <label for="bc">Committee</label><select id="bc">${Object.entries(COMMITTEE_LABELS).filter(([k]) => k !== 'rules').map(([k, label]) => `<option value="${k}" ${v.committee === k ? 'selected' : ''}>${label}</option>`).join('')}</select>
      <label for="bd">What the bill does <span class="muted" id="bdc"></span></label>
      <textarea id="bd" required style="min-height:160px" placeholder="Who it affects, what it changes, what it costs, how it is paid for.">${esc(v.description ?? '')}</textarea>
      <div class="row" style="margin-top:12px">
        <button class="btn primary" type="submit" ${!bill && mineCount >= 2 ? 'disabled' : ''}>${bill ? 'Save changes' : 'Introduce'}</button>
        ${bill ? '<button class="btn" type="button" id="bcancel">Cancel</button>' : ''}
      </div>
    </form>`;
  const f = $('iform');
  const count = () => { const n = wordCount($('bd').value); $('bdc').textContent = `(${n} of 500 words)`; $('bdc').style.color = n > 500 ? 'var(--warn)' : ''; };
  $('bd').addEventListener('input', count); count();
  if (bill) $('bcancel').onclick = () => { editing = null; document.activeElement?.blur(); renderIntro(mySeat); };
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    if (wordCount($('bd').value) > 500) return toast('Keep the description to 500 words', true);
    const data = { title: $('bt').value, committee: $('bc').value, description: $('bd').value };
    if (bill) { const id = editing; editing = null; act({ type: 'edit-bill', billId: id, bill: data }, 'Bill revised'); }
    else act({ type: 'introduce', bill: data }, 'Bill introduced');
  });
}

// Bills this member may amend right now: committee members in markup, anyone on the floor
// unless the rule is closed (or a structured rule's two amendment votes are used).
function amendableBills(mySeat) {
  return view.bills.filter((b) => {
    if (b.cycle !== view.cycle) return false;
    if (b.stage === 'committee') return view.phase === 'committee' && mySeat.committees.includes(b.committee);
    if (b.stage === 'floor') {
      if (view.phase !== 'floor' || b.rule === 'closed') return false;
      const used = view.votes.filter((v) => v.billId === b.id && v.kind === 'amendment' && v.stage === 'floor').length;
      return !(b.rule === 'structured' && used >= 2);
    }
    return false;
  });
}

function renderAmend(mySeat) {
  const card = $('amend-card');
  if (!mySeat) { card.classList.add('hidden'); return; }
  const bills = amendableBills(mySeat);
  const mine = (view.amendments ?? []).filter((a) => a.author === mySeat.id && a.cycle === view.cycle);
  if (!bills.length && !mine.length) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  if (inUse(card)) return;
  const label = { pending: 'Waiting for a vote', voting: 'Being voted on', adopted: 'Adopted', rejected: 'Rejected', withdrawn: 'Withdrawn', lapsed: 'Lapsed' };
  card.innerHTML = `<h2>Offer an amendment</h2>
    ${bills.length ? `<p class="muted">Say what your amendment does. ${view.phase === 'committee' ? 'In markup, only committee members vote on it.' : 'The whole House votes on it.'} Your instructor decides how far it moves the bill and calls the vote.</p>
    <form id="aform">
      <label for="ab">Bill</label><select id="ab">${bills.map((b) => `<option value="${b.id}">${esc(b.num)} ${esc(b.title)}${b.rule ? ` (${b.rule} rule)` : ''}</option>`).join('')}</select>
      <label for="an">What it does <span class="muted" id="anc">(0 of 140 characters)</span></label>
      <input id="an" type="text" maxlength="140" required placeholder="e.g. Exempts farm equipment from the new tariffs">
      <div class="row" style="margin-top:12px"><button class="btn primary" type="submit">Offer amendment</button></div>
    </form>` : '<p class="muted">No bill you can amend right now.</p>'}
    ${mine.length ? `<div style="margin-top:14px">${mine.map((a) => {
      const b = view.bills.find((x) => x.id === a.billId);
      return `<div class="between" style="border-top:1px solid var(--line-soft);padding:8px 0;font-size:14px"><span><b>${esc(b?.num)}:</b> ${esc(a.note)}${a.position !== null && a.position !== undefined ? ` <span class="muted">(${fmtPos(a.from)} → ${fmtPos(a.position)})</span>` : ''}<br><span class="muted">${label[a.status] ?? a.status}</span></span>
        ${a.status === 'pending' ? `<button class="btn small" type="button" data-unamend="${a.id}">Withdraw</button>` : ''}</div>`;
    }).join('')}</div>` : ''}`;
  if (bills.length) {
    $('an').addEventListener('input', () => ($('anc').textContent = `(${$('an').value.length} of 140 characters)`));
    $('aform').addEventListener('submit', (e) => {
      e.preventDefault();
      act({ type: 'amend', billId: $('ab').value, note: $('an').value }, 'Amendment offered');
    });
  }
  card.querySelectorAll('[data-unamend]').forEach((b) => (b.onclick = () => act({ type: 'withdraw-amendment', amendmentId: b.dataset.unamend }, 'Amendment withdrawn')));
}

function speakableBills(mySeat) {
  return view.bills.filter((b) => b.cycle === view.cycle && b.position !== null && (
    (b.stage === 'committee' && view.phase === 'committee' && mySeat.committees.includes(b.committee)) ||
    (['floor', 'reported', 'vetoed'].includes(b.stage) && ['rules', 'floor'].includes(view.phase))));
}

function renderSpeech(mySeat) {
  const card = $('speech-card');
  if (!mySeat) { card.classList.add('hidden'); return; }
  const bills = speakableBills(mySeat);
  const mine = (view.speeches ?? []).filter((x) => x.seatId === mySeat.id && x.cycle === view.cycle);
  if (!bills.length && !mine.length) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  if (inUse(card)) return;
  card.innerHTML = `<h2>Make a statement</h2>
    ${bills.length ? `<p class="muted">Argue for or against a bill in writing (up to 150 words). Your instructor scores it, and a strong statement can move undecided members. Speeches you give in class count too.</p>
    <form id="spform">
      <label for="spb">Bill</label><select id="spb">${bills.map((b) => `<option value="${b.id}">${esc(b.num)} ${esc(b.title)} (${b.stage === 'committee' ? 'committee' : 'floor'})</option>`).join('')}</select>
      <label for="sps">I speak</label><select id="sps"><option value="1">For the bill</option><option value="-1">Against the bill</option></select>
      <label for="spt">Statement <span class="muted" id="spc">(0 of 150 words)</span></label>
      <textarea id="spt" required style="min-height:110px"></textarea>
      <div class="row" style="margin-top:12px"><button class="btn primary" type="submit">Submit statement</button></div>
    </form>` : '<p class="muted">No bill is being debated where you can speak right now.</p>'}
    ${mine.length ? `<div style="margin-top:14px">${mine.map((x) => {
      const b = view.bills.find((y) => y.id === x.billId);
      return `<div style="border-top:1px solid var(--line-soft);padding:8px 0;font-size:14px"><b>${esc(b?.num)}</b> · ${x.stance > 0 ? 'for' : 'against'} · ${x.kind === 'spoken' ? 'in class' : 'written'} · ${x.scope}<br><span class="muted">${x.status === 'scored' ? `Scored ${x.quality} of 5` : 'Awaiting score'}</span></div>`;
    }).join('')}</div>` : ''}`;
  if (bills.length) {
    $('spt').addEventListener('input', () => { const n = wordCount($('spt').value); $('spc').textContent = `(${n} of 150 words)`; $('spc').style.color = n > 150 ? 'var(--warn)' : ''; });
    $('spform').addEventListener('submit', (e) => {
      e.preventDefault();
      if (wordCount($('spt').value) > 150) return toast('Keep it to 150 words', true);
      act({ type: 'statement', billId: $('spb').value, stance: +$('sps').value, text: $('spt').value }, 'Statement submitted');
    });
  }
}

function sponsorControls(bill, mySeat) {
  if (view.phase !== 'introduction' || bill.stage !== 'committee' || bill.sponsor !== mySeat?.id) return '';
  return `<div class="row" style="margin-top:6px"><button class="btn small" data-edit="${bill.id}" type="button">Revise</button><button class="btn small danger" data-withdraw="${bill.id}" type="button">Withdraw</button></div>`;
}

function renderSpend() {
  const card = $('spend-card');
  const live = view.bills.filter((b) => b.cycle === view.cycle && ['committee', 'reported', 'floor'].includes(b.stage));
  if (!view.me || !live.length) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  if (inUse(card)) return;
  const bots = view.seats.filter((s) => s.controller !== 'student' && s.id !== view.me.seatId)
    .sort((a, b) => (a.ideology ?? a.lean / 40) - (b.ideology ?? b.lean / 40));
  card.innerHTML = `<h2>Spend capital</h2><p class="muted">Lean on a member before a vote. Each step costs that member's price.${view.cycle === 1 ? ' Members\' positions show from cycle 2.' : ''}</p>
    <form id="sform">
      <label for="sb">Bill</label><select id="sb">${live.map((b) => `<option value="${b.id}">${esc(b.num)} ${esc(b.title)}</option>`).join('')}</select>
      <label for="st">Member</label><select id="st">${bots.map((s) => `<option value="${s.id}">${esc(s.districtName)} (${s.party}) · price ${s.price}${s.ideology !== undefined ? ` · ${fmtPos(s.ideology)}` : ''}</option>`).join('')}</select>
      <label for="sn">Steps</label><input id="sn" type="number" min="1" max="5" value="1">
      <div class="row" style="margin-top:12px"><button class="btn" type="submit">Spend</button></div>
    </form>`;
  const f = $('sform');
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    act({ type: 'spend', billId: $('sb').value, targetSeat: $('st').value, steps: +$('sn').value }, 'Capital spent');
  });
}

function renderVote(mySeat) {
  const card = $('vote-card');
  const open = view.votes.find((v) => v.status === 'open');
  if (!open || !mySeat) { card.classList.add('hidden'); return; }
  const bill = view.bills.find((b) => b.id === open.billId);
  const eligible = !open.members || open.members.includes(mySeat.id);
  card.classList.remove('hidden');
  const kind = { committee: 'Committee vote', floor: 'Floor vote', amendment: 'Amendment vote', override: 'Veto override vote' }[open.kind];
  const am = open.amendment?.id ? (view.amendments ?? []).find((a) => a.id === open.amendment.id) : null;
  const target = open.kind === 'amendment'
    ? `Amendment${am ? `: “${esc(am.note)}”` : ''} — moves the bill from ${fmtPos(bill.position)} to ${fmtPos(open.amendment.position)}`
    : `Bill at ${fmtPos(bill.position)}`;
  card.innerHTML = `<div class="between"><h2>${kind} open</h2><span class="muted">${view.openVoteCount ?? 0} students have voted</span></div>
    <p style="margin:8px 0 0;font-weight:600">${esc(bill.num)} ${esc(bill.title)}</p>
    <p class="muted" style="margin:4px 0 0">${target}${bill.rule ? ` · ${bill.rule} rule` : ''}</p>
    ${eligible ? `<div class="row" style="margin-top:14px">
      ${['yes', 'no', 'present'].map((c) => `<button class="btn ${view.myBallot === c ? 'on' : ''}" data-choice="${c}" type="button" style="flex:1">${c[0].toUpperCase() + c.slice(1)}</button>`).join('')}
    </div><p class="muted" style="margin:8px 0 0">${view.myBallot ? `You voted ${view.myBallot}. You can change it until the vote closes.` : 'You have not voted yet.'}</p>`
      : '<p class="muted">This is a committee vote; you are not on the committee.</p>'}`;
  card.querySelectorAll('[data-choice]').forEach((b) => b.addEventListener('click', () =>
    act({ type: 'ballot', voteId: open.id, choice: b.dataset.choice }, `Voted ${b.dataset.choice}`)));
}

const WHIP_ROLES = ['speaker', 'majority-leader', 'minority-leader']; // leaders whip
let whipBill = null;

async function renderWhip(mySeat) {
  const card = $('whip-card');
  const r = mySeat?.role ?? '';
  const bills = view.bills.filter((b) => b.cycle === view.cycle && ['committee', 'reported', 'floor'].includes(b.stage)
    && (b.sponsor === mySeat?.id || WHIP_ROLES.includes(r) || r === `chair-${b.committee}` || r === `ranking-${b.committee}`));
  if (!bills.length) { card.classList.add('hidden'); return; }
  if (inUse(card)) return;
  if (!bills.some((b) => b.id === whipBill)) whipBill = bills[0].id;
  let w;
  try { w = await api(`whip?bill=${whipBill}`, { code }); } catch (err) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  if (w.unscored) {
    card.innerHTML = `<div class="between"><h2>Whip count</h2><select id="whip-pick" aria-label="Bill to whip" style="width:auto;min-width:260px">${bills.map((b) => `<option value="${b.id}" ${b.id === whipBill ? 'selected' : ''}>${esc(b.num)} ${esc(b.title)}</option>`).join('')}</select></div><p class="muted">This bill has not been scored yet, so there is nothing to count.</p>`;
    $('whip-pick').onchange = (e) => { whipBill = e.target.value; e.target.blur(); renderWhip(mySeat); };
    return;
  }
  const gettable = w.members.filter((m) => m.vote === 'no' && m.steps > 0 && m.steps <= 5).sort((a, b) => a.cost - b.cost).slice(0, 12);
  const soft = w.members.filter((m) => m.vote === 'yes' && !m.firm && !m.student);
  const studs = w.members.filter((m) => m.student);
  const short = w.need - w.yes;
  card.innerHTML = `<div class="between"><h2>Whip count</h2>
      <select id="whip-pick" aria-label="Bill to whip" style="width:auto;min-width:260px">${bills.map((b) => `<option value="${b.id}" ${b.id === whipBill ? 'selected' : ''}>${esc(b.num)} ${esc(b.title)}</option>`).join('')}</select></div>
    <p style="margin:10px 0 0"><b>${w.scope === 'committee' ? 'Committee' : 'Floor'} projection:</b> ${w.yes} yes · ${w.no} no · ${w.students} ${w.students === 1 ? "student" : "students"} uncounted · need ${w.need}</p>
    <p class="muted" style="margin:4px 0 0">${short > 0 ? `Short ${short} without students.` : short === 0 ? 'Exactly enough without students.' : `${-short} to spare without students.`} ${soft.length} of the yes votes are soft. Projections leave out last-minute wobble and can miss by a few votes. You have ${view.me.capital} capital.</p>
    <div class="scroll" style="margin-top:12px"><table><thead><tr><th>Gettable no votes</th><th>Party</th><th>Steps</th><th>Cost</th><th></th></tr></thead><tbody>
      ${gettable.map((m) => `<tr><td>${esc(m.districtName)} <span class="muted">lean ${m.lean > 0 ? 'R+' + m.lean : 'D+' + -m.lean}</span>${m.favors ? ` <span class="muted">· ${m.favors} bought</span>` : ''}</td><td class="party-${m.party}">${m.party}</td><td>${m.steps}</td><td>${m.cost}</td>
        <td><button class="btn small" type="button" data-buy="${m.id}" data-steps="${m.steps}" ${m.cost > view.me.capital ? 'disabled' : ''}>Buy</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">No one is within reach for 5 steps or fewer.</td></tr>'}
    </tbody></table></div>
    ${studs.length ? `<p class="muted" style="margin:10px 0 0"><b>Students to whip in person:</b> ${studs.map((m) => `${esc(m.name)} (${m.party})`).join(', ')}</p>` : ''}`;
  $('whip-pick').onchange = (e) => { whipBill = e.target.value; e.target.blur(); renderWhip(mySeat); };
  card.querySelectorAll('[data-buy]').forEach((b) => (b.onclick = () =>
    act({ type: 'spend', billId: whipBill, targetSeat: b.dataset.buy, steps: +b.dataset.steps }, 'Vote bought')));
}

function renderScale(me) {
  const live = view.bills.filter((b) => b.cycle === view.cycle && b.position !== null && !['tabled', 'died', 'withdrawn'].includes(b.stage));
  const marks = live.map((b, i) => ({ label: b.num, p: b.position, color: '#3E6FB0', below: i % 2 === 0 }));
  if (me) marks.push({ label: 'You', p: me.ideology, color: '#15202B', below: false, bold: true });
  const pct = (p) => ((p + 1) / 2) * 100;
  $('scale').innerHTML = '<div class="track"></div>' + marks.map((m) => {
    const dot = `<div class="dot" style="background:${m.color};box-shadow:0 0 0 1px ${m.color}"></div>`;
    const lab = `<span style="${m.bold ? 'font-weight:700' : ''}">${esc(m.label)}</span>`;
    return `<div class="mark" style="left:${pct(m.p)}%;top:${m.below ? 40 : 0}px">${m.below ? dot + lab : lab + dot}</div>`;
  }).join('');
}

function cueControls(bill, mySeat) {
  const r = mySeat?.role ?? '';
  const can = r === `chair-${bill.committee}` || r === `ranking-${bill.committee}` || ['speaker', 'majority-leader', 'minority-leader'].includes(r);
  if (!can || !['committee', 'reported', 'floor'].includes(bill.stage)) return '';
  return `<div class="row" style="margin-top:6px">${[[1, 'Support'], [0, 'Silent'], [-1, 'Oppose']].map(([v, l]) =>
    `<button class="btn small" data-cue="${v}" data-bill="${bill.id}" type="button">${l}</button>`).join('')}</div>`;
}

function ruleControls(bill, mySeat) {
  const r = mySeat?.role ?? '';
  const can = view.rules.speakerControlsRules && ['speaker', 'majority-leader'].includes(r);
  if (!can || bill.stage !== 'reported') return '';
  return `<div class="row" style="margin-top:6px">${['open', 'structured', 'closed'].map((x) =>
    `<button class="btn small" data-rule="${x}" data-bill="${bill.id}" type="button">${x[0].toUpperCase() + x.slice(1)} rule</button>`).join('')}</div>`;
}

function bypassControls(bill, mySeat) {
  if (!view.rules.leadershipBypass || !['speaker', 'majority-leader'].includes(mySeat?.role) || bill.stage !== 'committee') return '';
  return `<div class="row" style="margin-top:6px"><button class="btn small" data-bypass="${bill.id}" type="button">Bypass committee</button></div>`;
}

function renderBills(mySeat) {
  const bills = [...view.bills].reverse();
  $('bill-count').textContent = `${view.bills.filter((b) => b.cycle === view.cycle).length} this cycle`;
  const cueText = (c) => (c === 1 ? 'supports' : c === -1 ? 'opposes' : 'silent');
  const cueKind = view.rules.cueSource === 'leader' ? 'leader' : 'chair';
  $('bills').innerHTML = `<thead><tr><th>Bill</th><th>Committee</th><th>Stage</th><th>Position</th><th>${cueKind === 'leader' ? 'Party leaders' : 'Chair / ranking member'}</th></tr></thead><tbody>
    ${bills.map((b) => `<tr>
      <td><div style="font-weight:600">${esc(b.num)} ${esc(b.title)}</div><div class="muted">Sponsor: ${esc(seatName(b.sponsor))} · cycle ${b.cycle}</div>${b.description ? `<details style="margin-top:4px"><summary class="muted" style="cursor:pointer">What it does</summary><p style="margin:6px 0 0;white-space:pre-line;font-size:14px">${esc(b.description)}</p></details>` : ''}${(() => {
        const sts = (view.speeches ?? []).filter((x) => x.billId === b.id && x.text);
        return sts.length ? `<details style="margin-top:4px"><summary class="muted" style="cursor:pointer">Statements (${sts.length})</summary>${sts.map((x) => `<p style="margin:6px 0 0;font-size:14px"><b>${esc(seatName(x.seatId))}</b>, ${x.stance > 0 ? 'for' : 'against'}: ${esc(x.text)}</p>`).join('')}</details>` : '';
      })()}${sponsorControls(b, mySeat)}${cueControls(b, mySeat)}${ruleControls(b, mySeat)}${bypassControls(b, mySeat)}</td>
      <td>${COMMITTEE_LABELS[b.committee]}</td>
      <td><span class="pill ${b.stage}">${STAGE_LABELS[b.stage] ?? b.stage}</span>${b.rule ? `<div class="muted">${b.rule} rule</div>` : ''}${(() => { const n = (view.amendments ?? []).filter((a) => a.billId === b.id && a.status === 'pending').length; return n ? `<div class="muted">${n} amendment${n > 1 ? 's' : ''} waiting</div>` : ''; })()}</td>
      <td style="font-variant-numeric:tabular-nums">${b.position === null ? '<span class="muted">Awaiting score</span>' : fmtPos(b.position)}</td>
      <td class="muted">${b.position === null ? '—' : `R ${cueText(b.effectiveCues?.[cueKind]?.R)}<br>D ${cueText(b.effectiveCues?.[cueKind]?.D)}`}</td>
    </tr>`).join('') || '<tr><td colspan="5" class="muted">No bills yet.</td></tr>'}</tbody>`;
  $('bills').querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => {
    editing = b.dataset.edit; renderIntro(mySeat); $('intro-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }));
  $('bills').querySelectorAll('[data-withdraw]').forEach((b) => b.addEventListener('click', () => {
    if (confirm('Withdraw this bill? It frees one of your two bill slots for this cycle.')) act({ type: 'withdraw-bill', billId: b.dataset.withdraw }, 'Bill withdrawn');
  }));
  $('bills').querySelectorAll('[data-cue]').forEach((b) => b.addEventListener('click', () => act({ type: 'cue', billId: b.dataset.bill, cue: +b.dataset.cue }, 'Cue set')));
  $('bills').querySelectorAll('[data-rule]').forEach((b) => b.addEventListener('click', () => act({ type: 'rule', billId: b.dataset.bill, rule: b.dataset.rule }, 'Rule set')));
  $('bills').querySelectorAll('[data-bypass]').forEach((b) => b.addEventListener('click', () => act({ type: 'bypass', billId: b.dataset.bypass }, 'Sent to the floor')));
}

function renderResults() {
  const closed = view.votes.filter((v) => v.status === 'closed').slice(-8).reverse();
  const me = view.me?.seatId;
  $('results').innerHTML = `<thead><tr><th>Vote</th><th>Result</th><th>Your vote</th></tr></thead><tbody>
    ${closed.map((v) => {
      const b = view.bills.find((x) => x.id === v.billId);
      return `<tr><td><b>${esc(b?.num)}</b> ${esc(b?.title)}<div class="muted">${v.kind}</div></td>
        <td>${v.result.yes}–${v.result.no} <span class="muted">${v.result.passed ? 'passed' : 'failed'}</span></td>
        <td>${me && v.result.ballots[me] ? v.result.ballots[me] : '—'}</td></tr>`;
    }).join('') || '<tr><td colspan="3" class="muted">No votes yet.</td></tr>'}</tbody>`;
}

function start() {
  $('join').classList.add('hidden');
  $('app').classList.remove('hidden');
  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 8000);
}

if (code) start();
else $('join').classList.remove('hidden');
