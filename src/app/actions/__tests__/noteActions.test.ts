import { beforeEach, describe, expect, it, vi } from 'vitest';

interface TagRow {
  id: number;
  name: string;
}

interface NoteRow {
  id: number;
  title: string;
  content: string | null;
  isPinned: boolean;
  tagId: number | null;
  authorId: number;
  createdAt: Date;
  updatedAt: Date;
}

interface UpdateCall {
  id: number;
  patch: Record<string, unknown>;
}

interface State {
  tags: TagRow[];
  notes: NoteRow[];
  updateCalls: UpdateCall[];
  deleteCalls: { id: number }[];
}

const state: State = { tags: [], notes: [], updateCalls: [], deleteCalls: [] };

const SESSION_USER_ID = 9;

const h = vi.hoisted(() => ({
  noteCreate: vi.fn(),
  tagCreate: vi.fn(),
  noteWhere: vi.fn(),
  tagWhere: vi.fn(),
  verifySession: vi.fn(),
}));

vi.mock('../../../lib/prisma', () => ({
  db: {
    orm: {
      public: {
        Note: { create: h.noteCreate, where: h.noteWhere },
        Tag: { create: h.tagCreate, where: h.tagWhere },
      },
    },
  },
}));

vi.mock('../../../lib/session', () => ({
  SESSION_COOKIE_NAME: 'notes_session',
  verifySession: h.verifySession,
}));

const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ revalidatePath }));

import {
  createNoteAction,
  deleteNoteAction,
  togglePinNoteAction,
  updateNoteAction,
} from '../noteActions';

let clock = 1000;

function newNoteRow(overrides: Partial<NoteRow> & Pick<NoteRow, 'id'>): NoteRow {
  return {
    title: 'title',
    content: null,
    isPinned: false,
    tagId: null,
    authorId: SESSION_USER_ID,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.tags = [];
  state.notes = [];
  state.updateCalls = [];
  state.deleteCalls = [];

  h.verifySession.mockResolvedValue({ userId: SESSION_USER_ID, email: 'tester@example.com' });

  h.noteCreate.mockImplementation(
    async (input: {
      title: string;
      content: string | null;
      tagId: number | null;
      authorId: number;
    }) => {
      clock += 1;
      const row: NoteRow = {
        id: clock,
        isPinned: false,
        createdAt: new Date('2026-01-01T00:00:00Z'),
        updatedAt: new Date('2026-01-01T00:00:00Z'),
        ...input,
      };
      state.notes.push(row);
      return row;
    },
  );
  h.tagCreate.mockImplementation(async (input: { name: string }) => {
    clock += 1;
    const tag: TagRow = { id: clock, name: input.name };
    state.tags.push(tag);
    return tag;
  });
  h.noteWhere.mockImplementation((criteria: { id: number }) => ({
    first: vi.fn(async () => state.notes.find((n) => n.id === criteria.id) ?? null),
    update: vi.fn(async (patch: Record<string, unknown>) => {
      state.updateCalls.push({ id: criteria.id, patch });
      const note = state.notes.find((n) => n.id === criteria.id);
      if (note === undefined) {
        return null;
      }
      Object.assign(note, patch);
      return note;
    }),
    delete: vi.fn(async () => {
      state.deleteCalls.push({ id: criteria.id });
      const index = state.notes.findIndex((n) => n.id === criteria.id);
      if (index >= 0) {
        state.notes.splice(index, 1);
      }
    }),
  }));
  h.tagWhere.mockImplementation((criteria: { name: string }) => ({
    first: vi.fn(async () => state.tags.find((t) => t.name === criteria.name) ?? null),
  }));
});

describe('createNoteAction', () => {
  it('トリムしたタイトルでノートを作成し、空白のみの本文は null で保存し、revalidatePath("/") を呼ぶ', async () => {
    const result = await createNoteAction({ title: '  ノートA  ', content: '   ', tagName: '  ' });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('expected ok result');
    }
    expect(h.noteCreate).toHaveBeenCalledWith({
      title: 'ノートA',
      content: null,
      tagId: null,
      authorId: SESSION_USER_ID,
    });
    expect(result.data.title).toBe('ノートA');
    expect(result.data.content).toBeNull();
    expect(result.data.isPinned).toBe(false);
    expect(revalidatePath).toHaveBeenCalledTimes(1);
    expect(revalidatePath).toHaveBeenCalledWith('/');
  });

  it('本文が指定された場合はそのまま保存する', async () => {
    const result = await createNoteAction({ title: 't', content: '本文です' });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('expected ok result');
    }
    expect(h.noteCreate).toHaveBeenCalledWith({
      title: 't',
      content: '本文です',
      tagId: null,
      authorId: SESSION_USER_ID,
    });
    expect(result.data.content).toBe('本文です');
  });

  it('既存のタグ名は再作成せず紐付ける', async () => {
    state.tags.push({ id: 42, name: 'tagA' });

    const result = await createNoteAction({ title: 't', tagName: 'tagA' });

    expect(result.ok).toBe(true);
    expect(h.tagWhere).toHaveBeenCalledWith({ name: 'tagA' });
    expect(h.tagCreate).not.toHaveBeenCalled();
    expect(h.noteCreate).toHaveBeenCalledWith({
      title: 't',
      content: null,
      tagId: 42,
      authorId: SESSION_USER_ID,
    });
  });

  it('存在しないタグ名は作成してから紐付ける', async () => {
    const result = await createNoteAction({ title: 't', tagName: 'tagNew' });

    expect(result.ok).toBe(true);
    expect(h.tagWhere).toHaveBeenCalledWith({ name: 'tagNew' });
    expect(h.tagCreate).toHaveBeenCalledWith({ name: 'tagNew' });
    const createdTag = state.tags[0];
    expect(createdTag?.name).toBe('tagNew');
    expect(h.noteCreate).toHaveBeenCalledWith({
      title: 't',
      content: null,
      tagId: createdTag?.id,
      authorId: SESSION_USER_ID,
    });
  });

  it('空タイトルはバリデーションエラーとし、DB 書き込みも revalidatePath も行わない', async () => {
    const result = await createNoteAction({ title: '   ' });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.fieldErrors?.['title']).toBeDefined();
    expect(h.noteCreate).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('101 文字のタイトルはエラー、100 文字は許容', async () => {
    const tooLong = await createNoteAction({ title: 'あ'.repeat(101) });
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) {
      expect(tooLong.error.fieldErrors?.['title']).toBeDefined();
    }
    expect(h.noteCreate).not.toHaveBeenCalled();

    const exactly = await createNoteAction({ title: 'い'.repeat(100) });
    expect(exactly.ok).toBe(true);
    expect(h.noteCreate).toHaveBeenCalledTimes(1);
  });
});

describe('updateNoteAction', () => {
  it('タイトル・本文・タグを更新し、更新後のノートを返して revalidatePath("/") を呼ぶ', async () => {
    state.notes.push(newNoteRow({ id: 1, title: 'old', content: 'c', tagId: null }));

    const result = await updateNoteAction({ id: 1, title: 'new', content: 'body2', tagName: 'tagB' });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('expected ok result');
    }
    expect(result.data.title).toBe('new');
    expect(result.data.content).toBe('body2');
    expect(result.data.tagId).toBe(state.tags[0]?.id);
    expect(revalidatePath).toHaveBeenCalledTimes(1);
    expect(revalidatePath).toHaveBeenCalledWith('/');
  });

  it('タグ未指定（空文字）の場合は既存のタグ紐付けを解除する', async () => {
    state.tags.push({ id: 7, name: 'tagC' });
    state.notes.push(newNoteRow({ id: 2, title: 'a', content: null, tagId: 7 }));

    const result = await updateNoteAction({ id: 2, title: 'a', content: null, tagName: '' });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('expected ok result');
    }
    expect(result.data.tagId).toBeNull();
  });

  it('存在しない ID は失敗を返し、update も revalidatePath も行わない', async () => {
    const result = await updateNoteAction({ id: 999, title: 'x' });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(state.updateCalls).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('不正なタイトルはバリデーションエラー', async () => {
    state.notes.push(newNoteRow({ id: 3 }));

    const result = await updateNoteAction({ id: 3, title: '' });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.fieldErrors?.['title']).toBeDefined();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('正の整数でない ID はバリデーションエラー', async () => {
    const result = await updateNoteAction({ id: 0, title: 'x' });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.fieldErrors?.['id']).toBeDefined();
    }
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe('togglePinNoteAction', () => {
  it('false -> true に反転し revalidatePath("/") を呼ぶ', async () => {
    state.notes.push(newNoteRow({ id: 4, isPinned: false }));

    const result = await togglePinNoteAction(4);

    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('expected ok result');
    }
    expect(result.data.isPinned).toBe(true);
    expect(revalidatePath).toHaveBeenCalledTimes(1);
  });

  it('true -> false に反転する', async () => {
    state.notes.push(newNoteRow({ id: 5, isPinned: true }));

    const result = await togglePinNoteAction(5);

    expect(result.ok).toBe(true);
    expect(state.notes[0]?.isPinned).toBe(false);
  });

  it('存在しない ID は失敗を返し、revalidatePath を呼ばない', async () => {
    const result = await togglePinNoteAction(999);

    expect(result.ok).toBe(false);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe('deleteNoteAction', () => {
  it('既存ノートを削除し revalidatePath("/") を呼ぶ', async () => {
    state.notes.push(newNoteRow({ id: 6 }));

    const result = await deleteNoteAction(6);

    expect(result.ok).toBe(true);
    expect(state.notes).toHaveLength(0);
    expect(revalidatePath).toHaveBeenCalledTimes(1);
    expect(revalidatePath).toHaveBeenCalledWith('/');
  });

  it('存在しない ID は失敗を返し、削除も revalidatePath も行わない', async () => {
    const result = await deleteNoteAction(999);

    expect(result.ok).toBe(false);
    expect(state.deleteCalls).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('正の整数でない ID はバリデーションエラー', async () => {
    const result = await deleteNoteAction(-1);

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.fieldErrors?.['id']).toBeDefined();
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
