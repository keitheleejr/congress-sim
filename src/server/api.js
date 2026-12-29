// HTTP API for Congress Sim, written against the web-standard Request/Response so the
// same code runs in a Netlify Function and in the local dev server.
//
// Storage interface (see stores.js):
//   getJSON(key) -> { value, etag } | null
//   setJSON(key, value, { onlyIfMatch?, onlyIfNew? }) -> { modified }
//   list(prefix) -> [key]
//
// Keys:
//   game              the whole game state (written with optimistic concurrency)
//   ballots/<vote>/<seat>   one ballot per student per vote (no write contention)

import * as G from '../game/game.js';
import * as D from '../game/events.js';
import { REFORMS } from '../engine/engine.js';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const fail = (message, status = 400) => json({ error: message }, status);

async function loadGame(store) {
  const got = await store.getJSON('game');
  if (!got) throw new G.GameError('No game yet. The instructor needs to set one up.', 404);
  return got;
}

// Read-modify-write with retries, so simultaneous actions never overwrite each other.
async function updateGame(store, fn) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const { value, etag } = await loadGame(store);
    const next = await fn(value);
    const res = await store.setJSON('game', next, { onlyIfMatch: etag });
    if (res.modified) return next;
  }
  throw new G.GameError('The game is busy; try again', 409);
}

function studentSeat(state, code) {
  const c = String(code ?? '').trim().toUpperCase();
  const st = Object.values(state.students).find((s) => s.joinCode === c);
  if (!st) throw new G.GameError('Unknown join code', 401);
  if (!st.seatId) return { student: st, seatId: null };
  return { student: st, seatId: st.seatId };
}

async function readBallots(store, voteId) {
  const ballots = {};
  for (const k of await store.list(`ballots/${voteId}/`)) {
    const b = (await store.getJSON(k))?.value;
    if (b) ballots[b.seatId] = b.choice;
  }
  return ballots;
}

function requireInstructor(req, env) {
  const key = req.headers.get('x-instructor-key');
  if (!env.INSTRUCTOR_KEY) throw new G.GameError('INSTRUCTOR_KEY is not set on the server', 500);
  if (key !== env.INSTRUCTOR_KEY) throw new G.GameError('Wrong instructor key', 401);
}

export async function handle(req, { store, env, now = Date.now() }) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/?/, '');
  try {
    // ---------- Public and student routes ----------
    if (req.method === 'GET' && path === 'state') {
      const { value } = await loadGame(store);
      const code = req.headers.get('x-join-code');
      const who = code ? studentSeat(value, code) : null;
      const seatId = who?.seatId ?? null;
      const view = G.viewFor(value, seatId);
      view.build = env?.COMMIT_REF ?? 'dev'; // lets open pages reload after a deploy
      if (seatId) view.me.scoreDetail = G.scoreFor(value, seatId);
      if (who && !seatId) {
        // A student who lost their seat at the midterm: show the result and the locked score.
        view.former = { name: who.student.name, election: who.student.election ?? null, scoreDetail: G.scoreForStudent(value, who.student.id) };
      }
      const open = value.votes.find((v) => v.status === 'open');
      if (open) {
        const keys = await store.list(`ballots/${open.id}/`);
        view.openVoteCount = keys.length;
        if (seatId) view.myBallot = (await store.getJSON(`ballots/${open.id}/${seatId}`))?.value?.choice ?? null;
      }
      return json(view);
    }

    if (req.method === 'GET' && path === 'whip') {
      const { value } = await loadGame(store);
      const { seatId } = studentSeat(value, req.headers.get('x-join-code'));
      const billId = url.searchParams.get('bill');
      const bill = value.bills.find((b) => b.id === billId);
      if (!bill) throw new G.GameError('No such bill', 404);
      if (!seatId || !G.canWhip(value, seatId, bill)) throw new G.GameError('Party leaders see the whip count for floor votes; the committee chair and ranking member see it for committee votes', 403);
      return json(G.whipCount(value, billId));
    }

    if (req.method === 'POST' && path === 'join') {
      const { code } = await req.json();
      const { value } = await loadGame(store);
      const { student, seatId } = studentSeat(value, code);
      return json({ name: student.name, seatId, newRole: student.newRole ?? null });
    }

    if (req.method === 'POST' && path === 'action') {
      const body = await req.json();
      const code = req.headers.get('x-join-code');
      if (body.type === 'ballot') {
        const { value } = await loadGame(store);
        const { seatId } = studentSeat(value, code);
        if (!seatId) throw new G.GameError('You no longer hold a seat', 403);
        const ballot = G.castBallot(value, seatId, body.voteId, body.choice);
        await store.setJSON(`ballots/${ballot.voteId}/${seatId}`, { ...ballot, at: now });
        return json({ ok: true, ballot });
      }
      // Closing a vote needs the ballots, which live outside the game state.
      let closeBallots = null;
      if (body.type === 'close-vote') closeBallots = await readBallots(store, body.voteId);
      const next = await updateGame(store, (state) => {
        const { seatId } = studentSeat(state, code);
        if (!seatId) throw new G.GameError('You no longer hold a seat', 403);
        switch (body.type) {
          case 'open-vote': return G.openVoteAs(state, seatId, { billId: body.billId, kind: body.kind, amendmentId: body.amendmentId }, now);
          case 'close-vote': return G.closeVoteAs(state, seatId, body.voteId, closeBallots, now);
          case 'weights': return G.setWeights(state, seatId, body.weights);
          // Students describe bills and amendments; only the instructor sets positions.
          case 'introduce': return G.introduceBill(state, seatId, { title: body.bill?.title, committee: body.bill?.committee, description: body.bill?.description, kind: body.bill?.kind, crCycles: body.bill?.crCycles, position: null }, now);
          case 'edit-bill': return G.editBill(state, seatId, body.billId, { title: body.bill?.title, committee: body.bill?.committee, description: body.bill?.description, position: null }, now);
          case 'withdraw-bill': return G.withdrawBill(state, seatId, body.billId, now);
          case 'amend': return G.offerAmendment(state, seatId, body.billId, { note: body.note }, now);
          case 'withdraw-amendment': return G.withdrawAmendment(state, seatId, body.amendmentId);
          case 'speak': return G.requestToSpeak(state, seatId, { billId: body.billId, amendmentId: body.amendmentId, stance: body.stance }, now);
          case 'withdraw-speech': return G.withdrawSpeechRequest(state, seatId, body.speechId);
          case 'cue': return G.setCue(state, seatId, body.billId, body.cue);
          case 'rule': return G.setRule(state, seatId, body.billId, body.rule);
          case 'bypass': return G.bypassCommittee(state, seatId, body.billId);
          case 'recognize': return G.recognizeSpeaker(state, seatId, body.speechId, { pass: !!body.pass }, now);
          case 'floor-order': return G.setFloorOrder(state, seatId, body.billIds, now);
          case 'recommit': return G.moveToRecommit(state, seatId, body.billId, now);
          case 'discharge': return G.fileDischarge(state, seatId, body.billId, now);
          case 'caucus-vote': return G.castCaucusBallot(state, seatId, body.votes);
          case 'request-project': return G.requestProject(state, seatId, body.billId, body.text, now);
          case 'decide-project': return G.decideProject(state, seatId, body.projectId, !!body.approve, now);
          case 'add-project': return G.addProject(state, seatId, body.billId, body.seatId, body.text, now);
          case 'vacate': return G.fileVacate(state, seatId, now);
          case 'sign': return G.signPetition(state, seatId, body.petitionId, now);
          case 'unsign': return G.unsignPetition(state, seatId, body.petitionId);
          case 'vacate-stance': return G.setVacateStance(state, seatId, body.stance);
          case 'spend': return G.spendCapital(state, seatId, body);
          default: throw new G.GameError(`Unknown action ${body.type}`);
        }
      });
      const { seatId } = studentSeat(next, code);
      return json({ ok: true, view: G.viewFor(next, seatId) });
    }

    // ---------- Instructor routes ----------
    if (path.startsWith('admin')) {
      requireInstructor(req, env);
      const sub = path.replace(/^admin\/?/, '');

      if (req.method === 'GET' && sub === 'roster') {
        const { value } = await loadGame(store);
        return json(Object.values(value.students).map((s) => {
          const seat = value.seats.find((x) => x.id === s.seatId);
          return { studentId: s.id, name: s.name, joinCode: s.joinCode, seatId: s.seatId, role: seat?.role ?? s.newRole, party: seat?.party, district: seat?.districtName, committees: seat?.committees ?? [], kind: seat?.kind ?? null, weightsSet: !!s.weights };
        }));
      }
      if (req.method === 'GET' && sub === 'export') {
        const { value } = await loadGame(store);
        return new Response(G.rollCallCsv(value), { headers: { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="congress-sim-roll-calls.csv"' } });
      }
      if (req.method === 'GET' && sub === 'state') {
        const { value } = await loadGame(store);
        return json({ ...value, studentScores: Object.fromEntries(Object.keys(value.students).map((id) => [id, G.scoreForStudent(value, id)])), bills: value.bills.map((b) => ({ ...b, effectiveCues: G.effectiveCues(value, b) })), reforms: Object.fromEntries(Object.entries(REFORMS).map(([k, r]) => [k, r.label])) });
      }
      if (req.method === 'GET' && sub === 'mood') {
        const { value } = await loadGame(store);
        return json({ mood: value.mood, suggestedSwing: G.suggestedSwing(value), presidentParty: G.presidentParty(value), electionType: G.electionType(value) });
      }
      if (req.method === 'GET' && sub === 'deck') {
        const { value } = await loadGame(store);
        return json(D.deckStatus(value));
      }
      if (req.method === 'GET' && sub === 'whip') {
        const { value } = await loadGame(store);
        return json(G.whipCount(value, url.searchParams.get('bill')));
      }
      if (req.method === 'GET' && sub === 'scores') {
        const { value } = await loadGame(store);
        return new Response(G.finalScoresCsv(value), { headers: { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="congress-sim-final-scores.csv"' } });
      }
      if (req.method === 'GET' && sub === 'backup') {
        const { value } = await loadGame(store);
        return new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="congress-sim-backup-cycle${value.cycle}.json"` } });
      }

      if (req.method === 'POST') {
        const body = await req.json();
        if (body.type === 'new-game') {
          const existing = await store.getJSON('game');
          if (existing && !body.confirmReplace) throw new G.GameError('A game already exists. Send confirmReplace to start over.', 409);
          const state = G.newGame({ seed: body.seed ?? 2027, roster: body.roster ?? [], settings: body.settings ?? {}, districts: body.districts, now });
          await store.setJSON('game', state);
          return json({ ok: true });
        }
        if (body.type === 'restore') {
          await store.setJSON('game', body.state);
          return json({ ok: true });
        }
        const closeBallots = body.type === 'close-vote' ? await readBallots(store, body.voteId) : null;
        const next = await updateGame(store, async (state) => {
          switch (body.type) {
            case 'advance': return G.advancePhase(state, now);
            case 'open-vote': return G.openVote(state, body, now);
            case 'close-vote': return G.closeVote(state, body.voteId, closeBallots, now);
            case 'score-amendment': return G.scoreAmendment(state, body.amendmentId, body.position, now);
            case 'cue': return G.setCue(state, body.seatId, body.billId, body.cue);
            case 'rule': return G.setRule(state, 'instructor', body.billId, body.rule);
            case 'score': return G.scoreBill(state, body.billId, body.position, now);
            case 'recognize': return G.recognizeSpeaker(state, 'instructor', body.speechId, { pass: !!body.pass }, now);
            case 'floor-order': return G.setFloorOrder(state, 'instructor', body.billIds, now);
            case 'recommit': return G.moveToRecommit(state, 'instructor', body.billId, now);
            case 'discharge': return G.fileDischarge(state, 'instructor', body.billId, now);
            case 'caucus-count': return G.countCaucus(state, now);
            case 'decide-project': return G.decideProject(state, 'instructor', body.projectId, !!body.approve, now);
            case 'add-project': return G.addProject(state, 'instructor', body.billId, body.seatId, body.text, now);
            case 'vacate-stance': return G.setVacateStance(state, 'instructor', body.stance);
            case 'score-speech': return G.scoreSpeech(state, { speechId: body.speechId, quality: body.quality }, now);
            case 'release-card': {
              const card = D.deckCard(body.cardId);
              if (!card) throw new G.GameError('No such card');
              const ev = D.cardToEvent(state, card);
              if (body.mood && card.scope === 'national') ev.mood = { president: Number(body.mood.president) || 0, majority: Number(body.mood.majority) || 0 };
              return G.releaseEvent(state, ev, now);
            }
            case 'deal': {
              const cards = D.dealCards(state);
              if (!cards.length) throw new G.GameError('The deck has no unused cards that fit right now');
              let next = state;
              for (const c of cards) next = G.releaseEvent(next, D.cardToEvent(next, c), now);
              return next;
            }
            case 'mood': return G.applyMood(state, D.drawMood(state), now);
            case 'mood-custom': return G.applyMood(state, { title: String(body.title ?? 'Mood shift').slice(0, 120), text: String(body.text ?? '').slice(0, 300), president: body.president, majority: body.majority }, now);
            case 'funding-deadline': return G.setFundingDeadline(state, body.cycle, now);
            case 'introduce': {
              // Instructor files a bill for a bot (for example, a leadership CR from the Appropriations chair).
              const sponsor = body.sponsor ?? state.seats.find((s) => s.role === 'chair-appropriations')?.id;
              const seat = state.seats.find((s) => s.id === sponsor);
              if (!seat) throw new G.GameError('Pick a sponsor');
              if (seat.controller === 'student') throw new G.GameError('Students file their own bills; pick a bot sponsor');
              let next = G.introduceBill(state, sponsor, { ...body.bill, force: true }, now);
              if (body.startAt === 'floor') next = G.sendToFloor(next, next.bills.at(-1).id, now);
              return next;
            }
            case 'send-to-floor': return G.sendToFloor(state, body.billId, now);
            case 'cue-override': return G.overrideCue(state, body.billId, body.kind, body.party, body.cue);
            case 'autopilot': return G.setAutopilot(state, body.seatId, body.on);
            case 'add-student': return G.addStudent(state, body.name, now);
            case 'remove-student': return G.removeStudent(state, body.studentId, now);
            case 'move-student': return G.moveStudent(state, body.studentId, body.toSeatId, now);
            case 'assign-role': return G.assignRole(state, body.seatId, body.role, now);
            case 'committee-add': return G.joinCommittee(state, body.seatId, body.committee, now);
            case 'committee-remove': return G.leaveCommittee(state, body.seatId, body.committee, now);
            case 'reform': return G.adoptReform(state, body.reformId, now);
            case 'event': return G.releaseEvent(state, body.card, now);
            case 'midterm': case 'election': return G.holdElection(state, { swingToMajority: body.swingToMajority ?? -2 }, now);
            default: throw new G.GameError(`Unknown admin action ${body.type}`);
          }
        });
        return json({ ok: true, phase: next.phase, cycle: next.cycle });
      }
    }

    return fail('Not found', 404);
  } catch (err) {
    if (err instanceof G.GameError) return fail(err.message, err.status);
    console.error(err);
    return fail('Server error', 500);
  }
}
