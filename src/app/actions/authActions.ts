'use server';

import { createHmac, randomUUID } from 'crypto';

import bcrypt from 'bcryptjs';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { unexpectedErrorMessage } from '../../lib/actionError';
import { sendExistingAccountNotice, sendVerificationEmail } from '../../lib/authEmails';
import { clientIpBucket } from '../../lib/clientIp';
import { isUniqueViolation } from '../../lib/dbError';
import {
  hashVerificationToken,
  newVerificationToken,
  REGISTER_IP_MAX_ATTEMPTS,
  REGISTER_IP_WINDOW_MINUTES,
  RESEND_MAX_ATTEMPTS,
  RESEND_WINDOW_MINUTES,
  unverifiedAccountCutoff,
  verificationTokenExpiresAt,
} from '../../lib/emailVerification';
import { db } from '../../lib/prisma';
import { createSession, deleteSession, type SessionUser } from '../../lib/session';

// 共通結果型は noteActions を変更せず型のみ再利用する。
import type { ActionResult } from './noteActions';

export interface RegisterInput {
  email: string;
  password: string;
  name?: string | null;
}

export interface LoginInput {
  email: string;
  password: string;
}

// アカウント列挙を防ぐため、未知メール・パスワード誤り・未確認アカウントは
// すべて同一の汎用メッセージを返す。
const GENERIC_LOGIN_ERROR = 'メールアドレスまたはパスワードが正しくありません';

// bcryptjs は UTF-8 で 72 バイトを超えた入力を黙って切り捨てるため、文字数ではなく
// バイト数で検証する（マルチバイト 73 バイト以上の末尾違いが同一ハッシュになる）。
const BCRYPT_MAX_BYTES = 72;
const utf8ByteLength = (value: string): number => new TextEncoder().encode(value).length;

// 登録・ログイン・再送で同一の正規化（trim + 小文字化）と同一の失敗文言を使う。
// 正規化した値だけを後段（DB 検索・レート制限キー）に渡すので、大文字小文字の
// 違いで「同じアドレスが別物」として数えられることもない。
const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('メールアドレスの形式が正しくありません'));

const registerSchema = z.object({
  email: emailField,
  // bcrypt の入力上限に合わせ 8 文字以上、UTF-8 で 72 バイト以下。
  password: z
    .string()
    .min(8, 'パスワードは8文字以上で入力してください')
    .refine(
      (value) => utf8ByteLength(value) <= BCRYPT_MAX_BYTES,
      'パスワードは72バイト（UTF-8）以内で入力してください',
    ),
  // 任意。trim 後空文字なら null に正規化する。
  name: z
    .string()
    .trim()
    .nullish()
    .transform((value) => {
      const trimmed = value ?? '';
      return trimmed === '' ? null : trimmed;
    }),
});

const loginSchema = z.object({
  email: emailField,
  // 形式に加えバイト上限も検証する。登録時の保証に依存すると、登録済みパスワードに
  // 末尾を足した 73 バイト以上の入力が bcrypt の切り捨てで通ってしまう。
  password: z
    .string()
    .min(1, 'パスワードは必須です')
    .refine(
      (value) => utf8ByteLength(value) <= BCRYPT_MAX_BYTES,
      'パスワードは72バイト（UTF-8）以内で入力してください',
    ),
});

// 確認トークンのフォーム値。生成側は base64url(32 byte) = 43 文字だが、
// 正確な長さは生成実装の内部事情なので、上限は緩く持ち、空値と明らかな洪水だけ弾く。
const verificationTokenSchema = z.string().min(1).max(200);

// 再送フォーム（email のみ）。フォーム値はここで文字列へ絞る（File が来ても通過しない）。
const resendSchema = z.object({ email: emailField });

// noteActions の toValidationError と同じ考え方（このファイル内で自前に定義。noteActions は編集しない）。
function toValidationError(error: z.ZodError): Extract<ActionResult<unknown>, { ok: false }> {
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.map(String).join('.') ?? '';
    const bucket = (fieldErrors[key] ??= []);
    bucket.push(issue.message);
  }
  const message = Object.values(fieldErrors)[0]?.[0] ?? 'バリデーションに失敗しました';
  return { ok: false, error: { message, fieldErrors } };
}

function toFailure(message: string): Extract<ActionResult<unknown>, { ok: false }> {
  return { ok: false, error: { message } };
}

/**
 * メール送信の失敗だけを握りつぶす（応答を変えない）。
 *
 * 「メールに届いた者がアドレスの所有者」という不変条件では、登録応答はどの分岐でも
 * 完全一致していなければならない。送信障害を応答に出した瞬間、受信箱の有無が
 * 応答差分として漏れる。相関 ID 付き 1 行だけをサーバーログに残し、
 * メールアドレスはログに出さない。
 */
async function deliverEmail(send: () => Promise<void>, userId: number): Promise<void> {
  try {
    await send();
  } catch {
    console.error(
      JSON.stringify({
        event: 'verification_email_failed',
        correlationId: randomUUID(),
        userId,
      }),
    );
  }
}

/** 確認トークンを 1 件作成し、メールへ載せる平文トークンを返す。DB に保存するのはダイジェストのみ。 */
async function issueVerificationToken(authorId: number): Promise<string> {
  const { token, tokenHash } = newVerificationToken();
  await db.orm.public.EmailVerification.create({
    authorId,
    tokenHash,
    expiresAt: verificationTokenExpiresAt(new Date()),
  });
  return token;
}

/**
 * AuthAttempt を数えるキー。メール平文も IP も DB にもログにも残さず、AUTH_SECRET を鍵にした
 * HMAC-SHA256（hex）だけを載せる。鍵をローテーションすればカウンタは振り出しに戻る
 * （レート制限は永続的な罰ではなく、短時間の洪水抑制だと明言する）。
 *
 * `scope` は `ip:<IP バケット>` / `mail:<正規化メール>` のようにドメイン接頭辞を付ける。
 * 接頭辞は領域分離で、IP 単位のカウンタとメールボックス単位のカウンタが同じ行を
 * 共有する余地を消す（裸の値同士だと、とある IP とメールアドレスがハッシュ以前に
 * 同じ文字列になり、両者の洪水が互いの予算を潰し合う）。
 */
function attemptKeyHash(secret: string, scope: string): string {
  return createHmac('sha256', secret).update(scope, 'utf8').digest('hex');
}

type RegisterOutcome = { kind: 'sent' } | { kind: 'error'; message: string };

/**
 * 重複判定は create の 23505 に基づく（事前 SELECT をしない）。
 * SELECT 先行は応答時間と結果に分岐差を作り、アカウント存在の列挙を許す。
 *
 * 成功分岐は「新規作成」「未確認行の乗り取り」「保持期限切れの未確認行を捨てて作り直し」
 * 「確認済みアドレスへの案内」の 4 種だが、どれもうまくいけば同一の outcome（'sent'）を
 * 返す。分岐が違うのに応答が違う状態を残さないため、outcome に userId 等を持たせない。
 */
async function registerUser(
  email: string,
  password: string,
  name: string | null,
): Promise<RegisterOutcome> {
  try {
    const passwordHash = await bcrypt.hash(password, 10);
    let userId: number;
    try {
      // emailVerifiedAt は渡さない（DB 側で NULL）。未確認のまま確認メールを待つ。
      const created = await db.orm.public.User.create({ email, passwordHash, name });
      userId = created.id;
    } catch (error) {
      if (!isUniqueViolation(error, 'User_email_key')) {
        return { kind: 'error', message: unexpectedErrorMessage(error) };
      }
      // 23505 に当たって初めて行を読む。
      const existing = await db.orm.public.User.where({ email }).first();
      if (existing === null) {
        // 失敗後・再照会前に該当行が消えた競合（滅多にない）。生情報を返さず汎用失敗。
        return { kind: 'error', message: unexpectedErrorMessage(error) };
      }
      if (existing.emailVerifiedAt !== null) {
        // 確認済みアドレス: DB を触らず、本人の受信箱へだけ案内を送る。
        // 受信箱にだけ見えるため本文中で存在を書いてよい（応答は新規登録と同一のまま）。
        await deliverEmail(() => sendExistingAccountNotice({ email }), existing.id);
        return { kind: 'sent' };
      }
      // 未確認行: 第三者が未確認のまま占有するのを防ぎ、新しい申請者へ差し替える。
      // ただし保持期限を過ぎた行は乗らずに捨てて、作り直す。
      const now = new Date();
      if (existing.createdAt < unverifiedAccountCutoff(now)) {
        // 惰性の片付け（cron を置かない代わりに、触られたときだけ捨てる）。
        // 捨てたあとは「既存なし」として新規作成へ進む（古いトークンは cascade で従う）。
        await db.orm.public.User.where({ id: existing.id, emailVerifiedAt: null }).delete();
        const recreated = await db.orm.public.User.create({ email, passwordHash, name });
        userId = recreated.id;
      } else {
        await db.orm.public.User.where({ id: existing.id, emailVerifiedAt: null }).update({
          passwordHash,
          name,
        });
        await db.orm.public.EmailVerification.where({
          authorId: existing.id,
          consumedAt: null,
        }).updateAll({ consumedAt: now });
        userId = existing.id;
      }
    }
    const token = await issueVerificationToken(userId);
    await deliverEmail(() => sendVerificationEmail({ email, token }), userId);
    return { kind: 'sent' };
  } catch (error) {
    return { kind: 'error', message: unexpectedErrorMessage(error) };
  }
}

/**
 * 登録: どの分岐（新規 / 確認済み既存 / 未確認既存の乗り取り / 期限切れ未確認の作り直し）でも
 * 同一の成功応答だけを返す。
 *
 * セッションは発行しない。redirect もしない。メール確認を完了したユーザーが
 * 自分でログインするまで、認証済み状態を作らない（Issue #12 の
 * 「User 作成後のセッション発行失敗」論点も、セッションを発行しないことで消滅する）。
 * 成功時の案内文面はクライアント側（AuthForm）の固定文面だけを使い、応答には載せない。
 *
 * レート制限（IP バケット単位・メールボックス単位）はユーザー作成より前に置く。
 * 順序が意味を持つのは:
 *  1. バリデーション失敗は数えない。形式の崩れたゴミ送信でカウンタを消費させると、
 *     機械的な洪水が正当な登録者自身のバケットを閉じる（自己 DoS）。
 *  2. 鍵（AUTH_SECRET）が無いまま DB へ進むと、全員ぶんの試行を 1 つの空キーで数えて
 *     ウィンドウ全体が閉じる。設定障害は汎用失敗で止め、メールも DB も触らない
 *     （resendVerificationAction と同じ）。
 *  3. 上限超過時はユーザー作成・トークン発行・送信へ一切進まない。以降の DB ワークへ
 *     進むと、超過時だけ速くなるタイミング差を存在列挙に使う隙を与える。なお
 *     メール配信の所要時間は `deliverEmail` が SMTP を await し失敗を握りつぶす時点で
 *     すでに揺れているので、この早期 return は新たなクラスのタイミングリークを加えない。
 * 超過しても AuthAttempt の挿入は両キー分残す（カウンタは応答と無関係に増える）。
 * 絞られた人の復旧は「ウィンドウが明つのを待つ」ことに委ねる。復旧ガイダンスを応答に
 * 載せた瞬間、超過そのものが応答差分として漏れる（再送は IP では数えないので、
 * IP 側だけで絞られた人はログイン画面の「確認メールを再送する」から進める）。
 */
export async function registerAction(input: RegisterInput): Promise<ActionResult<void>> {
  const parsed = registerSchema.safeParse(input);
  if (!parsed.success) {
    return toValidationError(parsed.error);
  }
  const email = parsed.data.email;

  const secret = process.env['AUTH_SECRET'];
  if (secret === undefined || secret === '') {
    const message = unexpectedErrorMessage(
      new Error('AUTH_SECRET 環境変数が未設定のため、登録のレート制限キーを生成できません'),
    );
    return toFailure(message);
  }

  try {
    const now = new Date();
    const ipBucket = await clientIpBucket();
    const ipKeyHash = attemptKeyHash(secret, `ip:${ipBucket}`);
    const mailKeyHash = attemptKeyHash(secret, `mail:${email}`);
    await db.orm.public.AuthAttempt.create({ keyHash: ipKeyHash });
    await db.orm.public.AuthAttempt.create({ keyHash: mailKeyHash });

    const ipWindowStart = new Date(now.getTime() - REGISTER_IP_WINDOW_MINUTES * 60 * 1000);
    const ipAttempts = await db.orm.public.AuthAttempt.where({ keyHash: ipKeyHash })
      .where((attempt) => attempt.createdAt.gte(ipWindowStart))
      .aggregate((aggregate) => ({ recent: aggregate.count() }));
    // メールボックスの予算は再送と共有（RESEND_*）。
    const mailWindowStart = new Date(now.getTime() - RESEND_WINDOW_MINUTES * 60 * 1000);
    const mailAttempts = await db.orm.public.AuthAttempt.where({ keyHash: mailKeyHash })
      .where((attempt) => attempt.createdAt.gte(mailWindowStart))
      .aggregate((aggregate) => ({ recent: aggregate.count() }));
    if (ipAttempts.recent > REGISTER_IP_MAX_ATTEMPTS || mailAttempts.recent > RESEND_MAX_ATTEMPTS) {
      return { ok: true, data: undefined };
    }
  } catch (error) {
    return toFailure(unexpectedErrorMessage(error));
  }

  const outcome = await registerUser(email, parsed.data.password, parsed.data.name);
  if (outcome.kind === 'error') {
    return toFailure(outcome.message);
  }
  return { ok: true, data: undefined };
}

/**
 * 確認メールの再送（ログイン画面からの申し出）。
 *
 * 応答は未知メール・確認済み・未確認・期限切れ削除・レート制限超過のいずれも
 * `{ ok: true, data: undefined }` の 1 種だけ。登録と同じ不変条件（メールに届いた者だけが
 * そのアドレスの所有者）を再送でも保つため、応答から「登録済みか」「確認済みか」
 * 「レート制限を越えたか」を推測できる差を作らない。
 * DB ワークは分岐ごとに最小限で、未知メールと確認済みは同一の 1 照会だけ。
 */
export async function resendVerificationAction(formData: FormData): Promise<ActionResult<void>> {
  const parsed = resendSchema.safeParse({ email: formData.get('email') });
  if (!parsed.success) {
    return toValidationError(parsed.error);
  }
  const email = parsed.data.email;

  // キーの無いまま進むと、全員ぶんの試行を 1 つの空キーで数えることになり、
  // ウィンドウ全体が閉じる（DoS）。設定障害は汎用失敗で止め、メールも DB も触らない。
  const secret = process.env['AUTH_SECRET'];
  if (secret === undefined || secret === '') {
    const message = unexpectedErrorMessage(
      new Error('AUTH_SECRET 環境変数が未設定のため、再送のレート制限キーを生成できません'),
    );
    return toFailure(message);
  }

  try {
    const now = new Date();
    // `mail:` は登録と同じメールボックスカウンタを見るためのドメイン接頭辞。登録と再送は
    // どちらも「その受信箱へメールを 1 通入れる」出来事なので、予算を分けると
    // 重複登録の経路がそのまま送信洪水の増幅器になる（登録で 3 通、再送で 3 通…と往復できる）。
    const keyHash = attemptKeyHash(secret, `mail:${email}`);
    // 試行は応答と無関係に必ず残す（後から「送らなかった」ことを応答で教えないため、
    // 数える側は結果に分岐しない）。
    await db.orm.public.AuthAttempt.create({ keyHash });
    const windowStart = new Date(now.getTime() - RESEND_WINDOW_MINUTES * 60 * 1000);
    const attempts = await db.orm.public.AuthAttempt.where({ keyHash })
      .where((attempt) => attempt.createdAt.gte(windowStart))
      .aggregate((aggregate) => ({ recent: aggregate.count() }));
    if (attempts.recent > RESEND_MAX_ATTEMPTS) {
      // ここでやめる。これ以上の DB ワーク（User 照会）は、超過時だけ速くなる
      // タイミング差を存在列挙に使う隙を与える。
      return { ok: true, data: undefined };
    }

    const user = await db.orm.public.User.where({ email }).first();
    // 未知メールも確認済みも「何もしない成功」。応答も起きたことも同一に見える。
    if (user === null || user.emailVerifiedAt !== null) {
      return { ok: true, data: undefined };
    }
    if (user.createdAt < unverifiedAccountCutoff(now)) {
      // 保持期限切れの未確認行は惰性で捨てる（登録と同じ片付け）。トークンは作らない。
      await db.orm.public.User.where({ id: user.id, emailVerifiedAt: null }).delete();
      return { ok: true, data: undefined };
    }

    // 打ちなおしなので、古い未消費リンクは同時に生かさない。
    await db.orm.public.EmailVerification.where({
      authorId: user.id,
      consumedAt: null,
    }).updateAll({ consumedAt: now });
    const token = await issueVerificationToken(user.id);
    await deliverEmail(() => sendVerificationEmail({ email, token }), user.id);
    return { ok: true, data: undefined };
  } catch (error) {
    return toFailure(unexpectedErrorMessage(error));
  }
}

type LoginOutcome =
  | { kind: 'ok'; user: SessionUser }
  | { kind: 'invalid' }
  | { kind: 'error'; message: string };

/**
 * ユーザー取得と bcrypt との比較。未知メールもパスワード誤りも未確認も 'invalid' に統一する。
 *
 * 未確認チェックは bcrypt.compare の「後」に置く。前にすると、パスワード正解かつ
 * 未確認の応答だけ bcrypt の所要時間ぶん速くなり、検証済み/未確認を区別する
 * タイミングオラクルを newly 作ってしまう。
 */
async function authenticate(email: string, password: string): Promise<LoginOutcome> {
  try {
    const user = await db.orm.public.User.where({ email }).first();
    if (user === null) {
      return { kind: 'invalid' };
    }
    const passwordMatches = await bcrypt.compare(password, user.passwordHash);
    if (!passwordMatches) {
      return { kind: 'invalid' };
    }
    // 順序の根拠（上のコメント）により compare 後に判定する。失敗文言は新規を作らない。
    if (user.emailVerifiedAt === null) {
      return { kind: 'invalid' };
    }
    return { kind: 'ok', user: { userId: user.id, email: user.email } };
  } catch (error) {
    return { kind: 'error', message: unexpectedErrorMessage(error) };
  }
}

export async function loginAction(input: LoginInput): Promise<ActionResult<SessionUser>> {
  const parsed = loginSchema.safeParse(input);
  if (!parsed.success) {
    return toValidationError(parsed.error);
  }
  const outcome = await authenticate(parsed.data.email, parsed.data.password);
  if (outcome.kind === 'invalid') {
    return toFailure(GENERIC_LOGIN_ERROR);
  }
  if (outcome.kind === 'error') {
    return toFailure(outcome.message);
  }

  // createSession は AUTH_SECRET 未設定時などに例外を投げる。redirect() は NEXT_REDIRECT 例外を
  // 投げるため try/catch の外に残し、セッション生成だけを捕捉して ActionResult の失敗に変換する。
  try {
    await createSession(outcome.user);
  } catch (error) {
    return toFailure(unexpectedErrorMessage(error));
  }
  redirect('/');
}

/**
 * トークンを 1 回だけ消費してユーザーを有効化する。
 *
 * 見つからない / 期限切れ / 消費済み / 再確認競合 / DB 障害はすべて 'invalid' に寄せる
 * （失敗理由を区別すると、トークン.space の有無や消費状態を外部から確認できる）。
 * DB 障害の生情報はログへ出し、応答（＝ redirect 先）には一切載せない。
 */
async function consumeVerificationToken(token: string): Promise<'verified' | 'invalid'> {
  try {
    const record = await db.orm.public.EmailVerification.where({
      tokenHash: hashVerificationToken(token),
    }).first();
    if (record === null) {
      return 'invalid';
    }
    const now = new Date();
    if (record.expiresAt < now || record.consumedAt !== null) {
      return 'invalid';
    }
    // 所有者行の更新は「未確認だけ」を条件にする（二重クリック・競合を同じ invalid に寄せる）。
    const updatedUser = await db.orm.public.User.where({
      id: record.authorId,
      emailVerifiedAt: null,
    }).update({ emailVerifiedAt: now });
    if (updatedUser === null) {
      return 'invalid';
    }
    // トークン単一使用: 自分（未消費）の行だけを条件に消費マークを入れる。
    await db.orm.public.EmailVerification.where({ id: record.id, consumedAt: null }).update({
      consumedAt: now,
    });
    return 'verified';
  } catch (error) {
    unexpectedErrorMessage(error);
    return 'invalid';
  }
}

/**
 * メール確認の完了（POST の Server Action のみ）。
 *
 * GET（/verify-email のページ描画）では確認しない。メールクライアントやプレフェッチの
 * URL アクセスで勝手に確認が完了してしまうため、ユーザーのクリック（＝この Action）で
 * 実行する。結果は /login のバナーへ渡すだけで、平文トークンは URL に再載載しない。
 * redirect() は try/catch の外（NEXT_REDIRECT を握りつぶさない）。
 */
export async function verifyEmailAction(formData: FormData): Promise<void> {
  const parsed = verificationTokenSchema.safeParse(formData.get('token'));
  if (!parsed.success) {
    redirect('/login?verification=invalid');
  }
  const outcome = await consumeVerificationToken(parsed.data);
  if (outcome === 'verified') {
    redirect('/login?verification=verified');
  }
  redirect('/login?verification=invalid');
}

export async function logoutAction(): Promise<void> {
  await deleteSession();
  // redirect() は try/catch で囲まない（NEXT_REDIRECT 例外を伝播させる）。
  redirect('/login');
}
