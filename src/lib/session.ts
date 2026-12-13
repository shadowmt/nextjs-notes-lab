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
 * セッション Cookie を検証して SessionUser を返す。
 * Cookie 未設定・署名検証失敗・payload 不正のいずれでも /login へリダイレクトする
 * （null などを返して呼び出し側に分岐させない）。
 * redirect() は NEXT_REDIRECT 例外を投げるため、検証失敗の redirect は try/catch の外で行う。
 */
async function verifySessionUncached(): Promise<SessionUser> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (token === undefined) {
    redirect('/login');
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
    redirect('/login');
  }

  // payload は index signature 経由で unknown。typeof で絞り込み、不正なら無効セッション扱いにする。
  const userId = payload['userId'];
  const email = payload['email'];
  if (typeof userId !== 'number' || typeof email !== 'string') {
    redirect('/login');
  }

  return { userId, email };
}

/**
 * React.cache でラップ済み。同じリクエスト内で複数回（Server Component / 複数呼び出し）
 * 呼ばれても JWT 検証は 1 回だけ実行される。
 */
export const verifySession: () => Promise<SessionUser> = cache(verifySessionUncached);
