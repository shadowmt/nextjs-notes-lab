'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { db } from '../../lib/prisma';
import { verifySession } from '../../lib/session';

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

/** タグ名を解決して tagId を返す。未指定なら null、存在しなければ新規作成する。 */
async function resolveTagId(tagName: string | null | undefined): Promise<number | null> {
  const name = normalizeOptionalText(tagName);
  if (name === null) {
    return null;
  }
  const existing = await db.orm.public.Tag.where({ name }).first();
  if (existing !== null) {
    return existing.id;
  }
  const created = await db.orm.public.Tag.create({ name });
  return created.id;
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function createNoteAction(input: CreateNoteInput): Promise<ActionResult<Note>> {
  const parsed = noteFieldsSchema.safeParse(input);
  if (!parsed.success) {
    return toValidationError(parsed.error);
  }
  // verifySession() は無効時に redirect()（NEXT_REDIRECT 例外）を投げるため、
  // 以下の try/catch の外で呼んで例外を伝播させる。
  const session = await verifySession();
  try {
    const note = await db.orm.public.Note.create({
      title: parsed.data.title,
      content: normalizeOptionalText(parsed.data.content),
      tagId: await resolveTagId(parsed.data.tagName),
      authorId: session.userId,
    });
    revalidatePath('/');
    return { ok: true, data: note };
  } catch (error) {
    return toFailure(toErrorMessage(error));
  }
}

export async function updateNoteAction(input: UpdateNoteInput): Promise<ActionResult<Note>> {
  const parsed = updateNoteSchema.safeParse(input);
  if (!parsed.success) {
    return toValidationError(parsed.error);
  }
  const { id } = parsed.data;
  try {
    const existing = await db.orm.public.Note.where({ id }).first();
    if (existing === null) {
      return toFailure('ノートが見つかりません');
    }
    const updated = await db.orm.public.Note.where({ id }).update({
      title: parsed.data.title,
      content: normalizeOptionalText(parsed.data.content),
      tagId: await resolveTagId(parsed.data.tagName),
    });
    if (updated === null) {
      return toFailure('ノートが見つかりません');
    }
    revalidatePath('/');
    return { ok: true, data: updated };
  } catch (error) {
    return toFailure(toErrorMessage(error));
  }
}

export async function togglePinNoteAction(id: number): Promise<ActionResult<Note>> {
  const parsedId = noteIdSchema.safeParse({ id });
  if (!parsedId.success) {
    return toValidationError(parsedId.error);
  }
  try {
    const existing = await db.orm.public.Note.where({ id }).first();
    if (existing === null) {
      return toFailure('ノートが見つかりません');
    }
    const updated = await db.orm.public.Note.where({ id }).update({ isPinned: !existing.isPinned });
    if (updated === null) {
      return toFailure('ノートが見つかりません');
    }
    revalidatePath('/');
    return { ok: true, data: updated };
  } catch (error) {
    return toFailure(toErrorMessage(error));
  }
}

export async function deleteNoteAction(id: number): Promise<ActionResult<void>> {
  const parsedId = noteIdSchema.safeParse({ id });
  if (!parsedId.success) {
    return toValidationError(parsedId.error);
  }
  try {
    const existing = await db.orm.public.Note.where({ id }).first();
    if (existing === null) {
      return toFailure('ノートが見つかりません');
    }
    await db.orm.public.Note.where({ id }).delete();
    revalidatePath('/');
    return { ok: true, data: undefined };
  } catch (error) {
    return toFailure(toErrorMessage(error));
  }
}
