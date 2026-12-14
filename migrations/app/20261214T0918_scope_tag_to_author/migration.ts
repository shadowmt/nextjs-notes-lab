#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/2659ff1af2c3a06426732afab649c1cc6dc82590e31687ceeef7952e36b49f4c/contract';
import endContract from '../../snapshots/2659ff1af2c3a06426732afab649c1cc6dc82590e31687ceeef7952e36b49f4c/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/c7df1df0b6f3d208584d8989a5b5f77c9b691ba460e00311084e4a765d520259/contract';
import startContract from '../../snapshots/c7df1df0b6f3d208584d8989a5b5f77c9b691ba460e00311084e4a765d520259/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';

// 接続は遅延なので、ここでクライアントを構築しても DB には触れない。
// dataTransform のクエリは終端契約のビルダーで組み、同じ contract を渡す。
const { sql, contract } = postgres({ contract: contractFromJson<End>(endContract) });

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      // 既存 Tag 行には authorId がなく、複数ユーザーのノートが同一行を共有しているため
      // 復元先は一意に決まらない。authorId NOT NULL（空テーブルガード）の前に、
      // ノートのタグ紐付けを外して Tag 行を空にする。
      this.dataTransform(contract, 'clear-note-tag-links', {
        check: () => sql.public.Note.select('id').where((f, fns) => fns.ne(f.tagId, null)).limit(1),
        run: () =>
          sql.public.Note.update({ tagId: null }).where((f, fns) => fns.ne(f.tagId, null)),
      }),
      this.dataTransform(contract, 'delete-shared-tag-rows', {
        check: () => sql.public.Tag.select('id').limit(1),
        run: () => sql.public.Tag.delete(),
      }),
      this.dropConstraint({ schema: 'public', table: 'Tag', constraint: 'Tag_name_key' }),
      this.addRequiredColumnToEmptyTable({
        schema: 'public',
        table: 'Tag',
        column: 'authorId',
        type: 'int4',
      }),
      this.addUnique({
        schema: 'public',
        table: 'Tag',
        constraint: 'Tag_authorId_name_key',
        columns: ['authorId', 'name'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Tag',
        index: 'Tag_authorId_idx_e47547ed',
        columns: ['authorId'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Tag',
        foreignKey: {
          name: 'Tag_authorId_fkey',
          columns: ['authorId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
