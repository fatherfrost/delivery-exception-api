import { createApp } from './app';
import { loadConfig } from './config';
import { openSequelizeRepository } from './persistence/sequelize-repository';
import { RulesClassificationProvider } from './providers/rules-provider';
import { createDeliveryExceptionService } from './services/delivery-exception-service';

async function main() {
  const { port, databasePath, classifyTimeoutMs: timeoutMs } = loadConfig(process.env);

  const repository = await openSequelizeRepository(databasePath);
  const provider = new RulesClassificationProvider();
  const service = createDeliveryExceptionService({ provider, repository, timeoutMs });
  const app = createApp({ service, providerName: provider.name, pingDb: () => repository.ping() });

  const server = app.listen(port, () => {
    console.log(`delivery-exception-api on http://localhost:${port} (provider=${provider.name}, db=${databasePath})`);
  });

  const shutdown = () => {
    server.close(() => void repository.close().then(() => process.exit(0)));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('failed to start', err);
  process.exit(1);
});
