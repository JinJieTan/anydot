import { createTransport } from 'nodemailer'
import type { AccountSettings } from './account-settings'

export interface Mail {
  to: string
  subject: string
  text: string
}

/** Sends one email; throws with a user-facing message. */
export type Mailer = (mail: Mail) => Promise<void>

/** A mailer over the SMTP settings read at send time, so admin changes apply at once. */
export function smtpMailer(get: () => AccountSettings['smtp']): Mailer {
  return async (mail) => {
    const s = get()
    if (!s.host) throw new Error('还没有配置发信（SMTP），暂时无法发送邮件')
    const transport = createTransport({
      host: s.host,
      port: s.port,
      secure: s.secure,
      auth: s.user ? { user: s.user, pass: s.pass } : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    })
    try {
      await transport.sendMail({
        from: s.from,
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
      })
    } catch (err) {
      throw new Error(`发信失败：${(err as Error).message}`, { cause: err })
    } finally {
      transport.close()
    }
  }
}
