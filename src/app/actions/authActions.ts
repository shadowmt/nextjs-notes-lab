'use server';

import bcrypt from 'bcryptjs';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { unexpectedErrorMessage } from '../../lib/actionError';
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

// アカウント列挙を防ぐため、未知メールとパスワード誤りで同一の汎用メッセージを返す。
const GENERIC_LOGIN_ERROR = 'メールアドレスまたはパスワードが正しくありません';
const DUPLICATE_EMAIL_ERROR = 'このメールアドレスは既に使用されています';

// bcryptjs は UTF-8 で 72 バイトを超えた入力を黙って切り捨てるため、文字数ではなく
// バイト数で検証する（マルチバイト 73 バイト以上の末尾違いが同一ハッシュになる）。
const BCRYPT_MAX_BYTES = 72;
const utf8ByteLength = (value: string): number => new TextEncoder().encode(value).length;

const registerSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email('メールアドレスの形式が正しくありません')),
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
  email: z.string().trim().toLowerCase().pipe(z.email('メールアドレスの形式が正しくありません')),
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

type RegisterOutcome =
  | { kind: 'created'; user: SessionUser }
  | { kind: 'duplicate' }
  | { kind: 'error'; message: string };

/** 重複チェック → bcrypt ハッシュ → 作成。DB 処理はここで try/catch する（redirect は外で呼ぶため）。 */
async function registerUser(
  email: string,
  password: string,
  name: string | null,
): Promise<RegisterOutcome> {
  try {
    const existing = await db.orm.public.User.where({ email }).first();
    if (existing !== null) {
      return { kind: 'duplicate' };
    }
    const passwordHash = await bcrypt.hash(password, 10);
    const created = await db.orm.public.User.create({ email, passwordHash, name });
    return { kind: 'created', user: { userId: created.id, email: created.email } };
  } catch (error) {
    return { kind: 'error', message: unexpectedErrorMessage(error) };
  }
}

export async function registerAction(input: RegisterInput): Promise<ActionResult<SessionUser>> {
  const parsed = registerSchema.safeParse(input);
  if (!parsed.success) {
    return toValidationError(parsed.error);
  }
  const outcome = await registerUser(parsed.data.email, parsed.data.password, parsed.data.name);
  if (outcome.kind === 'duplicate') {
    return {
      ok: false,
      error: { message: DUPLICATE_EMAIL_ERROR, fieldErrors: { email: [DUPLICATE_EMAIL_ERROR] } },
    };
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

type LoginOutcome =
  | { kind: 'ok'; user: SessionUser }
  | { kind: 'invalid' }
  | { kind: 'error'; message: string };

/** ユーザー取得と bcrypt との比較。未知メールもパスワード誤りも 'invalid' に統一する。 */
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

export async function logoutAction(): Promise<void> {
  await deleteSession();
  // redirect() は try/catch で囲まない（NEXT_REDIRECT 例外を伝播させる）。
  redirect('/login');
}
