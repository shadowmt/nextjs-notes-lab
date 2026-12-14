import type { Transporter } from 'nodemailer';

/**
 * アプリ全体で唯一のメール送信経路。
 *
 * 件名・本文のテンプレートは持たない。文面は呼び出し側（Server Action）が組み立て、
 * ここは設定された transport へ渡すだけを受け持つ。
 */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

const EMAIL_TRANSPORTS = ['log', 'smtp'] as const;
type EmailTransportKind = (typeof EMAIL_TRANSPORTS)[number];

/**
 * 送信方式を決める。解決は呼び出し時（import 時には環境変数を読まない）。
 * CI はメール用の設定を持たず `log` で十分なので、未設定が既定になる。
 */
function resolveTransportKind(): EmailTransportKind {
  const value = process.env['EMAIL_TRANSPORT'] ?? 'log';
  if (value === 'log' || value === 'smtp') {
    return value;
  }
  throw new Error(
    `EMAIL_TRANSPORT の値が不正なためメールを送信できません。受け付ける値: ${EMAIL_TRANSPORTS.join(' / ')}`,
  );
}

/** エラーメッセージには必要な設定変数名だけを含める（値・接続先・認証情報は漏らさない）。 */
function requireSmtpEnv(name: 'SMTP_URL' | 'MAIL_FROM'): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} が未設定のためメールを送信できません（EMAIL_TRANSPORT=smtp に必要な設定です）`,
    );
  }
  return value;
}

// Next.js 開発モード（ホットリロード）ではモジュールが再評価されるたびに
// 新しい SMTP コネクションプールが作られ、接続を枯渇させる。
// prisma.ts と同じくインスタンスを globalThis に保持して再評価を跨ぎシングルトンを保つ。
declare global {
  var __emailTransporter: Transporter | undefined;
}

async function getSmtpTransporter(): Promise<Transporter> {
  const url = requireSmtpEnv('SMTP_URL');
  if (!globalThis.__emailTransporter) {
    const { createTransport } = await import('nodemailer');
    globalThis.__emailTransporter = createTransport({ url });
  }
  return globalThis.__emailTransporter;
}

/**
 * メール 1 通を送る。`EMAIL_TRANSPORT=smtp` なら nodemailer、それ以外（既定の `log`）は
 * コンソールへ 1 行出すだけでネットワークには触れない。設定が欠けていれば Error を投げる。
 */
export async function sendEmail(message: EmailMessage): Promise<void> {
  if (resolveTransportKind() === 'log') {
    console.log(`[email] to=${message.to} subject=${message.subject}\n${message.text}`);
    return;
  }

  const transporter = await getSmtpTransporter();
  await transporter.sendMail({
    from: requireSmtpEnv('MAIL_FROM'),
    to: message.to,
    subject: message.subject,
    text: message.text,
  });
}
