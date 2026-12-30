import { OfflineDialogueModel } from './adapters/model/offline.js';
import { OpenAIDialogueModel } from './adapters/model/openai.js';
import { buildApp } from './app.js';
import { loadPersonaDirectory } from './characters/persona.js';
import { ConfigError, loadConfig, secretValues } from './config/env.js';
import { createLogger } from './observability/logger.js';
import { loadScenarioDirectory } from './scenarios/registry.js';
import { readLock, verifyContentLock } from './scenarios/content-lock.js';
import { loadRubricDirectory, RubricRegistry } from './scoring/rubric.js';
import { openStore } from './store/open.js';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }

  const logger = createLogger({ level: config.logLevel, secrets: secretValues(config) });
  // Invalid scenario files stop startup, so a broken scenario never reaches a caller.
  const registry = loadScenarioDirectory();
  const personas = loadPersonaDirectory(registry);
  // Invalid rubric files also stop startup.
  const allRubrics = loadRubricDirectory(registry);
  // Published content must be unchanged (AC9.7). Only published scenario and rubric versions are used.
  const lock = readLock();
  const lockIssues = verifyContentLock(lock);
  if (lockIssues.length > 0) throw new Error(`content lock check failed:\n- ${lockIssues.join('\n- ')}`);
  const publishedScenarios = new Set(Object.keys(lock.scenarios));
  const defaultKey = `${config.defaultScenario.id}@${config.defaultScenario.version}`;
  if (!publishedScenarios.has(defaultKey)) throw new Error(`default scenario ${defaultKey} is not published`);
  const rubrics = new RubricRegistry(allRubrics.list().filter((r) => `${r.id}@${r.version}` in lock.rubrics));
  // P3.9: OpenAI when configured (decision 0014); otherwise the offline stand-in.
  let model;
  if (config.openai) {
    model = new OpenAIDialogueModel({
      apiKey: config.openai.apiKey,
      model: config.openai.model,
      reasoningEffort: config.openai.reasoningEffort,
      timeoutMs: config.modelTimeoutMs + 1_000,
    });
    logger.info({ model: config.openai.model, reasoningEffort: config.openai.reasoningEffort }, 'DIALOGUE_PROVIDER=openai: caller speech is redacted and sent to OpenAI with store=false');
  } else {
    model = new OfflineDialogueModel();
    logger.warn('DIALOGUE_PROVIDER=offline: the character gives fixed holding lines and does not understand the caller');
  }
  // G12: SQLite (default) or PostgreSQL, from STORE (decision 0013).
  const opened = await openStore(config.store, logger);
  const { app } = await buildApp({ config, logger, store: opened.store, registry, personas, rubrics, publishedScenarios, model });
  app.addHook('onClose', async () => {
    await opened.close();
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'shutting down');
    app.close().then(
      () => process.exit(0),
      (err: unknown) => {
        logger.error({ err }, 'shutdown failed');
        process.exit(1);
      },
    );
  };
  process.on('SIGINT', () => {
    shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
  });

  await app.listen({ port: config.port, host: config.host });
  logger.info({ scenarios: registry.list().map((s) => `${s.id}@${s.version}`) }, 'scenarios loaded');
}

main().catch((err: unknown) => {
  process.stderr.write(`Fatal startup error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
