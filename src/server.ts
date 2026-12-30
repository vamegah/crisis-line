import { OfflineDialogueModel } from './adapters/model/offline.js';
import { buildApp } from './app.js';
import { loadPersonaDirectory } from './characters/persona.js';
import { ConfigError, loadConfig, secretValues } from './config/env.js';
import { createLogger } from './observability/logger.js';
import { loadScenarioDirectory } from './scenarios/registry.js';
import { loadRubricDirectory } from './scoring/rubric.js';
import { SqliteStore } from './store/sqlite.js';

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
  const rubrics = loadRubricDirectory(registry);
  // Only the offline stand-in exists until a provider is chosen (open question Q2).
  const model = new OfflineDialogueModel();
  logger.warn('DIALOGUE_PROVIDER=offline: the character gives fixed holding lines and does not understand the caller');
  const store = new SqliteStore(config.databasePath);
  const { app } = await buildApp({ config, logger, store, registry, personas, rubrics, model });
  app.addHook('onClose', (_instance, done) => {
    store.close();
    done();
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
