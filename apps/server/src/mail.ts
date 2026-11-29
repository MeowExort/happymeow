import nodemailer from 'nodemailer';

export interface Mailer {
  sendCode(email: string, code: string): Promise<void>;
}

/** Письма через SMTP (Unisender Go, Яндекс 360 и т. п.). */
export function smtpMailer(url: string, from: string): Mailer {
  const transport = nodemailer.createTransport(url);
  return {
    async sendCode(email, code) {
      await transport.sendMail({
        from,
        to: email,
        subject: `Код для входа: ${code}`,
        text: `Ваш код для входа в Хэппи: ${code}\n\nКод действует 10 минут. Если вы не запрашивали код, просто удалите это письмо.`,
        html: `<p>Ваш код для входа в Хэппи:</p><p style="font-size:28px;font-weight:bold;letter-spacing:4px">${code}</p><p>Код действует 10 минут. Если вы не запрашивали код, просто удалите это письмо.</p>`,
      });
    },
  };
}

/** Без SMTP: код пишется в лог сервера. Только для разработки. */
export function logMailer(log: (msg: string) => void): Mailer {
  return {
    async sendCode(email, code) {
      log(`Код для ${email}: ${code} (SMTP не настроен, письмо не отправлено)`);
    },
  };
}

/** Для тестов: запоминает отправленные коды. */
export function memoryMailer(): Mailer & { codes: Map<string, string> } {
  const codes = new Map<string, string>();
  return {
    codes,
    async sendCode(email, code) {
      codes.set(email, code);
    },
  };
}
