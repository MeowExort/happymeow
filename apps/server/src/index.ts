import { buildApp } from './app';
import { loadConfig } from './config';
import { createDb, migrate } from './db';
import { logMailer, smtpMailer } from './mail';

const config = loadConfig();
const db = createDb(config.databaseUrl);
const applied = await migrate(db);
const mailer = config.smtpUrl
  ? smtpMailer(config.smtpUrl, config.mailFrom)
  : logMailer((m) => console.warn(m));
const { app } = await buildApp({ config, db, mailer, logger: true });
if (applied.length) app.log.info(`Применены миграции: ${applied.join(', ')}`);
if (!config.smtpUrl) app.log.warn('SMTP_URL не задан: коды входа пишутся в лог');
if (!config.adminEmails.length) app.log.warn('ADMIN_EMAILS не задан: в админку никто не войдёт');

await app.listen({ port: config.port, host: config.host });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void app
      .close()
      .then(() => db.end())
      .then(() => process.exit(0));
  });
}
