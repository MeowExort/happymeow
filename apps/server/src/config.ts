export interface Config {
  port: number;
  host: string;
  databaseUrl: string;
  /** Почты администраторов: они получают доступ и админку сразу. */
  adminEmails: string[];
  /** SMTP для писем с кодом. Пусто — коды пишутся в лог (для разработки). */
  smtpUrl: string | null;
  mailFrom: string;
  /** Адреса сайта, которым можно обращаться к API из браузера (форма заявки на доступ). */
  corsOrigins: string[];
  /** Сервер за HTTPS-прокси: ставить защищённые cookie. */
  secureCookies: boolean;
}

function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('Не задан DATABASE_URL');
  return {
    port: Number(env.PORT ?? 8080),
    host: env.HOST ?? '0.0.0.0',
    databaseUrl,
    adminEmails: list(env.ADMIN_EMAILS),
    smtpUrl: env.SMTP_URL?.trim() || null,
    mailFrom: env.MAIL_FROM ?? 'Хэппи <no-reply@happymeow.ru>',
    corsOrigins: (env.CORS_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    secureCookies: env.SECURE_COOKIES !== 'false',
  };
}
