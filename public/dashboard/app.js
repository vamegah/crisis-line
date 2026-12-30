// CrisisLine dashboard. Plain browser JavaScript, no dependencies.
// All text from the API is rendered with textContent, never as HTML.
// The access token lives only in sessionStorage for this tab.

const TOKEN_KEY = 'crisisline.token';
const $ = (id) => document.getElementById(id);

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (k === 'class') node.className = v;
    else if (k === 'onclick') node.addEventListener('click', v);
    else node.setAttribute(k, String(v));
  }
  for (const c of children) node.append(c instanceof Node ? c : document.createTextNode(c === undefined || c === null ? '' : String(c)));
  return node;
}

function table(headers, rows) {
  return el('table', {}, el('thead', {}, el('tr', {}, ...headers.map((h) => el('th', {}, h)))), el('tbody', {}, ...rows));
}

async function api(path, init) {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: { authorization: `Bearer ${sessionStorage.getItem(TOKEN_KEY) ?? ''}`, ...(init?.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401) {
    signOut('Your token is invalid, expired or revoked.');
    throw new Error('unauthorized');
  }
  return { status: res.status, body };
}

function show(...nodes) {
  const view = $('view');
  view.replaceChildren(el('p', {}, el('span', { class: 'tag' }, 'SIMULATION')), ...nodes);
}

function denied(status) {
  return el('p', { class: 'error' }, status === 403 ? 'Your role does not allow this view.' : `Request failed (${status}).`);
}

async function sessionsView() {
  const { status, body } = await api('/sessions');
  if (status !== 200) return show(denied(status));
  const rows = body.sessions.map((s) =>
    el(
      'tr',
      {},
      el('td', {}, el('button', { type: 'button', onclick: () => void sessionDetail(s.id) }, s.id)),
      el('td', {}, s.createdAt),
      el('td', {}, s.status),
      el('td', {}, `${s.scenario.id}@${s.scenario.version}`),
      el('td', {}, s.consentStatus),
      el('td', {}, s.latestScore ? (s.latestScore.overallPercent ?? s.latestScore.status) : 'none'),
    ),
  );
  show(el('h2', {}, 'Sessions'), table(['Session', 'Started', 'Status', 'Scenario version', 'Consent', 'Score %'], rows));
}

async function sessionDetail(id) {
  const { status, body: v } = await api(`/sessions/${encodeURIComponent(id)}`);
  if (status !== 200) return show(denied(status));
  const parts = [
    el('h2', {}, `Session ${v.session.id}`),
    el('p', {}, `Scenario: ${v.scenario.title ?? v.scenario.id} (version ${v.scenario.version}). Status: ${v.session.status}. Consent: ${v.session.consentStatus}.`),
    el('h3', {}, 'Timeline'),
    table(['#', 'Time', 'Event', 'From', 'To', 'Reason'], v.timeline.map((e) => el('tr', {}, ...[e.seq, e.at, e.type, e.from, e.to, e.reason].map((x) => el('td', {}, x))))),
    el('h3', {}, 'Handoffs'),
    v.handoffs.length === 0 ? el('p', {}, 'None.') : table(['Seq', 'Kind', 'Detail'], v.handoffs.map((h) => el('tr', {}, el('td', {}, h.seq), el('td', {}, h.kind), el('td', {}, JSON.stringify(h.detail))))),
    el('h3', {}, 'Transcript (personal details removed)'),
    v.transcript.available
      ? table(['Turn', 'Speaker', 'Text'], v.transcript.turns.map((t) => el('tr', { class: `turn-${t.speaker}` }, el('td', {}, t.turnId), el('td', {}, t.characterId ?? t.speaker), el('td', {}, t.text))))
      : el('p', {}, `No transcript (${v.transcript.reason}).`),
    el('h3', {}, 'Scores'),
    table(['Calculated', 'Status', 'Score %', 'Rubric', 'Reason'], v.scores.map((s) => el('tr', {}, ...[s.calculatedAt, s.status, s.overallPercent, `${s.rubricId}@${s.rubricVersion}`, s.reason].map((x) => el('td', {}, x))))),
    el('button', { type: 'button', onclick: () => void rescore(v.session.id) }, 'Re-score'),
  ];
  if (v.feedback) {
    const fb = v.feedback;
    parts.push(
      el('h3', {}, 'Feedback'),
      el('h4', {}, 'Strengths'),
      el('ul', {}, ...fb.strengths.map((s) => el('li', {}, `${s.title}: ${s.text}`))),
      el('h4', {}, 'To improve'),
      el('ul', {}, ...fb.improvements.map((s) => el('li', {}, `${s.title}: ${s.text}`))),
      el('h4', {}, 'Supporting moments'),
      el(
        'ul',
        {},
        ...fb.moments.map((m) =>
          el('li', {}, `${m.offsetSeconds === undefined || m.offsetSeconds === null ? '' : `[${Math.floor(m.offsetSeconds / 60)}:${String(m.offsetSeconds % 60).padStart(2, '0')}] `}${m.turnId} (${m.dimension}): ${m.text ?? 'transcript no longer available'}`),
        ),
      ),
      el('h4', {}, 'Learning objectives achieved'),
      el('ul', {}, ...fb.objectivesAchieved.map((o) => el('li', {}, o.description))),
    );
  }
  show(...parts);
}

async function rescore(id) {
  const { status } = await api(`/sessions/${encodeURIComponent(id)}/rescore`, { method: 'POST' });
  if (status !== 201) return show(denied(status));
  return sessionDetail(id);
}

async function cohortView() {
  const { status, body } = await api('/reports/cohort');
  if (status !== 200) return show(denied(status));
  const rows = body.scenarios.map((m) =>
    el('tr', {}, ...[`${m.scenario.id}@${m.scenario.version}`, m.sessions, m.completed, m.completionRatePercent, m.scored, m.averageScorePercent ?? 'n/a'].map((x) => el('td', {}, x))),
  );
  const missed = body.scenarios.flatMap((m) =>
    m.missedItems.map((i) => el('tr', {}, ...[`${m.scenario.id}@${m.scenario.version}`, i.title, i.missed, i.assessed, i.missedPercent].map((x) => el('td', {}, x)))),
  );
  show(
    el('h2', {}, `Cohort report (${body.trainees} trainees)`),
    table(['Scenario version', 'Finished sessions', 'Completed', 'Completion %', 'Scored', 'Average score %'], rows),
    el('h3', {}, 'Most frequently missed rubric items'),
    missed.length === 0 ? el('p', {}, 'No scored sessions yet.') : table(['Scenario version', 'Rubric item', 'Missed', 'Assessed', 'Missed %'], missed),
  );
}

async function scenariosView() {
  const { status, body } = await api('/scenarios');
  if (status !== 200) return show(denied(status));
  const rows = body.scenarios.map((s) => el('tr', {}, ...[s.id, s.version, s.title, s.published ? 'published' : 'draft'].map((x) => el('td', {}, x))));
  show(el('h2', {}, 'Scenarios'), table(['Id', 'Version', 'Title', 'State'], rows));
}

// G6: assignments. Trainers and admins create them; trainees see their own progress.
async function assignmentsView(message) {
  const { status, body } = await api('/assignments');
  if (status !== 200) return show(denied(status));
  const rows = body.assignments.map((a) =>
    el(
      'tr',
      {},
      ...[a.scenario.title ?? a.scenario.id, `${a.scenario.id}@${a.scenario.version}`, a.cohortId, a.dueAt, a.open ? 'open' : 'closed', `${a.completedCount} of ${a.traineeCount}`].map((x) =>
        el('td', {}, x),
      ),
    ),
  );
  const parts = [
    el('h2', {}, 'Assignments'),
    message ? el('p', { role: 'status' }, message) : '',
    body.assignments.length === 0 ? el('p', {}, 'No assignments yet.') : table(['Scenario', 'Version', 'Cohort', 'Due', 'State', 'Completed'], rows),
  ];
  const scenarios = await api('/scenarios');
  if (scenarios.status === 200) {
    const select = el('select', { id: 'asg-scenario' }, ...scenarios.body.scenarios.filter((s) => s.published).map((s) => el('option', { value: `${s.id}@${s.version}` }, `${s.title} (${s.version})`)));
    parts.push(
      el('h3', {}, 'New assignment'),
      el('label', { for: 'asg-cohort' }, 'Cohort id'),
      el('input', { id: 'asg-cohort', type: 'text', autocomplete: 'off' }),
      el('label', { for: 'asg-scenario' }, 'Scenario'),
      select,
      el('label', { for: 'asg-due' }, 'Due (your local time)'),
      el('input', { id: 'asg-due', type: 'datetime-local' }),
      el('button', { type: 'button', onclick: () => void createAssignment() }, 'Assign'),
    );
  }
  show(...parts);
}

async function createAssignment() {
  const due = $('asg-due').value;
  const payload = { cohortId: $('asg-cohort').value.trim(), scenario: $('asg-scenario').value, dueAt: due ? new Date(due).toISOString() : '' };
  const { status, body } = await api('/assignments', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  if (status === 201 || status === 200) return assignmentsView(status === 201 ? 'Assignment created.' : 'That assignment already exists.');
  if (status === 400) return assignmentsView(`Not created: ${(body.issues ?? []).join('; ')}`);
  if (status === 404) return assignmentsView('Not created: cohort not found, or you are not a trainer of it.');
  return show(denied(status));
}

function signOut(message) {
  sessionStorage.removeItem(TOKEN_KEY);
  $('app').hidden = true;
  $('login').hidden = false;
  $('whoami').textContent = '';
  $('login-error').textContent = message ?? '';
}

async function start() {
  const { status, body } = await api('/me');
  if (status !== 200) return signOut('Sign-in failed.');
  $('login').hidden = true;
  $('app').hidden = false;
  $('whoami').textContent = `Signed in as ${body.userLabel ?? body.userId} (${body.role}).`;
  return sessionsView();
}

document.addEventListener('DOMContentLoaded', () => {
  $('login-form').addEventListener('submit', (e) => {
    e.preventDefault();
    sessionStorage.setItem(TOKEN_KEY, $('token').value.trim());
    $('token').value = '';
    void start().catch(() => undefined);
  });
  $('logout').addEventListener('click', () => signOut());
  const views = { sessions: sessionsView, cohort: cohortView, assignments: () => assignmentsView(), scenarios: scenariosView };
  for (const b of document.querySelectorAll('nav [data-view]')) {
    b.addEventListener('click', () => void views[b.getAttribute('data-view')]().catch(() => undefined));
  }
  if (sessionStorage.getItem(TOKEN_KEY)) void start().catch(() => undefined);
});
