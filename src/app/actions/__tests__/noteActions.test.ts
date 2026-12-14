import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UNEXPECTED_ERROR_MESSAGE } from '../../../lib/actionError';

interface TagRow {
  id: number;
  name: string;
  authorId: number;
}

/** Tag.upsert の呼び出し形（conflictOn が ON CONFLICT の対象ユニーク制約）。 */
interface TagUpsertCall {
  create: { name: string; authorId: number };
  update: Record<string, unknown>;
  conflictOn: { authorId: number; name: string };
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
// セッションユーザー（自分）が所有していないノートの所有者 ID。
const OTHER_USER_ID = 777;

interface NoteWhereCriteria {
  id: number;
  authorId: number;
}

interface TagWhereCriteria {
  authorId: number;
  name: string;
}

/**
 * Tag.where / Tag.upsert の conflictOn を照合する関数。name だけでなく authorId も
 * 突き合わせるため、実装が authorId を渡し忘れる（＝他人のタグ行を解決する）とヒットしない。
 */
function matchTag(criteria: TagWhereCriteria): (tag: TagRow) => boolean {
  return (tag) => tag.authorId === criteria.authorId && tag.name === criteria.name;
}

/**
 * Note.where のモック条件。id だけでなく authorId も照合するため、
 * 実装が authorId を渡し忘れる（＝他人のノートを触る）とヒットしなくなる。
 */
function matchOwned(criteria: NoteWhereCriteria): (note: NoteRow) => boolean {
  return (note) => note.id === criteria.id && note.authorId === criteria.authorId;
}

const h = vi.hoisted(() => ({
  noteCreate: vi.fn(),
  tagCreate: vi.fn(),
  tagUpsert: vi.fn(),
  noteWhere: vi.fn(),
  tagWhere: vi.fn(),
  getSession: vi.fn(),
}));

vi.mock('../../../lib/prisma', () => ({
  db: {
    orm: {
      public: {
        Note: { create: h.noteCreate, where: h.noteWhere },
        Tag: { create: h.tagCreate, upsert: h.tagUpsert, where: h.tagWhere },
      },
    },
  },
}));

vi.mock('../../../lib/session', () => ({
  SESSION_COOKIE_NAME: 'notes_session',
  getSession: h.getSession,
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

function newTagRow(overrides: Partial<TagRow> & Pick<TagRow, 'id' | 'name'>): TagRow {
  return {
    authorId: SESSION_USER_ID,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.tags = [];
  state.notes = [];
  state.updateCalls = [];
  state.deleteCalls = [];

  h.getSession.mockResolvedValue({ userId: SESSION_USER_ID, email: 'tester@example.com' });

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
  h.tagCreate.mockImplementation(async (input: { name: string; authorId: number }) => {
    // DB の複合ユニーク (authorId, name) を模倣。同一作者同名の競合作成は P2002 になる。
    if (state.tags.some(matchTag(input))) {
      throw new Error('Unique constraint failed on the fields: (`authorId`,`name`) [P2002]');
    }
    clock += 1;
    const tag: TagRow = { id: clock, name: input.name, authorId: input.authorId };
    state.tags.push(tag);
    return tag;
  });
  // ON CONFLICT (authorId, name) を模倣するため、conflictOn の authorId を照合する。
  h.tagUpsert.mockImplementation(async (input: TagUpsertCall) => {
    const existing = state.tags.find(matchTag(input.conflictOn));
    if (existing !== undefined) {
      return existing;
    }
    clock += 1;
    const tag: TagRow = { id: clock, name: input.create.name, authorId: input.create.authorId };
    state.tags.push(tag);
    return tag;
  });
  h.noteWhere.mockImplementation((criteria: NoteWhereCriteria) => ({
    first: vi.fn(async () => state.notes.find(matchOwned(criteria)) ?? null),
    update: vi.fn(async (patch: Record<string, unknown>) => {
      const note = state.notes.find(matchOwned(criteria));
      if (note === undefined) {
        return null;
      }
      state.updateCalls.push({ id: criteria.id, patch });
      Object.assign(note, patch);
      return note;
    }),
    delete: vi.fn(async () => {
      const index = state.notes.findIndex(matchOwned(criteria));
      if (index < 0) {
        return;
      }
      state.deleteCalls.push({ id: criteria.id });
      state.notes.splice(index, 1);
    }),
  }));
  h.tagWhere.mockImplementation((criteria: TagWhereCriteria) => ({
    first: vi.fn(async () => state.tags.find(matchTag(criteria)) ?? null),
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

  it('自分の既存タグ名は再作成せず、(authorId, name) で解決して紐付ける', async () => {
    state.tags.push(newTagRow({ id: 42, name: 'tagA' }));

    const result = await createNoteAction({ title: 't', tagName: 'tagA' });

    expect(result.ok).toBe(true);
    expect(h.tagUpsert).toHaveBeenCalledWith({
      create: { name: 'tagA', authorId: SESSION_USER_ID },
      update: {},
      conflictOn: { authorId: SESSION_USER_ID, name: 'tagA' },
    });
    expect(state.tags).toHaveLength(1);
    expect(h.noteCreate).toHaveBeenCalledWith({
      title: 't',
      content: null,
      tagId: 42,
      authorId: SESSION_USER_ID,
    });
  });

  it('存在しないタグ名は自分のタグ行として作成してから紐付ける', async () => {
    const result = await createNoteAction({ title: 't', tagName: 'tagNew' });

    expect(result.ok).toBe(true);
    expect(h.tagUpsert).toHaveBeenCalledWith({
      create: { name: 'tagNew', authorId: SESSION_USER_ID },
      update: {},
      conflictOn: { authorId: SESSION_USER_ID, name: 'tagNew' },
    });
    const createdTag = state.tags[0];
    expect(createdTag?.name).toBe('tagNew');
    expect(createdTag?.authorId).toBe(SESSION_USER_ID);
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

  it('未認証（セッションなし）は「認証が必要です」を返し、DB も revalidatePath も呼ばない', async () => {
    h.getSession.mockResolvedValue(null);

    const result = await createNoteAction({ title: 'x', content: 'y', tagName: 'tagZ' });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).toBe('認証が必要です');
    expect(h.noteCreate).not.toHaveBeenCalled();
    expect(h.noteWhere).not.toHaveBeenCalled();
    expect(h.tagWhere).not.toHaveBeenCalled();
    expect(h.tagCreate).not.toHaveBeenCalled();
    expect(h.tagUpsert).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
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
    state.tags.push(newTagRow({ id: 7, name: 'tagC' }));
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

  it('未認証（セッションなし）は「認証が必要です」を返し、DB も revalidatePath も呼ばない', async () => {
    state.notes.push(newNoteRow({ id: 20 }));
    h.getSession.mockResolvedValue(null);

    const result = await updateNoteAction({ id: 20, title: 'x' });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).toBe('認証が必要です');
    expect(h.noteCreate).not.toHaveBeenCalled();
    expect(h.noteWhere).not.toHaveBeenCalled();
    expect(h.tagWhere).not.toHaveBeenCalled();
    expect(h.tagCreate).not.toHaveBeenCalled();
    expect(h.tagUpsert).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('他ユーザー所有の ID は失敗を返し、更新も revalidatePath も行わない', async () => {
    const otherOwned = newNoteRow({ id: 21, authorId: OTHER_USER_ID, title: '他人のノート', content: '秘密' });
    state.notes.push(otherOwned);

    const result = await updateNoteAction({ id: 21, title: '書き換え', content: 'evil' });
    const unknownId = await updateNoteAction({ id: 998, title: '書き換え' });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    if (unknownId.ok) {
      throw new Error('expected failure result');
    }
    // 他人のノートの存在を判別させないため、未知 ID と同一の応答にする。
    expect(result.error).toEqual(unknownId.error);
    expect(h.noteWhere).toHaveBeenCalledWith({ id: 21, authorId: SESSION_USER_ID });
    expect(state.updateCalls).toHaveLength(0);
    expect(otherOwned.title).toBe('他人のノート');
    expect(otherOwned.content).toBe('秘密');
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

  it('未認証（セッションなし）は「認証が必要です」を返し、DB も revalidatePath も呼ばない', async () => {
    state.notes.push(newNoteRow({ id: 30 }));
    h.getSession.mockResolvedValue(null);

    const result = await togglePinNoteAction(30);

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).toBe('認証が必要です');
    expect(h.noteCreate).not.toHaveBeenCalled();
    expect(h.noteWhere).not.toHaveBeenCalled();
    expect(h.tagWhere).not.toHaveBeenCalled();
    expect(h.tagCreate).not.toHaveBeenCalled();
    expect(h.tagUpsert).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('他ユーザー所有の ID は失敗を返し、ピン留めを反転しない', async () => {
    const otherOwned = newNoteRow({ id: 31, authorId: OTHER_USER_ID, isPinned: false });
    state.notes.push(otherOwned);

    const result = await togglePinNoteAction(31);
    const unknownId = await togglePinNoteAction(997);

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    if (unknownId.ok) {
      throw new Error('expected failure result');
    }
    // 他人のノートの存在を判別させないため、未知 ID と同一の応答にする。
    expect(result.error).toEqual(unknownId.error);
    expect(h.noteWhere).toHaveBeenCalledWith({ id: 31, authorId: SESSION_USER_ID });
    expect(state.updateCalls).toHaveLength(0);
    expect(otherOwned.isPinned).toBe(false);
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

  it('未認証（セッションなし）は「認証が必要です」を返し、DB も revalidatePath も呼ばない', async () => {
    state.notes.push(newNoteRow({ id: 40 }));
    h.getSession.mockResolvedValue(null);

    const result = await deleteNoteAction(40);

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).toBe('認証が必要です');
    expect(h.noteCreate).not.toHaveBeenCalled();
    expect(h.noteWhere).not.toHaveBeenCalled();
    expect(h.tagWhere).not.toHaveBeenCalled();
    expect(h.tagCreate).not.toHaveBeenCalled();
    expect(h.tagUpsert).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('他ユーザー所有の ID は失敗を返し、削除も revalidatePath も行わない', async () => {
    const otherOwned = newNoteRow({ id: 41, authorId: OTHER_USER_ID });
    state.notes.push(otherOwned);

    const result = await deleteNoteAction(41);
    const unknownId = await deleteNoteAction(996);

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    if (unknownId.ok) {
      throw new Error('expected failure result');
    }
    // 他人のノートの存在を判別させないため、未知 ID と同一の応答にする。
    expect(result.error).toEqual(unknownId.error);
    expect(h.noteWhere).toHaveBeenCalledWith({ id: 41, authorId: SESSION_USER_ID });
    expect(state.deleteCalls).toHaveLength(0);
    expect(state.notes.map((note) => note.id)).toContain(41);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

// Tag は所有者スコープ。他人が作ったタグ名は解決されず、自分の同名行が別行として作られる。
describe('タグの所有者スコープ', () => {
  const OTHER_TAG_ID = 500;

  it('他人が同名タグを持っていても他人のタグ行は参照せず、自分の新行が作られる', async () => {
    const otherTag = newTagRow({ id: OTHER_TAG_ID, name: 'tagA', authorId: OTHER_USER_ID });
    state.tags.push(otherTag);

    const result = await createNoteAction({ title: 't', tagName: 'tagA' });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('expected ok result');
    }
    expect(result.data.tagId).not.toBe(OTHER_TAG_ID);
    expect(state.tags.find((tag) => tag.id === result.data.tagId)).toEqual({
      id: result.data.tagId,
      name: 'tagA',
      authorId: SESSION_USER_ID,
    });
    expect(otherTag.authorId).toBe(OTHER_USER_ID);
  });

  it('タグ解決の呼び出し条件は { authorId, name } であり、authorId は常にセッションユーザー', async () => {
    state.tags.push(newTagRow({ id: OTHER_TAG_ID, name: 'tagA', authorId: OTHER_USER_ID }));

    const result = await createNoteAction({ title: 'c', tagName: 'tagA' });

    expect(result.ok).toBe(true);
    expect(h.tagUpsert).toHaveBeenCalledWith({
      create: { name: 'tagA', authorId: SESSION_USER_ID },
      update: {},
      conflictOn: { authorId: SESSION_USER_ID, name: 'tagA' },
    });
    expect(h.tagUpsert).toHaveBeenCalledTimes(1);
  });

  it('同一作者同名の同時作成でも P2002 が表面化せず、自分の同一タグ行を共有する', async () => {
    const results = await Promise.all([
      createNoteAction({ title: 'a', tagName: 'tagRace' }),
      createNoteAction({ title: 'b', tagName: 'tagRace' }),
    ]);

    const tagIds = results.map((result) => (result.ok ? result.data.tagId : null));
    expect(tagIds[0]).not.toBeNull();
    expect(tagIds[1]).toBe(tagIds[0]);
    expect(state.tags.filter((tag) => tag.name === 'tagRace')).toHaveLength(1);
    expect(h.tagUpsert).toHaveBeenCalledTimes(2);
  });

  it('updateNoteAction でも他人所有の同名タグ行は解決されず、自分の行へ付け替わる', async () => {
    state.tags.push(newTagRow({ id: OTHER_TAG_ID, name: 'tagD', authorId: OTHER_USER_ID }));
    state.notes.push(newNoteRow({ id: 60, tagId: null }));

    const result = await updateNoteAction({ id: 60, title: 't', tagName: 'tagD' });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('expected ok result');
    }
    expect(result.data.tagId).not.toBe(OTHER_TAG_ID);
    expect(state.notes[0]?.tagId).toBe(result.data.tagId);
    expect(state.tags.find((tag) => tag.id === result.data.tagId)?.authorId).toBe(SESSION_USER_ID);
  });
});

// 予期しない例外（DB 切断・制約違反・ドライバ内部エラー等）は、Prisma / PostgreSQL の
// 生メッセージをクライアントへ返してはいけない。生情報はサーバーログ（console.error）にだけ
// 残し、クライアントには固定の汎用文言を返す。
describe('予期しない DB エラーは汎用メッセージのみを返し、生情報を漏らさない', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    // console.error の spy を元へ戻す（vi.fn() モックは restore 対象ではないので既存セットアップは無影響）。
    vi.restoreAllMocks();
  });

  /** Note.where(...) の first / update / delete をすべて reject させる（DB 障害の再現）。 */
  function failNoteQueries(message: string): void {
    h.noteWhere.mockImplementation(() => ({
      first: vi.fn(async () => {
        throw new Error(message);
      }),
      update: vi.fn(async () => {
        throw new Error(message);
      }),
      delete: vi.fn(async () => {
        throw new Error(message);
      }),
    }));
  }

  it('createNoteAction: Note.create が reject されてもスキーマ名を漏らさず汎用メッセージを返す', async () => {
    const injected = new Error('relation "Note" does not exist');
    h.noteCreate.mockRejectedValue(injected);

    const result = await createNoteAction({ title: 't' });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).toBe(UNEXPECTED_ERROR_MESSAGE);
    expect(result.error.message).not.toContain('relation');
    expect(result.error.message).not.toContain('Note');
    // 生エラーは捨てるのではなくサーバーログへ出す（第 2 引数に注入した Error そのもの）。
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(expect.any(String), injected);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('updateNoteAction: ノート検索が reject されても Prisma のエラーコードを漏らさず汎用メッセージを返す', async () => {
    failNoteQueries('PrismaClientKnownRequestError: The table `public.Note` does not exist. code: P2021');

    const result = await updateNoteAction({ id: 1, title: 'x' });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).toBe(UNEXPECTED_ERROR_MESSAGE);
    expect(result.error.message).not.toContain('P2021');
    expect(result.error.message).not.toContain('PrismaClient');
    expect(result.error.message).not.toContain('public.Note');
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('togglePinNoteAction: ノート検索が reject されても制約名を漏らさず汎用メッセージを返す', async () => {
    failNoteQueries('Foreign key constraint violated on the constraint `Note_authorId_fkey`');

    const result = await togglePinNoteAction(1);

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).toBe(UNEXPECTED_ERROR_MESSAGE);
    expect(result.error.message).not.toContain('Foreign key');
    expect(result.error.message).not.toContain('_fkey');
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('deleteNoteAction: ノート検索が reject されても接続文字列の手がかりを漏らさず汎用メッセージを返す', async () => {
    failNoteQueries('Timed out acquiring a connection from postgresql://notes_app:sup3rs3cr3t@db.internal:5432/notes');

    const result = await deleteNoteAction(1);

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).toBe(UNEXPECTED_ERROR_MESSAGE);
    expect(result.error.message).not.toContain('postgresql://');
    expect(result.error.message).not.toContain('sup3rs3cr3t');
    expect(result.error.message).not.toContain('db.internal');
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

// getSession() は署名検証の失敗や payload 不正では null を返すだけだが、検証済み Token の
// User 行を実照会する（src/lib/session.ts, 40936b7）。よって User 行照会の DB 障害では
// getSession() が例外を投げる。アクション側が getSession() を try の外で呼んでいると、
// その例外が ActionResult 契約を迂回して Server Action の例外としてクライアントへ飛ぶ。
// さらに DB 障害を「認証が必要です」に偽装してはいけない（ユーザーが障害に気づけず、
// 再ログインを繰り返すだけになる）。修正前は例外が飛ぶので本テストは Red になる。
describe('getSession が reject（User 行照会の DB 障害）したときは ActionResult の失敗とし、認証失敗に偽装しない', () => {
  // 他人の DB 障害を認証失敗と混同していないことを検査するための基準文言（noteActions.ts と同一）。
  const AUTH_REQUIRED_MESSAGE = '認証が必要です';
  const DB_FAILURE = 'connection terminated unexpectedly';

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // User 行照会が DB 障害で reject する状況を getSession のモックで再現する。
    h.getSession.mockRejectedValue(new Error(DB_FAILURE));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('createNoteAction: 例外を投げず汎用メッセージを返し、認証失敗に偽装せず Note を発行しない', async () => {
    const pending = createNoteAction({ title: 't', tagName: 'tagZ' });

    // 現状（getSession が try の外）はここで例外が外へ伝播し Red になる。
    await expect(pending).resolves.toEqual({
      ok: false,
      error: { message: UNEXPECTED_ERROR_MESSAGE },
    });

    const result = await pending;
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).not.toBe(AUTH_REQUIRED_MESSAGE);
    expect(result.error.message).not.toContain('connection terminated');
    expect(h.noteCreate).not.toHaveBeenCalled();
    expect(h.noteWhere).not.toHaveBeenCalled();
    expect(h.tagWhere).not.toHaveBeenCalled();
    expect(h.tagCreate).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('updateNoteAction: 例外を投げず汎用メッセージを返し、認証失敗に偽装せず Note を発行しない', async () => {
    state.notes.push(newNoteRow({ id: 1 }));
    const pending = updateNoteAction({ id: 1, title: 'x' });

    await expect(pending).resolves.toEqual({
      ok: false,
      error: { message: UNEXPECTED_ERROR_MESSAGE },
    });

    const result = await pending;
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).not.toBe(AUTH_REQUIRED_MESSAGE);
    expect(result.error.message).not.toContain('connection terminated');
    expect(h.noteCreate).not.toHaveBeenCalled();
    expect(h.noteWhere).not.toHaveBeenCalled();
    expect(h.tagWhere).not.toHaveBeenCalled();
    expect(h.tagCreate).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('togglePinNoteAction: 例外を投げず汎用メッセージを返し、認証失敗に偽装せず Note を発行しない', async () => {
    state.notes.push(newNoteRow({ id: 1 }));
    const pending = togglePinNoteAction(1);

    await expect(pending).resolves.toEqual({
      ok: false,
      error: { message: UNEXPECTED_ERROR_MESSAGE },
    });

    const result = await pending;
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).not.toBe(AUTH_REQUIRED_MESSAGE);
    expect(result.error.message).not.toContain('connection terminated');
    expect(h.noteCreate).not.toHaveBeenCalled();
    expect(h.noteWhere).not.toHaveBeenCalled();
    expect(h.tagWhere).not.toHaveBeenCalled();
    expect(h.tagCreate).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('deleteNoteAction: 例外を投げず汎用メッセージを返し、認証失敗に偽装せず Note を発行しない', async () => {
    state.notes.push(newNoteRow({ id: 1 }));
    const pending = deleteNoteAction(1);

    await expect(pending).resolves.toEqual({
      ok: false,
      error: { message: UNEXPECTED_ERROR_MESSAGE },
    });

    const result = await pending;
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).not.toBe(AUTH_REQUIRED_MESSAGE);
    expect(result.error.message).not.toContain('connection terminated');
    expect(h.noteCreate).not.toHaveBeenCalled();
    expect(h.noteWhere).not.toHaveBeenCalled();
    expect(h.tagWhere).not.toHaveBeenCalled();
    expect(h.tagCreate).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
