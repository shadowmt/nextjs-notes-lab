import { SignJWT, jwtVerify, type JWTPayload } from 'jose';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';

import { db } from './prisma';

/** セッション Cookie 名。proxy / ログイン画面など複数箇所共通の正。 */
export const SESSION_COOKIE_NAME = 'notes_session';

/**
 * JWT の iat と User.createdAt を比較するときの許容誤差（秒）。
 *
 * 塞ぐ脅威: 開発 DB を再作成した際に AUTH_SECRET をローテーションしないと、
 * PostgreSQL の autoincrement によって id が 1 から振り直され、旧 DB で id=1 だった
 * 人のセッション Cookie が、新 DB では id=1 を採番された「別人」のセッションとして
 * 署名検証（同じ鍵なので）をそのまま通ってしまう。そこで User 行を実参照したうえで
 * 「トークンの発行時刻 (iat) がその行の生成時刻 (createdAt) より前」なら、その行が
 * 存在しなかった頃に発行された Token として無効化する。
 * createdAt は PostgreSQL の now()、iat はアプリ側の時計で決まるため、両者のズレを
 * 吸収する余裕として 60 秒を与える（60 秒以内に作成されたアカウントへ即ログインした
 * 正当なセッションを誤って切らないための猶予でもある）。
 */
export const SESSION_CREATED_AT_GRACE_SECONDS = 60;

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
 * セッション Cookie を検証して SessionUser を返す。Cookie 未設定・署名検証失敗・payload 不正・
 * User 行不在は例外やリダイレクトではなく null を返す。ただし User 行の実在確認は DB アクセスなので、
 * User 行照会の DB 障害（切断等）は例外として送出する（DB 障害を認証失敗に偽装しないため）。よって
 * 呼び出し側は try の中で呼ぶこと。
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

  // iat が無い Token は createdAt との比較ができないため無効扱い（DB は引かない）。
  const iat = payload['iat'];
  if (typeof iat !== 'number') {
    return null;
  }

  // User 行の実在確認。削除済みユーザーの Cookie を署名が通っても通さない。
  const user = await db.orm.public.User.where({ id: userId }).first();
  if (user === null) {
    return null;
  }

  // 行が生まれる前に発行された Token（AUTH_SECRET 据え置きでの DB 再作成で id が
  // 別人に再採番された旧 Cookie）は、id が一致しても別人のセッションなので無効化する。
  if (iat < Math.floor(user.createdAt.getTime() / 1000) - SESSION_CREATED_AT_GRACE_SECONDS) {
    return null;
  }

  return { userId, email };
});

/**
 * セッションユーザーを返す。署名検証の失敗・payload 不正・User 行不在は null を返すだけで
 * リダイレクトしない。一方、User 行照会の DB 障害は例外として送出する（DB 障害を認証失敗に
 * 偽装しないため）。Server Actions はこれを使い未認証は ActionResult の失敗を返すが、
 * DB 障害の例外も ActionResult に載せたい場合は try の中で呼ぶこと。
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
