import { createHmac } from 'crypto';

import { SqlQueryError } from '@prisma/orm-family-sql/errors';
import bcrypt from 'bcryptjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UNEXPECTED_ERROR_MESSAGE } from '../../../lib/actionError';
import { newVerificationToken } from '../../../lib/emailVerification';
// 生成物 contract.d.ts のモデル型から導出する（実行時 import は発生しない）。
import type { Models } from '../../../prisma/contract.d.js';

type UserRow = Omit<Models.public_User, 'notes' | 'tags' | 'verifications'>;
type VerificationRow = Omit<Models.public_EmailVerification, 'author'>;

/** User.create に渡された引数。 */
type CreateUserArg = Pick<Models.public_User, 'email' | 'passwordHash' | 'name'>;
/** EmailVerification.create に渡された引数（expiresAt の妥当性検証にも使う）。 */
type CreateVerificationArg = Pick<
  Models.public_EmailVerification,
  'authorId' | 'tokenHash' | 'expiresAt'
>;

/** User.where に渡りうる条件（メール検索と id + emailVerifiedAt 条件の両方を表現）。 */
type UserWhereArg = Partial<{ email: string; id: number; emailVerifiedAt: Date | null }>;
type UserUpdateArg = Partial<{ passwordHash: string; name: string | null; emailVerifiedAt: Date }>;
type VerificationWhereArg = Partial<{
  authorId: number;
  tokenHash: string;
  id: number;
  consumedAt: Date | null;
}>;
type VerificationUpdateArg = Partial<{ consumedAt: Date }>;

/** AuthAttempt 行（append-only のレート制限カウンタ）。 */
type AuthAttemptRow = { id: number; keyHash: string; createdAt: Date };
type AuthAttemptWhereArg = { keyHash: string };
/**
 * フェイクが解釈する where 述語。本物の ORM は `where({...}).where((a) => ...)` の連結を
 * AND するので、フェイクも述語を累積して AND 評価する（DB の WHERE と同じ意味）。
 */
type AuthAttemptPredicate =
  | { readonly field: 'keyHash'; readonly op: 'eq'; readonly value: string }
  | { readonly field: 'createdAt'; readonly op: 'gte'; readonly value: Date };
/** 本物の ORM フィールドプロキシの最小フェイク（述語データを作るだけ）。 */
type AuthAttemptAccessor = {
  readonly keyHash: { eq: (value: string) => AuthAttemptPredicate };
  readonly createdAt: { gte: (value: Date) => AuthAttemptPredicate };
};
/** `aggregate((a) => ({ ...count... }))` の投影。キー名は呼び出し側に従う。 */
type AuthAttemptAggregate = <Projection extends Record<string, number>>(
  spec: (aggregate: { count: () => number }) => Projection,
) => Promise<Projection>;
type AuthAttemptCollection = {
  where: (
    filter: (accessor: AuthAttemptAccessor) => AuthAttemptPredicate,
  ) => { aggregate: AuthAttemptAggregate };
  aggregate: AuthAttemptAggregate;
};

interface State {
  users: UserRow[];
  verifications: VerificationRow[];
  attempts: AuthAttemptRow[];
}

const state: State = { users: [], verifications: [], attempts: [] };

// redirect は Next.js では NEXT_REDIRECT 例外を投げる。sentinel 例外を投げることで
// 「redirect が呼ばれたこと」を検出し、かつ呼び出し側が try/catch で例外を
// 握りつぶしていないことを証明する。
const REDIRECT_SENTINEL = 'NEXT_REDIRECT_SENTINEL';

const h = vi.hoisted(() => ({
  userWhere: vi.fn<
    (criteria: UserWhereArg) => {
      first: () => Promise<UserRow | null>;
      update: (set: UserUpdateArg) => Promise<UserRow | null>;
      delete: () => Promise<UserRow | null>;
    }
  >(),
  userCreate: vi.fn<(input: CreateUserArg) => Promise<UserRow>>(),
  userUpdate: vi.fn<(criteria: UserWhereArg, set: UserUpdateArg) => Promise<UserRow | null>>(),
  userDelete: vi.fn<(criteria: UserWhereArg) => Promise<UserRow | null>>(),
  verificationWhere: vi.fn<
    (criteria: VerificationWhereArg) => {
      first: () => Promise<VerificationRow | null>;
      update: (set: VerificationUpdateArg) => Promise<VerificationRow | null>;
      updateAll: (set: VerificationUpdateArg) => Promise<VerificationRow[]>;
    }
  >(),
  verificationCreate: vi.fn<(input: CreateVerificationArg) => Promise<VerificationRow>>(),
  verificationUpdate: vi.fn<
    (criteria: VerificationWhereArg, set: VerificationUpdateArg) => Promise<VerificationRow | null>
  >(),
  verificationUpdateAll: vi.fn<
    (criteria: VerificationWhereArg, set: VerificationUpdateArg) => Promise<VerificationRow[]>
  >(),
  authAttemptCreate: vi.fn<(input: { keyHash: string }) => Promise<AuthAttemptRow>>(),
  authAttemptWhere: vi.fn<(criteria: AuthAttemptWhereArg) => AuthAttemptCollection>(),
  authAttemptRange: vi.fn<(predicate: AuthAttemptPredicate) => void>(),
  sendVerificationEmail: vi.fn<(args: { email: string; token: string }) => Promise<void>>(),
  sendExistingAccountNotice: vi.fn<(args: { email: string }) => Promise<void>>(),
  sendEmail: vi.fn<(message: { to: string; subject: string; text: string }) => Promise<void>>(),
  createSession: vi.fn<(user: { userId: number; email: string }) => Promise<void>>(),
  deleteSession: vi.fn<() => Promise<void>>(),
  redirect: vi.fn<(url: string) => never>(),
  headers: vi.fn<() => Promise<Headers>>(),
}));

// clientIp.ts が読む next/headers。登録レート制限は x-forwarded-for の中身でバケットを
// 変えるので、テスト側から Headers を丸ごと差し替えられるようにしておく（session.test.ts
// の cookies と同じ差し込み方）。既定は「ヘッダ無し」＝ unknown バケット。
vi.mock('next/headers', () => ({
  headers: h.headers,
}));

vi.mock('../../../lib/prisma', () => ({
  db: {
    orm: {
      public: {
        User: { where: h.userWhere, create: h.userCreate },
        EmailVerification: { where: h.verificationWhere, create: h.verificationCreate },
        AuthAttempt: { where: h.authAttemptWhere, create: h.authAttemptCreate },
      },
    },
  },
}));

// テストからネットワーク（SMTP）へ出ないよう、メールは 2 層で止める。
// 文面を組み立てる authEmails をモックし、万一 email.ts へ到達しても sendEmail を張った
// モックが受け止める（実際の import は authEmails で止まる）。
vi.mock('../../../lib/authEmails', () => ({
  sendVerificationEmail: h.sendVerificationEmail,
  sendExistingAccountNotice: h.sendExistingAccountNotice,
}));

vi.mock('../../../lib/email', () => ({
  sendEmail: h.sendEmail,
}));

vi.mock('../../../lib/session', () => ({
  SESSION_COOKIE_NAME: 'notes_session',
  createSession: h.createSession,
  deleteSession: h.deleteSession,
}));

vi.mock('next/navigation', () => ({
  redirect: h.redirect,
}));

import {
  loginAction,
  logoutAction,
  registerAction,
  resendVerificationAction,
  verifyEmailAction,
} from '../authActions';

let clock = 100;

function newUserRow(
  overrides: Partial<UserRow> & Pick<UserRow, 'id' | 'email' | 'passwordHash'>,
): UserRow {
  return {
    name: null,
    emailVerifiedAt: null,
    // 「いま作られた行」。72 時間ルールの追加で、既定値を過去の日付にすると
    // 全ての fixture が無自覚に期限切れ分岐を走ってしまう（期限切れは明示的に
    // createdAt を渡して表現する）。
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function newVerificationRow(
  overrides: Partial<VerificationRow> &
    Pick<VerificationRow, 'id' | 'authorId' | 'tokenHash'>,
): VerificationRow {
  return {
    consumedAt: null,
    expiresAt: new Date('2999-01-01T00:00:00Z'),
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

/** 「本物の 23505」を再現する（PR-1 スパイクで new + options 注入が有効と確認済み）。 */
function uniqueKeyError(email: string): Error {
  return new SqlQueryError(
    `duplicate key value violates unique constraint "User_email_key"  Detail: Key (email)=(${email}) already exists.`,
    { sqlState: '23505', constraint: 'User_email_key' },
  );
}

function matchUser(user: UserRow, criteria: UserWhereArg): boolean {
  if (criteria.email !== undefined && user.email !== criteria.email) return false;
  if (criteria.id !== undefined && user.id !== criteria.id) return false;
  // emailVerifiedAt は null が有効な条件値なので undefined チェックではなく in で見る。
  if ('emailVerifiedAt' in criteria && user.emailVerifiedAt !== criteria.emailVerifiedAt) {
    return false;
  }
  return true;
}

function matchVerification(row: VerificationRow, criteria: VerificationWhereArg): boolean {
  if (criteria.id !== undefined && row.id !== criteria.id) return false;
  if (criteria.authorId !== undefined && row.authorId !== criteria.authorId) return false;
  if (criteria.tokenHash !== undefined && row.tokenHash !== criteria.tokenHash) return false;
  if ('consumedAt' in criteria && row.consumedAt !== criteria.consumedAt) {
    return false;
  }
  return true;
}

function matchAuthAttempt(row: AuthAttemptRow, predicate: AuthAttemptPredicate): boolean {
  switch (predicate.field) {
    case 'keyHash':
      return row.keyHash === predicate.value;
    case 'createdAt':
      return row.createdAt.getTime() >= predicate.value.getTime();
  }
}

// 本物の ORM フィールドプロキシの最小フェイク。述語データを作るだけで、
// 評価（= DB の WHERE）は matchAuthAttempt が行う。
const authAttemptAccessor: AuthAttemptAccessor = {
  keyHash: { eq: (value: string) => ({ field: 'keyHash', op: 'eq', value }) },
  createdAt: { gte: (value: Date) => ({ field: 'createdAt', op: 'gte', value }) },
};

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

/** モックの最初の呼び出し引数を型安全に取り出す。未呼び出しなら失敗させる。 */
function firstCall<const T extends readonly unknown[]>(fn: {
  mock: { calls: readonly T[] };
}): T {
  const call = fn.mock.calls[0];
  if (call === undefined) {
    throw new Error('モック関数が呼ばれていません');
  }
  return call;
}

const TEST_AUTH_SECRET = 'unit-test-auth-secret';

// レート制限キーの導出規約（HMAC-SHA256(key = AUTH_SECRET, msg = スコープ文字列)）を
// テスト側で 1 箇所に書いておく。fixture が数えるカウンタと本実装が読むカウンタが
// 同じキーでなければならないため、導出を偽ると全レート制限テストが落ちる。
// スコープは `ip:<バケット>` / `mail:<正規化メール>` のようにドメイン接頭辞を付ける
// （IP 用のカウンタとメールボックス用のカウンタが同じ行を共有しないための領域分離）。
function attemptKeyHash(scope: string): string {
  return createHmac('sha256', TEST_AUTH_SECRET).update(scope, 'utf8').digest('hex');
}

/** User.create の最初の呼び出し引数を型安全に取り出す。未呼び出しなら失敗させる。 */
function firstCreateCall(): CreateUserArg {
  return firstCall(h.userCreate)[0];
}

/** beforeEach と同型性のテスト途中（clearAllMocks 後）の両方で既定挙動を復元する。 */
function applyDefaultMockBehaviour(): void {
  h.userWhere.mockImplementation((criteria: UserWhereArg) => ({
    first: vi.fn(async () => state.users.find((user) => matchUser(user, criteria)) ?? null),
    update: vi.fn(async (set: UserUpdateArg) => h.userUpdate(criteria, set)),
    delete: vi.fn(async () => h.userDelete(criteria)),
  }));
  h.userCreate.mockImplementation(async (input: CreateUserArg) => {
    clock += 1;
    const row: UserRow = {
      id: clock,
      email: input.email,
      passwordHash: input.passwordHash,
      name: input.name,
      emailVerifiedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    state.users.push(row);
    return row;
  });
  h.userUpdate.mockImplementation(async (criteria: UserWhereArg, set: UserUpdateArg) => {
    const user = state.users.find((candidate) => matchUser(candidate, criteria)) ?? null;
    if (user === null) {
      return null;
    }
    Object.assign(user, set);
    return user;
  });
  h.verificationWhere.mockImplementation((criteria: VerificationWhereArg) => ({
    first: vi.fn(
      async () => state.verifications.find((row) => matchVerification(row, criteria)) ?? null,
    ),
    update: vi.fn(async (set: VerificationUpdateArg) => h.verificationUpdate(criteria, set)),
    updateAll: vi.fn(async (set: VerificationUpdateArg) => h.verificationUpdateAll(criteria, set)),
  }));
  h.verificationCreate.mockImplementation(async (input: CreateVerificationArg) => {
    clock += 1;
    const row: VerificationRow = {
      id: clock,
      authorId: input.authorId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      consumedAt: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    };
    state.verifications.push(row);
    return row;
  });
  h.verificationUpdate.mockImplementation(
    async (criteria: VerificationWhereArg, set: VerificationUpdateArg) => {
      const row =
        state.verifications.find((candidate) => matchVerification(candidate, criteria)) ?? null;
      if (row === null) {
        return null;
      }
      Object.assign(row, set);
      return row;
    },
  );
  h.verificationUpdateAll.mockImplementation(
    async (criteria: VerificationWhereArg, set: VerificationUpdateArg) => {
      const rows = state.verifications.filter((candidate) =>
        matchVerification(candidate, criteria),
      );
      for (const row of rows) {
        Object.assign(row, set);
      }
      return rows;
    },
  );
  h.userDelete.mockImplementation(async (criteria: UserWhereArg) => {
    const index = state.users.findIndex((candidate) => matchUser(candidate, criteria));
    if (index === -1) {
      return null;
    }
    const [removed] = state.users.splice(index, 1);
    if (removed === undefined) {
      return null;
    }
    // ON DELETE Cascade: User 行が消えればその EmailVerification も消える。
    state.verifications = state.verifications.filter((row) => row.authorId !== removed.id);
    return removed;
  });
  h.authAttemptCreate.mockImplementation(async (input: { keyHash: string }) => {
    clock += 1;
    const row: AuthAttemptRow = { id: clock, keyHash: input.keyHash, createdAt: new Date() };
    state.attempts.push(row);
    return row;
  });
  h.authAttemptWhere.mockImplementation((criteria: AuthAttemptWhereArg) => {
    const predicates: AuthAttemptPredicate[] = [
      { field: 'keyHash', op: 'eq', value: criteria.keyHash },
    ];
    const aggregate: AuthAttemptAggregate = async (spec) =>
      spec({
        count: () =>
          state.attempts.filter((row) => predicates.every((p) => matchAuthAttempt(row, p))).length,
      });
    return {
      where: vi.fn((filter: (accessor: AuthAttemptAccessor) => AuthAttemptPredicate) => {
        const predicate = filter(authAttemptAccessor);
        predicates.push(predicate);
        h.authAttemptRange(predicate);
        return { aggregate };
      }),
      aggregate,
    };
  });
  h.sendVerificationEmail.mockResolvedValue(undefined);
  h.sendExistingAccountNotice.mockResolvedValue(undefined);
  h.sendEmail.mockResolvedValue(undefined);
  h.createSession.mockResolvedValue(undefined);
  // 既定は「プロキシヘッダ無し」。unknown バケットに倒れるので、個々のテストが
  // setRequestHeaders() で上書きするまで全員ぶんの試行が 1 バケットに数えられる。
  h.headers.mockResolvedValue(new Headers());
  // Next.js の redirect は例外を投げる。sentinel を投げて呼び出しを検出する。
  h.redirect.mockImplementation(() => {
    throw new Error(REDIRECT_SENTINEL);
  });
}

/** リクエストヘッダを差し替える（x-forwarded-for / x-real-ip の解決順を検証するため）。 */
function setRequestHeaders(init: HeadersInit): void {
  h.headers.mockResolvedValue(new Headers(init));
}

/** 数えさせたいキーの試行行を敷く（scope は `ip:<バケット>` / `mail:<正規化メール>`）。 */
function seedAttempts(scope: string, minutesAgoList: number[]): void {
  const keyHash = attemptKeyHash(scope);
  minutesAgoList.forEach((minutesAgo, index) => {
    state.attempts.push({
      id: 7000 + index,
      keyHash,
      createdAt: new Date(Date.now() - minutesAgo * 60 * 1000),
    });
  });
}

/** AuthAttempt.create に渡された keyHash 一覧（挿入順）。 */
function insertedKeyHashes(): string[] {
  return h.authAttemptCreate.mock.calls.map((call) => call[0].keyHash);
}

beforeEach(() => {
  vi.clearAllMocks();
  // 登録も再送もレート制限キーに AUTH_SECRET を使う。全体で stub しておき、
  // 「未設定なら汎用失敗」の経路だけ個別に '' へ差し替える。
  vi.stubEnv('AUTH_SECRET', TEST_AUTH_SECRET);
  state.users = [];
  state.verifications = [];
  state.attempts = [];
  clock = 100;
  applyDefaultMockBehaviour();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('registerAction', () => {
  it('新規登録: User.create（emailVerifiedAt 渡し忘れなし）→ sendVerificationEmail 1 回、createSession / redirect 不使用で成功応答', async () => {
    const password = 'password123';

    const result = await registerAction({
      email: '  Alice@Example.COM  ',
      password,
      name: '  Alice  ',
    });

    expect(result).toEqual({ ok: true, data: undefined });

    // create に渡すのは email / passwordHash / name のみ（emailVerifiedAt は DB 側で NULL）。
    expect(Object.keys(firstCreateCall()).sort()).toEqual(['email', 'name', 'passwordHash']);
    const arg = firstCreateCall();
    expect(arg.email).toBe('alice@example.com');
    expect(arg.name).toBe('Alice');
    expect(await bcrypt.compare(password, arg.passwordHash)).toBe(true);

    const created = state.users[0];
    if (created === undefined) {
      throw new Error('ユーザーが作成されていません');
    }
    expect(created.emailVerifiedAt).toBeNull();

    // 確認メールが 1 回、トークン付きで送られる。
    expect(h.sendVerificationEmail).toHaveBeenCalledTimes(1);
    const mail = firstCall(h.sendVerificationEmail)[0];
    expect(mail.email).toBe('alice@example.com');
    expect(mail.token.length).toBeGreaterThan(0);

    // DB に載るのは SHA-256 ダイジェストのみ。平文トークンは保存しない。
    const stored = state.verifications[0];
    if (stored === undefined) {
      throw new Error('確認トークンが作られていません');
    }
    expect(stored.tokenHash).not.toBe(mail.token);
    expect(stored.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.authorId).toBe(created.id);
    expect(stored.consumedAt).toBeNull();
    // 有効期限は約 24 時間。
    const ttlHours = (stored.expiresAt.getTime() - Date.now()) / 3_600_000;
    expect(ttlHours).toBeGreaterThan(23.9);
    expect(ttlHours).toBeLessThanOrEqual(24.1);

    // セッション発行も redirect もしない（メール確認完了後のログインでセッションを出す）。
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.redirect).not.toHaveBeenCalled();
  });

  it('確認済みアドレス既存: 23505 → DB 更新なし・sendExistingAccountNotice のみ・sendVerificationEmail なし、応答は新規登録と同一', async () => {
    state.users.push(
      newUserRow({
        id: 1,
        email: 'taken@example.com',
        passwordHash: 'hash',
        emailVerifiedAt: new Date('2026-01-05T00:00:00Z'),
      }),
    );
    h.userCreate.mockRejectedValueOnce(uniqueKeyError('taken@example.com'));

    const result = await registerAction({
      email: 'Taken@Example.com',
      password: 'password123',
    });

    expect(result).toEqual({ ok: true, data: undefined });

    expect(h.userUpdate).not.toHaveBeenCalled();
    expect(h.verificationUpdate).not.toHaveBeenCalled();
    expect(h.verificationUpdateAll).not.toHaveBeenCalled();
    expect(h.verificationCreate).not.toHaveBeenCalled();
    expect(state.users[0]?.emailVerifiedAt).toEqual(new Date('2026-01-05T00:00:00Z'));

    expect(h.sendExistingAccountNotice).toHaveBeenCalledTimes(1);
    expect(h.sendExistingAccountNotice).toHaveBeenCalledWith({ email: 'taken@example.com' });
    expect(h.sendVerificationEmail).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.redirect).not.toHaveBeenCalled();
  });

  it('未確認アドレス既存（乗り取り）: 23505 → where({ id, emailVerifiedAt: null }) で更新・旧トークン無効化・新トークン送信、応答は新規登録と同一', async () => {
    state.users.push(newUserRow({ id: 42, email: 'ghost@example.com', passwordHash: 'old-hash' }));
    state.verifications.push(
      newVerificationRow({ id: 7, authorId: 42, tokenHash: 'stale-token-hash' }),
    );
    h.userCreate.mockRejectedValueOnce(uniqueKeyError('ghost@example.com'));

    const password = 'newpassword123';
    const result = await registerAction({
      email: 'ghost@example.com',
      password,
      name: 'Ghost',
    });

    expect(result).toEqual({ ok: true, data: undefined });

    // 呼び出し条件そのものを固定: 未確認行だけを更新対象にする。
    expect(h.userUpdate).toHaveBeenCalledTimes(1);
    const [updateCriteria, updateSet] = firstCall(h.userUpdate);
    expect(updateCriteria).toEqual({ id: 42, emailVerifiedAt: null });
    expect(updateSet.name).toBe('Ghost');
    expect(await bcrypt.compare(password, updateSet.passwordHash ?? '')).toBe(true);

    // 旧トークン（未消費分）を無効化してから新トークンを作る。
    expect(h.verificationUpdateAll).toHaveBeenCalledWith(
      { authorId: 42, consumedAt: null },
      { consumedAt: expect.any(Date) },
    );
    expect(state.verifications[0]?.consumedAt).toBeInstanceOf(Date);

    expect(h.verificationCreate).toHaveBeenCalledTimes(1);
    expect(firstCall(h.verificationCreate)[0].authorId).toBe(42);

    expect(h.sendVerificationEmail).toHaveBeenCalledTimes(1);
    expect(h.sendVerificationEmail).toHaveBeenCalledWith({
      email: 'ghost@example.com',
      token: expect.any(String),
    });
    expect(h.sendExistingAccountNotice).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.redirect).not.toHaveBeenCalled();
  });

  it('未確認行が 72 時間超（期限切れ）: 条件付き削除 → create を 1 回だけ再試行 → 新規登録として完結し、応答は他経路と同一', async () => {
    state.users.push(
      newUserRow({
        id: 400,
        email: 'stale@example.com',
        passwordHash: 'old-hash',
        createdAt: new Date(Date.now() - 73 * 60 * 60 * 1000),
      }),
    );
    state.verifications.push(
      newVerificationRow({ id: 401, authorId: 400, tokenHash: 'stale-token-hash' }),
    );
    h.userCreate.mockRejectedValueOnce(uniqueKeyError('stale@example.com'));

    const password = 'newpassword123';
    const result = await registerAction({
      email: 'stale@example.com',
      password,
      name: 'Stale',
    });

    expect(result).toEqual({ ok: true, data: undefined });

    // 削除は「未確認だけ」の条件付き（確認済み行を踏まない）。
    expect(h.userDelete).toHaveBeenCalledTimes(1);
    expect(firstCall(h.userDelete)[0]).toEqual({ id: 400, emailVerifiedAt: null });
    expect(state.users.map((user) => user.id)).not.toContain(400);

    // 乗り取り（更新）ではなく、作り直し。再試行は 1 回だけ。
    expect(h.userUpdate).not.toHaveBeenCalled();
    expect(h.userCreate).toHaveBeenCalledTimes(2);
    const retry = h.userCreate.mock.calls[1]?.[0];
    if (retry === undefined) {
      throw new Error('create の再試行が起きていません');
    }
    expect(retry.email).toBe('stale@example.com');
    expect(retry.name).toBe('Stale');
    expect(await bcrypt.compare(password, retry.passwordHash)).toBe(true);

    // 旧行のトークンは cascade で消え、新 id へ 1 件だけ作る（旧行の updateAll は走らない）。
    expect(h.verificationUpdateAll).not.toHaveBeenCalled();
    const recreated = state.users[0];
    expect(state.users).toHaveLength(1);
    expect(recreated?.emailVerifiedAt).toBeNull();
    expect(h.verificationCreate).toHaveBeenCalledTimes(1);
    expect(firstCall(h.verificationCreate)[0].authorId).toBe(recreated?.id);
    expect(state.verifications).toHaveLength(1);

    expect(h.sendVerificationEmail).toHaveBeenCalledTimes(1);
    expect(h.sendExistingAccountNotice).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.redirect).not.toHaveBeenCalled();
  });

  it('23505 以外の reject（sqlState 23503）: 汎用メッセージを返し制約名・生情報を漏らさず、行 lookup もメール送信も起きない', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.userCreate.mockRejectedValueOnce(
      new SqlQueryError('violates foreign key constraint "User_notes_fkey"', {
        sqlState: '23503',
        constraint: 'User_notes_fkey',
      }),
    );

    const result = await registerAction({ email: 'fkfail@example.com', password: 'password123' });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).toBe(UNEXPECTED_ERROR_MESSAGE);
    expect(result.error.message).not.toContain('23503');
    expect(result.error.message).not.toContain('User_notes_fkey');
    // 23505 でなければ重複として扱わない: 行 lookup もメール送信もしない。
    expect(h.userWhere).not.toHaveBeenCalled();
    expect(h.sendVerificationEmail).not.toHaveBeenCalled();
    expect(h.sendExistingAccountNotice).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.redirect).not.toHaveBeenCalled();
    // 生エラーはサーバーログへ（呼び出し 1 件）。
    expect(errorSpy).toHaveBeenCalledTimes(1);
    errorSpy.mockRestore();
  });

  it('メール送信が reject: 応答は成功のまま、相関 ID 付き JSON を console.error 1 件（メールは出さない）、redirect なし', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.sendVerificationEmail.mockRejectedValueOnce(new Error('SMTP connection refused'));

    const result = await registerAction({ email: 'mailfail@example.com', password: 'password123' });

    // メール送信の成否は応答に出さない（応答差分からの存在列挙を防ぐ）。
    expect(result).toEqual({ ok: true, data: undefined });

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const [logged] = firstCall(errorSpy);
    expect(typeof logged).toBe('string');
    const loggedText = String(logged);
    // メールアドレスはログに出さない。
    expect(loggedText).not.toContain('mailfail@example.com');
    const parsed: unknown = JSON.parse(loggedText);
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      !('event' in parsed) ||
      !('correlationId' in parsed) ||
      !('userId' in parsed)
    ) {
      throw new Error('ログが JSON オブジェクトではありません');
    }
    // JSON 文字列なのでフィールド順は保証される。
    expect(loggedText).toMatch(/^\{"event":"verification_email_failed","correlationId":/);
    expect(parsed.event).toBe('verification_email_failed');
    expect(parsed.correlationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(parsed.userId).toBe(state.users[0]?.id);
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.redirect).not.toHaveBeenCalled();
    errorSpy.mockRestore();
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
    expect(h.sendVerificationEmail).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('name が空白のみの場合は null として保存する', async () => {
    await registerAction({ email: 'n@e.co', password: 'password123', name: '   ' });

    expect(firstCreateCall().name).toBeNull();
  });
});

describe('応答の同型性（受け入れ条件の核心）', () => {
  it('新規 / 確認済み既存 / 未確認既存 / メール送信失敗の 4 経路で返す ActionResult が完全一致する', async () => {
    const password = 'password123';

    // 経路 1: 新規作成。
    const fresh = await registerAction({ email: 'iso-new@example.com', password });

    // 経路 2: 確認済みアドレス既存（23505）。
    vi.clearAllMocks();
    applyDefaultMockBehaviour();
    h.userCreate.mockRejectedValueOnce(uniqueKeyError('iso-verified@example.com'));
    state.users.push(
      newUserRow({
        id: 201,
        email: 'iso-verified@example.com',
        passwordHash: 'hash',
        emailVerifiedAt: new Date('2026-01-05T00:00:00Z'),
      }),
    );
    const verifiedExisting = await registerAction({
      email: 'iso-verified@example.com',
      password,
    });

    // 経路 3: 未確認アドレス既存（乗り取り）。
    vi.clearAllMocks();
    applyDefaultMockBehaviour();
    h.userCreate.mockRejectedValueOnce(uniqueKeyError('iso-unverified@example.com'));
    state.users.push(
      newUserRow({ id: 202, email: 'iso-unverified@example.com', passwordHash: 'hash' }),
    );
    const unverifiedExisting = await registerAction({
      email: 'iso-unverified@example.com',
      password,
    });

    // 経路 4: メール送信失敗。
    vi.clearAllMocks();
    applyDefaultMockBehaviour();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.sendVerificationEmail.mockRejectedValueOnce(new Error('SMTP down'));
    const mailFailed = await registerAction({ email: 'iso-mailfail@example.com', password });
    errorSpy.mockRestore();

    expect(fresh).toEqual({ ok: true, data: undefined });
    expect(verifiedExisting).toEqual(fresh);
    expect(unverifiedExisting).toEqual(fresh);
    expect(mailFailed).toEqual(fresh);
  });
});

describe('loginAction', () => {
  it('パスワード一致で createSession と redirect("/") を呼ぶ', async () => {
    const hash = await bcrypt.hash('password123', 4);
    state.users.push(
      newUserRow({
        id: 10,
        email: 'bob@example.com',
        passwordHash: hash,
        emailVerifiedAt: new Date('2026-01-02T00:00:00Z'),
      }),
    );

    const error = await captureError(() =>
      loginAction({ email: 'bob@example.com', password: 'password123' }),
    );

    expectRedirectPropagated(error);
    expect(h.createSession).toHaveBeenCalledWith({ userId: 10, email: 'bob@example.com' });
    expect(h.redirect).toHaveBeenCalledWith('/');
  });

  it('未知メールとパスワード誤りは同一の汎用メッセージを返す', async () => {
    const hash = await bcrypt.hash('password123', 4);
    state.users.push(
      newUserRow({
        id: 11,
        email: 'carol@example.com',
        passwordHash: hash,
        emailVerifiedAt: new Date('2026-01-02T00:00:00Z'),
      }),
    );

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

  it('未確認ユーザー（パスワード一致）: createSession を呼ばず汎用ログイン失敗。bcrypt.compare は確認判定より先に走る', async () => {
    const hash = await bcrypt.hash('password123', 4);
    // emailVerifiedAt: null（newUserRow の既定）のユーザー。
    state.users.push(
      newUserRow({ id: 30, email: 'unverified@example.com', passwordHash: hash }),
    );
    const compareSpy = vi.spyOn(bcrypt, 'compare');

    const result = await loginAction({ email: 'unverified@example.com', password: 'password123' });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    // 新規メッセージを作らず、既存の汎用ログイン失敗と同一にする。
    expect(result.error.message).toBe('メールアドレスまたはパスワードが正しくありません');
    // compare が 1 回呼ばれた（＝検証済みチェックが compare より前に応答を返していない）
    // ことが順序の証明。先に確認判定をしていたら compare は呼ばれない。
    expect(compareSpy).toHaveBeenCalledTimes(1);
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.redirect).not.toHaveBeenCalled();
    compareSpy.mockRestore();
  });
});

describe('verifyEmailAction', () => {
  function formWithToken(token: string | null): FormData {
    const formData = new FormData();
    if (token !== null) {
      formData.set('token', token);
    }
    return formData;
  }

  it('有効トークン: consumedAt と emailVerifiedAt（条件付き）へ現在時刻を入れ /login?verification=verified へ redirect、createSession は呼ばない', async () => {
    const { token, tokenHash } = newVerificationToken();
    state.users.push(newUserRow({ id: 50, email: 'verify@example.com', passwordHash: 'hash' }));
    state.verifications.push(
      newVerificationRow({
        id: 11,
        authorId: 50,
        tokenHash,
        expiresAt: new Date(Date.now() + 3_600_000),
      }),
    );

    const error = await captureError(() => verifyEmailAction(formWithToken(token)));

    expectRedirectPropagated(error);
    expect(h.redirect).toHaveBeenCalledTimes(1);
    expect(h.redirect).toHaveBeenCalledWith('/login?verification=verified');

    // ユーザー更新は未確認行だけの条件付き（再確認・競合を同じ invalid に寄せる根拠）。
    expect(h.userUpdate).toHaveBeenCalledTimes(1);
    const [userCriteria, userSet] = firstCall(h.userUpdate);
    expect(userCriteria).toEqual({ id: 50, emailVerifiedAt: null });
    expect(userSet.emailVerifiedAt).toBeInstanceOf(Date);
    expect(state.users[0]?.emailVerifiedAt).toBeInstanceOf(Date);

    // トークンは単一使用: consumedAt を入れる（未消費行だけの条件付き）。
    expect(h.verificationUpdate).toHaveBeenCalledTimes(1);
    const [tokenCriteria, tokenSet] = firstCall(h.verificationUpdate);
    expect(tokenCriteria).toEqual({ id: 11, consumedAt: null });
    expect(tokenSet.consumedAt).toBeInstanceOf(Date);
    expect(state.verifications[0]?.consumedAt).toBeInstanceOf(Date);

    // セッションは発行しない（確認後はユーザーが自分でログインする）。
    expect(h.createSession).not.toHaveBeenCalled();
    // 平文トークンをリダイレクト先 URL に再載載しない。
    expect(h.redirect.mock.calls.flat().join()).not.toContain(token);
  });

  it('トークン無し・見つからない・期限切れ・消費済みのすべてを同一の /login?verification=invalid に寄せ、DB 更新を入れない', async () => {
    const expired = newVerificationToken();
    state.verifications.push(
      newVerificationRow({
        id: 12,
        authorId: 50,
        tokenHash: expired.tokenHash,
        expiresAt: new Date(Date.now() - 60_000),
      }),
    );
    const consumed = newVerificationToken();
    state.verifications.push(
      newVerificationRow({
        id: 13,
        authorId: 50,
        tokenHash: consumed.tokenHash,
        expiresAt: new Date(Date.now() + 3_600_000),
        consumedAt: new Date(Date.now() - 1_000),
      }),
    );

    const missing = await captureError(() => verifyEmailAction(formWithToken(null)));
    expectRedirectPropagated(missing);
    const notFound = await captureError(() => verifyEmailAction(formWithToken('never-issued')));
    expectRedirectPropagated(notFound);
    const expiredRun = await captureError(() => verifyEmailAction(formWithToken(expired.token)));
    expectRedirectPropagated(expiredRun);
    const consumedRun = await captureError(() => verifyEmailAction(formWithToken(consumed.token)));
    expectRedirectPropagated(consumedRun);

    // 4 種の redirect 先が完全一致（失敗理由を区別しない）。
    expect(h.redirect.mock.calls).toEqual([
      ['/login?verification=invalid'],
      ['/login?verification=invalid'],
      ['/login?verification=invalid'],
      ['/login?verification=invalid'],
    ]);
    // トークン無しは Zod で弾き、DB にも触れない。
    expect(h.verificationWhere).toHaveBeenCalledTimes(3);
    // いずれも DB 更新は走らない。
    expect(h.userUpdate).not.toHaveBeenCalled();
    expect(h.verificationUpdate).not.toHaveBeenCalled();
    expect(h.verificationUpdateAll).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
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
    expect(h.sendVerificationEmail).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.redirect).not.toHaveBeenCalled();
  });

  it('registerAction: ASCII 72 文字のパスワードは従来どおり受理される', async () => {
    const result = await registerAction({
      email: 'ascii72@example.com',
      password: 'A'.repeat(72),
    });

    expect(result).toEqual({ ok: true, data: undefined });
    expect(h.userCreate).toHaveBeenCalledTimes(1);
  });

  it('registerAction: UTF-8 でちょうど 72 バイトのマルチバイトパスワードは受理される', async () => {
    const result = await registerAction({
      email: 'mb72@example.com',
      password: MULTIBYTE_72_BYTES,
    });

    expect(result).toEqual({ ok: true, data: undefined });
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

// 確認メール再送でも「メールに届いた者がそのアドレスの所有者」を保つための検証。
// 未知メール / 確認済み / 未確認 / 期限切れ削除 / レート制限超過のいずれもが同一応答で、
// 応答からアカウントの有無・確認状態・レート制限状態を推測できないことを見る。
describe('resendVerificationAction', () => {
  beforeEach(() => {
    vi.stubEnv('AUTH_SECRET', TEST_AUTH_SECRET);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function resendForm(email: string | null): FormData {
    const formData = new FormData();
    if (email !== null) {
      formData.set('email', email);
    }
    return formData;
  }

  it('メール無し・形式不正はバリデーション失敗とし、AuthAttempt にも User にも触れない', async () => {
    const missing = await resendVerificationAction(resendForm(null));
    const invalid = await resendVerificationAction(resendForm('not-an-email'));

    for (const result of [missing, invalid]) {
      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error('expected failure result');
      }
      expect(result.error.fieldErrors?.['email']).toBeDefined();
    }

    expect(h.authAttemptCreate).not.toHaveBeenCalled();
    expect(h.authAttemptWhere).not.toHaveBeenCalled();
    expect(h.userWhere).not.toHaveBeenCalled();
    expect(h.verificationCreate).not.toHaveBeenCalled();
    expect(h.sendVerificationEmail).not.toHaveBeenCalled();
  });

  it('未知メール: 成功応答。トークン作成も送信もなく、AuthAttempt 挿入だけが残る', async () => {
    const result = await resendVerificationAction(resendForm('nobody-resend@example.com'));

    expect(result).toEqual({ ok: true, data: undefined });
    expect(h.authAttemptCreate).toHaveBeenCalledTimes(1);
    expect(h.verificationCreate).not.toHaveBeenCalled();
    expect(h.sendVerificationEmail).not.toHaveBeenCalled();
    expect(h.userDelete).not.toHaveBeenCalled();
  });

  it('確認済みメール: 成功応答。トークン作成も送信も削除もない', async () => {
    state.users.push(
      newUserRow({
        id: 300,
        email: 'verified-resend@example.com',
        passwordHash: 'hash',
        emailVerifiedAt: new Date(Date.now() - 60 * 60 * 1000),
      }),
    );

    const result = await resendVerificationAction(resendForm('verified-resend@example.com'));

    expect(result).toEqual({ ok: true, data: undefined });
    expect(h.authAttemptCreate).toHaveBeenCalledTimes(1);
    expect(h.verificationCreate).not.toHaveBeenCalled();
    expect(h.verificationUpdateAll).not.toHaveBeenCalled();
    expect(h.sendVerificationEmail).not.toHaveBeenCalled();
    expect(h.userDelete).not.toHaveBeenCalled();
  });

  it('未確認（72 時間以内）: 未消費トークンを全て消費し、新トークン 1 件を作って送信、削除しない', async () => {
    const userId = 310;
    state.users.push(
      newUserRow({
        id: userId,
        email: 'fresh-resend@example.com',
        passwordHash: 'hash',
        createdAt: new Date(Date.now() - 60 * 60 * 1000),
      }),
    );
    const consumedAt = new Date(Date.now() - 30 * 60 * 1000);
    state.verifications.push(
      newVerificationRow({ id: 60, authorId: userId, tokenHash: 'unconsumed-hash-1' }),
      newVerificationRow({ id: 61, authorId: userId, tokenHash: 'unconsumed-hash-2' }),
      newVerificationRow({ id: 62, authorId: userId, tokenHash: 'consumed-hash', consumedAt }),
    );

    const result = await resendVerificationAction(resendForm('fresh-resend@example.com'));

    expect(result).toEqual({ ok: true, data: undefined });

    // 未消費のだけを対象にする（条件そのものを固定）。
    expect(h.verificationUpdateAll).toHaveBeenCalledTimes(1);
    const [tokenCriteria, tokenSet] = firstCall(h.verificationUpdateAll);
    expect(tokenCriteria).toEqual({ authorId: userId, consumedAt: null });
    expect(tokenSet.consumedAt).toBeInstanceOf(Date);
    expect(state.verifications.find((row) => row.id === 60)?.consumedAt).toBeInstanceOf(Date);
    expect(state.verifications.find((row) => row.id === 61)?.consumedAt).toBeInstanceOf(Date);
    expect(state.verifications.find((row) => row.id === 62)?.consumedAt).toEqual(consumedAt);

    expect(h.verificationCreate).toHaveBeenCalledTimes(1);
    const issued = firstCall(h.verificationCreate)[0];
    expect(issued.authorId).toBe(userId);
    expect(issued.tokenHash).toMatch(/^[0-9a-f]{64}$/);

    expect(h.sendVerificationEmail).toHaveBeenCalledTimes(1);
    const mail = firstCall(h.sendVerificationEmail)[0];
    expect(mail.email).toBe('fresh-resend@example.com');
    expect(mail.token.length).toBeGreaterThan(0);
    expect(issued.tokenHash).not.toBe(mail.token);

    expect(h.userDelete).not.toHaveBeenCalled();
    expect(state.users).toHaveLength(1);
  });

  it('未確認（72 時間超）: 条件付き削除のみ。トークンも送信もなく、応答は成功', async () => {
    state.users.push(
      newUserRow({
        id: 320,
        email: 'expired-resend@example.com',
        passwordHash: 'hash',
        createdAt: new Date(Date.now() - 73 * 60 * 60 * 1000),
      }),
    );
    state.verifications.push(
      newVerificationRow({ id: 70, authorId: 320, tokenHash: 'expired-token-hash' }),
    );

    const result = await resendVerificationAction(resendForm('expired-resend@example.com'));

    expect(result).toEqual({ ok: true, data: undefined });

    // 削除は「未確認だけ」の条件付き。
    expect(h.userDelete).toHaveBeenCalledTimes(1);
    expect(firstCall(h.userDelete)[0]).toEqual({ id: 320, emailVerifiedAt: null });
    expect(state.users).toHaveLength(0);
    // cascade で追従した旧トークン以降、新規トークンは作らない・送らない。
    expect(state.verifications).toHaveLength(0);
    expect(h.verificationCreate).not.toHaveBeenCalled();
    expect(h.verificationUpdateAll).not.toHaveBeenCalled();
    expect(h.sendVerificationEmail).not.toHaveBeenCalled();
  });

  it('30 分ウィンドウ内の 4 回目: 挿入はするが送信しない。User 照会まで進まず成功応答', async () => {
    state.users.push(
      newUserRow({ id: 330, email: 'spammy@example.com', passwordHash: 'hash' }),
    );
    for (const minutesAgo of [1, 2, 3]) {
      state.attempts.push({
        id: 900 + minutesAgo,
        keyHash: attemptKeyHash('mail:spammy@example.com'),
        createdAt: new Date(Date.now() - minutesAgo * 60 * 1000),
      });
    }

    const result = await resendVerificationAction(resendForm('spammy@example.com'));

    expect(result).toEqual({ ok: true, data: undefined });
    // 4 件目の試行行自体は入る（カウンタは応答と無関係に必ず増える）。
    expect(h.authAttemptCreate).toHaveBeenCalledTimes(1);
    // ウィンドウ内 4 件 > 上限で送信止め。存在列挙を防ぎ、以降の DB ワークへ進まない。
    expect(h.userWhere).not.toHaveBeenCalled();
    expect(h.verificationCreate).not.toHaveBeenCalled();
    expect(h.sendVerificationEmail).not.toHaveBeenCalled();
  });

  it('4 件目でも最古がウィンドウ外なら送信する（ウィンドウは createdAt >= now-30 分の算術）', async () => {
    state.users.push(
      newUserRow({ id: 340, email: 'slowpoke@example.com', passwordHash: 'hash' }),
    );
    const keyHash = attemptKeyHash('mail:slowpoke@example.com');
    for (const minutesAgo of [31, 5, 6]) {
      state.attempts.push({
        id: 910 + minutesAgo,
        keyHash,
        createdAt: new Date(Date.now() - minutesAgo * 60 * 1000),
      });
    }

    const result = await resendVerificationAction(resendForm('slowpoke@example.com'));

    expect(result).toEqual({ ok: true, data: undefined });
    expect(h.authAttemptCreate).toHaveBeenCalledTimes(1);
    expect(h.verificationCreate).toHaveBeenCalledTimes(1);
    expect(h.sendVerificationEmail).toHaveBeenCalledTimes(1);

    // DB へ渡す範囲条件を固定（30 分より前の試行は数えない）。
    const range = firstCall(h.authAttemptRange)[0];
    expect(range).toEqual({
      field: 'createdAt',
      op: 'gte',
      value: expect.any(Date),
    });
    if (range.field !== 'createdAt') {
      throw new Error('範囲条件が createdAt ではありません');
    }
    const windowMinutes = (Date.now() - range.value.getTime()) / 60_000;
    expect(windowMinutes).toBeGreaterThan(29.5);
    expect(windowMinutes).toBeLessThan(30.5);
  });

  it('未知 / 確認済み / 未確認 / 期限切れ削除 / レート制限超過の 5 経路で返す ActionResult が完全一致する', async () => {
    const responses = [];

    // 経路 1: 未知メール。
    responses.push(await resendVerificationAction(resendForm('iso-unknown@example.com')));

    // 経路 2: 確認済み。
    vi.clearAllMocks();
    applyDefaultMockBehaviour();
    state.users = [];
    state.verifications = [];
    state.attempts = [];
    state.users.push(
      newUserRow({
        id: 350,
        email: 'iso-verified@example.com',
        passwordHash: 'hash',
        emailVerifiedAt: new Date(),
      }),
    );
    responses.push(await resendVerificationAction(resendForm('iso-verified@example.com')));

    // 経路 3: 未確認（送信される）。
    vi.clearAllMocks();
    applyDefaultMockBehaviour();
    state.users = [];
    state.verifications = [];
    state.attempts = [];
    state.users.push(
      newUserRow({ id: 351, email: 'iso-fresh@example.com', passwordHash: 'hash' }),
    );
    responses.push(await resendVerificationAction(resendForm('iso-fresh@example.com')));

    // 経路 4: 未確認だが 72 時間超（削除される）。
    vi.clearAllMocks();
    applyDefaultMockBehaviour();
    state.users = [];
    state.verifications = [];
    state.attempts = [];
    state.users.push(
      newUserRow({
        id: 352,
        email: 'iso-expired@example.com',
        passwordHash: 'hash',
        createdAt: new Date(Date.now() - 80 * 60 * 60 * 1000),
      }),
    );
    responses.push(await resendVerificationAction(resendForm('iso-expired@example.com')));

    // 経路 5: レート制限超過。
    vi.clearAllMocks();
    applyDefaultMockBehaviour();
    state.users = [];
    state.verifications = [];
    state.attempts = [];
    state.users.push(
      newUserRow({ id: 353, email: 'iso-spam@example.com', passwordHash: 'hash' }),
    );
    const spamKeyHash = attemptKeyHash('mail:iso-spam@example.com');
    for (const minutesAgo of [1, 2, 3]) {
      state.attempts.push({
        id: 920 + minutesAgo,
        keyHash: spamKeyHash,
        createdAt: new Date(Date.now() - minutesAgo * 60 * 1000),
      });
    }
    responses.push(await resendVerificationAction(resendForm('iso-spam@example.com')));

    const [first] = responses;
    if (first === undefined) {
      throw new Error('応答が取れていません');
    }
    expect(first).toEqual({ ok: true, data: undefined });
    for (const response of responses) {
      expect(response).toEqual(first);
    }
  });

  it('keyHash は AUTH_SECRET 鍵の HMAC-SHA256（64 桁 hex・決定的）で、入力どおりのメール文字列はどの DB 引数にも現れない', async () => {
    const rawEmail = '  Leak-Me@Example.COM  ';

    await resendVerificationAction(resendForm(rawEmail));
    await resendVerificationAction(resendForm(rawEmail));

    const inserted = h.authAttemptCreate.mock.calls.map((call) => call[0]);
    expect(inserted).toHaveLength(2);
    for (const arg of inserted) {
      expect(Object.keys(arg)).toEqual(['keyHash']);
      expect(arg.keyHash).toMatch(/^[0-9a-f]{64}$/);
    }
    // 同じ正規化メールから決定的（同じキーで数えられる）ことと、導出規約そのもの。
    const expectedKeyHash = attemptKeyHash('mail:leak-me@example.com');
    expect(inserted[0]?.keyHash).toBe(expectedKeyHash);
    expect(inserted[1]?.keyHash).toBe(expectedKeyHash);
    // 書き込むカウンタと読むカウンタが同じキー。
    expect(firstCall(h.authAttemptWhere)[0]).toEqual({ keyHash: expectedKeyHash });

    const dbCallArgs = JSON.stringify([
      ...h.userWhere.mock.calls,
      ...h.userCreate.mock.calls,
      ...h.userDelete.mock.calls,
      ...h.verificationWhere.mock.calls,
      ...h.verificationCreate.mock.calls,
      ...h.authAttemptWhere.mock.calls,
      ...h.authAttemptCreate.mock.calls,
    ]);
    expect(dbCallArgs).not.toContain('Leak-Me@Example.COM');
  });

  it('キーは mail: プレフィックス付きスコープ（裸のメールの HMAC では数えない）', async () => {
    const email = 'prefixed-resend@example.com';

    await resendVerificationAction(resendForm(email));

    const keyHash = firstCall(h.authAttemptCreate)[0].keyHash;
    expect(keyHash).toBe(attemptKeyHash(`mail:${email}`));
    // 裸のメール値で数えていないこと（裸の値が混ざると登録側のカウンタとずれる）。
    expect(keyHash).not.toBe(attemptKeyHash(email));
    // 読むカウンタも同じスコープ。登録の mail: キーと同じ行を見る＝予算が共有である。
    expect(firstCall(h.authAttemptWhere)[0]).toEqual({ keyHash: attemptKeyHash(`mail:${email}`) });
  });

  it('AUTH_SECRET 未設定: メールも DB も触らず汎用失敗（設定障害を認証失敗の文言に偽装しない）', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('AUTH_SECRET', '');
    state.users.push(
      newUserRow({ id: 360, email: 'nosecret@example.com', passwordHash: 'hash' }),
    );

    const result = await resendVerificationAction(resendForm('nosecret@example.com'));

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).toBe(UNEXPECTED_ERROR_MESSAGE);
    expect(result.error.message).not.toMatch(/AUTH_SECRET/);
    expect(h.authAttemptCreate).not.toHaveBeenCalled();
    expect(h.userWhere).not.toHaveBeenCalled();
    expect(h.sendVerificationEmail).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    errorSpy.mockRestore();
  });
});

// 登録のレート制限（Issue #12 の「IP／アドレス単位」）。
// 数える軸は 2 つ。IP バケット（機械的な大量登録の洪水）とメールボックス（重複登録の
// 経路を経由した送信洪水）。いずれも超えたときは「作らない・送らない」だけで、応答は
// 成功と完全一致させる。超過を応答に出した瞬間、レート制限の状態がアカウントの存在情報と
// 混ざって漏れる（resendVerificationAction と同じ不変条件）。
describe('registerAction のレート制限（IP バケット単位・メールボックス単位）', () => {
  const IP = '203.0.113.7';
  const PASSWORD = 'password123';

  /** authAttemptRange に記録された gte 述語から、DB へ渡したウィンドウ長（分）を取り出す。 */
  function recordedWindowMinutes(callIndex: number): number {
    const recorded = h.authAttemptRange.mock.calls[callIndex]?.[0];
    if (recorded === undefined || recorded.field !== 'createdAt' || recorded.op !== 'gte') {
      throw new Error('createdAt の gte 述語が記録されていません');
    }
    return (Date.now() - recorded.value.getTime()) / 60_000;
  }

  it('同一 IP バケットからウィンドウ内 11 回目: 成功応答のまま User 作成もメールもなし、挿入だけ両キー分残る', async () => {
    setRequestHeaders({ 'x-forwarded-for': IP });
    seedAttempts(`ip:${IP}`, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    const result = await registerAction({ email: 'eleventh@example.com', password: PASSWORD });

    expect(result).toEqual({ ok: true, data: undefined });
    // カウンタは応答と無関係に増える（超過時だけ挿入を省くと、DB 差分から超過状態が読める）。
    expect(insertedKeyHashes()).toEqual([
      attemptKeyHash(`ip:${IP}`),
      attemptKeyHash('mail:eleventh@example.com'),
    ]);
    // 以降の DB ワークへ進まない（存在列挙に使えるタイミング差を残さない）。
    expect(h.userCreate).not.toHaveBeenCalled();
    expect(h.userWhere).not.toHaveBeenCalled();
    expect(h.verificationCreate).not.toHaveBeenCalled();
    expect(h.sendVerificationEmail).not.toHaveBeenCalled();
    expect(h.sendExistingAccountNotice).not.toHaveBeenCalled();
  });

  it('IP ウィンドウは 60 分の算術（61 分以上前は数えない）: 10 件敷いても 11 件目は作成・送信される', async () => {
    setRequestHeaders({ 'x-forwarded-for': IP });
    // 最古 1 件だけがウィンドウ外。60 分以内は 9 件 + 今回の挿入でちょうど上限 10 件。
    seedAttempts(`ip:${IP}`, [61, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

    const result = await registerAction({ email: 'within-window@example.com', password: PASSWORD });

    expect(result).toEqual({ ok: true, data: undefined });
    expect(h.userCreate).toHaveBeenCalledTimes(1);
    expect(h.sendVerificationEmail).toHaveBeenCalledTimes(1);
    // DB へ渡す範囲条件を固定（1 件目 = IP バケット、2 件目 = メールボックス）。
    expect(recordedWindowMinutes(0)).toBeGreaterThan(59.5);
    expect(recordedWindowMinutes(0)).toBeLessThan(60.5);
    expect(recordedWindowMinutes(1)).toBeGreaterThan(29.5);
    expect(recordedWindowMinutes(1)).toBeLessThan(30.5);
  });

  it('同一アドレスへ 30 分以内に 4 通目（IP は別）: メールを送らず成功応答（メールボックス予算は再送と共有）', async () => {
    setRequestHeaders({ 'x-forwarded-for': '198.51.100.24' });
    // 同じ受信箱への送信済み 3 通（再送で消費しても登録の予算を潰す）。
    seedAttempts('mail:fourmail@example.com', [1, 2, 3]);

    const result = await registerAction({ email: 'FourMail@Example.com', password: PASSWORD });

    expect(result).toEqual({ ok: true, data: undefined });
    expect(insertedKeyHashes()).toContain(attemptKeyHash('mail:fourmail@example.com'));
    expect(h.userCreate).not.toHaveBeenCalled();
    expect(h.verificationCreate).not.toHaveBeenCalled();
    expect(h.sendVerificationEmail).not.toHaveBeenCalled();
    expect(h.sendExistingAccountNotice).not.toHaveBeenCalled();
  });

  it('多段 x-forwarded-for は最左エントリを使う（中間プロキシの IP で数えない）', async () => {
    setRequestHeaders({ 'x-forwarded-for': '203.0.113.7, 70.41.3.18' });

    const result = await registerAction({ email: 'multihop@example.com', password: PASSWORD });

    expect(result).toEqual({ ok: true, data: undefined });
    expect(insertedKeyHashes()).toContain(attemptKeyHash(`ip:${IP}`));
    expect(insertedKeyHashes()).not.toContain(attemptKeyHash('ip:70.41.3.18'));
    expect(insertedKeyHashes()).not.toContain(attemptKeyHash(`ip:203.0.113.7, 70.41.3.18`));
  });

  it('x-forwarded-for 無く x-real-ip のみならその値を使い、どちらも無ければ unknown バケットで数える', async () => {
    setRequestHeaders({ 'x-real-ip': '192.0.2.89' });
    await registerAction({ email: 'realip@example.com', password: PASSWORD });
    expect(insertedKeyHashes()).toContain(attemptKeyHash('ip:192.0.2.89'));

    vi.clearAllMocks();
    applyDefaultMockBehaviour();
    state.users = [];
    state.verifications = [];
    state.attempts = [];
    setRequestHeaders({});
    await registerAction({ email: 'noheader@example.com', password: PASSWORD });
    expect(insertedKeyHashes()).toContain(attemptKeyHash('ip:unknown'));
  });

  it('プロキシヘッダを付けないリクエストでも unknown バケットで上限に達する（ヘッダ欠落が回避にならない）', async () => {
    setRequestHeaders({});
    seedAttempts('ip:unknown', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    const result = await registerAction({ email: 'noheader-limited@example.com', password: PASSWORD });

    expect(result).toEqual({ ok: true, data: undefined });
    expect(insertedKeyHashes()).toContain(attemptKeyHash('ip:unknown'));
    expect(h.userCreate).not.toHaveBeenCalled();
    expect(h.sendVerificationEmail).not.toHaveBeenCalled();
  });

  it('キー導出はプレフィックス済みスコープのみ（生メール・生 IP と同じ HMAC は DB 引数に一切出ない）', async () => {
    setRequestHeaders({ 'x-forwarded-for': IP });

    await registerAction({ email: 'Raw-Leak@Example.COM', password: PASSWORD });

    const keyHashes = insertedKeyHashes();
    expect(keyHashes).toHaveLength(2);
    const [ipKeyHash, mailKeyHash] = keyHashes;
    expect(ipKeyHash).toBe(attemptKeyHash(`ip:${IP}`));
    expect(ipKeyHash).not.toBe(attemptKeyHash(IP));
    expect(mailKeyHash).toBe(attemptKeyHash('mail:raw-leak@example.com'));
    expect(mailKeyHash).not.toBe(attemptKeyHash('raw-leak@example.com'));

    const dbCallArgs = JSON.stringify([
      ...h.userWhere.mock.calls,
      ...h.userCreate.mock.calls,
      ...h.userDelete.mock.calls,
      ...h.verificationWhere.mock.calls,
      ...h.verificationCreate.mock.calls,
      ...h.authAttemptWhere.mock.calls,
      ...h.authAttemptCreate.mock.calls,
    ]);
    expect(dbCallArgs).not.toContain('Raw-Leak@Example.COM');
    expect(dbCallArgs).not.toContain(IP);

    // 正規化メールは User.create へ正当に渡る（User 行の本体）。絞って数える側の
    // AuthAttempt に生値（メール・IP）が 1 文字も混ざっていないことを見る。
    const attemptArgs = JSON.stringify([
      ...h.authAttemptWhere.mock.calls,
      ...h.authAttemptCreate.mock.calls,
    ]);
    expect(attemptArgs).not.toContain('raw-leak@example.com');
    expect(attemptArgs).not.toContain(IP);
  });

  it('バリデーション失敗はバジェットを消費しない（AuthAttempt にも User にも触れない）', async () => {
    const result = await registerAction({ email: 'not-an-email', password: PASSWORD });

    expect(result.ok).toBe(false);
    expect(h.authAttemptCreate).not.toHaveBeenCalled();
    expect(h.authAttemptWhere).not.toHaveBeenCalled();
    expect(h.userCreate).not.toHaveBeenCalled();
    expect(h.sendVerificationEmail).not.toHaveBeenCalled();
  });

  it('AUTH_SECRET 未設定: 設定障害をレート制限に化けさせず、DB もメールも触らない', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('AUTH_SECRET', '');
    setRequestHeaders({ 'x-forwarded-for': IP });

    const result = await registerAction({ email: 'nosecret-register@example.com', password: PASSWORD });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected failure result');
    }
    expect(result.error.message).toBe(UNEXPECTED_ERROR_MESSAGE);
    expect(result.error.message).not.toMatch(/AUTH_SECRET/);
    expect(h.authAttemptCreate).not.toHaveBeenCalled();
    expect(h.userCreate).not.toHaveBeenCalled();
    expect(h.sendVerificationEmail).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    errorSpy.mockRestore();
  });

  it('通常登録とレート制限超過登録で返す ActionResult が完全一致する', async () => {
    // 経路 1: 通常登録（新規作成＋送信）。
    setRequestHeaders({ 'x-forwarded-for': '203.0.113.60' });
    const succeeded = await registerAction({
      email: 'rl-iso-ok@example.com',
      password: PASSWORD,
    });

    // 経路 2: 同一 IP バケットが上限を越えている。
    vi.clearAllMocks();
    applyDefaultMockBehaviour();
    state.users = [];
    state.verifications = [];
    state.attempts = [];
    setRequestHeaders({ 'x-forwarded-for': '203.0.113.60' });
    seedAttempts('ip:203.0.113.60', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const limited = await registerAction({
      email: 'rl-iso-limited@example.com',
      password: PASSWORD,
    });

    expect(succeeded).toEqual({ ok: true, data: undefined });
    expect(limited).toEqual(succeeded);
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

  it('registerAction: User.create が 23505 以外で reject されても制約名を漏らさず汎用メッセージを返す', async () => {
    const injected = new Error(
      'Foreign key constraint violated on the constraint `User_pkey` (P2003)',
    );
    h.userCreate.mockRejectedValueOnce(injected);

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
    expect(h.sendVerificationEmail).not.toHaveBeenCalled();
    expect(h.sendExistingAccountNotice).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.redirect).not.toHaveBeenCalled();
  });

  it('loginAction: User 検索が reject されても認証失敗メッセージに偽装せず、接続情報を漏らさない', async () => {
    const injected = new Error('connect ECONNREFUSED 127.0.0.1:5432');
    h.userWhere.mockImplementation(() => ({
      first: vi.fn(async () => {
        throw injected;
      }),
      update: vi.fn(async () => null),
      delete: vi.fn(async () => null),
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
// （登録はセッションを発行しないため、この検証はログインのみ。）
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

  it('loginAction: createSession が reject されると認証失敗の文言ではなく汎用メッセージを返し redirect を呼ばない', async () => {
    const hash = await bcrypt.hash('password123', 4);
    state.users.push(
      newUserRow({
        id: 20,
        email: 'erin@example.com',
        passwordHash: hash,
        emailVerifiedAt: new Date('2026-01-02T00:00:00Z'),
      }),
    );
    const injected = new Error(AUTH_SECRET_MISSING_MESSAGE);
    h.createSession.mockRejectedValueOnce(injected);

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
    const hash = await bcrypt.hash('password123', 4);
    state.users.push(
      newUserRow({
        id: 21,
        email: 'order@example.com',
        passwordHash: hash,
        emailVerifiedAt: new Date('2026-01-02T00:00:00Z'),
      }),
    );

    const error = await captureError(() =>
      loginAction({ email: 'order@example.com', password: 'password123' }),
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
