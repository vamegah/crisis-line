import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { generateKey } from '../privacy/encryption.js';
import { publishRubric, publishScenario, readLock, verifyContentLock, writeLock } from '../scenarios/content-lock.js';
import { parseStoreEnv } from '../config/env.js';
import { openStore } from '../store/open.js';
import { exportDraft } from '../authoring/export.js';
import { checkOpenAI } from './check-openai.js';
import { DEFAULT_CONTENT_DIRS } from '../scenarios/content-lock.js';
import { loadScenarioDirectory } from '../scenarios/registry.js';
import { loadRubricDirectory } from '../scoring/rubric.js';
import {
  addToCohort,
  clearPin,
  createCohort,
  createTenant,
  createUser,
  linkTrainee,
  listTenants,
  mapNumber,
  newUserToken,
  parseRole,
  revokeToken,
  setPin,
  setTenantSettings,
  TENANT_SETTING_KEYS,
  unmapNumber,
  type AdminContext,
} from './commands.js';

/**
 * Admin command line (decision 0006). Usage: `npm run admin -- <command> [options]`.
 * Reads STORE, DATABASE_PATH or DATABASE_URL, DEFAULT_TENANT_ID and TRAINEE_KEY_SECRET from the environment.
 * Tokens are printed once; store them safely. Phone numbers passed to link-trainee may stay in
 * shell history: clear it afterwards.
 */
const HELP = `Commands:
  create-user --role <trainee|trainer|scenario_author|tenant_admin> --label <text> [--days 30]
  issue-token --user <userId> [--days 30]
  revoke-token --token <tokenId>
  link-trainee --user <userId> --phone <+E164>
  create-cohort --name <text>
  add-to-cohort --cohort <cohortId> (--trainer <userId> | --trainee-user <userId> | --trainee <traineeId>)
  set-pin (--trainee <traineeId> | --trainee-user <userId>)   prints a new 8-digit phone PIN once
  clear-pin --trainee <traineeId>
  create-tenant --tenant <id> --name <text>
  set-tenant --tenant <id> [--transcript-days N] [--audit-days N] [--score-days N] [--max-calls N]
             [--max-calls-per-caller N] [--auto-enroll-cohort <cohortId>] [--scenarios id@v,id@v]
             [--clear key,key]     keys: ${TENANT_SETTING_KEYS.join(', ')}
  map-number --tenant <id> --number <+E164>      calls to this number belong to the tenant
  unmap-number --tenant <id> --number <+E164>
  list-tenants
  export-draft --tenant <id> --draft <draftId>    writes a valid dashboard draft as content files;
                                                  then run publish and commit the files

Every command except list-tenants acts on --tenant (default: DEFAULT_TENANT_ID).
  publish --scenario <id@version> | --rubric <id@version>
  verify-content
  generate-key                    prints a new random TRANSCRIPT_ENCRYPTION_KEY value
  check-openai                    PAID: sends one fictional turn to OpenAI and reports time,
                                  tokens and validation (needs OPENAI_API_KEY)
                                  --stream: streamed reply, also reports time to first sentence
                                  --past-calls: adds a sample past-call note (decision 0017)
`;

const nonEmpty = (v: string | undefined) => (v === undefined || v === '' ? undefined : v);

function out(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: {
      role: { type: 'string' },
      label: { type: 'string' },
      days: { type: 'string', default: '30' },
      user: { type: 'string' },
      token: { type: 'string' },
      phone: { type: 'string' },
      name: { type: 'string' },
      cohort: { type: 'string' },
      trainer: { type: 'string' },
      'trainee-user': { type: 'string' },
      trainee: { type: 'string' },
      scenario: { type: 'string' },
      rubric: { type: 'string' },
      tenant: { type: 'string' },
      number: { type: 'string' },
      'transcript-days': { type: 'string' },
      'audit-days': { type: 'string' },
      'score-days': { type: 'string' },
      'max-calls': { type: 'string' },
      'max-calls-per-caller': { type: 'string' },
      'auto-enroll-cohort': { type: 'string' },
      scenarios: { type: 'string' },
      clear: { type: 'string' },
      draft: { type: 'string' },
      stream: { type: 'boolean', default: false },
      'past-calls': { type: 'boolean', default: false },
    },
    strict: true,
  });
  const need = (v: string | undefined, name: string): string => {
    if (v === undefined || v === '') throw new Error(`--${name} is required`);
    return v;
  };
  const days = Number(values.days);
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('--days must be 1 to 365');

  if (command === 'check-openai') {
    const result = await checkOpenAI(process.env, { stream: values.stream, pastCalls: values['past-calls'] });
    out(result);
    return result.ok === true ? 0 : 1;
  }
  if (command === 'generate-key') {
    // Printed once for the operator to put in .env or a secret store; not logged anywhere.
    process.stdout.write(`${generateKey()}\n`);
    return 0;
  }
  if (command === 'publish' || command === 'verify-content') {
    let lock = readLock();
    if (command === 'publish') {
      if (values.scenario !== undefined) lock = publishScenario(lock, values.scenario);
      else lock = publishRubric(lock, need(values.rubric, 'scenario or --rubric'));
      writeLock(lock);
    }
    const issues = verifyContentLock(lock);
    out({ ok: issues.length === 0, issues, published: lock });
    return issues.length === 0 ? 0 : 1;
  }

  // G12: the same store as the server (STORE, DATABASE_PATH or DATABASE_URL).
  const opened = await openStore(parseStoreEnv(process.env));
  const store = opened.store;
  try {
    const defaultTenantId = nonEmpty(process.env.DEFAULT_TENANT_ID) ?? 'demo-tenant';
    const a: AdminContext = {
      store,
      tenant: { tenantId: values.tenant ?? defaultTenantId },
      now: () => new Date(),
      newId: randomUUID,
    };
    switch (command) {
      case 'create-tenant':
        out(await createTenant(a, need(values.name, 'name')));
        return 0;
      case 'set-tenant': {
        const int = (flag: string, v: string | undefined) => {
          if (v === undefined) return undefined;
          const n = Number(v);
          if (!Number.isInteger(n)) throw new Error(`--${flag} must be a whole number`);
          return n;
        };
        const set = Object.fromEntries(
          Object.entries({
            transcriptRetentionDays: int('transcript-days', values['transcript-days']),
            auditRetentionDays: int('audit-days', values['audit-days']),
            scoreRetentionDays: int('score-days', values['score-days']),
            maxConcurrentCalls: int('max-calls', values['max-calls']),
            maxConcurrentCallsPerCaller: int('max-calls-per-caller', values['max-calls-per-caller']),
            autoEnrollCohortId: values['auto-enroll-cohort'],
            scenarioMenu: values.scenarios?.split(',').map((s) => s.trim()),
          }).filter(([, v]) => v !== undefined),
        );
        const clear = (values.clear?.split(',') ?? []).map((k) => {
          const key = TENANT_SETTING_KEYS.find((x) => x === k.trim());
          if (!key) throw new Error(`--clear: unknown setting "${k}"; use ${TENANT_SETTING_KEYS.join(', ')}`);
          return key;
        });
        const registry = loadScenarioDirectory();
        const published = new Set(Object.keys(readLock().scenarios));
        const checkMenu = (keys: readonly string[]) =>
          keys.flatMap((k) => {
            const [id = '', version = ''] = k.split('@');
            return registry.get(id, version) && published.has(k) ? [] : [`scenario ${k} is not a published scenario version`];
          });
        out(await setTenantSettings(a, { set, clear, checkMenu }));
        return 0;
      }
      case 'map-number':
        out(await mapNumber(a, { number: need(values.number, 'number'), defaultTenantId }));
        return 0;
      case 'unmap-number':
        out({ unmapped: await unmapNumber(a, need(values.number, 'number')) });
        return 0;
      case 'list-tenants':
        out({ defaultTenantId, tenants: await listTenants(a) });
        return 0;
      case 'export-draft': {
        const registry = loadScenarioDirectory();
        const result = await exportDraft(store, a.tenant, need(values.draft, 'draft'), { registry, rubrics: loadRubricDirectory(registry) }, DEFAULT_CONTENT_DIRS, a.now());
        out(
          result.ok
            ? {
                ...result,
                next: [
                  `npm run admin -- publish --scenario ${result.scenario}`,
                  ...(result.rubric === undefined ? [] : [`npm run admin -- publish --rubric ${result.rubric}`]),
                  'review the files, then commit them with content.lock.json',
                ],
              }
            : result,
        );
        return result.ok ? 0 : 1;
      }
      case 'create-user':
        out(await createUser(a, { role: parseRole(need(values.role, 'role')), label: need(values.label, 'label'), days }));
        return 0;
      case 'issue-token':
        out(await newUserToken(a, { userId: need(values.user, 'user'), days }));
        return 0;
      case 'revoke-token':
        out({ revoked: await revokeToken(a, need(values.token, 'token')) });
        return 0;
      case 'link-trainee':
        out(await linkTrainee(a, { userId: need(values.user, 'user'), phone: need(values.phone, 'phone'), secret: nonEmpty(process.env.TRAINEE_KEY_SECRET) }));
        return 0;
      case 'create-cohort':
        out(await createCohort(a, need(values.name, 'name')));
        return 0;
      case 'add-to-cohort': {
        const cohortId = need(values.cohort, 'cohort');
        if (values.trainer !== undefined) out(await addToCohort(a, { cohortId, trainerUserId: values.trainer }));
        else if (values['trainee-user'] !== undefined) out(await addToCohort(a, { cohortId, traineeUserId: values['trainee-user'] }));
        else out(await addToCohort(a, { cohortId, traineeId: need(values.trainee, 'trainer, --trainee-user or --trainee') }));
        return 0;
      }
      case 'set-pin':
        // Printed once for the operator to give to the trainee; only a hash is stored.
        if (values['trainee-user'] !== undefined) out(await setPin(a, { traineeUserId: values['trainee-user'] }));
        else out(await setPin(a, { traineeId: need(values.trainee, 'trainee or --trainee-user') }));
        return 0;
      case 'clear-pin':
        out({ cleared: await clearPin(a, need(values.trainee, 'trainee')) });
        return 0;
      default:
        process.stdout.write(HELP);
        return command === undefined || command === 'help' ? 0 : 1;
    }
  } finally {
    await opened.close();
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  },
);
