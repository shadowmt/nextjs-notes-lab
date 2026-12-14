import { sendEmail } from './email';
import { verificationUrl } from './emailVerification';

/**
 * 認証まわりのメール文面を組み立てるモジュール。
 *
 * 送信そのものは src/lib/email.ts（唯一の送信経路）に委ね、ここは文面だけを持つ。
 * 宛先アドレスは文面に含めない（受信箱自体が宛先の証明であり、本文に載せても
 * リダイレクション時のスクリーニングで誤検知を増やすだけのため）。
 */

/** 新規登録・未確認行の乗り取りで送る確認メール。平文トークンはこの一度だけ外部に出る。 */
export async function sendVerificationEmail(args: { email: string; token: string }): Promise<void> {
  await sendEmail({
    to: args.email,
    subject: 'メールアドレスを確認してください',
    text: [
      'アカウント登録のリクエストを受け付けました。',
      '',
      '以下のリンクを開くか、URL をブラウザに貼り付けてメールアドレスを確認してください。',
      verificationUrl(args.token),
      '',
      'このリンクは 24 時間で失効し、一度しか使えません。',
      'このリクエストに心当たりがない場合は、このメールを破棄してください。',
    ].join('\n'),
  });
}

/**
 * 確認済みアドレスへの登録リクエスト時に、本人の受信箱へだけ送る案内。
 *
 * HTTP 応答は新規登録と完全一致させ存在を絶対に漏らさない一方、このメールは
 * 受信箱に届いた者にのみ見えるため、「アカウントは既に存在する」と書いてよい
 * （Issue の受け入れ条件「文面と応答で存在を漏らさない」は応答側の要件）。
 * リンクは貼らない（パスワードリセットフローは本 PR のスコープ外）。
 */
export async function sendExistingAccountNotice(args: { email: string }): Promise<void> {
  await sendEmail({
    to: args.email,
    subject: 'アカウントへの登録リクエストについて',
    text: [
      'このメールアドレスで新規登録相当のリクエストがありました。',
      '',
      'アカウントはすでに確認済みです。この操作に変更はありません。',
      '思い当たりがない場合は、パスワードを変更してください。',
    ].join('\n'),
  });
}
