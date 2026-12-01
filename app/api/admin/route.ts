import { z } from "zod";
import { AccountError, requireAccount, requireOperator } from "../../../lib/server/account.ts";
import { heartHistoryCursor, readHeartHistory } from "../../../lib/server/heart-history.ts";
import { readAdminContent } from "../../../lib/server/admin-content.ts";
import { allowedOrigin, corsHeaders, preflight, readTextBounded } from "../../../lib/server/http.ts";

export const OPTIONS = preflight;
const listingKind = z.enum(["character", "chapter"]);
const email = z.email().trim().max(320).toLowerCase();
const section = z.enum(["access", "listings", "accounts", "history", "content", "content-detail"]);
const accountLookup = z.string().trim().pipe(z.union([z.uuid(), email]));
const actions = z.discriminatedUnion("action", [
  z.object({ action: z.literal("findAccount"), lookup: accountLookup }).strict(),
  z.object({ action: z.literal("stopSale"), listingId: z.uuid(), kind: listingKind }).strict(),
  z.object({ action: z.literal("grantHearts"), id: z.uuid(), userId: z.uuid(), kind: z.enum(["bonus", "transferable"]),
    amount: z.number().int().min(1).max(1_000_000), note: z.string().trim().min(1).max(500) }).strict(),
  z.object({ action: z.literal("deleteAccount"), userId: z.uuid(), email }).strict(),
]);
const pageSize = 25;
const adminErrors: Record<string, [number, string]> = {
  admin_required: [403, "관리자 권한이 필요합니다."],
  admin_listing_not_found: [404, "판매 상품을 찾지 못했습니다."],
  admin_account_not_found: [404, "사용자 계정을 찾지 못했습니다."],
  admin_account_protected: [409, "관리자 권한이 있는 계정은 삭제할 수 없습니다."],
  admin_email_mismatch: [409, "계정 이메일이 달라졌습니다. 다시 조회해주세요."],
  admin_settlement_pending: [409, "처리 중인 정산 요청을 먼저 완료하거나 취소해주세요."],
  admin_request_conflict: [409, "이미 다른 내용으로 처리한 지급 요청입니다."],
  invalid_heart_grant: [400, "하트 지급 내용을 확인해주세요."],
};

function checkDb(error: { message: string; code: string } | null) {
  if (!error) return;
  const known = Object.hasOwn(adminErrors, error.message) ? adminErrors[error.message] : undefined;
  if (known) throw new AccountError(known[1], known[0]);
  if (error.code === "22003") throw new AccountError("지급 후 잔액이 저장 범위를 초과합니다.", 409);
  if (error.code === "23503") throw new AccountError("연결된 데이터가 있어 삭제하지 못했습니다.", 409);
  throw new AccountError("관리자 요청을 처리하지 못했습니다. 잠시 후 다시 시도해주세요.", 503);
}

async function authorized(request: Request) {
  if (!allowedOrigin(request)) throw new AccountError("허용되지 않은 요청입니다.", 403);
  const { db, user } = await requireAccount(request);
  await requireOperator(db, user.id);
  return { db, user };
}

const privateHeaders = (request: Request) => ({ ...corsHeaders(request), "Cache-Control": "private, no-store" });

function failure(error: unknown, headers: Record<string, string>) {
  if (error instanceof AccountError) return Response.json({ error: error.message }, { status: error.status, headers });
  if (error instanceof z.ZodError || error instanceof SyntaxError)
    return Response.json({ error: "입력 내용을 확인해주세요." }, { status: 400, headers });
  return Response.json({ error: "관리자 요청을 처리하지 못했습니다." }, { status: 500, headers });
}

export async function GET(request: Request) {
  const headers = privateHeaders(request);
  try {
    const { db, user } = await authorized(request);
    const params = new URL(request.url).searchParams;
    const view = section.parse(params.get("section") ?? "access");
    if (view === "access") return Response.json({ ok: true }, { headers });
    if (view === "content" || view === "content-detail")
      return Response.json(await readAdminContent(db, user.id, params, view === "content-detail"), { headers });
    if (view === "accounts") {
      const page = z.coerce.number().int().min(1).max(100000).parse(params.get("page") ?? 1);
      const { data, error } = await db.auth.admin.listUsers({ page, perPage: 15 });
      if (error) throw new AccountError("사용자 목록을 불러오지 못했습니다.", 503);
      const accounts = data.users.map(({ id, email, user_metadata }) => {
        const name = [user_metadata?.maite_profile?.nickname, user_metadata?.full_name]
          .find((value): value is string => typeof value === "string" && !!value.trim());
        return { id, email: email ?? null, display_name: name?.trim().slice(0, 80) ?? "" };
      });
      return Response.json({ accounts, hasMore: data.nextPage !== null }, { headers });
    }
    if (view === "listings") {
      const kind = listingKind.parse(params.get("kind"));
      const page = z.coerce.number().int().min(0).max(100000).parse(params.get("page") ?? 0);
      const search = z.string().trim().max(120).parse(params.get("search") ?? "");
      let query = db.from("store_listings")
        .select("id,title,created_at,active,moderated_at,chapter:content->chapter,novel_title:content->novel->>title,author:content->>authorNickname")
        .eq("kind", kind).not("seller_id", "is", null);
      if (search) query = query.ilike("title", `%${search.replace(/[\\%_]/gu, "\\$&")}%`);
      const { data, error } = await query.order("active", { ascending: false })
        .order("created_at", { ascending: false }).order("id", { ascending: false }).range(page * pageSize, (page + 1) * pageSize);
      checkDb(error);
      return Response.json({ listings: data!.slice(0, pageSize), hasMore: data!.length > pageSize }, { headers });
    }
    const id = z.uuid().parse(params.get("id"));
    const before = heartHistoryCursor.parse(params.get("before"));
    return Response.json(await readHeartHistory(db, id, before), { headers });
  } catch (error) { return failure(error, headers); }
}

export async function POST(request: Request) {
  const headers = privateHeaders(request);
  try {
    const { db, user } = await authorized(request);
    const input = actions.parse(JSON.parse(await readTextBounded(request, 6000)));
    if (input.action === "findAccount") {
      const id = z.uuid().safeParse(input.lookup);
      const { data, error } = await db.rpc("admin_find_account", {
        p_operator: user.id, p_id: id.success ? id.data : null, p_email: id.success ? null : input.lookup,
      }).maybeSingle();
      checkDb(error);
      if (!data) throw new AccountError("사용자 계정을 찾지 못했습니다.", 404);
      return Response.json({ account: data }, { headers });
    }
    if (input.action === "stopSale") {
      const { data, error } = await db.rpc("admin_stop_sale", { p_operator: user.id, p_listing: input.listingId, p_kind: input.kind });
      checkDb(error);
      return Response.json({ count: data }, { headers });
    }
    const { error } = input.action === "grantHearts"
      ? await db.rpc("admin_grant_hearts", { p_operator: user.id, p_id: input.id, p_user: input.userId,
        p_kind: input.kind, p_amount: input.amount, p_note: input.note })
      : await db.rpc("admin_delete_account", { p_operator: user.id, p_user: input.userId, p_email: input.email });
    checkDb(error);
    return Response.json({ ok: true }, { headers });
  } catch (error) { return failure(error, headers); }
}
