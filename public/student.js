import { api, toast, esc, fmtPos, wordCount, roleLabel, seatTitle, ordinal, COMMITTEE_LABELS, BILL_COMMITTEES, STAGE_LABELS, ballotLabel } from './shared.js';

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
$('out-close').addEventListener('click', () => $('outcomes').close());
$('mood-dlg-close').addEventListener('click', () => $('mood-dlg').close());
$('lean-cancel').addEventListener('click', () => $('lean-dlg').close());
$('open-outcomes').addEventListener('click', () => { if (view?.me?.outcomes) { fillOutcomes(view.me.outcomes); $('outcomes').showModal(); } });

async function act(body, okMsg) {
  try {
    await api('action', { method: 'POST', code, body });
    if (okMsg) toast(okMsg);
    document.activeElement?.blur();
    await refresh();
  } catch (err) { toast(err.message, true); }
}

let build = null;
async function refresh() {
  try {
    view = await api('state', { code });
    // A new version was deployed: reload, unless the student is typing or a pop-up is open.
    if (build && view.build && view.build !== build && !document.querySelector('dialog[open]') && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) { location.reload(); return; }
    build ??= view.build;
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
  $('phase').textContent = view.phase === 'setup' ? `${ordinal(view.congress ?? 1)} Congress · ${view.phaseLabel}` : `${ordinal(view.congress ?? 1)} Congress · Week ${view.cycle}`;
  $('rules-chip').textContent = view.rules.cueSource === 'leader' ? 'Party government rules' : 'Committee government rules';
  $('who').textContent = me ? `${me.name} · ${mySeat ? seatTitle(mySeat) : ''}` : '';

  // Seat
  if (!me && view.former) {
    const f = view.former, e = f.election, sd = f.scoreDetail;
    $('seat-card').innerHTML = `<h2>You lost your seat</h2>
      <p style="margin:8px 0 0">${e ? `You lost your reelection race in ${esc(e.districtName)} in the ${e.type === 'general' ? 'general election' : 'midterm'}. Your district approval on election day was ${e.approvalOnElectionDay}, which gave you about a ${Math.round(e.odds * 100)}% chance of winning.` : 'You no longer hold a seat.'}</p>
      <div class="stat-grid"><div class="stat"><div class="k">Reelection</div><div class="v">${sd.goals.reelection}</div></div><div class="stat"><div class="k">Policy</div><div class="v">${sd.goals.policy}</div></div><div class="stat"><div class="k">Influence</div><div class="v">${sd.goals.influence}</div></div></div>
      <p style="margin:12px 0 0"><b>Final score: ${sd.total} of 1,000</b> <span class="muted">(reelection is election-day approval, plus 10 for each race you won and minus 10 for each you lost)</span></p>`;
    $('who').textContent = `${f.name} · former member`;
  }
  if (mySeat) {
    $('seat-card').className = `card seat-card seat-${mySeat.party}`;
    $('seat-card').innerHTML = `
      <div class="between" style="display:block"><h2>${esc(me.name ?? 'My seat')}</h2>${seatTitle(mySeat).split(' · ').map((t) => `<div class="muted" style="font-size:14px;margin-top:2px">${esc(t)}</div>`).join('')}</div>
      <p style="margin:8px 0 0;font-weight:600">${esc(mySeat.districtName)} · <span class="party-${mySeat.party}">${mySeat.party === 'R' ? 'Republican' : 'Democrat'}</span></p>
      <p class="muted" style="margin:4px 0 0">District lean ${mySeat.lean > 0 ? 'R+' + mySeat.lean : mySeat.lean < 0 ? 'D+' + -mySeat.lean : 'even'}${mySeat.committees.length ? ' · ' + mySeat.committees.map((c) => COMMITTEE_LABELS[c]).join(', ') : ''}</p>
      <div class="stat-grid">
        <div class="stat"><div class="k">Ideology</div><div class="v">${fmtPos(me.ideology)}</div></div>
        <div class="stat"><div class="k">Loyalty</div><div class="v">${me.loyalty.toFixed(2)}</div></div>
        <div class="stat"><div class="k">Capital</div><div class="v">${me.capital}</div></div>
      </div>
      ${(me.elections ?? []).map((e) => `<p class="delta-up" style="margin:10px 0 0">${e.won
        ? `You won reelection in the ${e.type === 'general' ? 'general election' : 'midterm'} (about a ${Math.round(e.odds * 100)}% chance going in). +10 to your reelection score.`
        : `You lost ${esc(e.districtName)} in the ${e.type === 'general' ? 'general election' : 'midterm'}, but your party picked up ${esc(e.newDistrict ?? 'another seat')} and you won it. You're back as a freshman. −10 to your reelection score.`}</p>`).join('')}
      <div style="margin-top:14px"><div class="between" style="font-size:13px"><b>District approval</b><span>${mySeat.approval} / 100</span></div>
      <div class="bar"><div style="width:${mySeat.approval}%"></div></div></div>`;
  }

  // Agenda: stances and promises
  const ac = $('agenda-card');
  const ag = me?.agenda;
  if (ag) {
    ac.classList.remove('hidden');
    const dir = (p) => (p.dir > 0 ? 'Kept by a law from this committee that moves policy right' : p.dir < 0 ? 'Kept by a law from this committee that moves policy left' : 'Kept by any law from this committee');
    ac.innerHTML = `<div class="between"><h2>What I ran on</h2><span class="muted">${esc(ag.districtType.replace('-', ' '))} district</span></div>
      <div class="stat-grid" style="grid-template-columns:repeat(2,minmax(0,1fr));margin-top:0">
        <div class="stat"><div class="k">Fiscal issues</div><div class="v" style="font-size:16px">${esc(ag.fiscal.label)}</div></div>
        <div class="stat"><div class="k">Social issues</div><div class="v" style="font-size:16px">${esc(ag.social.label)}</div></div>
      </div>
      <p class="muted" style="margin:10px 0 0"><b>Fiscal:</b> taxes, spending, regulation</p>
      <p class="muted" style="margin:2px 0 0"><b>Social:</b> immigration, schools, guns, abortion, civil rights</p>
      <h3 style="margin-top:14px;font-size:15px">My promises to the district</h3>
      <ul style="margin:6px 0 0;padding-left:18px;font-size:14px">${ag.promises.map((p) => `<li style="margin:6px 0"><b>${esc(p.text)}</b><div class="muted">${esc(COMMITTEE_LABELS[p.committee])} · ${dir(p)}${p.kept ? ` · <span class="delta-up">kept ${p.kept}×</span>` : ''}${p.broken ? ` · <span class="delta-down">voted against ${p.broken}×</span>` : ''}</div></li>`).join('')}</ul>
      <p class="muted" style="margin:10px 0 0">When a bill that keeps one of these promises becomes law, voting for it earns you 6 Good policy points and 2 points of approval back home. Voting against a bill that would keep one costs you 2 points of approval.</p>`;
  } else ac.classList.add('hidden');

  // Weights (while the House organizes, until set)
  const wc = $('weights-card');
  if (me && !me.weights && view.phase === 'setup') {
    wc.classList.remove('hidden');
    if (inUse(wc)) return renderRest();
    wc.innerHTML = `<h2>Choose your career strategy</h2>
      <p class="muted">Split 10 points across your three goals, at least 2 each. Only you and the instructor see this, and it locks when the House opens.</p>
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


  renderIntro(mySeat);
  renderAmend(mySeat);
  renderSpeech(mySeat);
  renderVote(mySeat);
  renderFunding();
  renderOutcomes();
  renderMoodAlert(mySeat);
  renderMembers();
  renderCaucus(mySeat);
  renderGavel(mySeat);
  renderRecognize(mySeat);
  renderFloor(mySeat);
  renderPetitions(mySeat);
  renderScale(me);
  renderBills(mySeat);
  renderResults();
}

let editing = null; // bill id the sponsor is revising

function renderIntro(mySeat) {
  const card = $('intro-card');
  if (!mySeat) { card.classList.add('hidden'); editing = null; return; }
  card.classList.remove('hidden');
  if (inUse(card) && card.dataset.mode === (editing ?? 'new')) return;
  const bill = editing ? view.bills.find((b) => b.id === editing && b.stage === 'committee') : null;
  if (editing && !bill) editing = null;
  card.dataset.mode = editing ?? 'new';
  const mineCount = view.bills.filter((b) => b.sponsor === mySeat.id && b.cycle === view.cycle && b.stage !== 'withdrawn').length;
  const v = bill ?? { title: '', committee: 'agriculture', description: '' };
  card.innerHTML = `<h2>${bill ? `Revise ${esc(bill.num)}` : 'Introduce a bill'}</h2>
    <p class="muted">${bill ? 'Revising clears the score and the cues, so the instructor rescores it and leaders weigh in again.' : `${mineCount} of 2 used this week. Say what the bill does; your instructor places it on the left-right scale.`}</p>
    <form id="iform">
      <label for="bt">Title</label><input id="bt" type="text" maxlength="80" required value="${esc(v.title)}">
      ${bill ? '' : `<label for="bk">Type</label><select id="bk">
        <option value="regular">Regular bill</option>
        <option value="cr">Continuing resolution (keeps current funding)</option>
        <option value="appropriations">Full-year appropriations</option></select>
      <div id="bkcr" class="hidden"><label for="bcr">Funds the government for</label><select id="bcr"><option value="1">1 week</option><option value="2">2 weeks</option><option value="3">3 weeks</option></select></div>`}
      <label for="bc">Committee</label><select id="bc">${BILL_COMMITTEES.map((k) => [k, COMMITTEE_LABELS[k]]).map(([k, label]) => `<option value="${k}" ${v.committee === k ? 'selected' : ''}>${label}</option>`).join('')}</select>
      <label for="bd">What the bill does <span class="muted" id="bdc"></span></label>
      <textarea id="bd" required style="min-height:160px" placeholder="Who it affects, what it changes, what it costs, how it is paid for.">${esc(v.description ?? '')}</textarea>
      <div class="row" style="margin-top:12px">
        <button class="btn primary" type="submit" ${!bill && mineCount >= 2 ? 'disabled' : ''}>${bill ? 'Save changes' : 'Introduce'}</button>
        ${bill ? '<button class="btn" type="button" id="bcancel">Cancel</button>' : ''}
      </div>
    </form>`;
  const f = $('iform');
  if (!bill) {
    const syncKind = () => {
      const k = $('bk').value;
      $('bkcr').classList.toggle('hidden', k !== 'cr');
      if (k !== 'regular') $('bc').value = 'appropriations';
      $('bc').disabled = k !== 'regular';
    };
    $('bk').onchange = syncKind; syncKind();
  }
  const count = () => { const n = wordCount($('bd').value); $('bdc').textContent = `(${n} of 500 words)`; $('bdc').style.color = n > 500 ? 'var(--warn)' : ''; };
  $('bd').addEventListener('input', count); count();
  if (bill) $('bcancel').onclick = () => { editing = null; document.activeElement?.blur(); renderIntro(mySeat); };
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    if (wordCount($('bd').value) > 500) return toast('Keep the description to 500 words', true);
    const data = { title: $('bt').value, committee: $('bc').value, description: $('bd').value };
    if (!bill) { data.kind = $('bk').value; data.crCycles = +$('bcr').value; }
    if (bill) { const id = editing; editing = null; act({ type: 'edit-bill', billId: id, bill: data }, 'Bill revised'); }
    else act({ type: 'introduce', bill: data }, 'Bill introduced');
  });
}

// Bills this member may amend right now: committee members in markup, anyone on the floor
// unless the rule is closed (or a structured rule's two amendment votes are used).
function amendableBills(mySeat) {
  return view.bills.filter((b) => {
    if (b.stage === 'committee') return mySeat.committees.includes(b.committee);
    if (b.stage === 'floor') {
      if (b.rule === 'closed') return false;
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
  const mine = (view.amendments ?? []).filter((a) => a.author === mySeat.id && (a.status === 'pending' || a.status === 'voting' || a.cycle === view.cycle));
  if (!bills.length && !mine.length) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  if (inUse(card)) return;
  const label = { pending: 'Waiting for a vote', voting: 'Being voted on', adopted: 'Adopted', rejected: 'Rejected', withdrawn: 'Withdrawn', lapsed: 'Lapsed' };
  card.innerHTML = `<h2>Offer an amendment</h2>
    ${bills.length ? `<p class="muted">Say what your amendment does. In markup only committee members vote on it; on the floor the whole House does. Your instructor decides how far it moves the bill and calls the vote.</p>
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
  return view.bills.filter((b) => b.position !== null && (
    (b.stage === 'committee' && mySeat.committees.includes(b.committee)) ||
    ['floor', 'reported', 'vetoed'].includes(b.stage)));
}

function renderSpeech(mySeat) {
  const card = $('speech-card');
  if (!mySeat) { card.classList.add('hidden'); return; }
  const bills = speakableBills(mySeat);
  const ams = (view.amendments ?? []).filter((a) => ['pending', 'voting'].includes(a.status) && bills.some((b) => b.id === a.billId));
  const mine = (view.speeches ?? []).filter((x) => x.seatId === mySeat.id && x.kind === 'request' && (['pending', 'recognized'].includes(x.status) || x.cycle === view.cycle));
  if (!bills.length && !mine.length) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  if (inUse(card)) return;
  const label = { pending: 'Waiting to be called', scored: 'Spoke', 'not-called': 'Not called', withdrawn: 'Withdrawn' };
  const targetName = (x) => {
    const b = view.bills.find((y) => y.id === x.billId);
    if (!x.amendmentId) return `${b?.num ?? ''} ${b?.title ?? ''}`;
    const a = (view.amendments ?? []).find((y) => y.id === x.amendmentId);
    return `amendment to ${b?.num ?? ''}: “${a?.note ?? ''}”`;
  };
  card.innerHTML = `<h2>I wish to make a statement</h2>
    ${bills.length ? `<p class="muted">Ask to be recognized for or against a bill or an amendment. You'll be called in order; a strong speech can move undecided members.</p>
    <form id="spform">
      <label for="spb">On</label><select id="spb">
        ${bills.map((b) => `<option value="bill:${b.id}">${esc(b.num)} ${esc(b.title)} (${b.stage === 'committee' ? 'committee' : 'floor'})</option>`).join('')}
        ${ams.map((a) => { const b = view.bills.find((y) => y.id === a.billId); return `<option value="am:${a.id}">Amendment to ${esc(b.num)}: “${esc(a.note)}”</option>`; }).join('')}
      </select>
      <label for="sps">I speak</label><select id="sps"><option value="1">For</option><option value="-1">Against</option></select>
      <div class="row" style="margin-top:12px"><button class="btn primary" type="submit">Ask to speak</button></div>
    </form>` : '<p class="muted">Nothing is being debated where you can speak right now.</p>'}
    ${mine.length ? `<div style="margin-top:14px">${mine.map((x) => `<div class="between" style="border-top:1px solid var(--line-soft);padding:8px 0;font-size:14px">
      <span>${x.stance > 0 ? 'For' : 'Against'} ${esc(targetName(x))}<br><span class="muted">${label[x.status] ?? x.status}${x.status === 'scored' ? ` · scored ${x.quality} of 5` : ''}</span></span>
      ${x.status === 'pending' ? `<button class="btn small" type="button" data-unspeak="${x.id}">Withdraw</button>` : ''}</div>`).join('')}</div>` : ''}`;
  if (bills.length) {
    $('spform').addEventListener('submit', (e) => {
      e.preventDefault();
      const [kind, id] = $('spb').value.split(':');
      act({ type: 'speak', ...(kind === 'am' ? { amendmentId: id } : { billId: id }), stance: +$('sps').value }, "You're in line to speak");
    });
  }
  card.querySelectorAll('[data-unspeak]').forEach((b) => (b.onclick = () => act({ type: 'withdraw-speech', speechId: b.dataset.unspeak }, 'Request withdrawn')));
}

function sponsorControls(bill, mySeat) {
  const marked = view.votes.some((v) => v.billId === bill.id) || (view.amendments ?? []).some((a) => a.billId === bill.id);
  if (bill.stage !== 'committee' || marked || bill.sponsor !== mySeat?.id) return '';
  return `<div class="row" style="margin-top:6px"><button class="btn small" data-edit="${bill.id}" type="button">Revise</button><button class="btn small danger" data-withdraw="${bill.id}" type="button">Withdraw</button></div>`;
}

// ---------- Floor powers ----------

// Caucus election (after the caucus reform): each party's students elect their posts.
function renderCaucus(mySeat) {
  const card = $('caucus-card');
  const c = view.caucus;
  if (!mySeat || !c || (!c.open && !c.results?.length) || view.phase !== 'setup') { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  if (inUse(card)) return;
  if (!c.open) {
    card.innerHTML = `<h2>Caucus results</h2><ul style="margin:6px 0 0;padding-left:18px">${c.results.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`;
    return;
  }
  const mates = view.seats.filter((x) => x.studentName && x.party === mySeat.party);
  const mine = view.me.caucusBallot ?? {};
  card.innerHTML = `<div class="between"><h2>${mySeat.party === 'R' ? 'Republican' : 'Democratic'} caucus election</h2><span class="muted">${c.voted} ballot${c.voted === 1 ? '' : 's'} cast so far</span></div>
    <p class="muted" style="margin:0 0 8px">The House voted to let the party caucuses choose. Pick a classmate for each post you want a student to hold; leave a post blank to keep it with a simulated member. Each student can win only one post. Your ballot is secret, and you can change it until your instructor counts the vote.</p>
    <form id="caucus-form"><div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 14px">${view.me.caucusPosts.map((post) => `<div><label for="cv-${post}">${esc(roleLabel(post))}</label><select id="cv-${post}" data-post="${post}"><option value="">Simulated member</option>${mates.map((m) => `<option value="${m.id}" ${mine[post] === m.id ? 'selected' : ''}>${esc(m.studentName)}</option>`).join('')}</select></div>`).join('')}</div>
    <div class="row" style="margin-top:12px"><button class="btn primary" type="submit">${view.me.caucusBallot ? 'Update my ballot' : 'Cast my ballot'}</button></div></form>`;
  $('caucus-form').onsubmit = (e) => {
    e.preventDefault();
    const votes = Object.fromEntries([...card.querySelectorAll('[data-post]')].filter((x) => x.value).map((x) => [x.dataset.post, x.value]));
    act({ type: 'caucus-vote', votes }, 'Ballot cast');
  };
}

// The gavel: a committee chair calls and closes markup votes on their committee's bills; the
// Speaker calls and closes every floor vote. Amendment votes wait for the instructor's score.
function renderGavel(mySeat) {
  const card = $('gavel-card');
  const r = mySeat?.role ?? '';
  const chairOf = r.startsWith('chair-') ? r.slice(6) : null;
  const isSpeaker = r === 'speaker';
  if ((!chairOf || chairOf === 'rules') && !isSpeaker) { card.classList.add('hidden'); return; }
  const open = view.votes.find((v) => v.status === 'open');
  const openBill = open ? view.bills.find((b) => b.id === open.billId) : null;
  const mineOpen = open && (open.members ? chairOf && openBill?.committee === chairOf : isSpeaker);
  const items = [];
  const sched = view.floorSchedule ?? [];
  if (chairOf) {
    for (const b of view.bills.filter((x) => x.stage === 'committee' && x.committee === chairOf)) {
      if (b.position === null) items.push({ b, label: 'waiting for your instructor to score it' });
      else items.push({ b, kind: 'committee', label: 'Committee vote' });
    }
  }
  if (isSpeaker) {
    for (const id of sched) {
      const b = view.bills.find((x) => x.id === id);
      if (b.stage !== 'floor') { items.push({ b, label: 'waiting on a rule' }); continue; }
      if (b.recommit?.status === 'pending') items.push({ b, kind: 'recommit', label: 'Motion to recommit' });
      else items.push({ b, kind: 'floor', label: 'Passage' });
    }
    for (const b of view.bills.filter((x) => x.stage === 'vetoed')) items.push({ b, kind: 'override', label: 'Veto override' });
  }
  const amends = (view.amendments ?? []).filter((a) => a.status === 'pending').filter((a) => {
    const b = view.bills.find((x) => x.id === a.billId);
    return b && (b.stage === 'committee' ? chairOf === b.committee : isSpeaker && b.stage === 'floor');
  });
  if (!items.length && !amends.length && !mineOpen) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  if (inUse(card)) return;
  const nextId = sched.find((id) => view.bills.find((b) => b.id === id)?.stage === 'floor');
  card.innerHTML = `<div class="between"><h2>${isSpeaker ? 'The Speaker\'s gavel' : 'Your committee\'s gavel'}</h2><span class="muted">${isSpeaker ? 'You call floor votes' : `You call votes in ${esc(COMMITTEE_LABELS[chairOf])}`}</span></div>
    ${mineOpen ? `<div class="card notice" style="margin:0 0 12px;padding:12px 14px"><b>Vote open:</b> ${esc(openBill.num)} ${esc(openBill.title)} · ${open.kind === 'recommit' ? 'motion to recommit' : open.kind}<div class="muted" style="margin-top:4px">${view.openVoteCount ?? 0} student${view.openVoteCount === 1 ? '' : 's'} have voted. Close it when you're ready; holding it open is your call.</div>
      <div class="row" style="margin-top:8px"><button class="btn primary" type="button" id="gavel-close">Close the vote</button></div></div>` : ''}
    ${open && !mineOpen ? `<p class="muted" style="margin:0 0 8px">Another vote is open (${esc(openBill?.num ?? '')}). Wait for it to close before calling one.</p>` : ''}
    ${items.map((x) => `<div class="between" style="border-top:1px solid var(--line-soft);padding:9px 0;align-items:center">
      <div><b>${esc(x.b.num)}</b> ${esc(x.b.title)}${isSpeaker && x.b.id === nextId ? ' <span class="pill committee">Next on the schedule</span>' : ''}<div class="muted">${x.label}</div></div>
      ${x.kind && !open ? `<button class="btn small primary" type="button" data-call="${x.b.id}" data-kind="${x.kind}">Call the vote</button>` : ''}</div>`).join('')}
    ${amends.map((a) => { const b = view.bills.find((x) => x.id === a.billId); const ready = a.position !== null && a.position !== undefined; return `<div class="between" style="border-top:1px solid var(--line-soft);padding:9px 0;align-items:center">
      <div>Amendment to <b>${esc(b.num)}</b>: “${esc(a.note)}”<div class="muted">${ready ? 'Ready for a vote' : 'Waiting for your instructor to score it'}</div></div>
      ${ready && !open ? `<button class="btn small primary" type="button" data-call-am="${a.id}">Call the vote</button>` : ''}</div>`; }).join('')}`;
  card.querySelectorAll('[data-call]').forEach((b) => (b.onclick = () => act({ type: 'open-vote', billId: b.dataset.call, kind: b.dataset.kind }, 'Vote open')));
  card.querySelectorAll('[data-call-am]').forEach((b) => (b.onclick = () => act({ type: 'open-vote', amendmentId: b.dataset.callAm }, 'Vote open')));
  if ($('gavel-close')) $('gavel-close').onclick = () => { if (confirm('Close the vote now?')) act({ type: 'close-vote', voteId: open.id }, 'Vote closed'); };
}

// Speaker (floor) and committee chairs (markup): recognize members waiting to speak.
function renderRecognize(mySeat) {
  const card = $('recognize-card');
  const r = mySeat?.role ?? '';
  const billOfId = (id) => view.bills.find((b) => b.id === id);
  const mine = (view.speeches ?? []).filter((x) => ['pending', 'recognized'].includes(x.status)).filter((x) => {
    const b = billOfId(x.billId);
    return x.scope === 'committee' ? r === `chair-${b?.committee}` : r === 'speaker';
  });
  if (!mine.length) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  if (inUse(card)) return;
  const name = (id) => seatName(id);
  const what = (x) => { const b = billOfId(x.billId); const a = x.amendmentId ? (view.amendments ?? []).find((y) => y.id === x.amendmentId) : null; return a ? `amendment to ${b?.num} (“${a.note}”)` : `${b?.num} ${b?.title}`; };
  card.innerHTML = `<div class="between"><h2>${r === 'speaker' ? 'Members seeking recognition' : 'Members seeking recognition in markup'}</h2><span class="muted">${r === 'speaker' ? 'You hold the gavel' : 'You chair the committee'}</span></div>
    <p class="muted" style="margin:0 0 6px">Call on members in any order, or pass them over. Your instructor scores each speech once it's given.</p>
    ${mine.sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).map((x) => `<div class="between" style="border-top:1px solid var(--line-soft);padding:9px 0;align-items:center">
      <div><b>${esc(name(x.seatId))}</b> <span class="muted">wants to speak</span> <b style="color:${x.stance > 0 ? 'var(--good)' : 'var(--warn)'}">${x.stance > 0 ? 'for' : 'against'}</b> ${esc(what(x))}</div>
      ${x.status === 'recognized' ? '<span class="pill reported">Recognized</span>' : `<div class="row" style="flex-wrap:nowrap"><button class="btn small primary" type="button" data-rec="${x.id}">Recognize</button><button class="btn small" type="button" data-pass="${x.id}">Pass over</button></div>`}
    </div>`).join('')}`;
  card.querySelectorAll('[data-rec]').forEach((b) => (b.onclick = () => act({ type: 'recognize', speechId: b.dataset.rec }, 'Recognized')));
  card.querySelectorAll('[data-pass]').forEach((b) => (b.onclick = () => act({ type: 'recognize', speechId: b.dataset.pass, pass: true }, 'Passed over')));
}

// The floor schedule is public. The Majority Leader orders it; the Minority Leader can move
// to recommit a bill before its passage vote.
function renderFloor(mySeat) {
  const card = $('floor-card');
  const ids = view.floorSchedule ?? [];
  if (!ids.length) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  if (inUse(card)) return;
  const r = mySeat?.role ?? '';
  const isML = r === 'majority-leader';
  const isMinL = r === 'minority-leader';
  const passageHeld = (id) => view.votes.some((v) => v.billId === id && v.kind === 'floor');
  card.innerHTML = `<div class="between"><h2>Floor schedule</h2><span class="muted">${isML ? 'You set the order' : isMinL ? 'You can move to recommit' : 'Set by the Majority Leader'}</span></div>
    ${ids.map((id, i) => {
      const b = view.bills.find((x) => x.id === id);
      const mtr = b.recommit ? ` <span class="pill ${b.recommit.status === 'adopted' ? 'failed' : b.recommit.status === 'rejected' ? 'withdrawn' : 'reported'}">Motion to recommit ${b.recommit.status === 'pending' ? 'pending' : b.recommit.status}</span>` : '';
      return `<div class="between" style="border-top:1px solid var(--line-soft);padding:9px 0;align-items:center">
        <div><span class="muted">${i + 1}.</span> <b>${esc(b.num)}</b> ${esc(b.title)} <span class="muted">· ${b.stage === 'reported' ? 'waiting on a rule' : `${b.rule ?? ''} rule`}</span>${mtr}</div>
        <div class="row" style="flex-wrap:nowrap">
          ${isML ? `<button class="btn small" type="button" data-up="${id}" ${i === 0 ? 'disabled' : ''} aria-label="Move ${esc(b.num)} up">▲</button><button class="btn small" type="button" data-down="${id}" ${i === ids.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(b.num)} down">▼</button>` : ''}
          ${isMinL && b.stage === 'floor' && !b.recommit && !passageHeld(id) ? `<button class="btn small" type="button" data-mtr="${id}">Motion to recommit</button>` : ''}
        </div></div>`;
    }).join('')}
    ${isMinL ? '<p class="muted" style="margin:8px 0 0">A motion to recommit sends a bill back to committee if a majority agrees. You get one per bill, before its passage vote.</p>' : ''}`;
  const move = (id, d) => { const o = [...ids]; const i = o.indexOf(id); [o[i], o[i + d]] = [o[i + d], o[i]]; act({ type: 'floor-order', billIds: o }, 'Schedule updated'); };
  card.querySelectorAll('[data-up]').forEach((b) => (b.onclick = () => move(b.dataset.up, -1)));
  card.querySelectorAll('[data-down]').forEach((b) => (b.onclick = () => move(b.dataset.down, 1)));
  card.querySelectorAll('[data-mtr]').forEach((b) => (b.onclick = () => {
    if (confirm('Move to recommit? The House votes on your motion before it votes on the bill.')) act({ type: 'recommit', billId: b.dataset.mtr }, 'Motion to recommit offered');
  }));
}

// ---------- Petitions: discharge and the motion to vacate ----------
function renderPetitions(mySeat) {
  const card = $('petition-card');
  if (!mySeat || view.phase !== 'session') { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  if (inUse(card)) return;
  const ps = view.petitions ?? [];
  const live = ps.filter((p) => ['open', 'ripe', 'voting'].includes(p.status));
  const done = ps.filter((p) => !['open', 'ripe', 'voting'].includes(p.status)).slice(-3).reverse();
  const nameOf = (id) => { const s = view.seats.find((x) => x.id === id); return s?.studentName ?? s?.districtName ?? id; };
  const speaker = view.seats.find((s) => s.role === 'speaker');
  const vacateRule = view.rules.motionToVacate ?? 'majority-caucus';
  const majorityOnly = vacateRule !== 'one-member';
  const canVacate = speaker && speaker.id !== mySeat.id && (!majorityOnly || mySeat.party === view.majorityParty) && !live.some((p) => p.kind === 'vacate');
  const stuck = view.bills.filter((b) => b.stage === 'committee' && b.cycle < view.cycle && b.position !== null && !live.some((p) => p.billId === b.id));
  const title = (p) => p.kind === 'vacate' ? `Motion to vacate the chair${p.target ? ` (Speaker ${esc(nameOf(p.target))})` : ''}` : (() => { const b = view.bills.find((x) => x.id === p.billId); return `Discharge petition: ${esc(b?.num ?? '')} ${esc(b?.title ?? '')}`; })();
  const canSign = (p) => p.status === 'open' && !p.signers.includes(mySeat.id) && (p.kind !== 'vacate' || (mySeat.role !== 'speaker' && (!majorityOnly || mySeat.party === view.majorityParty)));
  const STATUS = { succeeded: 'Succeeded', failed: 'Failed', moot: 'Moot (the bill moved on its own)', expired: 'Expired with the Congress' };
  card.innerHTML = `<div class="between"><h2>Petitions</h2><span class="muted">Every signature is public</span></div>
    ${live.map((p) => `<div style="border-top:1px solid var(--line-soft);padding:10px 0">
      <div class="between"><b>${title(p)}</b><span class="muted">${p.count} of ${p.needed} signatures</span></div>
      <div class="bar" style="margin-top:6px"><div style="width:${Math.min(100, Math.round((p.count / p.needed) * 100))}%"></div></div>
      <div class="muted" style="margin-top:6px">Signed by ${p.signers.map((id) => esc(nameOf(id))).join(', ') || 'no students yet'}${p.botCount ? ` and ${p.botCount} simulated member${p.botCount === 1 ? '' : 's'}` : ''}.</div>
      ${p.status === 'ripe' ? '<div style="margin-top:6px"><b>It has the signatures.</b> The House must now vote on removing the Speaker.</div>' : p.status === 'voting' ? '<div style="margin-top:6px"><b>The House is voting on it now.</b></div>' : ''}
      ${p.kind === 'vacate' && mySeat.role === 'minority-leader' && p.status !== 'voting' ? `<div class="row" style="margin-top:8px"><label for="vstance" style="margin:0">The minority votes</label><select id="vstance" style="width:auto">${['yes', 'no', 'present'].map((x) => `<option value="${x}" ${p.minorityStance === x ? 'selected' : ''}>${x === 'yes' ? 'Yes: remove the Speaker' : x === 'no' ? 'No: save the Speaker' : 'Present'}</option>`).join('')}</select></div>` : ''}
      <div class="row" style="margin-top:8px">${canSign(p) ? `<button class="btn small primary" type="button" data-sign="${p.id}">Sign</button>` : ''}${p.status === 'open' && p.signers.includes(mySeat.id) ? `<button class="btn small" type="button" data-unsign="${p.id}">Remove my signature</button>` : ''}</div>
    </div>`).join('') || '<p class="muted" style="margin:0">No petitions are circulating.</p>'}
    <div style="border-top:1px solid var(--line);margin-top:8px;padding-top:10px">
      <h3 style="font-size:15px">Start one</h3>
      <p class="muted" style="margin:4px 0 0">A discharge petition pulls a bill out of a committee that has sat on it for at least a week. It needs ${view.rules.dischargeThreshold ?? 51} signatures.</p>
      ${stuck.length ? `<div class="row" style="margin-top:6px"><select id="dp-bill" aria-label="Bill to discharge" style="width:auto;max-width:100%">${stuck.map((b) => `<option value="${b.id}">${esc(b.num)} ${esc(b.title)} (${esc(COMMITTEE_LABELS[b.committee])})</option>`).join('')}</select><button class="btn small" type="button" id="dp-file">File a discharge petition</button></div>` : `<p class="muted" style="margin:4px 0 0">No ${live.some((p) => p.kind === 'discharge') ? 'other ' : ''}bill has been in committee for a week yet.</p>`}
      <p class="muted" style="margin:10px 0 0">A motion to vacate forces a vote on removing the Speaker. Under the current rules it needs ${vacateRule === 'one-member' ? 'just one member' : vacateRule === 'nine-members' ? 'nine members of the majority' : 'a majority of the majority party'}.</p>
      ${canVacate ? '<div class="row" style="margin-top:6px"><button class="btn small danger" type="button" id="mv-file">Move to vacate the chair</button></div>' : ''}
    </div>
    ${done.length ? `<p class="muted" style="margin:10px 0 0">Recent: ${done.map((p) => `${p.kind === 'vacate' ? 'Motion to vacate' : `Discharge ${esc(view.bills.find((b) => b.id === p.billId)?.num ?? '')}`}: ${STATUS[p.status] ?? p.status}`).join(' · ')}</p>` : ''}`;
  card.querySelectorAll('[data-sign]').forEach((b) => (b.onclick = () => act({ type: 'sign', petitionId: b.dataset.sign }, 'Signed')));
  card.querySelectorAll('[data-unsign]').forEach((b) => (b.onclick = () => act({ type: 'unsign', petitionId: b.dataset.unsign }, 'Signature removed')));
  if ($('dp-file')) $('dp-file').onclick = () => { if (confirm('File a discharge petition? Your signature goes on it first.')) act({ type: 'discharge', billId: $('dp-bill').value }, 'Petition filed'); };
  if ($('mv-file')) $('mv-file').onclick = () => { if (confirm('Move to vacate the chair? Your name goes on it first, and every signature is public.')) act({ type: 'vacate' }, 'Motion to vacate filed'); };
  if ($('vstance')) $('vstance').onchange = (e) => { e.target.blur(); act({ type: 'vacate-stance', stance: e.target.value }, 'Position set'); };
}

// "Lean on" opens a pop-up to spend capital on one member for one bill.
function openLean(seatId, billId = null) {
  const s = view.seats.find((x) => x.id === seatId);
  const live = view.bills.filter((b) => ['committee', 'reported', 'floor'].includes(b.stage));
  if (!s || !view.me || !live.length) return;
  const cap = view.me.capital ?? 0;
  const maxSteps = Math.max(1, Math.min(5, Math.floor(cap / s.price) || 1));
  $('lean-body').innerHTML = `<h2 id="lean-title" style="font-size:21px">Lean on ${esc(s.districtName)} <span class="party-${s.party}">(${s.party})</span></h2>
    <p class="muted" style="margin:6px 0 0">Ideology ${fmtPos(s.ideology)} · loyalty ${s.loyalty?.toFixed?.(2) ?? '–'} · vulnerability ${s.vulnerability?.toFixed?.(2) ?? '–'} · ${s.price} capital per step</p>
    <p style="margin:12px 0 0;font-size:14px">Each step pulls this member toward yes on the bill you pick. You won't know for sure it was enough until the vote; ask the whip.</p>
    <label for="lean-bill">Bill</label><select id="lean-bill">${live.map((b) => `<option value="${b.id}">${esc(b.num)} ${esc(b.title)} (${fmtPos(b.position)})</option>`).join('')}</select>
    <label for="lean-steps">Steps</label><input id="lean-steps" type="number" min="1" max="5" value="1">
    <p style="margin:10px 0 0" id="lean-cost"></p>`;
  const cost = () => {
    const n = Math.max(1, Math.min(5, +$('lean-steps').value || 1));
    const total = n * s.price;
    $('lean-cost').innerHTML = `Cost: <b>${total}</b> of your <b>${cap}</b> capital${total > cap ? ' <span class="delta-down">— not enough</span>' : ''}`;
    $('lean-go').disabled = total > cap;
  };
  $('lean-steps').oninput = cost;
  cost();
  $('lean-form').onsubmit = (e) => {
    e.preventDefault();
    const steps = Math.max(1, Math.min(5, +$('lean-steps').value || 1));
    $('lean-dlg').close();
    act({ type: 'spend', billId: $('lean-bill').value, targetSeat: s.id, steps }, 'Capital spent');
  };
  if (billId && live.some((b) => b.id === billId)) $('lean-bill').value = billId;
  $('lean-dlg').showModal();
  $('lean-bill').focus();
}

function renderVote(mySeat) {
  const card = $('vote-card');
  const open = view.votes.find((v) => v.status === 'open');
  if (!open || !mySeat) { card.classList.add('hidden'); return; }
  const bill = open.kind === 'vacate' ? { num: 'Motion to vacate the chair', title: '', position: null } : view.bills.find((b) => b.id === open.billId);
  const eligible = !open.members || open.members.includes(mySeat.id);
  card.classList.remove('hidden');
  const kind = { committee: 'Committee vote', floor: 'Floor vote', amendment: 'Amendment vote', override: 'Veto override vote', recommit: 'Motion to recommit', vacate: 'Vote to remove the Speaker' }[open.kind];
  const am = open.amendment?.id ? (view.amendments ?? []).find((a) => a.id === open.amendment.id) : null;
  const target = open.kind === 'amendment'
    ? `Amendment${am ? `: “${esc(am.note)}”` : ''} — moves the bill from ${fmtPos(bill.position)} to ${fmtPos(open.amendment.position)}`
    : open.kind === 'vacate' ? 'Yes removes the Speaker from the chair; no keeps them.' : open.kind === 'recommit' ? 'Yes sends the bill back to committee; no keeps it on the floor.' : `Bill at ${fmtPos(bill.position)}`;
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

let memFilter = 'all';
let memCommittee = 'all';
let memBill = null; // null = pick a sensible bill for the session
let memSort = { key: 'ideology', dir: 1 };
let whip = { billId: null, data: null, at: 0, loading: false }; // whip count for the picked bill, when this student may see it
const VOTE_RANK = { yes: 0, 'lean-yes': 1, 'lean-no': 2, no: 3, student: 4 };
const projected = (m) => (!m ? null : m.student ? 'student' : m.vote === 'yes' ? (m.firm ? 'yes' : 'lean-yes') : m.steps > 0 && m.steps <= 5 ? 'lean-no' : 'no');
const MEM_COLS = [
  ['district', 'Member', (s) => Number(String(s.districtName).replace(/\D/g, '')) || 0],
  ['party', 'Party', (s) => s.party],
  ['ideology', 'Ideology', (s) => s.ideology],
  ['loyalty', 'Loyalty', (s) => s.loyalty],
  ['vulnerability', 'Vulnerability', (s) => s.vulnerability],
  ['price', 'Cost', (s) => s.price],
  ['committees', 'Committees', (s) => s.committees.map((c) => COMMITTEE_LABELS[c]).sort().join(', ')],
];
const WHIP_COLS = [
  ['projected', 'Projected', (s) => VOTE_RANK[projected(whipMember(s.id))] ?? 9],
  ['flip', 'To flip', (s) => { const m = whipMember(s.id); return m && m.vote === 'no' && m.steps > 0 && m.steps <= 5 ? m.cost : 999; }],
];
const whipMember = (id) => whip.data?.members?.find((m) => m.id === id) ?? null;

// Members: pick a bill you are whipping for. A bill in committee lists only that committee's
// members (the votes that decide markup); a bill on the floor lists the whole House.
function renderMembers() {
  const t = $('members');
  const me = view.me;
  const mySeat = me ? view.seats.find((s) => s.id === me.seatId) : null;
  const live = view.bills.filter((b) => ['committee', 'reported', 'floor', 'vetoed'].includes(b.stage));
  const mine = (b) => mySeat?.committees.includes(b.committee);
  if (memBill && !live.some((b) => b.id === memBill)) memBill = null;
  if (memBill === null) {
    const pick = live.find((b) => b.stage === 'committee' && mine(b)) ?? live.find((b) => b.stage === 'floor') ?? null;
    memBill = pick?.id ?? '';
  }
  const billSel = $('mem-bill'), partySel = $('mem-filter'), comSel = $('mem-committee');
  if (!inUse(billSel)) {
    billSel.innerHTML = `<option value="">No bill: browse the whole House</option>${live.map((b) => `<option value="${b.id}">${esc(b.num)} ${esc(b.title)} · ${b.stage === 'committee' ? `in ${COMMITTEE_LABELS[b.committee]}` : 'on the floor'}${mine(b) && b.stage === 'committee' ? ' (your committee)' : ''}</option>`).join('')}`;
    billSel.value = memBill;
  }
  if (!comSel.options.length) comSel.innerHTML = `<option value="all">All committees</option>${Object.entries(COMMITTEE_LABELS).map(([k, n]) => `<option value="${k}">${esc(n)}</option>`).join('')}`;
  partySel.value = memFilter;
  const bill = live.find((b) => b.id === memBill) ?? null;
  const inCommittee = bill?.stage === 'committee';
  comSel.value = inCommittee ? bill.committee : memCommittee;
  comSel.disabled = inCommittee;
  billSel.onchange = () => { memBill = billSel.value; billSel.blur(); renderMembers(); };
  partySel.onchange = () => { memFilter = partySel.value; partySel.blur(); renderMembers(); };
  comSel.onchange = () => { memCommittee = comSel.value; comSel.blur(); renderMembers(); };

  // Leaders (floor) and the committee's chair and ranking member (markup) see the whip count.
  const canWhip = !!bill && (view.me?.whipBills ?? []).includes(bill.id);
  if (canWhip && (whip.billId !== bill.id || Date.now() - whip.at > 6000) && !whip.loading) {
    whip.loading = true;
    api(`whip?bill=${bill.id}`, { code })
      .then((d) => { whip = { billId: bill.id, data: d, at: Date.now(), loading: false }; renderMembers(); })
      .catch(() => { whip = { billId: bill.id, data: null, at: Date.now(), loading: false }; });
  }
  const w = canWhip && whip.billId === bill?.id ? whip.data : null;
  // With a bill picked, the committee list is noise; the whip columns take its place.
  const base = bill ? MEM_COLS.filter(([k]) => k !== 'committees') : MEM_COLS;
  const cols = w ? [...base, ...WHIP_COLS] : base;
  if (!cols.some(([k]) => k === memSort.key)) memSort = { key: 'ideology', dir: 1 };

  const committee = inCommittee ? bill.committee : memCommittee;
  const pool = view.seats.filter((s) => (committee === 'all' || s.committees.includes(committee)));
  const studentsHere = pool.filter((s) => s.controller === 'student').length;
  const [, , keyFn] = cols.find(([k]) => k === memSort.key) ?? MEM_COLS[2];
  // Whippers see the students on the list too (as "whip in person"); everyone else sees bots.
  const bots = pool.filter((s) => (w || s.controller !== 'student') && (memFilter === 'all' || s.party === memFilter))
    .sort((a, b) => { const x = keyFn(a), y = keyFn(b); return (x < y ? -1 : x > y ? 1 : 0) * memSort.dir || a.ideology - b.ideology; });
  const spare = w ? w.yes - w.need : 0;
  $('mem-whip').innerHTML = w ? `<div class="stat-grid" style="grid-template-columns:repeat(4,minmax(0,1fr));margin-top:10px">
      <div class="stat"><div class="k">Bots yes</div><div class="v">${w.yes}</div></div>
      <div class="stat"><div class="k">Bots no</div><div class="v">${w.no}</div></div>
      <div class="stat"><div class="k">Students</div><div class="v">${w.students}</div></div>
      <div class="stat"><div class="k">Needed</div><div class="v">${w.need}</div></div></div>
    ${w.senate && !inCommittee ? `<p style="margin:4px 0 0;font-size:14px"><b>If it passes the House:</b> ${w.senate.outcome === 'passed' ? `the Senate passes it as written (needs ${w.senate.needed}).` : w.senate.outcome === 'amended' ? `the Senate cuts it back to ${fmtPos(w.senate.position)} to reach ${w.senate.needed} votes.` : 'the Senate majority leader won\'t bring it up.'}</p>` : ''}` : '';
  const lean = (l) => (l > 0 ? `R+${l}` : l < 0 ? `D+${-l}` : 'even');
  const box = t.parentElement;
  const keep = box.scrollTop;
  requestAnimationFrame(() => (box.scrollTop = keep));
  const canSpend = !!view.me && live.some((b) => ['committee', 'reported', 'floor'].includes(b.stage));
  const level = (v) => (v >= 0.67 ? 'high' : v >= 0.34 ? 'medium' : 'low');
  const head = cols.map(([k, label]) => {
    const on = memSort.key === k;
    return `<th aria-sort="${on ? (memSort.dir > 0 ? 'ascending' : 'descending') : 'none'}"><button type="button" class="sort-btn" data-sort="${k}">${label}<span aria-hidden="true">${on ? (memSort.dir > 0 ? ' ▲' : ' ▼') : ' ↕'}</span></button></th>`;
  }).join('');
  t.innerHTML = `<thead><tr>${head}${w ? '' : '<th></th>'}</tr></thead><tbody>
    ${bots.map((s) => `<tr>
      <td style="min-width:150px">${s.studentName ? `<b>${esc(s.studentName)}</b><br>` : ''}<span style="white-space:nowrap">${esc(s.districtName)} <span class="muted">${lean(s.lean)}</span></span>${/^(speaker|majority-leader|minority-leader|chair-|ranking-)/.test(s.role ?? '') ? `<div class="muted">${esc(roleLabel(s.role))}</div>` : ''}</td>
      <td class="party-${s.party}">${s.party}</td>
      <td style="font-variant-numeric:tabular-nums">${fmtPos(s.ideology)}</td>
      <td style="font-variant-numeric:tabular-nums">${s.loyalty.toFixed(2)}${bill ? '' : ` <span class="muted">${level(s.loyalty)}</span>`}</td>
      <td style="font-variant-numeric:tabular-nums">${s.vulnerability.toFixed(2)}${bill ? '' : ` <span class="muted">${level(s.vulnerability)}</span>`}</td>
      <td>${s.price}</td>
      ${bill ? '' : `<td class="muted">${s.committees.map((c) => COMMITTEE_LABELS[c]).join(', ') || '—'}</td>`}
      ${w ? (() => { const m = whipMember(s.id); const p = projected(m); return `<td>${{ yes: '<b>Yes</b>', 'lean-yes': 'Lean yes', 'lean-no': 'Lean no', no: '<b>No</b>', student: '<span class="muted">student</span>' }[p] ?? '—'}</td>
        <td class="muted" style="white-space:nowrap">${p === 'student' ? 'whip in person' : p === 'lean-no' ? `${m.steps} step${m.steps === 1 ? '' : 's'} · ${m.cost}` : p === 'no' ? 'out of reach' : '—'}${canSpend && s.controller !== 'student' ? `<div style="margin-top:4px"><button class="btn small" type="button" data-lean="${s.id}">Lean on</button></div>` : ''}</td>`; })() : ''}
      ${w ? '' : `<td>${canSpend && s.controller !== 'student' ? `<button class="btn small" type="button" data-lean="${s.id}">Lean on</button>` : ''}</td>`}
    </tr>`).join('') || `<tr><td colspan="${cols.length + 1}" class="muted">No members match.</td></tr>`}</tbody>`;
  t.querySelectorAll('[data-lean]').forEach((b) => (b.onclick = () => openLean(b.dataset.lean, memBill || null)));
  t.querySelectorAll('[data-sort]').forEach((b) => (b.onclick = () => {
    const k = b.dataset.sort;
    memSort = memSort.key === k ? { key: k, dir: -memSort.dir } : { key: k, dir: 1 };
    renderMembers();
  }));
}

const signed = (n) => (n > 0 ? `+${n}` : `${n}`).replace('-', '−');
const deltaSpan = (n) => `<span class="${n > 0 ? 'delta-up' : n < 0 ? 'delta-down' : 'muted'}">${n === 0 ? '±0' : signed(n)}</span>`;

function renderOutcomes() {
  const o = view.me?.outcomes;
  $('open-outcomes').classList.toggle('hidden', !o);
  if (!o) return;
  const key = `cs-outcomes-${code}-${o.cycle}`;
  const dlg = $('outcomes');
  if (!dlg.open && !$('lean-dlg').open && !localStorage.getItem(key)) { fillOutcomes(o); dlg.showModal(); localStorage.setItem(key, '1'); }
}

function fillOutcomes(o) {
  const STAGE = STAGE_LABELS;
  const aStart = o.approval.start, cStart = o.capital.start, sStart = o.score.start;
  const stat = (k, start, now, extra = '') => `<div class="out-stat"><div class="k">${k}</div><div class="v">${now}</div><div class="muted">${start === null ? '' : `${deltaSpan(now - start)} from ${start}`}${extra}</div></div>`;
  const items = (list, unit = '') => list.length ? `<ul class="out-list">${list.map((x) => `<li>${deltaSpan(x.amount)}${unit} ${esc(x.reason)}</li>`).join('')}</ul>` : '<p class="muted" style="margin:4px 0 0">No changes.</p>';
  const goal = (k, label) => `<li>${label}: ${sStart ? `${sStart[k]} → ` : ''}<b>${o.score.now[k]}</b> <span class="muted">(× ${o.score.weights[k]})</span></li>`;
  const voteWord = (v) => (v === 'yes' ? 'Yes' : v === 'no' ? 'No' : v === 'present' ? 'Present' : 'Did not vote');
  $('out-body').innerHTML = `
    <h2 id="out-title" style="font-size:22px">Week ${o.cycle} in review</h2>
    <p class="muted" style="margin:4px 0 0">What happened to you and the House last week.</p>
    <div class="out-grid">
      ${stat('District approval', aStart, o.approval.now)}
      ${stat('Capital', cStart, o.capital.now, ` · then +${o.capital.nextIncome} to start this week`)}
      ${stat('Weighted score', sStart ? sStart.total : null, o.score.now.total, ' of 1,000')}
    </div>

    <h3 style="margin-top:20px">Your district approval</h3>${items(o.approval.items)}
    <h3 style="margin-top:16px">Your capital</h3>${items(o.capital.items)}
    <h3 style="margin-top:16px">Your score</h3>
    <ul class="out-list">${goal('reelection', 'Reelection (district approval)')}${goal('policy', 'Good policy')}${goal('influence', 'Influence')}</ul>
    ${o.score.items.length ? items(o.score.items) : ''}

    <h3 style="margin-top:16px">Your bills, amendments and speeches</h3>
    ${o.myBills.length || o.myAmendments.length || o.mySpeeches.length ? `<ul class="out-list">
      ${o.myBills.map((b) => `<li><b>${esc(b.num)}</b> ${esc(b.title)}: ${STAGE[b.stage] ?? b.stage}${b.last ? ` <span class="muted">(${esc(b.last)})</span>` : ''}</li>`).join('')}
      ${o.myAmendments.map((a) => `<li>Amendment to ${esc(a.bill)}, “${esc(a.note)}”: ${a.status}</li>`).join('')}
      ${o.mySpeeches.map((x) => `<li>Spoke ${x.stance > 0 ? 'for' : 'against'} ${x.amendment ? 'an amendment to ' : ''}${esc(x.target)}: scored ${x.quality} of 5</li>`).join('')}
    </ul>` : '<p class="muted" style="margin:4px 0 0">You didn\'t file a bill, offer an amendment or speak last week.</p>'}

    <h3 style="margin-top:16px">Your floor votes</h3>
    ${o.myVotes.length ? `<ul class="out-list">${o.myVotes.map((v) => `<li>${esc(v.bill)}${v.kind !== 'floor' ? ` (${v.kind})` : ''}: you voted <b>${voteWord(v.vote)}</b>; ${v.passed ? 'passed' : 'failed'} ${v.tally}</li>`).join('')}</ul>` : '<p class="muted" style="margin:4px 0 0">No floor votes this cycle.</p>'}

    <h3 style="margin-top:16px">The House last week</h3>
    <ul class="out-list">
      <li><b>${o.laws.length}</b> law${o.laws.length === 1 ? '' : 's'} passed${o.laws.length ? `: ${o.laws.map((l) => `${esc(l.num)} ${esc(l.title)} (${esc(l.sponsor)})`).join('; ')}` : ''}</li>
      ${o.failed.length ? `<li>Stopped: ${o.failed.map((b) => `${esc(b.num)} ${esc(b.title)} (${STAGE[b.stage] ?? b.stage})`).join('; ')}</li>` : ''}
      ${o.reforms.length ? `<li>Rules changed: ${o.reforms.map(esc).join('; ')}</li>` : ''}
      ${o.events.length ? `<li>Events: ${o.events.map((e) => `${esc(e.title)}${e.hitMe ? ' <b>(hit your district)</b>' : ''}`).join('; ')}</li>` : ''}
      ${o.mood?.weeks?.length ? `<li>National mood: ${o.mood.weeks.map(esc).join('; ')}. Now: President ${o.mood.president}%, generic ballot ${ballotLabel(o.mood.majority, view.majorityParty)}.</li>` : ''}
      ${o.funding?.status === 'shutdown' ? `<li><b>The government is shut down</b> (${o.funding.shutdownSessions} week${o.funding.shutdownSessions === 1 ? '' : 's'} so far).</li>` : o.funding?.deadlineCycle ? `<li>Government funded through the cycle ${o.funding.deadlineCycle} floor session.</li>` : ''}
    </ul>`;
}


// One pop-up for news the student hasn't seen yet: any national mood shift first, then any events below it.
function renderMoodAlert(mySeat) {
  const dlg = $('mood-dlg');
  if (dlg.open || $('outcomes').open || $('lean-dlg').open) return; // wait until other pop-ups close
  const md = view.mood ?? {};
  const hist = md.history ?? [];
  const count = md.count ?? hist.length;
  const moodKey = `cs-mood-seen-${code}`;
  const evKey = `cs-events-seen-${code}`;
  const moodSeenRaw = localStorage.getItem(moodKey);
  const evSeenRaw = localStorage.getItem(evKey);

  // Mood: first visit shows only the latest shift.
  const moodUnseen = !count ? 0 : moodSeenRaw === null ? 1 : Math.max(0, Math.min(count - Number(moodSeenRaw), hist.length));
  const items = moodUnseen ? hist.slice(-moodUnseen) : [];

  // Events that reach me; first visit shows only this week's.
  const reach = view.events.filter((e) => !e.targets?.length || e.targets.includes(mySeat?.id));
  const lastAt = Math.max(0, ...view.events.map((e) => e.at ?? 0));
  const events = reach.filter((e) => (evSeenRaw === null ? e.cycle === view.cycle : (e.at ?? 0) > Number(evSeenRaw)));

  if (!items.length && !events.length) {
    if (moodSeenRaw === null) localStorage.setItem(moodKey, String(count));
    if (evSeenRaw === null) localStorage.setItem(evKey, String(lastAt));
    return;
  }

  let moodHtml = '';
  if (items.length) {
    const first = items[0];
    const last = items.at(-1);
    const presBefore = first.president - first.dp;
    const majBefore = first.majority - first.dm;
    const presWord = md.presidentParty === 'D' ? 'Democratic' : 'Republican';
    let home = 0;
    if (mySeat) for (const h of items) { if (mySeat.party === md.presidentParty) home += Math.round(h.dp / 2); if (mySeat.party === view.majorityParty) home += Math.round(h.dm / 2); }
    moodHtml = `<div class="eyebrow" style="color:var(--muted);font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase">National mood${items.filter((h) => !h.fromEvent).length > 1 ? ` · ${items.length} updates` : ''}</div>
    ${items.filter((h) => !h.fromEvent).map((h) => `<h2 style="font-size:22px;margin-top:8px">${esc(h.title)}</h2>${h.text ? `<p style="margin:6px 0 0">${esc(h.text)}</p>` : ''}`).join('')}
    <div class="stat-grid" style="grid-template-columns:repeat(2,minmax(0,1fr));margin-top:16px">
      <div class="stat"><div class="k">President's approval (${presWord})</div><div class="v">${last.president}%</div><div class="muted" style="font-size:13px">${presBefore === last.president ? 'unchanged' : `was ${presBefore}% (${deltaSpan(last.president - presBefore)})`}</div></div>
      <div class="stat"><div class="k">Generic ballot</div><div class="v">${ballotLabel(last.majority, view.majorityParty)}</div><div class="muted" style="font-size:13px">${majBefore === last.majority ? 'unchanged' : `was ${ballotLabel(majBefore, view.majorityParty)}`}</div></div>
    </div>
    ${mySeat ? `<p style="margin:14px 0 0">${home ? `Your approval back home: ${deltaSpan(home)}. ${mySeat.party === md.presidentParty ? 'You share the President\'s party, so the President\'s standing rubs off on you. ' : ''}${mySeat.party === view.majorityParty ? 'Your party runs the House, so voters judge you by how it\'s doing.' : ''}` : 'Your approval back home didn\'t move this time.'}</p>` : ''}`;
  }

  const eventHtml = events.map((e) => {
    const hitMe = e.targets?.includes(mySeat?.id);
    const effects = hitMe && (e.approval || e.capital) ? `<p class="muted" style="margin:6px 0 0">Your district: ${e.approval ? `approval ${deltaSpan(e.approval)}` : ''}${e.approval && e.capital ? ' · ' : ''}${e.capital ? `capital ${deltaSpan(e.capital)}` : ''}</p>` : '';
    return `<div class="card alert" style="margin-top:14px;padding:14px 16px"><div class="muted" style="color:var(--warn);font-weight:700;font-size:12px;text-transform:uppercase;letter-spacing:.06em">${hitMe ? 'Event · your district' : 'Event'}</div><h3 style="margin-top:4px;font-size:18px">${esc(e.title)}</h3>${e.text ? `<p style="margin:6px 0 0">${esc(e.text)}</p>` : ''}${e.private ? '<p class="muted" style="margin:6px 0 0">Only you and your faction see this.</p>' : ''}${effects}</div>`;
  }).join('');

  // The news itself (orange callouts) goes first; what it did to the mood follows.
  $('mood-dlg-body').innerHTML = `<h2 id="mood-dlg-title" class="sr-only" style="position:absolute;left:-9999px">This week's news</h2>${eventHtml.replace('margin-top:14px', 'margin-top:0')}${eventHtml && moodHtml ? '<div style="margin-top:18px"></div>' : ''}${moodHtml}`;
  localStorage.setItem(moodKey, String(count));
  localStorage.setItem(evKey, String(lastAt));
  dlg.showModal();
}

function renderFunding() {
  const card = $('funding-card');
  const f = view.funding ?? {};
  if (f.status === 'shutdown') {
    card.className = 'card alert';
    card.innerHTML = `<h2>The government is shut down</h2><p style="margin:6px 0 0">${f.shutdownSessions ? `Weeks shut down so far: <b>${f.shutdownSessions}</b>. ` : 'Funding lapsed at the end of the week. '}Every week it lasts costs every member district approval (the majority more). A continuing resolution or full-year appropriations bill that becomes law reopens the government.</p>`;
  } else if (f.deadlineCycle !== null && f.deadlineCycle !== undefined) {
    card.className = 'card notice';
    card.innerHTML = `<h2>Funding deadline</h2><p style="margin:6px 0 0">Government funding runs out at the end of <b>week ${f.deadlineCycle}</b>${f.deadlineCycle === view.cycle ? ' (this week)' : ''}. Pass a continuing resolution or full-year appropriations bill to avoid a shutdown.</p>`;
  } else card.className = 'card hidden';
}

function renderScale(me) {
  const live = view.bills.filter((b) => b.position !== null && ['committee', 'reported', 'floor', 'vetoed'].includes(b.stage));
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
  // The cue this member has given, so the matching button shows as pressed.
  const maj = view.majorityParty, min = maj === 'R' ? 'D' : 'R';
  const mine = r.startsWith('chair-') ? bill.cues?.chair?.[maj] : r.startsWith('ranking-') ? bill.cues?.chair?.[min]
    : r === 'minority-leader' ? bill.cues?.leader?.[min] : bill.cues?.leader?.[maj];
  return `<div class="row" style="margin-top:6px">${[[1, 'Support'], [0, 'Silent'], [-1, 'Oppose']].map(([v, l]) =>
    `<button class="btn small${mine === v ? ' on' : ''}" aria-pressed="${mine === v}" data-cue="${v}" data-bill="${bill.id}" type="button">${l}</button>`).join('')}</div>`;
}

function ruleControls(bill, mySeat) {
  const r = mySeat?.role ?? '';
  const can = view.rules.speakerControlsRules ? ['speaker', 'majority-leader', 'chair-rules'].includes(r) : r === 'chair-rules';
  if (!can || bill.stage !== 'reported') return '';
  return `<div class="row" style="margin-top:6px">${['open', 'structured', 'closed'].map((x) =>
    `<button class="btn small" data-rule="${x}" data-bill="${bill.id}" type="button">${x[0].toUpperCase() + x.slice(1)} rule</button>`).join('')}</div>`;
}

function bypassControls(bill, mySeat) {
  if (!view.rules.leadershipBypass || !['speaker', 'majority-leader'].includes(mySeat?.role) || bill.stage !== 'committee') return '';
  return `<div class="row" style="margin-top:6px"><button class="btn small" data-bypass="${bill.id}" type="button">Bypass committee</button></div>`;
}

let billFilter = 'mine'; // 'mine' = my committees' bills plus everything on the floor
// District projects (earmarks) on a bill: the list everyone sees, a request form for any
// member while the bill is in committee, and approve/decline/add for the chair writing it.
function projectControls(bill, mySeat) {
  const ps = (view.projects ?? []).filter((p) => p.billId === bill.id);
  const approved = ps.filter((p) => p.status === 'approved');
  const requested = ps.filter((p) => p.status === 'requested');
  const who = (id) => { const s = view.seats.find((x) => x.id === id); return s ? `${s.districtName} (${s.studentName ?? `simulated ${s.party}`})` : id; };
  const chairRole = `chair-${bill.kind && bill.kind !== 'regular' ? 'appropriations' : bill.committee}`;
  const isChair = mySeat?.role === chairRole;
  const open = view.rules.earmarks && bill.stage === 'committee';
  const mineAsked = ps.some((p) => p.seatId === mySeat?.id && ['requested', 'approved'].includes(p.status));
  let html = approved.length ? `<div style="margin-top:6px;font-size:13px"><b>District projects:</b>${approved.map((p) => `<div>${esc(who(p.seatId))}: ${esc(p.text)}${isChair && open ? ` <button class="btn-link" type="button" data-proj-no="${p.id}">remove</button>` : ''}</div>`).join('')}</div>` : '';
  if (isChair && requested.length) html += `<div style="margin-top:6px;font-size:13px"><b>Requests waiting on you:</b>${requested.map((p) => `<div class="row" style="gap:6px;margin-top:3px">${esc(who(p.seatId))}: ${esc(p.text)} <button class="btn small primary" type="button" data-proj-yes="${p.id}" style="min-height:26px;padding:0 8px">Approve</button><button class="btn small" type="button" data-proj-no="${p.id}" style="min-height:26px;padding:0 8px">Decline</button></div>`).join('')}</div>`;
  else if (requested.length) html += `<div class="muted" style="margin-top:4px;font-size:13px">${requested.length} project request${requested.length > 1 ? 's' : ''} waiting on the chair${requested.some((p) => p.seatId === mySeat?.id) ? ' (including yours)' : ''}.</div>`;
  if (open && mySeat && !mineAsked && !isChair) html += `<details style="margin-top:6px"><summary class="muted" style="cursor:pointer">Request a project for my district</summary>
    <div class="row" style="margin-top:6px"><input type="text" maxlength="100" id="pr-${bill.id}" placeholder="e.g. Replace the Route 9 bridge" style="flex:1;min-width:180px;min-height:34px"><button class="btn small" type="button" data-proj-req="${bill.id}">Request</button></div></details>`;
  if (open && isChair && approved.length < 5) html += `<details style="margin-top:6px"><summary class="muted" style="cursor:pointer">Add a project for a member's district</summary>
    <div class="row" style="margin-top:6px"><select id="pa-seat-${bill.id}" aria-label="District" style="width:auto;max-width:220px;min-height:34px">${[...view.seats].sort((a, b) => (Number(a.districtName.replace(/\D/g, '')) || 0) - (Number(b.districtName.replace(/\D/g, '')) || 0)).filter((x) => !approved.some((p) => p.seatId === x.id)).map((x) => `<option value="${x.id}">${esc(x.districtName)} · ${x.party}${x.studentName ? ` · ${esc(x.studentName)}` : ''}</option>`).join('')}</select>
    <input type="text" maxlength="100" id="pa-text-${bill.id}" placeholder="What the project is" style="flex:1;min-width:160px;min-height:34px"><button class="btn small" type="button" data-proj-add="${bill.id}">Add</button></div></details>`;
  return html;
}

function wireProjects(root) {
  root.querySelectorAll('[data-proj-req]').forEach((b) => (b.onclick = () => act({ type: 'request-project', billId: b.dataset.projReq, text: $(`pr-${b.dataset.projReq}`).value }, 'Project requested')));
  root.querySelectorAll('[data-proj-yes]').forEach((b) => (b.onclick = () => act({ type: 'decide-project', projectId: b.dataset.projYes, approve: true }, 'Project approved')));
  root.querySelectorAll('[data-proj-no]').forEach((b) => (b.onclick = () => act({ type: 'decide-project', projectId: b.dataset.projNo, approve: false }, 'Project removed')));
  root.querySelectorAll('[data-proj-add]').forEach((b) => (b.onclick = () => act({ type: 'add-project', billId: b.dataset.projAdd, seatId: $(`pa-seat-${b.dataset.projAdd}`).value, text: $(`pa-text-${b.dataset.projAdd}`).value }, 'Project added')));
}

function renderBills(mySeat) {
  if (inUse($('bills'))) return;
  const sel = $('bill-filter');
  const filter = billFilter;
  sel.value = filter;
  sel.onchange = () => { billFilter = sel.value; sel.blur(); renderBills(mySeat); };
  const onMine = (b) => mySeat?.committees.includes(b.committee);
  const relevant = (b) => onMine(b) || ['reported', 'floor', 'vetoed'].includes(b.stage);
  const all = [...view.bills].reverse();
  const bills = filter === 'mine' ? all.filter(relevant) : [...all.filter(onMine), ...all.filter((b) => !onMine(b))];
  $('bill-count').textContent = `${view.bills.filter((b) => ['committee', 'reported', 'floor', 'vetoed'].includes(b.stage)).length} pending`;
  const cueText = (c) => (c === 1 ? 'supports' : c === -1 ? 'opposes' : 'silent');
  const cueKind = view.rules.cueSource === 'leader' ? 'leader' : 'chair';
  $('bills').innerHTML = `<thead><tr><th>Bill</th><th>Committee</th><th>Stage</th><th>Position</th><th>${cueKind === 'leader' ? 'Party leaders' : 'Chair / ranking member'}</th></tr></thead><tbody>
    ${bills.map((b) => `<tr>
      <td><div style="font-weight:600">${esc(b.num)} ${esc(b.title)}${b.kind === 'cr' ? ` <span class="pill">CR · ${b.crCycles} cycle${b.crCycles > 1 ? 's' : ''}</span>` : b.kind === 'appropriations' ? ' <span class="pill">Full-year funding</span>' : ''}</div><div class="muted">Sponsor: ${esc(seatName(b.sponsor))} · week ${b.cycle}</div>${b.description ? `<details style="margin-top:4px"><summary class="muted" style="cursor:pointer">What it does</summary><p style="margin:6px 0 0;white-space:pre-line;font-size:14px">${esc(b.description)}</p></details>` : ''}${projectControls(b, mySeat)}${sponsorControls(b, mySeat)}${cueControls(b, mySeat)}${ruleControls(b, mySeat)}${bypassControls(b, mySeat)}</td>
      <td>${COMMITTEE_LABELS[b.committee]}${onMine(b) ? '<div><span class="pill committee" style="font-size:11px">Your committee</span></div>' : ''}</td>
      <td><span class="pill ${b.stage}">${STAGE_LABELS[b.stage] ?? b.stage}</span>${b.rule ? `<div class="muted">${b.rule} rule</div>` : ''}${(() => { const n = (view.amendments ?? []).filter((a) => a.billId === b.id && a.status === 'pending').length; return n ? `<div class="muted">${n} amendment${n > 1 ? 's' : ''} waiting</div>` : ''; })()}</td>
      <td style="font-variant-numeric:tabular-nums">${b.position === null ? '<span class="muted">Awaiting score</span>' : fmtPos(b.position)}</td>
      <td class="muted">${b.position === null ? '—' : `R ${cueText(b.effectiveCues?.[cueKind]?.R)}<br>D ${cueText(b.effectiveCues?.[cueKind]?.D)}`}</td>
    </tr>`).join('') || `<tr><td colspan="5" class="muted">${filter === 'mine' && view.bills.length ? 'Nothing in your committees or on the floor. Switch to "All bills" to see the rest.' : 'No bills yet.'}</td></tr>`}</tbody>`;
  wireProjects($('bills'));
  $('bills').querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => {
    editing = b.dataset.edit; renderIntro(mySeat); $('intro-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }));
  $('bills').querySelectorAll('[data-withdraw]').forEach((b) => b.addEventListener('click', () => {
    if (confirm('Withdraw this bill? It frees one of your two bill slots for this week.')) act({ type: 'withdraw-bill', billId: b.dataset.withdraw }, 'Bill withdrawn');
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
      return `<tr><td>${v.kind === 'vacate' ? '<b>Motion to vacate the chair</b>' : `<b>${esc(b?.num)}</b> ${esc(b?.title)}`}<div class="muted">${v.kind}</div></td>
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
