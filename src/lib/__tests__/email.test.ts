import type { SendMailOptions } from 'nodemailer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sendEmail } from '../email';

const EMAIL_ENV_KEYS = ['EMAIL_TRANSPORT', 'SMTP_URL', 'MAIL_FROM', 'PUBLIC_APP_URL'] as const;

const h = vi.hoisted(() => ({
  createTransport: vi.fn<(options: { url: string }) => { sendMail: (data: SendMailOptions) => Promise<{ messageId: string }> }>(),
  sendMail: vi.fn<(data: SendMailOptions) => Promise<{ messageId: string }>>(),
}));

// 実 SMTP へは絶対に触らせない。createTransport の戻り値だけ差し替える。
vi.mock('nodemailer', () => ({
  createTransport: h.createTransport,
}));

const MESSAGE = { to: 'member@example.com', subject: 'タイトル', text: '本文' };

let envSnapshot: Record<string, string | undefined>;
let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  // テスト間の順序依存を残さないため、対象キーだけスナップショットして全削除する。
  envSnapshot = {};
  for (const key of EMAIL_ENV_KEYS) {
    envSnapshot[key] = process.env[key];
    delete process.env[key];
  }
  // ホットリロード用の transporter キャッシュを跨いで再利用されないようにする。
  globalThis.__emailTransporter = undefined;

  h.createTransport.mockReset();
  h.createTransport.mockReturnValue({ sendMail: h.sendMail });
  h.sendMail.mockReset();
  h.sendMail.mockResolvedValue({ messageId: 'test-message-id' });

  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  for (const key of EMAIL_ENV_KEYS) {
    const value = envSnapshot[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  globalThis.__emailTransporter = undefined;
  logSpy.mockRestore();
});

/** reject された Error のメッセージを取り出す（resolve した場合は失敗させる）。 */
async function rejectionMessage(promise: Promise<void>): Promise<string> {
  return promise.then(
    () => {
      throw new Error('sendEmail は reject する想定だったが resolve した');
    },
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
}

describe('sendEmail', () => {
  it('EMAIL_TRANSPORT 未設定（既定の log）では nodemailer に到達せず、1 回の console.log に宛先と件名が出る', async () => {
    await expect(sendEmail(MESSAGE)).resolves.toBeUndefined();

    expect(logSpy).toHaveBeenCalledTimes(1);
    const logged = String(logSpy.mock.calls[0]?.[0]);
    expect(logged).toContain(MESSAGE.to);
    expect(logged).toContain(MESSAGE.subject);
    expect(h.createTransport).not.toHaveBeenCalled();
  });

  it('EMAIL_TRANSPORT=smtp かつ SMTP_URL 未設定では、変数名を载せ接続先を含まない Error', async () => {
    process.env.EMAIL_TRANSPORT = 'smtp';

    const message = await rejectionMessage(sendEmail(MESSAGE));

    expect(message).toContain('SMTP_URL');
    expect(message).not.toContain('127.0.0.1');
    expect(message).not.toContain('1025');
    expect(message).not.toContain('smtp://');
    expect(h.createTransport).not.toHaveBeenCalled();
  });

  it('EMAIL_TRANSPORT に不正値（ses など）だと許容値を列挙した Error', async () => {
    process.env.EMAIL_TRANSPORT = 'ses';

    const message = await rejectionMessage(sendEmail(MESSAGE));

    expect(message).toContain('EMAIL_TRANSPORT');
    expect(message).toContain('log');
    expect(message).toContain('smtp');
    expect(h.createTransport).not.toHaveBeenCalled();
  });

  it('EMAIL_TRANSPORT=smtp では SMTP_URL の transporter で MAIL_FROM を from に送信する', async () => {
    process.env.EMAIL_TRANSPORT = 'smtp';
    process.env.SMTP_URL = 'smtp://127.0.0.1:1025';
    process.env.MAIL_FROM = 'notes@example.com';

    await sendEmail(MESSAGE);

    expect(h.createTransport).toHaveBeenCalledWith({ url: 'smtp://127.0.0.1:1025' });
    expect(h.sendMail).toHaveBeenCalledWith({
      from: 'notes@example.com',
      to: MESSAGE.to,
      subject: MESSAGE.subject,
      text: MESSAGE.text,
    });
    expect(logSpy).not.toHaveBeenCalled();

    // 2 通目でも transporter は作り直さない（ホットリロード時の再生成防止と同じ仕組み）。
    await sendEmail({ ...MESSAGE, subject: 'タイトル2' });
    expect(h.createTransport).toHaveBeenCalledTimes(1);
    expect(h.sendMail).toHaveBeenCalledTimes(2);
  });
});
