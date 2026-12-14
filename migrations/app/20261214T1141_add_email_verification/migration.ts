#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/0cce0f68a7c434ca6341d2cf3dafde9ab65442153d898425615578e3aec31e9c/contract';
import endContract from '../../snapshots/0cce0f68a7c434ca6341d2cf3dafde9ab65442153d898425615578e3aec31e9c/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/2659ff1af2c3a06426732afab649c1cc6dc82590e31687ceeef7952e36b49f4c/contract';
import startContract from '../../snapshots/2659ff1af2c3a06426732afab649c1cc6dc82590e31687ceeef7952e36b49f4c/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, fn, primaryKey, sql } from '@prisma/orm-postgres/migration';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';

// check / run は終了契約上のビルダーで組み立てる（生 JSON の endContract だと DATA_TRANSFORM_CONTRACT_MISMATCH）。
// postgres() は遅延接続なので、ここで構築してもマイグレーション中にコネクションは開かない。
const { sql: builder, contract } = postgres({ contract: contractFromJson<End>(endContract) });

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createTable({
        schema: 'public',
        table: 'AuthAttempt',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('keyHash', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'EmailVerification',
        columns: [
          col('authorId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('consumedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('expiresAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('tokenHash', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.addColumn({
        schema: 'public',
        table: 'User',
        column: col('emailVerifiedAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      // 既存の User 行を確認済み扱いにする backfill。列は nullable のままだが、
      // これを省くと未確認扱いになった既存行が後続の認証変更でログイン不能になる。
      this.dataTransform(contract, 'backfill-user-email-verified-at', {
        backfillsColumn: { schema: 'public', table: 'User', column: 'emailVerifiedAt' },
        check: () =>
          builder.public.User.select('id')
            .where((f, fns) => fns.eq(f.emailVerifiedAt, null))
            .limit(1),
        run: () =>
          builder.public.User.update({ emailVerifiedAt: new Date() }).where(
            (f, fns) => fns.eq(f.emailVerifiedAt, null),
          ),
      }),
      this.addUnique({
        schema: 'public',
        table: 'EmailVerification',
        constraint: 'EmailVerification_tokenHash_key',
        columns: ['tokenHash'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'AuthAttempt',
        index: 'AuthAttempt_keyHash_createdAt_idx_f15b12ec',
        columns: ['keyHash', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'EmailVerification',
        index: 'EmailVerification_authorId_idx_e47547ed',
        columns: ['authorId'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'EmailVerification',
        foreignKey: {
          name: 'EmailVerification_authorId_fkey',
          columns: ['authorId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
