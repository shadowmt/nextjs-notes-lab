import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UNEXPECTED_ERROR_MESSAGE } from '../../../lib/actionError';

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
// セッションユーザー（自分）が所有していないノートの所有者 ID。
const OTHER_USER_ID = 777;

interface NoteWhereCriteria {
  id: number;
  authorId: number;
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
  noteWhere: vi.fn(),
  tagWhere: vi.fn(),
  getSession: vi.fn(),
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
  h.tagCreate.mockImplementation(async (input: { name: string }) => {
    clock += 1;
    const tag: TagRow = { id: clock, name: input.name };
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
