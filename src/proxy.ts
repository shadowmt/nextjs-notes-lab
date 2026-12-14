import { NextResponse, type NextRequest } from 'next/server';

// src/lib/session.ts の SESSION_COOKIE_NAME と同じ値。
// Proxy は依存モジュールに依存できない（CDN 配置を想定する）ため import せず複製している。
const SESSION_COOKIE_NAME = 'notes_session';

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Server Action 要求（Next-Action ヘッダー付き）はリダイレクトせず、
  // Action 側の getSession() 検証で ActionResult の失敗を返させる
  // （302 を返すと ActionResult がクライアントへ届かず UI が無反応になる）。
  const isServerAction = request.headers.has('next-action');
  // リダイレクト先は '/login' 固定。遷移元 URL をパラメータに渡さない（オープンリダイレクトを防ぐ）。
  // '/verify-email' も未認証で開く（メールのリンクを踏んだ時点ではセッションが無い）。
  // 確認自体は Action（next-action ヘッダー付き）なので上記の Server Action 除外でも守られる。
  if (
    !isServerAction &&
    pathname !== '/login' &&
    pathname !== '/verify-email' &&
    !request.cookies.has(SESSION_COOKIE_NAME)
  ) {
    return NextResponse.redirect(new URL('/login', request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    // 静的アセット・画像最適化・拡張子を持つファイル（public/ 配下など）を除外する。
    // API ルートは除外しない（認証を通過させる）。
    '/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt|.*\\.[A-Za-z0-9]+$).*)',
  ],
};
