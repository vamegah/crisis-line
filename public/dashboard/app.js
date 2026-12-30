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

// G11: scenario drafts (decision 0012). Personas are edited with a form; the scenario and the
// rubric as JSON. Every save is checked on the server with the same rules as startup. Drafts
// never reach calls: an operator exports them with the CLI, publishes and commits.
const PERSONA_TEXT = [
  ['name', 'Name (must match the scenario character)'],
  ['fictionalIdentity', 'Fictional identity'],
  ['emotionalPresentation', 'Emotional presentation'],
];
const PERSONA_LISTS = [
  ['speakingStyle', 'Speaking style'],
  ['traits', 'Traits'],
  ['motivations', 'Motivations'],
  ['concerns', 'Concerns'],
  ['communicationPreferences', 'Communication preferences'],
  ['goals', 'Goals'],
  ['constraints', 'Constraints (rules the character must follow)'],
  ['fallbackLines', 'Fallback lines (at least 3)'],
  ['clarificationLines', 'Clarification lines (at least 2)'],
  ['silenceLines', 'Silence lines (at least 2)'],
];
const PERSONA_NESTED = [
  ['closingLines', 'success', 'Closing line: success'],
  ['closingLines', 'partial', 'Closing line: partial'],
  ['closingLines', 'failure', 'Closing line: failure'],
  ['handoff', 'bridgeLine', 'Handoff: line before handing over'],
  ['handoff', 'greeting', 'Handoff: greeting when taking over'],
];

function blankPersonaFor(scenario, character) {
  return {
    schemaVersion: 1,
    id: character.id,
    scenarioId: scenario.id,
    scenarioVersion: scenario.version,
    name: character.name,
    fictionalIdentity: `${character.name}, a fictional character. Replace this description.`,
    voice: {},
    speakingStyle: ['Short, plain sentences.'],
    traits: ['calm'],
    motivations: ['resolve the situation'],
    concerns: ['being misunderstood'],
    emotionalPresentation: 'Calm at first; reacts to how the caller treats them.',
    communicationPreferences: ['prefers direct questions'],
    goals: ['reach an agreement'],
    constraints: ['Never threaten anyone or mention violence.', 'Never mention real companies, people or places.'],
    fallbackLines: ['Go on.', 'I am listening.', 'What do you want to say?'],
    clarificationLines: ['Sorry, say that again?', 'I did not catch that.'],
    silenceLines: ['Are you still there?', 'I am waiting.'],
    closingLines: { success: 'All right. We have a deal.', partial: 'Fine, for now.', failure: 'We are done here.' },
    handoff: { bridgeLine: 'Hold on, I will pass you over.', refusalLines: ['There is no one else to talk to.'], greeting: `${character.name} here. Go ahead.` },
    maxSpeechChars: 260,
  };
}

function field(label, control) {
  const id = `f-${Math.random().toString(36).slice(2)}`;
  control.id = id;
  return el('div', { class: 'field' }, el('label', { for: id }, label), control);
}
const textInput = (value, key) => el('input', { type: 'text', 'data-key': key, value: value ?? '' });
const listInput = (value, key) => el('textarea', { 'data-key': key, 'data-list': 'true', rows: 3 }, (Array.isArray(value) ? value : []).join('\n'));

function personaForm(p, index) {
  const set = el('fieldset', { 'data-persona': index }, el('legend', {}, `Persona: ${p.id ?? '(no id)'}`));
  for (const [k, label] of PERSONA_TEXT) set.append(field(label, textInput(p[k], k)));
  for (const [k, label] of PERSONA_LISTS) set.append(field(`${label}, one per line`, listInput(p[k], k)));
  for (const [group, k, label] of PERSONA_NESTED) set.append(field(label, textInput(p[group]?.[k], `${group}.${k}`)));
  set.append(field('Handoff: refusal lines, one per line', listInput(p.handoff?.refusalLines, 'handoff.refusalLines')));
  set.append(field('Longest spoken reply in characters (80 to 600)', el('input', { type: 'number', min: 80, max: 600, 'data-key': 'maxSpeechChars', value: p.maxSpeechChars ?? 260 })));
  const provider = el('select', { 'data-key': 'voice.ttsProvider' }, ...['', 'Google', 'Amazon', 'ElevenLabs'].map((v) => {
    const o = el('option', { value: v }, v === '' ? 'default' : v);
    if ((p.voice?.ttsProvider ?? '') === v) o.selected = true;
    return o;
  }));
  set.append(field('Voice provider', provider), field('Voice id (from Twilio\'s voice list)', textInput(p.voice?.voice, 'voice.voice')), field('Voice language', textInput(p.voice?.language, 'voice.language')));
  set.append(el('button', { type: 'button', onclick: () => set.remove() }, 'Remove this persona'));
  set.dataset.base = JSON.stringify({ schemaVersion: p.schemaVersion ?? 1, id: p.id, scenarioId: p.scenarioId, scenarioVersion: p.scenarioVersion });
  return set;
}

function readPersona(set, scenario) {
  const p = { ...JSON.parse(set.dataset.base), closingLines: {}, handoff: {}, voice: {} };
  if (scenario && typeof scenario === 'object') {
    p.scenarioId = scenario.id;
    p.scenarioVersion = scenario.version;
  }
  for (const c of set.querySelectorAll('[data-key]')) {
    const key = c.getAttribute('data-key');
    let value = c.getAttribute('data-list') ? c.value.split('\n').map((s) => s.trim()).filter((s) => s.length > 0) : c.value.trim();
    if (key === 'maxSpeechChars') value = Number(value);
    const [group, sub] = key.split('.');
    if (sub === undefined) p[group] = value;
    else if (!(group === 'voice' && value === '')) p[group][sub] = value;
  }
  return p;
}

async function draftsView(message) {
  const { status, body } = await api('/drafts');
  if (status !== 200) return show(denied(status));
  const rows = body.drafts.map((d) =>
    el(
      'tr',
      {},
      el('td', {}, el('button', { type: 'button', onclick: () => void draftEditor(d.id) }, `${d.scenarioId || '(no id)'}@${d.scenarioVersion || '?'}`)),
      ...[d.title, d.status, d.revision, d.updatedBy, d.updatedAt].map((x) => el('td', {}, x)),
    ),
  );
  const parts = [
    el('h2', {}, 'Scenario drafts'),
    el('p', { class: 'hint' }, 'Drafts are never used by calls. When a draft has no problems, an administrator exports it with the command line, publishes it and commits the files.'),
    message ? el('p', { role: 'status' }, message) : '',
    body.drafts.length === 0 ? el('p', {}, 'No drafts yet.') : table(['Scenario version', 'Title', 'State', 'Revision', 'Last saved by', 'Saved at'], rows),
    el('h3', {}, 'New draft'),
    el('button', { type: 'button', onclick: () => void newDraft({ template: 'blank' }) }, 'Start from the starter template'),
  ];
  const scenarios = await api('/scenarios');
  if (scenarios.status === 200) {
    const select = el('select', { id: 'draft-from' }, ...scenarios.body.scenarios.filter((s) => s.published).map((s) => el('option', { value: `${s.id}@${s.version}` }, `${s.title} (${s.version})`)));
    parts.push(
      el('p', {}, 'Or start from a published version:'),
      field('Published version', select),
      field('New version number (for example 1.1.0)', el('input', { id: 'draft-version', type: 'text', autocomplete: 'off' })),
      el('button', { type: 'button', onclick: () => void newDraft({ from: $('draft-from').value, version: $('draft-version').value.trim() }) }, 'Copy as new draft'),
    );
  }
  show(...parts);
}

async function newDraft(input) {
  const { status, body } = await api('/drafts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
  if (status === 201) return draftEditor(body.draft.id, body);
  if (status === 400) return draftsView(`Not created: ${(body.issues ?? []).join('; ')}`);
  return show(denied(status));
}

function checkList(check) {
  const items = [
    ...check.issues.map((i) => el('li', { class: 'error' }, `Problem: ${i}`)),
    ...check.warnings.map((w) => el('li', { class: 'warning' }, `Warning: ${w}`)),
  ];
  return [
    el('p', { role: 'status' }, check.valid ? 'No problems. This draft can be exported.' : `${check.issues.length} problem(s) to fix before export.`),
    items.length === 0 ? '' : el('ul', {}, ...items),
  ];
}

async function draftEditor(id, loaded, message) {
  const res = loaded ?? (await api(`/drafts/${encodeURIComponent(id)}`)).body;
  if (!res.draft) return show(denied(404));
  const { draft, check } = res;
  const scenarioArea = el('textarea', { class: 'json', 'aria-label': 'Scenario JSON' }, JSON.stringify(draft.content.scenario, null, 2));
  const rubricArea = el('textarea', { class: 'json', 'aria-label': 'Rubric JSON (optional)' }, draft.content.rubric === undefined ? '' : JSON.stringify(draft.content.rubric, null, 2));
  const personaBox = el('div', {}, ...draft.content.personas.map((p, i) => personaForm(p, i)));
  const sections = {
    personas: el('section', {}, personaBox, el('button', { type: 'button', onclick: () => addMissingPersonas() }, 'Add personas for characters that have none')),
    scenario: el('section', { hidden: '' }, el('p', { class: 'hint' }, 'Scenario definition: characters, facts, rules, stages and outcomes.'), scenarioArea),
    rubric: el('section', { hidden: '' }, el('p', { class: 'hint' }, 'Optional. Leave empty if the draft has no rubric of its own.'), rubricArea),
  };
  const tabs = el('div', { class: 'tabs', role: 'group', 'aria-label': 'Draft parts' });
  for (const [key, label] of [['personas', 'Personas'], ['scenario', 'Scenario'], ['rubric', 'Rubric']]) {
    tabs.append(
      el('button', {
        type: 'button',
        'aria-pressed': key === 'personas' ? 'true' : 'false',
        onclick: (e) => {
          for (const [k, s] of Object.entries(sections)) s.hidden = k !== key;
          for (const b of tabs.querySelectorAll('button')) b.setAttribute('aria-pressed', b === e.currentTarget ? 'true' : 'false');
        },
      }, label),
    );
  }
  const status = el('div', {}, ...(message ? [el('p', { role: 'status' }, message)] : []), ...checkList(check));

  const parseJson = (area, label, optional) => {
    if (optional && area.value.trim() === '') return { ok: true, value: undefined };
    try {
      return { ok: true, value: JSON.parse(area.value) };
    } catch (e) {
      return { ok: false, error: `${label} is not valid JSON: ${e.message}` };
    }
  };
  function addMissingPersonas() {
    const s = parseJson(scenarioArea, 'Scenario');
    if (!s.ok || !Array.isArray(s.value?.characters)) return status.replaceChildren(el('p', { class: 'error' }, s.error ?? 'The scenario has no characters list.'));
    const have = new Set([...personaBox.querySelectorAll('fieldset')].map((f) => JSON.parse(f.dataset.base).id));
    for (const c of s.value.characters) if (!have.has(c.id)) personaBox.append(personaForm(blankPersonaFor(s.value, c), personaBox.children.length));
  }
  async function save() {
    const s = parseJson(scenarioArea, 'Scenario');
    const r = parseJson(rubricArea, 'Rubric', true);
    if (!s.ok || !r.ok) return status.replaceChildren(el('p', { class: 'error' }, s.error ?? r.error));
    const content = { scenario: s.value, personas: [...personaBox.querySelectorAll('fieldset')].map((f) => readPersona(f, s.value)) };
    if (r.value !== undefined) content.rubric = r.value;
    const out = await api(`/drafts/${encodeURIComponent(draft.id)}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ revision: draft.revision, content }) });
    if (out.status === 200) return draftEditor(draft.id, out.body, `Saved as revision ${out.body.draft.revision}.`);
    if (out.status === 409) return status.replaceChildren(el('p', { class: 'error' }, 'Someone else saved this draft after you opened it. Copy your changes, reload the draft and apply them again.'));
    if (out.status === 400) return status.replaceChildren(el('p', { class: 'error' }, `Not saved: ${(out.body.issues ?? []).join('; ')}`));
    if (out.status === 413) return status.replaceChildren(el('p', { class: 'error' }, 'Not saved: the draft is larger than 256 KB.'));
    return show(denied(out.status));
  }
  async function remove() {
    const out = await api(`/drafts/${encodeURIComponent(draft.id)}`, { method: 'DELETE' });
    return out.status === 200 ? draftsView('Draft deleted.') : show(denied(out.status));
  }

  show(
    el('h2', {}, `Draft ${draft.content.scenario?.id ?? ''}@${draft.content.scenario?.version ?? ''}`),
    el('p', { class: 'hint' }, `Revision ${draft.revision}, ${draft.status}. Last saved by ${draft.updatedBy} at ${draft.updatedAt}.`),
    status,
    tabs,
    ...Object.values(sections),
    el('p', {}, el('button', { type: 'button', onclick: () => void save() }, 'Check and save'), ' ', el('button', { type: 'button', onclick: () => void draftsView() }, 'Back to drafts'), ' ', el('button', { type: 'button', onclick: () => void remove() }, 'Delete draft')),
    el('p', { class: 'hint' }, `To export: npm run admin -- export-draft --draft ${draft.id} (with --tenant for other tenants).`),
  );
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
  const views = { sessions: sessionsView, cohort: cohortView, assignments: () => assignmentsView(), scenarios: scenariosView, drafts: () => draftsView() };
  for (const b of document.querySelectorAll('nav [data-view]')) {
    b.addEventListener('click', () => void views[b.getAttribute('data-view')]().catch(() => undefined));
  }
  if (sessionStorage.getItem(TOKEN_KEY)) void start().catch(() => undefined);
});
