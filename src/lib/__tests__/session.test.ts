import { SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SESSION_COOKIE_NAME } from '../session';
// 生成物 contract.d.ts のモデル型から導出する（実行時 import は発生しない）。
import type { Models } from '../../prisma/contract.d.js';

type UserRow = Pick<Models.public_User, 'id' | 'email' | 'createdAt'>;

const USER_ID = 9;
const USER_EMAIL = 'tester@example.com';
const AUTH_SECRET_VALUE = 'unit-test-secret-0123456789abcdef';

interface State {
  users: UserRow[];
}

const state: State = { users: [] };

const h = vi.hoisted(() => ({
  cookieGet: vi.fn<(name: string) => { value: string } | undefined>(),
  userWhere: vi.fn<(criteria: { id: number }) => { first: () => Promise<UserRow | null> }>(),
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: h.cookieGet }),
}));

// verifySession() の redirect は本テストでは呼ばないが、import 解決を安定させるため差し替える。
vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
}));

vi.mock('../prisma', () => ({
  db: {
    orm: {
      public: {
        User: { where: h.userWhere },
      },
    },
  },
}));

import { getSession } from '../session';

/**
 * AUTH_SECRET と同じ鍵で HS256 署名したセッション Token をつくる。
 * iat を渡さない場合は setIssuedAt を呼ばず、iat の欠落した Payload を作る。
 */
async function signToken(options: {
  userId?: number;
  email?: string;
  issuedAtSeconds?: number;
}): Promise<string> {
  const jwt = new SignJWT({ userId: options.userId ?? USER_ID, email: options.email ?? USER_EMAIL })
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime('7d');
  if (options.issuedAtSeconds !== undefined) {
    jwt.setIssuedAt(options.issuedAtSeconds);
  }
  return jwt.sign(new TextEncoder().encode(AUTH_SECRET_VALUE));
}

/** セッション Cookie を設定された状態にする（undefined で未設定を表す）。 */
function setSessionCookie(value: string | undefined): void {
  h.cookieGet.mockImplementation((name: string) =>
    name === SESSION_COOKIE_NAME && value !== undefined ? { value } : undefined,
  );
}

function newUserRow(
  overrides: Partial<UserRow> & Pick<UserRow, 'id'>,
): UserRow {
  return {
    email: USER_EMAIL,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('AUTH_SECRET', AUTH_SECRET_VALUE);
  state.users = [];

  // where のモックは id を実際に照合する。実装が別 ID で引いてもヒットしない作りで、
  // 「User 行を見ている」検証を空洞化させない。
  h.userWhere.mockImplementation((criteria: { id: number }) => ({
    first: vi.fn(async () => state.users.find((user) => user.id === criteria.id) ?? null),
  }));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('getSession', () => {
  it('開発 DB 再作成で取り残された旧 Cookie（iat が現 User.createdAt より前）は null を返す', async () => {
    // AUTH_SECRET を据え置いたまま DB を再作成すると、autoincrement の id が
    // 別人に再採番され、旧 DB で発行された Cookie が署名検証だけは通ってしまう。
    // iat < createdAt なら「この Token は今のこの行のセッションではない」と判定できる。
    const issuedAtSeconds = Math.floor(Date.now() / 1000) - 60 * 60; // 1 時間前
    setSessionCookie(await signToken({ issuedAtSeconds }));
    state.users.push(newUserRow({ id: USER_ID, createdAt: new Date() }));

    expect(await getSession()).toBeNull();
    expect(h.userWhere).toHaveBeenCalledWith({ id: USER_ID });
  });

  it('User 行が存在しない（削除済みユーザーの）Cookie は null を返す', async () => {
    setSessionCookie(await signToken({ issuedAtSeconds: Math.floor(Date.now() / 1000) }));

    expect(await getSession()).toBeNull();
    expect(h.userWhere).toHaveBeenCalledWith({ id: USER_ID });
  });

  it('正常なログインセッション（iat が createdAt より後）は SessionUser を返す', async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    setSessionCookie(await signToken({ issuedAtSeconds: nowSeconds }));
    // ログインしたユーザーは 1 時間前に作られている（正常な順序）。
    state.users.push(newUserRow({ id: USER_ID, createdAt: new Date((nowSeconds - 3600) * 1000) }));

    expect(await getSession()).toEqual({ userId: USER_ID, email: USER_EMAIL });
    expect(h.userWhere).toHaveBeenCalledWith({ id: USER_ID });
  });

  it('iat を欠落した Token は DB を引かずに null を返す', async () => {
    setSessionCookie(await signToken({}));
    state.users.push(newUserRow({ id: USER_ID, createdAt: new Date('2020-01-01T00:00:00Z') }));

    expect(await getSession()).toBeNull();
    expect(h.userWhere).not.toHaveBeenCalled();
  });
});
