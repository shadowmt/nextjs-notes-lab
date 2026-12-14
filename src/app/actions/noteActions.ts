'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { unexpectedErrorMessage } from '../../lib/actionError';
import { db } from '../../lib/prisma';
import { getSession } from '../../lib/session';

/** Server Actions 共通の結果型。成功時は data、失敗時は error を運ぶ。 */
export type ActionResult<T = void> =
  | { ok: true; data: T }
  | { ok: false; error: { message: string; fieldErrors?: Record<string, string[]> } };

export interface CreateNoteInput {
  title: string;
  content?: string | null;
  tagName?: string | null;
}

export interface UpdateNoteInput extends CreateNoteInput {
  id: number;
}

type Note = NonNullable<Awaited<ReturnType<typeof db.orm.public.Note.first>>>;

const noteFieldsSchema = z.object({
  title: z.string().trim().min(1, 'タイトルは必須です').max(100, 'タイトルは100文字以内で入力してください'),
  content: z.string().nullish(),
  tagName: z.string().nullish(),
});

const updateNoteSchema = noteFieldsSchema.extend({
  id: z.number().int().positive('ID が不正です'),
});

const noteIdSchema = z.object({
  id: z.number().int().positive('ID が不正です'),
});

// 他人のノートの存在を判別させないため、未知 ID と他ユーザー所有 ID で同一メッセージを返す。
const NOTE_NOT_FOUND_MESSAGE = 'ノートが見つかりません';
const AUTH_REQUIRED_MESSAGE = '認証が必要です';

function toValidationError(error: z.ZodError): Extract<ActionResult<unknown>, { ok: false }> {
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.map(String).join('.') ?? '';
    const bucket = fieldErrors[key] ??= [];
    bucket.push(issue.message);
  }
  const message = Object.values(fieldErrors)[0]?.[0] ?? 'バリデーションに失敗しました';
  return { ok: false, error: { message, fieldErrors } };
}

function toFailure(message: string): Extract<ActionResult<unknown>, { ok: false }> {
  return { ok: false, error: { message } };
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

/**
 * タグ名を筆者のスコープで解決して tagId を返す。未指定なら null、自分の
 * (authorId, name) に該当がなければ自分のタグ行として作成する。他人が同じ名を
 * 使っていても他人の行には接続しない。
 * ON CONFLICT (authorId, name) の 1 文なので、同一作者同名の同時作成でも
 * ユニーク制約違反（P2002）は表面化しない。それ以外の DB 障害はこの関数が握らない
 * ため、呼び出し側は必ず `try` の中で呼ぶこと（生エラーは `unexpectedErrorMessage()`
 * 経由でしかクライアントへ返さない）。
 */
async function resolveTagId(
  tagName: string | null | undefined,
  authorId: number,
): Promise<number | null> {
  const name = normalizeOptionalText(tagName);
  if (name === null) {
    return null;
  }
  const tag = await db.orm.public.Tag.upsert({
    create: { name, authorId },
    update: {},
    conflictOn: { authorId, name },
  });
  return tag.id;
}

export async function createNoteAction(input: CreateNoteInput): Promise<ActionResult<Note>> {
  const parsed = noteFieldsSchema.safeParse(input);
  if (!parsed.success) {
    return toValidationError(parsed.error);
  }
  try {
    // getSession は署名検証失敗なら null を返すだけだが、User 行照会の DB 障害では例外を
    // 投げるため try の中で呼ぶ（外で呼ぶと ActionResult を迂回して例外が飛ぶ）。
    const session = await getSession();
    // 未認証は redirect せず ActionResult の失敗で返す（Note クエリより前に判定する）。
    if (session === null) {
      return toFailure(AUTH_REQUIRED_MESSAGE);
    }
    const note = await db.orm.public.Note.create({
      title: parsed.data.title,
      content: normalizeOptionalText(parsed.data.content),
      tagId: await resolveTagId(parsed.data.tagName, session.userId),
      authorId: session.userId,
    });
    revalidatePath('/');
    return { ok: true, data: note };
  } catch (error) {
    return toFailure(unexpectedErrorMessage(error));
  }
}

export async function updateNoteAction(input: UpdateNoteInput): Promise<ActionResult<Note>> {
  const parsed = updateNoteSchema.safeParse(input);
  if (!parsed.success) {
    return toValidationError(parsed.error);
  }
  const { id } = parsed.data;
  try {
    // getSession は User 行照会の DB 障害で例外を投げるため try の中で呼ぶ（未認証は null を返す）。
    const session = await getSession();
    // 未認証は DB クエリを発行せず ActionResult の失敗で返す。
    if (session === null) {
      return toFailure(AUTH_REQUIRED_MESSAGE);
    }
    const ownedBy = { id, authorId: session.userId };
    const existing = await db.orm.public.Note.where(ownedBy).first();
    if (existing === null) {
      return toFailure(NOTE_NOT_FOUND_MESSAGE);
    }
    const updated = await db.orm.public.Note.where(ownedBy).update({
      title: parsed.data.title,
      content: normalizeOptionalText(parsed.data.content),
      tagId: await resolveTagId(parsed.data.tagName, session.userId),
    });
    if (updated === null) {
      return toFailure(NOTE_NOT_FOUND_MESSAGE);
    }
    revalidatePath('/');
    return { ok: true, data: updated };
  } catch (error) {
    return toFailure(unexpectedErrorMessage(error));
  }
}

export async function togglePinNoteAction(id: number): Promise<ActionResult<Note>> {
  const parsedId = noteIdSchema.safeParse({ id });
  if (!parsedId.success) {
    return toValidationError(parsedId.error);
  }
  try {
    // getSession は User 行照会の DB 障害で例外を投げるため try の中で呼ぶ（未認証は null を返す）。
    const session = await getSession();
    // 未認証は DB クエリを発行せず ActionResult の失敗で返す。
    if (session === null) {
      return toFailure(AUTH_REQUIRED_MESSAGE);
    }
    const ownedBy = { id, authorId: session.userId };
    const existing = await db.orm.public.Note.where(ownedBy).first();
    if (existing === null) {
      return toFailure(NOTE_NOT_FOUND_MESSAGE);
    }
    const updated = await db.orm.public.Note.where(ownedBy).update({ isPinned: !existing.isPinned });
    if (updated === null) {
      return toFailure(NOTE_NOT_FOUND_MESSAGE);
    }
    revalidatePath('/');
    return { ok: true, data: updated };
  } catch (error) {
    return toFailure(unexpectedErrorMessage(error));
  }
}

export async function deleteNoteAction(id: number): Promise<ActionResult<void>> {
  const parsedId = noteIdSchema.safeParse({ id });
  if (!parsedId.success) {
    return toValidationError(parsedId.error);
  }
  try {
    // getSession は User 行照会の DB 障害で例外を投げるため try の中で呼ぶ（未認証は null を返す）。
    const session = await getSession();
    // 未認証は DB クエリを発行せず ActionResult の失敗で返す。
    if (session === null) {
      return toFailure(AUTH_REQUIRED_MESSAGE);
    }
    const ownedBy = { id, authorId: session.userId };
    const existing = await db.orm.public.Note.where(ownedBy).first();
    if (existing === null) {
      return toFailure(NOTE_NOT_FOUND_MESSAGE);
    }
    await db.orm.public.Note.where(ownedBy).delete();
    revalidatePath('/');
    return { ok: true, data: undefined };
  } catch (error) {
    return toFailure(unexpectedErrorMessage(error));
  }
}
