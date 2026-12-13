/**
 * Server Action の catch が「予期しない例外」を扱うための共有モジュール。
 *
 * Prisma / PostgreSQL の例外メッセージにはスキーマ名・制約名・SQL 断片・接続先の手がかりが
 * 含まれるため、そのままクライアントへ返してはいけない。生エラー情報はサーバーログにだけ残し、
 * クライアントへは固定の汎用文言を返す。
 */
export const UNEXPECTED_ERROR_MESSAGE = '処理に失敗しました。しばらくしてから再度お試しください。';

/** 生エラーをサーバーログへ残し、クライアントへ返す固定文言を返す。error は文字列へ埋め込まない。 */
export function unexpectedErrorMessage(error: unknown): string {
  console.error('[server-action] 予期しないエラー:', error);
  return UNEXPECTED_ERROR_MESSAGE;
}
