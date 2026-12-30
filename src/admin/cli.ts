import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { generateKey } from '../privacy/encryption.js';
import { publishRubric, publishScenario, readLock, verifyContentLock, writeLock } from '../scenarios/content-lock.js';
import { SqliteStore } from '../store/sqlite.js';
import {
  addToCohort,
  clearPin,
  createCohort,
  createUser,
  linkTrainee,
  newUserToken,
  parseRole,
  revokeToken,
  setPin,
  type AdminContext,
} from './commands.js';

/**
 * Admin command line (decision 0006). Usage: `npm run admin -- <command> [options]`.
 * Reads DATABASE_PATH, DEFAULT_TENANT_ID and TRAINEE_KEY_SECRET from the environment.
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
  publish --scenario <id@version> | --rubric <id@version>
  verify-content
  generate-key                    prints a new random TRANSCRIPT_ENCRYPTION_KEY value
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
    },
    strict: true,
  });
  const need = (v: string | undefined, name: string): string => {
    if (v === undefined || v === '') throw new Error(`--${name} is required`);
    return v;
  };
  const days = Number(values.days);
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('--days must be 1 to 365');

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

  const store = new SqliteStore(process.env.DATABASE_PATH ?? './data/crisisline.sqlite');
  try {
    const a: AdminContext = {
      store,
      tenant: { tenantId: process.env.DEFAULT_TENANT_ID ?? 'demo-tenant' },
      now: () => new Date(),
      newId: randomUUID,
    };
    switch (command) {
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
    store.close();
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
