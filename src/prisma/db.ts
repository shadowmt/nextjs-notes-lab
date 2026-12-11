// クライアントのインスタンス生成は src/lib/prisma.ts（globalThis シングルトン）に集約している。
// このファイルは `prisma orm init` 生成時の import 経路との互換のための再エクスポート。
export { contract, db } from '../lib/prisma';
