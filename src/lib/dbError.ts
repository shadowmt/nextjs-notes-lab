import { SqlQueryError, UNIQUE_VIOLATION_SQLSTATE } from '@prisma/orm-family-sql/errors';

/**
 * 重複キー（unique / primary key 違反）かどうかを判定する。
 *
 * Prisma 8 には 7 以前の `P2002` に相当する dotted code が存在せず、実測でもエラーオブジェクトに
 * `code` は無く、SQL 標準の `sqlState`（'23505'）と制約名 `constraint` だけが載るため、判定は
 * この 2 つに依拠する。`constraint` を省略した場合はどの制約の違反でも true を返す。
 */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  if (!SqlQueryError.is(error)) {
    return false;
  }
  if (error.sqlState !== UNIQUE_VIOLATION_SQLSTATE) {
    return false;
  }
  return constraint === undefined || error.constraint === constraint;
}
