import bcrypt from 'bcryptjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UNEXPECTED_ERROR_MESSAGE } from '../../../lib/actionError';
// 生成物 contract.d.ts のモデル型から導出する（実行時 import は発生しない）。
import type { Models } from '../../../prisma/contract.d.js';

type UserRow = Omit<Models.public_User, 'notes' | 'tags'>;

/** User.create に渡された引数（createSession の引数検証にも使う）。 */
type CreateUserArg = Pick<Models.public_User, 'email' | 'passwordHash' | 'name'>;

interface State {
  users: UserRow[];
}

const state: State = { users: [] };

// redirect は Next.js では NEXT_REDIRECT 例外を投げる。sentinel 例外を投げることで
// 「redirect が呼ばれたこと」を検出し、かつ呼び出し側が try/catch で例外を
// 握りつぶしていないことを証明する。
const REDIRECT_SENTINEL = 'NEXT_REDIRECT_SENTINEL';

const h = vi.hoisted(() => ({
  userWhere: vi.fn<(criteria: { email: string }) => { first: () => Promise<UserRow | null> }>(),
  userCreate: vi.fn<(input: CreateUserArg) => Promise<UserRow>>(),
  createSession: vi.fn<(user: { userId: number; email: string }) => Promise<void>>(),
  deleteSession: vi.fn<() => Promise<void>>(),
  redirect: vi.fn<(url: string) => never>(),
}));

vi.mock('../../../lib/prisma', () => ({
  db: {
    orm: {
      public: {
        User: { where: h.userWhere, create: h.userCreate },
      },
    },
  },
}));

vi.mock('../../../lib/session', () => ({
  SESSION_COOKIE_NAME: 'notes_session',
  createSession: h.createSession,
  deleteSession: h.deleteSession,
}));

vi.mock('next/navigation', () => ({
  redirect: h.redirect,
}));

import { loginAction, logoutAction, registerAction } from '../authActions';

let clock = 100;

function newUserRow(
  overrides: Partial<UserRow> & Pick<UserRow, 'id' | 'email' | 'passwordHash'>,
): UserRow {
  return {
    name: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

/** アクションが投げた例外（redirect sentinel 想定）を捕捉して返す。呼出側が握りつぶさない検証に使う。 */
async function captureError(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action();
  } catch (error) {
    return error;
  }
  return null;
}

/** redirect が sentinel 例外を外に伝播させた（＝握りつぶしていない）ことを検証する。 */
function expectRedirectPropagated(error: unknown): void {
  expect(error).toBeInstanceOf(Error);
  expect(error instanceof Error ? error.message : '').toBe(REDIRECT_SENTINEL);
}

/** User.create の最初の呼び出し引数を型安全に取り出す。未呼び出しなら失敗させる。 */
function firstCreateCall(): CreateUserArg {
  const call = h.userCreate.mock.calls[0];
  if (call === undefined) {
    throw new Error('User.create が呼ばれていません');
  }
  return call[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  state.users = [];
  clock = 100;

  h.userWhere.mockImplementation((criteria: { email: string }) => ({
    first: vi.fn(async () => state.users.find((user) => user.email === criteria.email) ?? null),
  }));
  h.userCreate.mockImplementation(async (input: CreateUserArg) => {
    clock += 1;
    const row: UserRow = {
      id: clock,
      email: input.email,
      passwordHash: input.passwordHash,
      name: input.name,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    };
    state.users.push(row);
    return row;
  });

  // Next.js の redirect は例外を投げる。sentinel を投げて呼び出しを検出する。
  h.redirect.mockImplementation(() => {
    throw new Error(REDIRECT_SENTINEL);
  });
});

describe('registerAction', () => {
  it('メールは trim・小文字化し、bcrypt ハッシュでユーザーを作成し、createSession と redirect("/") を呼ぶ', async () => {
    const password = 'password123';

    const error = await captureError(() =>
      registerAction({ email: '  Alice@Example.COM  ', password, name: '  Alice  ' }),
    );

    expectRedirectPropagated(error);

    const arg = firstCreateCall();
    expect(arg.email).toBe('alice@example.com');
    expect(arg.name).toBe('Alice');
    expect(arg.passwordHash).not.toBe(password);
    expect(await bcrypt.compare(password, arg.passwordHash)).toBe(true);

    const created = state.users[0];
    if (created === undefined) {
      throw new Error('ユーザーが作成されていません');
    }
    expect(h.createSession).toHaveBeenCalledWith({
      userId: created.id,
      email: 'alice@example.com',
    });
    expect(h.redirect).toHaveBeenCalledWith('/');
  });

  it('既存のメールアドレスは fieldErrors.email を返し、User.create / createSession / redirect を呼ばない', async () => {
    state.users.push(newUserRow({ id: 1, email: 'taken@example.com', passwordHash: 'hash' }));

    const result = await registerAction({
      email: 'Taken@Example.com',
      password: 'password123',
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.fieldErrors?.['email']).toBeDefined();
    expect(h.userCreate).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.redirect).not.toHaveBeenCalled();
  });

  it('不正メール / 7文字以下 / 73文字以上のパスワードはバリデーションエラーとし User.create を呼ばない', async () => {
    const badEmail = await registerAction({ email: 'not-an-email', password: 'password123' });
    expect(badEmail.ok).toBe(false);
    if (!badEmail.ok) {
      expect(badEmail.error.fieldErrors?.['email']).toBeDefined();
    }

    const tooShort = await registerAction({ email: 'a@b.co', password: 'p'.repeat(7) });
    expect(tooShort.ok).toBe(false);
    if (!tooShort.ok) {
      expect(tooShort.error.fieldErrors?.['password']).toBeDefined();
    }

    const tooLong = await registerAction({ email: 'a@b.co', password: 'p'.repeat(73) });
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) {
      expect(tooLong.error.fieldErrors?.['password']).toBeDefined();
    }

    expect(h.userCreate).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('name が空白のみの場合は null として保存する', async () => {
    await captureError(() =>
      registerAction({ email: 'n@e.co', password: 'password123', name: '   ' }),
    );

    expect(firstCreateCall().name).toBeNull();
  });
});

describe('loginAction', () => {
  it('パスワード一致で createSession と redirect("/") を呼ぶ', async () => {
    const hash = await bcrypt.hash('password123', 4);
    state.users.push(newUserRow({ id: 10, email: 'bob@example.com', passwordHash: hash }));

    const error = await captureError(() =>
      loginAction({ email: 'bob@example.com', password: 'password123' }),
    );

    expectRedirectPropagated(error);
    expect(h.createSession).toHaveBeenCalledWith({ userId: 10, email: 'bob@example.com' });
    expect(h.redirect).toHaveBeenCalledWith('/');
  });

  it('未知メールとパスワード誤りは同一の汎用メッセージを返す', async () => {
    const hash = await bcrypt.hash('password123', 4);
    state.users.push(newUserRow({ id: 11, email: 'carol@example.com', passwordHash: hash }));

    const unknown = await loginAction({ email: 'ghost@example.com', password: 'password123' });
    const wrong = await loginAction({ email: 'carol@example.com', password: 'wrongpass999' });

    expect(unknown.ok).toBe(false);
    expect(wrong.ok).toBe(false);
    if (unknown.ok || wrong.ok) {
      throw new Error('both results should be failures');
    }
    expect(unknown.error.message).toBe('メールアドレスまたはパスワードが正しくありません');
    expect(unknown.error.message).toBe(wrong.error.message);
  });

  it('未知メールでは User.create も createSession も呼ばない', async () => {
    const result = await loginAction({ email: 'nobody@example.com', password: 'password123' });

    expect(result.ok).toBe(false);
    expect(h.userCreate).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.redirect).not.toHaveBeenCalled();
  });
});

// bcryptjs は UTF-8 で 72 バイトを超えた入力を黙って切り捨てるため、
// 「末尾だけが違うマルチバイトパスワード」が登録時と同じハッシュになってしまい、
// 末尾の追加だけでログインできていた。登録・ログイン双方でバイト上限を検証し、
// DB に到達する前に拒否する。
describe('パスワードの UTF-8 バイト上限（bcryptjs の 72 バイト切り捨て対策）', () => {
  const MULTIBYTE_72_BYTES = 'あ'.repeat(24); // 24 文字 / UTF-8 でちょうど 72 バイト
  const MULTIBYTE_73_BYTES = `${MULTIBYTE_72_BYTES}A`; // 25 文字 / UTF-8 で 73 バイト

  it('registerAction: 25 文字だが UTF-8 で 73 バイトのパスワードは fieldErrors.password を返し User.create を呼ばない', async () => {
    const result = await registerAction({
      email: 'bytes@example.com',
      password: MULTIBYTE_73_BYTES,
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.fieldErrors?.['password']).toBeDefined();
    expect(h.userCreate).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.redirect).not.toHaveBeenCalled();
  });

  it('registerAction: ASCII 72 文字のパスワードは従来どおり受理される', async () => {
    const error = await captureError(() =>
      registerAction({ email: 'ascii72@example.com', password: 'A'.repeat(72) }),
    );

    expectRedirectPropagated(error);
    expect(h.userCreate).toHaveBeenCalledTimes(1);
  });

  it('registerAction: UTF-8 でちょうど 72 バイトのマルチバイトパスワードは受理される', async () => {
    const error = await captureError(() =>
      registerAction({ email: 'mb72@example.com', password: MULTIBYTE_72_BYTES }),
    );

    expectRedirectPropagated(error);
    expect(await bcrypt.compare(MULTIBYTE_72_BYTES, firstCreateCall().passwordHash)).toBe(true);
  });

  it('loginAction: UTF-8 で 73 バイト以上のパスワードは fieldErrors.password を返し DB 照合に到達しない', async () => {
    const result = await loginAction({
      email: 'victim@example.com',
      password: MULTIBYTE_73_BYTES,
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.fieldErrors?.['password']).toBeDefined();
    expect(h.userWhere).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.redirect).not.toHaveBeenCalled();
  });
});

describe('logoutAction', () => {
  it('deleteSession を呼んで redirect("/login") する', async () => {
    const error = await captureError(() => logoutAction());

    expect(h.deleteSession).toHaveBeenCalledTimes(1);
    expect(h.redirect).toHaveBeenCalledWith('/login');
    expectRedirectPropagated(error);
  });
});

// DB 障害（切断・制約違反等）を認証失敗と同一の文言に見せてはいけない。
// 認証失敗の汎用メッセージ（アカウント列挙防止用）に偽装すると、障害に気づけず
// ユーザーに誤った再試行を促すうえ、サーバーログとの対応も取れない。
// 従って DB 障害は UNEXPECTED_ERROR_MESSAGE、認証失敗は従来どおりの汎用メッセージでなければならない。
describe('予期しない DB エラーは認証失敗の文言と区別し、生情報を漏らさない', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    // console.error の spy を元へ戻す（vi.fn() モックは restore 対象ではないので既存セットアップは無影響）。
    vi.restoreAllMocks();
  });

  it('registerAction: User.create が reject されても制約名を漏らさず汎用メッセージを返す', async () => {
    const injected = new Error(
      'Foreign key constraint violated on the constraint `User_pkey` (P2003)',
    );
    h.userCreate.mockRejectedValue(injected);

    const result = await registerAction({ email: 'dbfail@example.com', password: 'password123' });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).toBe(UNEXPECTED_ERROR_MESSAGE);
    expect(result.error.message).not.toContain('Foreign key');
    expect(result.error.message).not.toContain('P2003');
    expect(result.error.message).not.toContain('User_pkey');
    // 生エラーは捨てるのではなくサーバーログへ出す（第 2 引数に注入した Error そのもの）。
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(expect.any(String), injected);
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.redirect).not.toHaveBeenCalled();
  });

  it('loginAction: User 検索が reject されても認証失敗メッセージに偽装せず、接続情報を漏らさない', async () => {
    const injected = new Error('connect ECONNREFUSED 127.0.0.1:5432');
    h.userWhere.mockImplementation(() => ({
      first: vi.fn(async () => {
        throw injected;
      }),
    }));

    const result = await loginAction({ email: 'victim@example.com', password: 'password123' });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).toBe(UNEXPECTED_ERROR_MESSAGE);
    // 認証失敗（未知メール／パスワード誤り）と同一にしてはいけない。
    expect(result.error.message).not.toBe('メールアドレスまたはパスワードが正しくありません');
    expect(result.error.message).not.toContain('ECONNREFUSED');
    expect(result.error.message).not.toContain('5432');
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(expect.any(String), injected);
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.redirect).not.toHaveBeenCalled();
  });
});

// createSession() は AUTH_SECRET 未設定時などに例外を投げる（src/lib/session.ts の getSecret()）。
// Server Action は例外を投げず統一結果型を返す規約なので、セッション生成の失敗も
// ActionResult の失敗に変換しなければならない。redirect() は NEXT_REDIRECT 例外を投げるため
// 捕捉範囲の外にあり、セッション生成が失敗した時点で redirect は呼ばれてはいけない。
describe('createSession の失敗は ActionResult の失敗として返す', () => {
  const AUTH_SECRET_MISSING_MESSAGE =
    'AUTH_SECRET 環境変数が未設定のため、セッションの署名・検証ができません';

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // 前のテストの mockRejectedValue が残らないよう正常系に戻しておく。
    h.createSession.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('registerAction: createSession が reject されると汎用メッセージを返し redirect を呼ばない', async () => {
    const injected = new Error(AUTH_SECRET_MISSING_MESSAGE);
    h.createSession.mockRejectedValue(injected);

    const result = await registerAction({
      email: 'sessionfail@example.com',
      password: 'password123',
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).toBe(UNEXPECTED_ERROR_MESSAGE);
    // 環境変数名など内部情報をクライアントへ返さない。
    expect(result.error.message).not.toMatch(/AUTH_SECRET/);
    // ユーザー作成は完了した後に失敗する。生エラーはサーバーログへ出す。
    expect(h.userCreate).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(expect.any(String), injected);
    expect(h.createSession).toHaveBeenCalledTimes(1);
    expect(h.redirect).not.toHaveBeenCalled();
  });

  it('loginAction: createSession が reject されると認証失敗の文言ではなく汎用メッセージを返し redirect を呼ばない', async () => {
    const hash = await bcrypt.hash('password123', 4);
    state.users.push(newUserRow({ id: 20, email: 'erin@example.com', passwordHash: hash }));
    const injected = new Error(AUTH_SECRET_MISSING_MESSAGE);
    h.createSession.mockRejectedValue(injected);

    const result = await loginAction({ email: 'erin@example.com', password: 'password123' });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).toBe(UNEXPECTED_ERROR_MESSAGE);
    expect(result.error.message).not.toMatch(/AUTH_SECRET/);
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(expect.any(String), injected);
    expect(h.createSession).toHaveBeenCalledTimes(1);
    expect(h.redirect).not.toHaveBeenCalled();
  });

  it('正常系は createSession の完了後に redirect("/") される（順序を壊さない）', async () => {
    const error = await captureError(() =>
      registerAction({ email: 'order@example.com', password: 'password123' }),
    );

    expectRedirectPropagated(error);
    const [sessionCallOrder] = h.createSession.mock.invocationCallOrder;
    const [redirectCallOrder] = h.redirect.mock.invocationCallOrder;
    if (sessionCallOrder === undefined || redirectCallOrder === undefined) {
      throw new Error('createSession / redirect が呼ばれていません');
    }
    expect(redirectCallOrder).toBeGreaterThan(sessionCallOrder);
  });
});
