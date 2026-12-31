// CrisisLine trainer dashboard. Plain browser JavaScript, no dependencies or build step.
// All text from the API is rendered with textContent, never as HTML. The access token lives
// only in sessionStorage for this tab. The server checks every permission; the role-based
// sidebar below only hides links that would be refused anyway.
import { ICONS } from './icons.js';

const TOKEN_KEY = 'crisisline.token';
const SVG_NS = 'http://www.w3.org/2000/svg';

/* ---------- DOM helpers ---------- */

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, String(v));
  }
  append(node, children);
  return node;
}

function append(node, children) {
  for (const c of children.flat(Infinity)) {
    if (c === undefined || c === null || c === false || c === '') continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** Lucide icon as inline SVG, built element by element (no markup strings). */
function icon(name, cls) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(k, v);
  svg.setAttribute('class', `icon${cls ? ` ${cls}` : ''}`);
  for (const [tag, attrs] of ICONS[name] ?? []) {
    const child = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) child.setAttribute(k, String(v));
    svg.append(child);
  }
  return svg;
}

const fmtDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};
const fmtPercent = (n) => (typeof n === 'number' ? `${Math.round(n * 10) / 10}%` : '—');
const humanize = (s) => String(s ?? '').toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/* ---------- Components ---------- */

function Button({ label, iconName, variant = 'primary', onclick, type = 'button', disabled, block, title }) {
  return el('button', { type, class: `btn btn-${variant}${block ? ' btn-block' : ''}`, onclick, disabled, title }, iconName ? icon(iconName) : '', label);
}

function LinkButton({ label, iconName, variant = 'primary', href }) {
  return el('a', { class: `btn btn-${variant}`, href }, iconName ? icon(iconName) : '', label);
}

function PageHeader({ title, subtitle, back, actions }) {
  return el(
    'div',
    { class: 'page-header' },
    back ? el('a', { class: 'back', href: back, 'aria-label': 'Back', title: 'Back' }, icon('arrow-left')) : '',
    el('div', { class: 'titles' }, el('h1', {}, title), subtitle ? el('p', { class: 'subtitle' }, subtitle) : ''),
    actions && actions.length ? el('div', { class: 'actions' }, ...actions) : '',
  );
}

function MetricCard({ iconName, tone = 'brand', label, value, hint }) {
  return el(
    'div',
    { class: 'metric' },
    el('div', { class: `metric-icon tone-${tone}` }, icon(iconName, 'icon-lg')),
    el('div', {}, el('div', { class: 'metric-label' }, label), el('div', { class: 'metric-value' }, value), hint ? el('div', { class: 'metric-hint' }, hint) : ''),
  );
}

function Card({ iconName, title, actions, flush, children }) {
  return el(
    'section',
    { class: `card${flush ? ' card-flush' : ''}` },
    title ? el('div', { class: 'card-header' }, iconName ? icon(iconName) : '', el('h2', {}, title), ...(actions ?? [])) : '',
    ...children,
  );
}
const FormCard = Card;

function EmptyState({ iconName = 'package-open', title, text, action }) {
  return el('div', { class: 'empty' }, el('div', { class: 'empty-icon' }, icon(iconName, 'icon-lg')), el('div', { class: 'empty-title' }, title), text ? el('div', {}, text) : '', action ?? '');
}

function Notice({ tone = 'info', text, children }) {
  const iconName = { info: 'info', success: 'circle-check', error: 'circle-x', warning: 'triangle-exclamation-point' }[tone];
  return el('div', { class: `notice notice-${tone}`, role: tone === 'error' ? 'alert' : 'status' }, icon(iconName), el('div', {}, text ?? '', ...(children ?? [])));
}

function StatusBadge(tone, text, iconName) {
  return el('span', { class: `badge badge-${tone}` }, iconName ? icon(iconName, 'icon-sm') : '', text);
}

/**
 * Table with typed columns. `cell(row)` returns text or a node. With `href(row)`, the whole row
 * opens that address; the first cell also holds a real link for keyboard and screen readers.
 */
function DataTable({ columns, rows, href, empty }) {
  if (rows.length === 0) return empty ?? EmptyState({ title: 'Nothing here yet' });
  const body = rows.map((r) => {
    const target = href ? href(r) : undefined;
    return el(
      'tr',
      { class: target ? 'clickable' : undefined, onclick: target ? (e) => { if (!(e.target instanceof Element && e.target.closest('a,button'))) location.hash = target; } : undefined },
      ...columns.map((c, i) => {
        const content = c.cell(r);
        return el('td', { class: c.class }, i === 0 && target ? el('a', { href: target }, content) : content);
      }),
    );
  });
  return el('div', { class: 'table-wrap' }, el('table', { class: 'data' }, el('thead', {}, el('tr', {}, ...columns.map((c) => el('th', { scope: 'col' }, c.label)))), el('tbody', {}, ...body)));
}

function field(label, control, opts = {}) {
  const id = control.id || `f-${Math.random().toString(36).slice(2)}`;
  control.id = id;
  return el('div', { class: `field${opts.wide ? ' wide' : ''}` }, el('label', { for: id }, label, opts.required ? el('span', { class: 'required', 'aria-hidden': 'true' }, ' *') : ''), opts.iconName ? el('div', { class: 'input-icon' }, icon(opts.iconName), control) : control, opts.hint ? el('div', { class: 'field-hint' }, opts.hint) : '');
}

/* ---------- Badges for API values ---------- */

const SESSION_STATUS = {
  CREATED: ['neutral', 'Created'],
  ACTIVE: ['info', 'Active'],
  PAUSED: ['warning', 'Paused'],
  HANDOFF_PENDING: ['info', 'Handoff'],
  DISCONNECTED: ['warning', 'Disconnected'],
  DEBRIEF: ['info', 'Debrief'],
  ENDED: ['success', 'Ended'],
  STOPPED_BY_TRAINEE: ['neutral', 'Stopped'],
  SAFETY_STOPPED: ['danger', 'Safety stop'],
};
const TERMINAL = new Set(['ENDED', 'STOPPED_BY_TRAINEE', 'SAFETY_STOPPED']);
const sessionBadge = (s) => StatusBadge(...(SESSION_STATUS[s] ?? ['neutral', humanize(s)]));
const consentBadge = (c) => (c === 'granted' ? StatusBadge('success', 'Granted') : c === 'declined' ? StatusBadge('neutral', 'Declined') : StatusBadge('warning', humanize(c || 'pending')));
const scoreCell = (ls) => (!ls ? el('span', { class: 'muted' }, '—') : ls.status === 'scored' ? fmtPercent(ls.overallPercent) : StatusBadge('neutral', 'Not scorable'));

/* ---------- API ---------- */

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
const postJson = (path, payload, method = 'POST') => api(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });

/* ---------- Roles (display only; the server enforces) ---------- */

const ROLE_PERMISSIONS = {
  trainee: ['sessions.read', 'assignments.read'],
  trainer: ['sessions.read', 'scores.rescore', 'reports.cohort', 'scenarios.list', 'assignments.create', 'assignments.read'],
  scenario_author: ['scenarios.list', 'drafts.read', 'drafts.write'],
};
const ROLE_LABELS = { trainee: 'Trainee', trainer: 'Trainer', scenario_author: 'Scenario author', tenant_admin: 'Administrator' };

const state = { me: undefined, flash: undefined };
/** Unknown roles (and admins) see every link; the server still decides. */
const can = (perm) => {
  const role = state.me?.role;
  return !(role in ROLE_PERMISSIONS) || ROLE_PERMISSIONS[role].includes(perm);
};

const VIEWS = [
  { key: 'dashboard', label: 'Dashboard', iconName: 'layout-dashboard', perm: 'sessions.read' },
  { key: 'sessions', label: 'Sessions', iconName: 'list', perm: 'sessions.read' },
  { key: 'cohorts', label: 'Cohorts', iconName: 'users', perm: 'reports.cohort' },
  { key: 'assignments', label: 'Assignments', iconName: 'clipboard-check', perm: 'assignments.read' },
  { key: 'scenarios', label: 'Scenarios', iconName: 'book-open', perm: 'scenarios.list' },
  { key: 'drafts', label: 'Drafts', iconName: 'file-pen-line', perm: 'drafts.read' },
];
const homeRoute = () => (VIEWS.find((v) => can(v.perm))?.key ?? 'help');

/* ---------- Layout ---------- */

function renderSidebar(current) {
  const side = document.getElementById('sidebar');
  const items = state.me ? VIEWS.filter((v) => can(v.perm)) : [{ key: 'sign-in', label: 'Sign in', iconName: 'log-in' }];
  const toggle = el('button', { type: 'button', class: 'menu-toggle', 'aria-label': 'Menu', 'aria-expanded': 'false', onclick: () => {
    const open = side.classList.toggle('open');
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  } }, icon('menu'));
  const link = (v) => el('a', { href: `#/${v.key}`, 'aria-current': v.key === current ? 'page' : undefined, onclick: () => side.classList.remove('open') }, icon(v.iconName), v.label);
  side.replaceChildren(
    el('div', { class: 'brand' }, icon('heart'), el('div', {}, el('div', { class: 'brand-name' }, 'CrisisLine'), el('div', { class: 'brand-sub' }, 'Trainer')), toggle),
    el('nav', { class: 'nav', 'aria-label': 'Sections' }, ...items.map(link), link({ key: 'help', label: 'Help', iconName: 'circle-question-mark' })),
    state.me
      ? el(
          'div',
          { class: 'sidebar-footer' },
          el('div', { class: 'who' }, icon('user-round'), el('div', {}, el('div', { class: 'who-name' }, state.me.userLabel ?? state.me.userId), el('div', { class: 'who-role' }, ROLE_LABELS[state.me.role] ?? state.me.role))),
          el('button', { type: 'button', class: 'btn-sidebar', onclick: () => signOut() }, icon('log-out'), 'Sign out'),
        )
      : '',
  );
}

function show(...nodes) {
  const view = document.getElementById('view');
  const flash = state.flash;
  state.flash = undefined;
  view.replaceChildren(...(flash ? [Notice(flash)] : []), ...nodes.flat().filter((n) => n !== undefined && n !== null && n !== ''));
  view.focus({ preventScroll: true });
}

function denied(status, title = 'Not available') {
  return [PageHeader({ title }), Notice({ tone: 'error', text: status === 403 ? 'Your role does not allow this view.' : status === 404 ? 'Not found.' : `Request failed (${status}).` })];
}

function go(route, flash) {
  state.flash = flash;
  if (location.hash === `#/${route}`) void render();
  else location.hash = `#/${route}`;
}

/* ---------- Metrics shared by Dashboard and Sessions ---------- */

async function sessionMetrics(sessions) {
  const scored = sessions.filter((s) => s.latestScore?.status === 'scored' && typeof s.latestScore.overallPercent === 'number');
  const listAverage = scored.length ? scored.reduce((a, s) => a + s.latestScore.overallPercent, 0) / scored.length : null;
  if (can('reports.cohort')) {
    const report = await api('/reports/cohort');
    if (report.status === 200) {
      // Same definitions as the cohort report: over finished sessions; completed = an outcome was reached.
      const m = report.body.scenarios;
      const finished = m.reduce((a, x) => a + x.sessions, 0);
      const completed = m.reduce((a, x) => a + x.completed, 0);
      const scoredCount = m.reduce((a, x) => a + x.scored, 0);
      const weighted = m.reduce((a, x) => a + (x.averageScorePercent ?? 0) * x.scored, 0);
      return [
        MetricCard({ iconName: 'layers', label: 'Total sessions', value: String(sessions.length) }),
        MetricCard({ iconName: 'circle-check', tone: 'success', label: 'Completed', value: String(completed), hint: `of ${finished} finished` }),
        MetricCard({ iconName: 'star', tone: 'warning', label: 'Avg. score', value: scoredCount ? fmtPercent(weighted / scoredCount) : '—', hint: scoredCount ? `${scoredCount} scored` : 'no scores yet' }),
        MetricCard({ iconName: 'chart-column', tone: 'info', label: 'Completion rate', value: finished ? fmtPercent((completed / finished) * 100) : '—', hint: 'outcome reached' }),
      ];
    }
  }
  const finished = sessions.filter((s) => TERMINAL.has(s.status)).length;
  return [
    MetricCard({ iconName: 'layers', label: 'Total sessions', value: String(sessions.length) }),
    MetricCard({ iconName: 'circle-check', tone: 'success', label: 'Finished', value: String(finished) }),
    MetricCard({ iconName: 'star', tone: 'warning', label: 'Avg. score', value: listAverage === null ? '—' : fmtPercent(listAverage), hint: scored.length ? `${scored.length} scored` : 'no scores yet' }),
    MetricCard({ iconName: 'chart-column', tone: 'info', label: 'Scored', value: String(scored.length) }),
  ];
}

/** First block of a session id; the full id is in the tooltip and on the detail page. */
const shortId = (id) => el('span', { class: 'mono nowrap', title: id }, String(id).split('-')[0]);

const sessionColumns = [
  { label: 'Session', cell: (s) => shortId(s.id) },
  { label: 'Started', cell: (s) => el('span', { class: 'nowrap', title: s.createdAt }, fmtDate(s.createdAt)) },
  { label: 'Status', cell: (s) => sessionBadge(s.status) },
  { label: 'Scenario version', cell: (s) => `${s.scenario.id}@${s.scenario.version}` },
  { label: 'Consent', cell: (s) => consentBadge(s.consentStatus) },
  { label: 'Score %', cell: (s) => scoreCell(s.latestScore) },
];
const noSessions = () => EmptyState({ iconName: 'box', title: 'No sessions yet', text: 'Sessions will appear here after trainees start a scenario.' });

/* ---------- Views ---------- */

function signInView() {
  const input = el('input', { id: 'token', name: 'token', type: 'password', autocomplete: 'off', required: true, placeholder: 'Enter your access token' });
  const error = el('p', { class: 'notice notice-error', role: 'alert', hidden: !state.signInError }, state.signInError ?? '');
  state.signInError = undefined;
  const form = el(
    'form',
    { onsubmit: (e) => {
      e.preventDefault();
      sessionStorage.setItem(TOKEN_KEY, input.value.trim());
      input.value = '';
      void start().catch(() => undefined);
    } },
    field('Access token', input, { iconName: 'key-round' }),
    Button({ label: 'Sign in', iconName: 'log-in', type: 'submit', block: true }),
  );
  show(
    el(
      'div',
      { class: 'signin' },
      el(
        'div',
        { class: 'signin-card' },
        el('h1', {}, 'CrisisLine trainer'),
        el('p', { class: 'subtitle' }, 'Sign in to your trainer dashboard'),
        error,
        form,
        el('p', { class: 'signin-note' }, icon('shield-check', 'icon-sm'), 'Tokens are issued by your administrator and are kept only in this browser tab.'),
      ),
      el('div', { class: 'signin-art' }, el('img', { src: '/dashboard/sign-in.svg', alt: '', width: 480, height: 360 })),
    ),
  );
  input.focus();
}

function helpView() {
  const roles = [
    ['Trainee', 'Their own sessions, scores and assignments.'],
    ['Trainer', 'Sessions and reports for the cohorts they train; re-scoring; assignments.'],
    ['Scenario author', 'Scenario library and drafts.'],
    ['Administrator', 'Everything in the tenant, including drafts, audit and deletion.'],
  ];
  show(
    PageHeader({ title: 'Help', subtitle: 'How the CrisisLine trainer dashboard works.' }),
    Notice({ tone: 'warning', text: 'CrisisLine is a training simulator with fictional scenarios. It is not a crisis line or an emergency service. In a real emergency, call your local emergency number.' }),
    el(
      'div',
      { class: 'grid-2' },
      Card({ iconName: 'key-round', title: 'Getting access', children: [el('div', { class: 'prose' }, el('p', {}, 'Sign in with an access token from your administrator. Each token belongs to one person and one role, and can be revoked at any time.'), el('p', {}, 'The token is kept only in this browser tab and is forgotten when you close it or sign out.'))] }),
      Card({ iconName: 'users', title: 'Roles', children: [DataTable({ columns: [{ label: 'Role', cell: (r) => r[0] }, { label: 'Can see', cell: (r) => r[1] }], rows: roles })] }),
    ),
    Card({ iconName: 'info', title: 'Where the data comes from', children: [el('div', { class: 'prose' }, el('p', {}, 'Each phone call is a session. A transcript is saved only when the caller agrees at the start of the call, with personal details removed; no audio is recorded.'), el('p', {}, 'Scores come from fixed rubric rules, not from the AI model, and every score item points to the transcript turns behind it.'))] }),
  );
}

async function dashboardView() {
  const { status, body } = await api('/sessions');
  if (status !== 200) return show(denied(status, 'Dashboard'));
  const sessions = [...body.sessions].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const parts = [PageHeader({ title: 'Dashboard', subtitle: `Welcome${state.me?.userLabel ? `, ${state.me.userLabel}` : ''}. An overview of training activity.` }), el('div', { class: 'metrics' }, ...(await sessionMetrics(sessions)))];
  const recent = Card({ iconName: 'list', title: 'Recent sessions', flush: true, actions: [el('a', { href: '#/sessions' }, 'View all')], children: [DataTable({ columns: sessionColumns.filter((c) => ['Session', 'Started', 'Status', 'Score %'].includes(c.label)), rows: sessions.slice(0, 5), href: (s) => `#/sessions/${encodeURIComponent(s.id)}`, empty: noSessions() })] });
  const side = [];
  if (can('assignments.read')) {
    const a = await api('/assignments');
    if (a.status === 200) {
      const open = a.body.assignments.filter((x) => x.open);
      side.push(Card({ iconName: 'clipboard-check', title: 'Open assignments', flush: true, actions: [el('a', { href: '#/assignments' }, 'Manage')], children: [DataTable({ columns: [{ label: 'Scenario', cell: (x) => x.scenario.title ?? x.scenario.id }, { label: 'Due', cell: (x) => fmtDate(x.dueAt) }, { label: 'Done', cell: (x) => `${x.completedCount} of ${x.traineeCount}` }], rows: open.slice(0, 5), empty: EmptyState({ iconName: 'calendar-clock', title: 'No open assignments', text: 'Assignments give a cohort a scenario with a deadline.' }) })] }));
    }
  }
  if (can('reports.cohort')) {
    const r = await api('/reports/cohort');
    if (r.status === 200) {
      const missed = r.body.scenarios.flatMap((m) => m.missedItems.map((i) => ({ ...i, scenario: m.scenario }))).sort((x, y) => y.missedPercent - x.missedPercent).slice(0, 3);
      side.push(Card({ iconName: 'target', title: 'Most missed rubric items', actions: [el('a', { href: '#/cohorts' }, 'Report')], children: [missed.length ? el('ul', { class: 'clean' }, ...missed.map((i) => el('li', {}, el('strong', {}, i.title), ` — missed in ${fmtPercent(i.missedPercent)} (${i.missed} of ${i.assessed})`))) : Notice({ text: 'No scored sessions yet.' })] }));
    }
  }
  parts.push(side.length ? el('div', { class: 'grid-2' }, recent, el('div', { class: 'stack' }, ...side)) : recent);
  show(...parts);
}

async function sessionsView() {
  const { status, body } = await api('/sessions');
  if (status !== 200) return show(denied(status, 'Sessions'));
  const sessions = [...body.sessions].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const search = el('input', { type: 'search', placeholder: 'Search by session or scenario', 'aria-label': 'Search sessions' });
  const statusFilter = el('select', { 'aria-label': 'Filter by status' }, el('option', { value: '' }, 'All statuses'), ...[...new Set(sessions.map((s) => s.status))].map((s) => el('option', { value: s }, SESSION_STATUS[s]?.[1] ?? humanize(s))));
  const consentFilter = el('select', { 'aria-label': 'Filter by consent' }, el('option', { value: '' }, 'Any consent'), ...['granted', 'declined', 'pending'].map((c) => el('option', { value: c }, humanize(c))));
  const holder = el('div', {});
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const rows = sessions.filter((s) => (!q || `${s.id} ${s.scenario.id}@${s.scenario.version}`.toLowerCase().includes(q)) && (!statusFilter.value || s.status === statusFilter.value) && (!consentFilter.value || s.consentStatus === consentFilter.value));
    holder.replaceChildren(DataTable({ columns: sessionColumns, rows, href: (s) => `#/sessions/${encodeURIComponent(s.id)}`, empty: sessions.length ? EmptyState({ iconName: 'search', title: 'No sessions match', text: 'Change the search or filters.' }) : noSessions() }));
  };
  for (const c of [search, statusFilter, consentFilter]) c.addEventListener(c === search ? 'input' : 'change', draw);
  draw();
  show(
    PageHeader({ title: 'Sessions', subtitle: 'View and manage trainee sessions.', actions: [Button({ label: 'Refresh', iconName: 'refresh-cw', variant: 'secondary', onclick: () => void sessionsView() })] }),
    el('div', { class: 'metrics' }, ...(await sessionMetrics(sessions))),
    el('section', { class: 'card card-flush' }, sessions.length ? el('div', { class: 'toolbar' }, el('div', { class: 'input-icon' }, icon('search'), search), statusFilter, consentFilter) : '', holder),
  );
}

async function sessionDetailView(id) {
  const { status, body: v } = await api(`/sessions/${encodeURIComponent(id)}`);
  if (status !== 200) return show(denied(status, 'Session'));
  const latest = v.scores.at(-1);
  const parts = [
    PageHeader({ title: v.scenario.title ?? v.scenario.id, subtitle: `Session ${v.session.id}`, back: '#/sessions', actions: can('scores.rescore') ? [Button({ label: 'Re-score', iconName: 'refresh-cw', variant: 'secondary', onclick: () => void rescore(v.session.id) })] : [] }),
    Card({ children: [el('dl', { class: 'facts' },
      el('div', {}, el('dt', {}, 'Status'), el('dd', {}, sessionBadge(v.session.status))),
      el('div', {}, el('dt', {}, 'Consent'), el('dd', {}, consentBadge(v.session.consentStatus))),
      el('div', {}, el('dt', {}, 'Scenario version'), el('dd', {}, `${v.scenario.id}@${v.scenario.version}`)),
      el('div', {}, el('dt', {}, 'Latest score'), el('dd', {}, latest ? (latest.status === 'scored' ? fmtPercent(latest.overallPercent) : 'Not scorable') : '—')),
    )] }),
  ];
  if (v.feedback) {
    const fb = v.feedback;
    const time = (m) => (m.offsetSeconds === undefined || m.offsetSeconds === null ? '' : `[${Math.floor(m.offsetSeconds / 60)}:${String(m.offsetSeconds % 60).padStart(2, '0')}] `);
    parts.push(
      el(
        'div',
        { class: 'grid-2' },
        Card({ iconName: 'badge-check', title: 'Strengths', children: [fb.strengths.length ? el('ul', { class: 'clean' }, ...fb.strengths.map((s) => el('li', {}, el('strong', {}, s.title), `: ${s.text}`))) : el('p', { class: 'muted' }, 'None recorded.')] }),
        Card({ iconName: 'target', title: 'To improve', children: [fb.improvements.length ? el('ul', { class: 'clean' }, ...fb.improvements.map((s) => el('li', {}, el('strong', {}, s.title), `: ${s.text}`))) : el('p', { class: 'muted' }, 'None recorded.')] }),
      ),
      Card({ iconName: 'clock', title: 'Supporting moments', children: [fb.moments.length ? el('ul', { class: 'clean' }, ...fb.moments.map((m) => el('li', {}, `${time(m)}${m.turnId} (${m.dimension}): ${m.text ?? 'transcript no longer available'}`))) : el('p', { class: 'muted' }, 'None.')] }),
      Card({ iconName: 'circle-check', title: 'Learning objectives achieved', children: [fb.objectivesAchieved.length ? el('ul', { class: 'clean' }, ...fb.objectivesAchieved.map((o) => el('li', {}, o.description))) : el('p', { class: 'muted' }, 'None yet.')] }),
    );
  }
  parts.push(
    Card({ iconName: 'file-text', title: 'Transcript (personal details removed)', children: [v.transcript.available
      ? el('div', { class: 'transcript' }, ...v.transcript.turns.map((t) => el('div', { class: `turn turn-${t.speaker}` }, el('div', { class: 'turn-meta' }, `${t.turnId} · ${t.characterId ?? t.speaker}`), el('div', {}, t.text))))
      : Notice({ text: `No transcript (${v.transcript.reason}).` })] }),
    Card({ iconName: 'star', title: 'Scores', flush: true, children: [DataTable({ columns: [
      { label: 'Calculated', cell: (s) => fmtDate(s.calculatedAt) },
      { label: 'Status', cell: (s) => (s.status === 'scored' ? StatusBadge('success', 'Scored') : StatusBadge('neutral', 'Not scorable')) },
      { label: 'Score %', cell: (s) => (s.status === 'scored' ? fmtPercent(s.overallPercent) : '—') },
      { label: 'Rubric', cell: (s) => `${s.rubricId}@${s.rubricVersion}` },
      { label: 'Reason', cell: (s) => humanize(s.reason) },
    ], rows: v.scores, empty: EmptyState({ iconName: 'star', title: 'Not scored yet', text: 'Scores are calculated when the session ends.' }) })] }),
    Card({ iconName: 'clock', title: 'Timeline', flush: true, children: [DataTable({ columns: [
      { label: '#', cell: (e) => e.seq },
      { label: 'Time', cell: (e) => fmtDate(e.at) },
      { label: 'Event', cell: (e) => e.type },
      { label: 'From', cell: (e) => e.from },
      { label: 'To', cell: (e) => e.to },
      { label: 'Reason', cell: (e) => e.reason },
    ], rows: v.timeline })] }),
    Card({ iconName: 'users', title: 'Handoffs', flush: true, children: [DataTable({ columns: [{ label: 'Seq', cell: (h) => h.seq }, { label: 'Kind', cell: (h) => h.kind }, { label: 'Detail', cell: (h) => el('span', { class: 'mono' }, JSON.stringify(h.detail)) }], rows: v.handoffs, empty: EmptyState({ iconName: 'users', title: 'No handoffs', text: 'This call stayed with one character.' }) })] }),
  );
  show(...parts);
}

async function rescore(id) {
  const { status } = await api(`/sessions/${encodeURIComponent(id)}/rescore`, { method: 'POST' });
  if (status !== 201) return show(denied(status, 'Re-score'));
  state.flash = { tone: 'success', text: 'Session re-scored.' };
  return sessionDetailView(id);
}

async function cohortView() {
  const { status, body } = await api('/reports/cohort');
  if (status !== 200) return show(denied(status, 'Cohort report'));
  const m = body.scenarios;
  const finished = m.reduce((a, x) => a + x.sessions, 0);
  const completed = m.reduce((a, x) => a + x.completed, 0);
  const scored = m.reduce((a, x) => a + x.scored, 0);
  const weighted = m.reduce((a, x) => a + (x.averageScorePercent ?? 0) * x.scored, 0);
  const missed = m.flatMap((x) => x.missedItems.map((i) => ({ ...i, scenario: x.scenario }))).sort((a, b) => b.missedPercent - a.missedPercent);
  show(
    PageHeader({ title: 'Cohort report', subtitle: 'Training progress and performance for the trainees you can see.', back: '#/dashboard', actions: [el('span', { class: 'pill' }, icon('users', 'icon-sm'), `${body.trainees} ${body.trainees === 1 ? 'trainee' : 'trainees'}`)] }),
    el('div', { class: 'metrics' },
      MetricCard({ iconName: 'layers', label: 'Finished sessions', value: String(finished) }),
      MetricCard({ iconName: 'circle-check', tone: 'success', label: 'Completed', value: String(completed), hint: 'outcome reached' }),
      MetricCard({ iconName: 'chart-column', tone: 'info', label: 'Completion %', value: finished ? fmtPercent((completed / finished) * 100) : '—' }),
      MetricCard({ iconName: 'star', tone: 'warning', label: 'Average score %', value: scored ? fmtPercent(weighted / scored) : '—', hint: scored ? `${scored} scored` : 'no scores yet' }),
    ),
    m.length ? Card({ iconName: 'book-open', title: 'By scenario version', flush: true, children: [DataTable({ columns: [
      { label: 'Scenario version', cell: (x) => `${x.scenario.id}@${x.scenario.version}` },
      { label: 'Finished', cell: (x) => x.sessions },
      { label: 'Completed', cell: (x) => x.completed },
      { label: 'Completion %', cell: (x) => fmtPercent(x.completionRatePercent) },
      { label: 'Scored', cell: (x) => x.scored },
      { label: 'Average score %', cell: (x) => fmtPercent(x.averageScorePercent) },
    ], rows: m })] }) : '',
    Card({ iconName: 'target', title: 'Most frequently missed rubric items', flush: missed.length > 0, children: [missed.length
      ? DataTable({ columns: [
          { label: 'Rubric item', cell: (i) => i.title },
          { label: 'Scenario version', cell: (i) => `${i.scenario.id}@${i.scenario.version}` },
          { label: 'Missed', cell: (i) => `${i.missed} of ${i.assessed}` },
          { label: 'Missed %', cell: (i) => el('span', { class: 'cell-with-icon' }, el('progress', { max: 100, value: Math.round(i.missedPercent), 'aria-label': `${i.missedPercent}% missed` }), fmtPercent(i.missedPercent)) },
        ], rows: missed })
      : Notice({ text: 'No scored sessions yet. ', children: ['Once trainees complete sessions, this section will show the rubric items most often missed.'] })] }),
  );
}

async function assignmentsView() {
  const { status, body } = await api('/assignments');
  if (status !== 200) return show(denied(status, 'Assignments'));
  const parts = [];
  let cohortInput;
  if (can('assignments.create')) {
    const scenarios = await api('/scenarios');
    if (scenarios.status === 200) {
      cohortInput = el('input', { id: 'asg-cohort', type: 'text', autocomplete: 'off', placeholder: 'Enter cohort ID' });
      const select = el('select', { id: 'asg-scenario' }, ...scenarios.body.scenarios.filter((s) => s.published).map((s) => el('option', { value: `${s.id}@${s.version}` }, `${s.title} (${s.version})`)));
      const due = el('input', { id: 'asg-due', type: 'datetime-local' });
      const assign = Button({ label: 'Assign', iconName: 'plus', disabled: true, onclick: () => void createAssignment(cohortInput.value.trim(), select.value, due.value) });
      const update = () => { assign.disabled = !(cohortInput.value.trim() && select.value && due.value); };
      cohortInput.addEventListener('input', update);
      due.addEventListener('input', update);
      select.addEventListener('change', update);
      parts.push(FormCard({ iconName: 'calendar-clock', title: 'New assignment', children: [el('div', { class: 'form-grid' },
        field('Cohort ID', cohortInput, { required: true, iconName: 'users' }),
        field('Scenario', select, { required: true, iconName: 'book-open' }),
        field('Due date & time (local)', due, { required: true }),
        el('div', { class: 'field' }, el('span', { class: 'label', 'aria-hidden': 'true' }, '\u00a0'), assign),
      )] }));
    }
  }
  parts.push(Card({ iconName: 'clipboard-check', title: 'Assignment history', flush: body.assignments.length > 0, children: [DataTable({ columns: [
    { label: 'Scenario', cell: (a) => a.scenario.title ?? a.scenario.id },
    { label: 'Version', cell: (a) => `${a.scenario.id}@${a.scenario.version}` },
    { label: 'Cohort', cell: (a) => el('span', { class: 'mono' }, a.cohortId) },
    { label: 'Due', cell: (a) => fmtDate(a.dueAt) },
    { label: 'State', cell: (a) => (a.open ? StatusBadge('success', 'Open') : StatusBadge('neutral', 'Closed')) },
    { label: 'Completed', cell: (a) => el('span', { class: 'cell-with-icon' }, el('progress', { max: Math.max(1, a.traineeCount), value: a.completedCount, 'aria-label': `${a.completedCount} of ${a.traineeCount} completed` }), `${a.completedCount} of ${a.traineeCount}`) },
  ], rows: body.assignments, empty: EmptyState({ iconName: 'clipboard-check', title: 'No assignments yet', text: can('assignments.create') ? 'Create one above to give a cohort a scenario with a deadline.' : 'Your trainer has not assigned any scenarios yet.' }) })] }));
  show(PageHeader({ title: 'Assignments', subtitle: 'Create and manage training assignments for cohorts.', actions: cohortInput ? [Button({ label: 'New assignment', iconName: 'plus', onclick: () => cohortInput.focus() })] : [] }), ...parts);
}

async function createAssignment(cohortId, scenario, due) {
  const { status, body } = await postJson('/assignments', { cohortId, scenario, dueAt: due ? new Date(due).toISOString() : '' });
  if (status === 201 || status === 200) return go('assignments', { tone: 'success', text: status === 201 ? 'Assignment created.' : 'That assignment already exists.' });
  if (status === 400) return go('assignments', { tone: 'error', text: `Not created: ${(body.issues ?? []).join('; ')}` });
  if (status === 404) return go('assignments', { tone: 'error', text: 'Not created: cohort not found, or you are not a trainer of it.' });
  return show(denied(status, 'Assignments'));
}

async function scenariosView() {
  const { status, body } = await api('/scenarios');
  if (status !== 200) return show(denied(status, 'Scenarios'));
  show(
    PageHeader({ title: 'Scenarios', subtitle: 'Published training scenarios and their versions.', back: '#/dashboard', actions: can('drafts.write') ? [LinkButton({ label: 'New draft', iconName: 'plus', href: '#/drafts' })] : [] }),
    Card({ flush: true, children: [DataTable({ columns: [
      { label: 'ID', cell: (s) => el('span', { class: 'cell-with-icon' }, icon('box', 'icon-sm'), el('span', { class: 'mono' }, s.id)) },
      { label: 'Version', cell: (s) => s.version },
      { label: 'Title', cell: (s) => s.title },
      { label: 'State', cell: (s) => (s.published ? StatusBadge('success', 'Published', 'badge-check') : StatusBadge('neutral', 'Draft')) },
    ], rows: body.scenarios, empty: EmptyState({ iconName: 'book-open', title: 'No scenarios', text: 'Published scenarios appear here.' }) })] }),
    Notice({ text: 'New scenarios start as drafts. An administrator exports a checked draft with the command line, publishes it and commits the files; it then appears here.' }),
  );
}

/* ---------- Drafts (G11, decision 0012) ---------- */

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

const textInput = (value, key) => el('input', { type: 'text', 'data-key': key, value: value ?? '' });
const listInput = (value, key) => el('textarea', { 'data-key': key, 'data-list': 'true', rows: 3 }, (Array.isArray(value) ? value : []).join('\n'));

function personaForm(p, index) {
  const grid = el('div', { class: 'persona-grid' });
  const set = el('fieldset', { class: 'persona', 'data-persona': index }, el('legend', {}, `Persona: ${p.id ?? '(no id)'}`), grid);
  for (const [k, label] of PERSONA_TEXT) grid.append(field(label, textInput(p[k], k), { wide: k === 'fictionalIdentity' }));
  for (const [k, label] of PERSONA_LISTS) grid.append(field(`${label}, one per line`, listInput(p[k], k)));
  for (const [group, k, label] of PERSONA_NESTED) grid.append(field(label, textInput(p[group]?.[k], `${group}.${k}`)));
  grid.append(field('Handoff: refusal lines, one per line', listInput(p.handoff?.refusalLines, 'handoff.refusalLines')));
  grid.append(field('Longest spoken reply in characters (80 to 600)', el('input', { type: 'number', min: 80, max: 600, 'data-key': 'maxSpeechChars', value: p.maxSpeechChars ?? 260 })));
  const provider = el('select', { 'data-key': 'voice.ttsProvider' }, ...['', 'Google', 'Amazon', 'ElevenLabs'].map((v) => {
    const o = el('option', { value: v }, v === '' ? 'default' : v);
    if ((p.voice?.ttsProvider ?? '') === v) o.selected = true;
    return o;
  }));
  grid.append(field('Voice provider', provider), field("Voice id (from Twilio's voice list)", textInput(p.voice?.voice, 'voice.voice')), field('Voice language', textInput(p.voice?.language, 'voice.language')));
  set.append(el('div', { class: 'form-actions' }, Button({ label: 'Remove this persona', iconName: 'trash', variant: 'danger', onclick: () => set.remove() })));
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

async function draftsView() {
  const { status, body } = await api('/drafts');
  if (status !== 200) return show(denied(status, 'Scenario drafts'));
  const list = Card({ iconName: 'file-text', title: `Drafts (${body.drafts.length})`, flush: body.drafts.length > 0, children: [DataTable({ columns: [
    { label: 'Scenario version', cell: (d) => el('span', { class: 'mono' }, `${d.scenarioId || '(no id)'}@${d.scenarioVersion || '?'}`) },
    { label: 'Title', cell: (d) => d.title },
    { label: 'State', cell: (d) => (d.status === 'exported' ? StatusBadge('success', 'Exported') : StatusBadge('brand', 'Draft')) },
    { label: 'Rev.', cell: (d) => d.revision },
    { label: 'Saved', cell: (d) => el('span', { title: `${d.updatedAt} by ${d.updatedBy}` }, fmtDate(d.updatedAt)) },
  ], rows: body.drafts, href: (d) => `#/drafts/${encodeURIComponent(d.id)}`, empty: EmptyState({ iconName: 'file-text', title: 'No drafts yet', text: 'Create a new draft to get started.' }) })] });
  const parts = [list];
  if (can('drafts.write')) {
    const scenarios = await api('/scenarios');
    const published = scenarios.status === 200 ? scenarios.body.scenarios.filter((s) => s.published) : [];
    const fromTemplate = el('input', { type: 'radio', name: 'draft-start', value: 'template', checked: true });
    const fromPublished = el('input', { type: 'radio', name: 'draft-start', value: 'published', disabled: published.length === 0 });
    const select = el('select', { id: 'draft-from', disabled: true }, ...published.map((s) => el('option', { value: `${s.id}@${s.version}` }, `${s.title} (${s.version})`)));
    const version = el('input', { id: 'draft-version', type: 'text', autocomplete: 'off', placeholder: 'e.g., 1.1.0', disabled: true });
    const sync = () => { select.disabled = !fromPublished.checked; version.disabled = !fromPublished.checked; };
    fromTemplate.addEventListener('change', sync);
    fromPublished.addEventListener('change', sync);
    parts.push(FormCard({ iconName: 'file-pen-line', title: 'New draft', children: [
      el('div', { class: 'stack' },
        el('label', { class: 'radio' }, fromTemplate, 'Start from the starter template'),
        el('label', { class: 'radio' }, fromPublished, 'Start from a published version'),
        field('Published version', select),
        field('New version number', version, { hint: 'For example 1.1.0. Must not be published yet.' }),
        Button({ label: 'Create draft', iconName: 'plus', onclick: () => void newDraft(fromPublished.checked ? { from: select.value, version: version.value.trim() } : { template: 'blank' }) }),
      ),
    ] }));
  }
  show(
    PageHeader({ title: 'Scenario drafts', subtitle: 'Create, edit, and check scenario drafts.', back: '#/scenarios' }),
    Notice({ text: 'Drafts are never used by calls. When a draft has no problems, an administrator exports it with the command line, publishes it and commits the files.' }),
    parts.length > 1 ? el('div', { class: 'grid-2' }, ...parts) : parts,
  );
}

async function newDraft(input) {
  const { status, body } = await postJson('/drafts', input);
  if (status === 201) {
    state.loadedDraft = body;
    return go(`drafts/${encodeURIComponent(body.draft.id)}`);
  }
  if (status === 400) return go('drafts', { tone: 'error', text: `Not created: ${(body.issues ?? []).join('; ')}` });
  return show(denied(status, 'Scenario drafts'));
}

function checkNotice(check) {
  if (check.valid && check.warnings.length === 0) return Notice({ tone: 'success', text: 'No problems. This draft can be exported.' });
  const items = [...check.issues.map((i) => el('li', {}, `Problem: ${i}`)), ...check.warnings.map((w) => el('li', {}, `Warning: ${w}`))];
  return Notice({ tone: check.valid ? 'warning' : 'error', text: check.valid ? 'No problems; some warnings.' : `${check.issues.length} problem(s) to fix before export.`, children: [el('ul', {}, ...items)] });
}

async function draftEditorView(id, message) {
  const res = state.loadedDraft?.draft?.id === id ? state.loadedDraft : (await api(`/drafts/${encodeURIComponent(id)}`)).body;
  state.loadedDraft = undefined;
  if (!res.draft) return show(denied(404, 'Draft'));
  const { draft, check } = res;
  const canWrite = can('drafts.write');
  const scenarioArea = el('textarea', { class: 'json', 'aria-label': 'Scenario JSON' }, JSON.stringify(draft.content.scenario, null, 2));
  const rubricArea = el('textarea', { class: 'json', 'aria-label': 'Rubric JSON (optional)' }, draft.content.rubric === undefined ? '' : JSON.stringify(draft.content.rubric, null, 2));
  const personaBox = el('div', {}, ...draft.content.personas.map((p, i) => personaForm(p, i)));
  const sections = {
    personas: el('section', {}, personaBox, Button({ label: 'Add personas for characters that have none', iconName: 'plus', variant: 'secondary', onclick: () => addMissingPersonas() })),
    scenario: el('section', { hidden: true }, el('p', { class: 'muted' }, 'Scenario definition: characters, facts, rules, stages and outcomes.'), scenarioArea),
    rubric: el('section', { hidden: true }, el('p', { class: 'muted' }, 'Optional. Leave empty if the draft has no rubric of its own.'), rubricArea),
  };
  const tabs = el('div', { class: 'tabs', role: 'group', 'aria-label': 'Draft parts' });
  for (const [key, label] of [['personas', 'Personas'], ['scenario', 'Scenario'], ['rubric', 'Rubric']]) {
    tabs.append(el('button', { type: 'button', 'aria-pressed': key === 'personas' ? 'true' : 'false', onclick: (e) => {
      for (const [k, s] of Object.entries(sections)) s.hidden = k !== key;
      for (const b of tabs.querySelectorAll('button')) b.setAttribute('aria-pressed', b === e.currentTarget ? 'true' : 'false');
    } }, label));
  }
  const status = el('div', {}, message ? Notice({ tone: 'success', text: message }) : '', checkNotice(check));
  const fail = (text) => status.replaceChildren(Notice({ tone: 'error', text }), checkNotice(check));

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
    if (!s.ok || !Array.isArray(s.value?.characters)) return fail(s.error ?? 'The scenario has no characters list.');
    const have = new Set([...personaBox.querySelectorAll('fieldset')].map((f) => JSON.parse(f.dataset.base).id));
    for (const c of s.value.characters) if (!have.has(c.id)) personaBox.append(personaForm(blankPersonaFor(s.value, c), personaBox.children.length));
  }
  async function save() {
    const s = parseJson(scenarioArea, 'Scenario');
    const r = parseJson(rubricArea, 'Rubric', true);
    if (!s.ok || !r.ok) return fail(s.error ?? r.error);
    const content = { scenario: s.value, personas: [...personaBox.querySelectorAll('fieldset')].map((f) => readPersona(f, s.value)) };
    if (r.value !== undefined) content.rubric = r.value;
    const out = await postJson(`/drafts/${encodeURIComponent(draft.id)}`, { revision: draft.revision, content }, 'PUT');
    if (out.status === 200) {
      state.loadedDraft = out.body;
      return draftEditorView(draft.id, `Saved as revision ${out.body.draft.revision}.`);
    }
    if (out.status === 409) return fail('Someone else saved this draft after you opened it. Copy your changes, reload the draft and apply them again.');
    if (out.status === 400) return fail(`Not saved: ${(out.body.issues ?? []).join('; ')}`);
    if (out.status === 413) return fail('Not saved: the draft is larger than 256 KB.');
    return show(denied(out.status, 'Draft'));
  }
  async function remove() {
    if (!confirm('Delete this draft? This cannot be undone.')) return;
    const out = await api(`/drafts/${encodeURIComponent(draft.id)}`, { method: 'DELETE' });
    return out.status === 200 ? go('drafts', { tone: 'success', text: 'Draft deleted.' }) : show(denied(out.status, 'Draft'));
  }
  const command = `npm run admin -- export-draft --draft ${draft.id}`;
  show(
    PageHeader({ title: `Draft ${draft.content.scenario?.id ?? ''}@${draft.content.scenario?.version ?? ''}`, subtitle: `Revision ${draft.revision}, ${draft.status}. Last saved by ${draft.updatedBy}, ${fmtDate(draft.updatedAt)}.`, back: '#/drafts',
      actions: canWrite ? [Button({ label: 'Check and save', iconName: 'save', onclick: () => void save() }), Button({ label: 'Delete', iconName: 'trash', variant: 'danger', onclick: () => void remove() })] : [] }),
    status,
    el('div', {}, tabs),
    Card({ children: Object.values(sections) }),
    Card({ iconName: 'info', title: 'Publishing', children: [el('p', { class: 'muted' }, 'When the check shows no problems, an administrator runs this on the server, publishes the result and commits the files (add --tenant for other tenants):'), el('pre', { class: 'command' }, command), el('div', { class: 'form-actions' }, Button({ label: 'Copy command', iconName: 'copy', variant: 'secondary', onclick: () => void navigator.clipboard?.writeText(command) }))] }),
  );
}

/* ---------- Sign-in state and routing ---------- */

function signOut(message) {
  sessionStorage.removeItem(TOKEN_KEY);
  state.me = undefined;
  state.signInError = message;
  if (location.hash === '#/sign-in') void render();
  else location.hash = '#/sign-in';
}

async function start() {
  const { status, body } = await api('/me');
  if (status !== 200) return signOut('Sign-in failed.');
  state.me = body;
  const route = location.hash.replace(/^#\//, '');
  if (!route || route === 'sign-in') location.hash = `#/${homeRoute()}`;
  else void render();
}

async function render() {
  const [route = '', param] = location.hash.replace(/^#\//, '').split('/').map((p) => decodeURIComponent(p));
  if (!state.me && route !== 'help') {
    renderSidebar('sign-in');
    return signInView();
  }
  if (!route || route === 'sign-in') {
    location.hash = `#/${homeRoute()}`;
    return undefined;
  }
  renderSidebar(route);
  const views = {
    help: helpView,
    dashboard: dashboardView,
    sessions: () => (param ? sessionDetailView(param) : sessionsView()),
    cohorts: cohortView,
    assignments: assignmentsView,
    scenarios: scenariosView,
    drafts: () => (param ? draftEditorView(param) : draftsView()),
  };
  const view = views[route];
  if (!view) return show(denied(404, 'Not found'));
  return view();
}

window.addEventListener('hashchange', () => void render().catch(() => undefined));
document.addEventListener('DOMContentLoaded', () => {
  if (sessionStorage.getItem(TOKEN_KEY)) void start().catch(() => undefined);
  else void render().catch(() => undefined);
});
