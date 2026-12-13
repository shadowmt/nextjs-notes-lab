import { SignJWT, jwtVerify, type JWTPayload } from 'jose';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';

/** セッション Cookie 名。proxy / ログイン画面など複数箇所共通の正。 */
export const SESSION_COOKIE_NAME = 'notes_session';

/** 署名済み JWT に格納し、検証後に復元する最小のユーザー情報。 */
export interface SessionUser {
  userId: number;
  email: string;
}

// JWT の exp（'7d'）と Cookie の maxAge を一致させるための有効期限秒数（7日）。
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

/**
 * 署名・検証に使う秘密鍵を Uint8Array で返す。
 * jose v6 の鍵引数型は CryptoKey | KeyObject | JWK | Uint8Array で、文字列は受け付けない。
 */
function getSecret(): Uint8Array {
  const secret = process.env['AUTH_SECRET'];
  if (secret === undefined || secret === '') {
    throw new Error('AUTH_SECRET 環境変数が未設定のため、セッションの署名・検証ができません');
  }
  return new TextEncoder().encode(secret);
}

/** ログインユーザーの JWT を生成し、セッション Cookie に設定する。 */
export async function createSession(user: SessionUser): Promise<void> {
  const token = await new SignJWT({ userId: user.userId, email: user.email })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(getSecret());

  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

/** セッション Cookie を削除してログアウト状態にする。 */
export async function deleteSession(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE_NAME);
}

/**
 * セッション Cookie を検証して SessionUser を返す。未認証（Cookie 未設定・署名検証失敗・
 * payload 不正）は例外やリダイレクトではなく null を返す。
 * React.cache はこの関数のみに掛ける。これで getSession() と verifySession() が
 * 同一リクエスト内の 1 回の JWT 検証を共有する。
 */
const getSessionUncached = cache(async (): Promise<SessionUser | null> => {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (token === undefined) {
    return null;
  }

  let payload: JWTPayload | null = null;
  try {
    // algorithms を固定し、アルゴリズム混同攻撃を塞ぐ。
    const verified = await jwtVerify(token, getSecret(), { algorithms: ['HS256'] });
    payload = verified.payload;
  } catch {
    payload = null;
  }

  if (payload === null) {
    return null;
  }

  // payload は index signature 経由で unknown。typeof で絞り込み、不正なら無効セッション扱いにする。
  const userId = payload['userId'];
  const email = payload['email'];
  if (typeof userId !== 'number' || typeof email !== 'string') {
    return null;
  }

  return { userId, email };
});

/**
 * セッションユーザーを返す。未認証でも null を返すだけでリダイレクトしない。
 * Server Actions はこれを使い、例外ではなく ActionResult の失敗を返す。
 */
export async function getSession(): Promise<SessionUser | null> {
  return getSessionUncached();
}

/**
 * セッションユーザーを返し、未認証なら /login へリダイレクトする（Server Components 用）。
 * redirect() は NEXT_REDIRECT 例外を投げるため、try/catch の外で呼ぶ。
 */
export const verifySession: () => Promise<SessionUser> = async () => {
  const session = await getSession();
  if (session === null) {
    redirect('/login');
  }
  return session;
};
