import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // src 配下のテストのみを対象にする（skills 等のベンダー同梱スクリプトを除外）
    include: ['src/**/*.test.ts'],
  },
});
