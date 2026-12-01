import { z } from "zod";
import { adminContentKinds, adminImageKinds, type AdminContentDetail, type AdminContentKind, type AdminContentPage } from "../account/admin-content.ts";
import { formatStoryForReading } from "../novel/scene-headings.ts";
import { AccountError, type serviceDb } from "./account.ts";
import { signedImages, thumbnailPath } from "./image-assets.ts";

type Db = ReturnType<typeof serviceDb>;
const pageSize = 15;
const contentKind = z.enum(adminContentKinds);
const pageIndex = z.coerce.number().int().min(0).max(100000);
const imageKinds = [...adminImageKinds];
const errorText = "사용자의 작품을 불러오지 못했습니다.";
const images = (db: Db, userId: string) => db.from("generation_jobs")
  .select("id,kind,created_at,storage_path,headers:result->headers")
  .eq("user_id", userId).eq("status", "completed").in("kind", imageKinds).not("storage_path", "is", null);
const characters = (db: Db, userId: string) => db.from("documents")
  .select("id,title,updated_at,job_id:payload->art->>jobId,profile:payload->art->profile")
  .eq("user_id", userId).is("deleted_at", null).in("kind", ["studio", "character"])
  .is("payload->art->>listingId", null);

function imageTitle(headers: unknown, kind: string) {
  const raw = z.object({ "x-character-title": z.string().optional() }).safeParse(headers).data?.["x-character-title"];
  if (typeof raw === "string" && raw) {
    try { return decodeURIComponent(raw).slice(0, 120); } catch { return raw.slice(0, 120); }
  }
  return kind === "illustration" ? "소설 삽화" : kind === "outfit" ? "대화 장면 이미지" : "캐릭터 이미지";
}

const nameField = z.object({ name: z.string().trim().min(1).optional() });
const novelRows = z.array(z.object({ id: z.uuid(), title: z.string(), updated_at: z.string(), chapters: z.number().int().positive() }));
function characterName(profile: unknown, title: string) {
  return nameField.safeParse(profile).data?.name?.slice(0, 80) ?? title;
}

function accountImagePath(path: unknown, userId: string): path is string {
  return typeof path === "string" && path.startsWith(`${userId}/`) && /^[-a-zA-Z0-9/_.]+$/u.test(path) && !path.split("/").includes("..");
}

async function readPage(db: Db, operatorId: string, userId: string, kind: AdminContentKind, page: number): Promise<AdminContentPage> {
  const start = page * pageSize;
  if (kind === "characters") {
    const { data, error } = await characters(db, userId)
      .order("updated_at", { ascending: false }).order("id", { ascending: false }).range(start, start + pageSize);
    if (error) throw new AccountError(errorText, 503);
    const items = data.slice(0, pageSize).map(({ id, title, updated_at, profile }) => ({
      id, title: characterName(profile, title), updated_at,
    }));
    return { items, hasMore: data.length > pageSize };
  }
  if (kind === "novels") {
    const { data, error } = await db.rpc("admin_list_account_novels", { p_operator: operatorId, p_user: userId, p_page: page });
    if (error) throw new AccountError(error.message === "admin_required" ? "관리자 권한이 필요합니다." : errorText, error.message === "admin_required" ? 403 : 503);
    const rows = novelRows.safeParse(data);
    if (!rows.success) throw new AccountError(errorText, 503);
    return { items: rows.data.slice(0, pageSize), hasMore: rows.data.length > pageSize };
  }
  const { data, error } = await images(db, userId)
    .order("created_at", { ascending: false }).order("id", { ascending: false }).range(start, start + pageSize);
  if (error) throw new AccountError(errorText, 503);
  const rows = data.slice(0, pageSize);
  const paths = rows.map(row => row.storage_path).filter((path): path is string => accountImagePath(path, userId)).map(thumbnailPath);
  const urls = await signedImages.get(db, operatorId, paths);
  const items = rows.map(row => ({
    id: row.id, title: imageTitle(row.headers, row.kind), updated_at: row.created_at, imageKind: z.enum(adminImageKinds).parse(row.kind),
    thumbnailUrl: accountImagePath(row.storage_path, userId) ? urls.get(thumbnailPath(row.storage_path)) : undefined,
  }));
  return { items, hasMore: data.length > pageSize };
}

const profileFields = z.object({
  age: z.number().int().optional(), gender: z.string().optional(), appearance: z.string().optional(),
  personality: z.string().optional(), concept: z.string().optional(), funElement: z.string().optional(),
});
const message = z.object({ role: z.string(), content: z.string() });

async function readDetail(db: Db, operatorId: string, userId: string, kind: AdminContentKind, id: string): Promise<AdminContentDetail> {
  if (kind === "characters") {
    const { data, error } = await characters(db, userId).eq("id", id).maybeSingle();
    if (error) throw new AccountError(errorText, 503);
    if (!data) throw new AccountError("캐릭터를 찾지 못했습니다.", 404);
    const job = z.uuid().safeParse(data.job_id);
    const image = job.success ? await images(db, userId).eq("id", job.data).eq("kind", "character").maybeSingle() : undefined;
    if (image?.error) throw new AccountError(errorText, 503);
    const path = image?.data?.storage_path;
    const urls = accountImagePath(path, userId) ? await signedImages.get(db, operatorId, [path]) : undefined;
    return { kind, title: characterName(data.profile, data.title),
      imageUrl: path ? urls?.get(path) : undefined, ...profileFields.safeParse(data.profile).data };
  }
  if (kind === "novels") {
    const { data, error } = await db.from("documents")
      .select("title,archive:payload->story->archive,committed:payload->story->committed,previous:payload->story->storyState->>previousProse,chapter:payload->story->storyState->>chapter")
      .eq("user_id", userId).eq("id", id).is("deleted_at", null).in("kind", ["chapter", "studio"]).maybeSingle();
    if (error) throw new AccountError(errorText, 503);
    if (!data) throw new AccountError("소설을 찾지 못했습니다.", 404);
    const entries = z.array(message).safeParse(data.archive ?? data.committed).data ?? [];
    const texts = entries.filter(row => row.role === "assistant").map(row => formatStoryForReading(row.content)).filter(Boolean);
    const previous = !texts.length && data.previous && formatStoryForReading(data.previous);
    if (previous) texts.push(previous);
    const total = z.coerce.number().int().min(1).max(9999).safeParse(data.chapter).data ?? texts.length;
    const first = Math.max(1, total - texts.length + 1);
    return { kind, title: data.title, chapters: texts.map((text, index) => ({ chapter: first + index, text })) };
  }
  const { data, error } = await images(db, userId).eq("id", id).maybeSingle();
  if (error) throw new AccountError(errorText, 503);
  if (!data || !accountImagePath(data.storage_path, userId)) throw new AccountError("이미지를 찾지 못했습니다.", 404);
  const imageUrl = (await signedImages.get(db, operatorId, [data.storage_path])).get(data.storage_path);
  if (!imageUrl) throw new AccountError("이미지를 찾지 못했습니다.", 404);
  return { kind, title: imageTitle(data.headers, data.kind), imageUrl };
}

export function readAdminContent(db: Db, operatorId: string, params: URLSearchParams, detail: boolean) {
  const userId = z.uuid().parse(params.get("userId")).toLowerCase();
  const kind = contentKind.parse(params.get("kind"));
  return detail
    ? readDetail(db, operatorId, userId, kind, z.uuid().parse(params.get("id")))
    : readPage(db, operatorId, userId, kind, pageIndex.parse(params.get("page") ?? 0));
}
