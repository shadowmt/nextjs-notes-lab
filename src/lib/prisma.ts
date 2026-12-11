import 'dotenv/config';

import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';

import type { Contract } from '../prisma/contract.d.js';
import contractJson from '../prisma/contract.json' with { type: 'json' };

export const contract = contractFromJson<Contract>(contractJson);

function createPrismaClient() {
  return postgres({
    contract,
    url: process.env['DATABASE_URL']!,
  });
}

type PrismaClient = ReturnType<typeof createPrismaClient>;

// Next.js 開発モード（ホットリロード）ではモジュールが再評価されるたびに
// 新しいコネクションプールが作られ、DB コネクションを枯渇させる。
// インスタンスを globalThis に保持して再評価を跨ぎシングルトンを保つ。
declare global {
  var __prisma: PrismaClient | undefined;
}

export const db: PrismaClient = globalThis.__prisma ?? createPrismaClient();
globalThis.__prisma = db;
