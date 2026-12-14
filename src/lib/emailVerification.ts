import { createHash, randomBytes } from 'crypto';

/** 確認トークンの有効期限（時間）。登録・乗り取りのどちらでも同じ値を使う。 */
export const VERIFICATION_TOKEN_TTL_HOURS = 24;

/**
 * 確認メールの送信を数えるウィンドウ（分）。登録と再送で同一の予算を使う
 * （両者は同じ「その受信箱へメールを 1 通入れる」出来事なので、予算を分けると
 * 重複登録の経路がそのまま送信洪水の増幅器になる）。
 *
 * 短いほど洪水に強く、長いほど「まだメールが届いていないだけ」の正当な再送を巻き込む。
 * 30 分は、SMTP の遅延（数分）で数回やり直す人を受け止めつつ、同一アドレスへの送信を
 * 1 時間あたり高々 6 通に抑える長さという折衷。
 */
export const RESEND_WINDOW_MINUTES = 30;

/**
 * ウィンドウ内に許す送信試行数（登録・再送で共有）。超えたら「送信しない」だけで、応答は成功のまま。
 * 上限に達したことを応答へ出した瞬間、レート制限の状態がアカウントの存在情報と
 * 混ざって漏れる。3 は二度押しと取り直しを許す値。
 */
export const RESEND_MAX_ATTEMPTS = 3;

/**
 * 新規登録を IP バケット単位で数えるウィンドウ（分）。
 *
 * メールボックス単位（`RESEND_WINDOW_MINUTES`）より長く取る。IP バケットは同一 NAT 背後の
 * 複数人を同一とみなす粗い鍵なので、短すぎると家族・オフィス単位の新規登録を巻き込む。
 * 逆に長いほど洪水を許すため、`REGISTER_IP_MAX_ATTEMPTS` と組み合わせて
 * 「1 バケットあたり高々 10 件/時」という機械的大量登録を数分で止める折衷点。
 */
export const REGISTER_IP_WINDOW_MINUTES = 60;

/**
 * 1 IP バケット・1 ウィンドウに許す登録試行数。超えたら「ユーザーを作らない・送らない」だけで、
 * 応答は成功のまま（超過を応答に出すと、レート制限の状態がアカウントの存在情報と混ざって漏れる）。
 * 10 は、上のウィンドウと組み合わせて人間の手作業では到達しない値。
 */
export const REGISTER_IP_MAX_ATTEMPTS = 10;

/**
 * 未確認アカウントを保持する時間（時間）。
 *
 * 長いほどメール不着で諦めた人がやり直せるが、第三者が任意のアドレスを未確認のまま
 * 占有する時間と同じでもある。3 日（週末をまたいで確認できる下限）で折り合う。
 * 超過分は cron を持たず、次の再送・登録時に惰性で捨てる。
 */
export const UNVERIFIED_ACCOUNT_RETENTION_HOURS = 72;

/** 未確認アカウントを惰性で捨てる基準時刻（`createdAt` がこれより前なら廃棄対象）。 */
export function unverifiedAccountCutoff(now: Date): Date {
  return new Date(now.getTime() - UNVERIFIED_ACCOUNT_RETENTION_HOURS * 60 * 60 * 1000);
}

/**
 * 新しい確認トークンを生成する。
 *
 * 平文トークンはメールに載せてユーザーの受信箱にだけ送り、DB には
 * `hashVerificationToken` のダイジェストのみを保存する（DB が漏洩しても
 * リンクを再生成できないようにするため）。
 */
export function newVerificationToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: hashVerificationToken(token) };
}

/** トークン平文から DB 保存用の SHA-256 ダイジェスト（hex）を作る。 */
export function hashVerificationToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** トークンの有効期限（`now` から TTL 後）。 */
export function verificationTokenExpiresAt(now: Date): Date {
  return new Date(now.getTime() + VERIFICATION_TOKEN_TTL_HOURS * 60 * 60 * 1000);
}

/**
 * メールに載せる確認 URL（絶対 URL）。`token` はクエリにエンコードして載せる。
 *
 * `PUBLIC_APP_URL` はデプロイ先の公開オリジン。未設定（開発・CI）なら
 * Next.js の既定ポートへフォールバックする。
 */
export function verificationUrl(token: string): string {
  const base = process.env['PUBLIC_APP_URL'] ?? 'http://localhost:3000';
  return `${base}/verify-email?token=${encodeURIComponent(token)}`;
}
