import { headers } from 'next/headers';

/** プロキシヘッダが 1 つも無いリクエストのバケット名。 */
const UNKNOWN_CLIENT_IP_BUCKET = 'unknown';

/**
 * リクエストヘッダからクライアント IP の「粗いバケット」を解決する。
 *
 * 解決順: `x-forwarded-for` の最左エントリ（`,` 区切りの trim、多段プロキシでは最左が
 * 元クライアントで以降は中間プロキシ）→ `x-real-ip`（trim）→ 文字列 `unknown`。
 *
 * `unknown` へ倒すのは負荷のかかる判断である。ヘッダ欠落が「数えられない＝無制限」に
 * 倒れると、プロキシヘッダを付けないだけで制限を丸ごと回避できる。よってヘッダの無い
 * リクエストは全員が同じバケットを共有し、そのバケットは直ちに上限へ達する
 * （fail closed。前面にプロキシを置かない構成では正当な登録も絞まるので、
 * その場合は前面に信頼できるリバースプロキシを置くことが前提になる）。
 *
 * `x-forwarded-for` / `x-real-ip` は、信頼できるリバースプロキシが上書きして初めて
 * 信用できる値になる。そのようなプロキシの裏でない限り（ネイティブアプリや
 * curl などヘッダを自由に設定できる経路）、これらの値はクライアントが偽装できる。
 * したがってこの値は大量申請の減衰（bulk-abuse damping）であり、セキュリティ境界ではない。
 *
 * バケットの値そのものは保存もログ出力もしない。呼び出し側が HMAC でダイジェスト化し、
 * DB へはダイジェストだけを渡す。
 */
export async function clientIpBucket(): Promise<string> {
  const headerList = await headers();
  const forwarded = (headerList.get('x-forwarded-for') ?? '').split(',')[0]?.trim() ?? '';
  const bucket = forwarded !== '' ? forwarded : (headerList.get('x-real-ip') ?? '').trim();
  return bucket !== '' ? bucket : UNKNOWN_CLIENT_IP_BUCKET;
}
