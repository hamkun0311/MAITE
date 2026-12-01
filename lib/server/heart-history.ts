import { z } from "zod";
import { AccountError, type serviceDb } from "./account.ts";

export const heartHistoryCursor = z.string().regex(/^[1-9]\d{0,18}$/)
  .refine(value => BigInt(value) <= 9223372036854775807n).nullable();

export async function readHeartHistory(db: ReturnType<typeof serviceDb>, userId: string, before: string | null) {
  const pageSize = 30;
  let query = db.from("heart_ledger").select("entry:id::text,transferable,bonus,reason,created_at")
    .eq("user_id", userId).or("transferable.neq.0,bonus.neq.0").order("id", { ascending: false }).limit(pageSize + 1);
  if (before) query = query.lt("id", before);
  const { data, error } = await query;
  if (error || !data) throw new AccountError("하트 사용 이력을 불러오지 못했습니다.", 503);
  const entries = data.slice(0, pageSize);
  return { entries, next: data.length > pageSize ? entries.at(-1)?.entry : undefined };
}
