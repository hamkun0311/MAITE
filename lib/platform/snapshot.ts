import { z } from "zod";
import { characterProfileSchema } from "../chat/character.ts";
import { characterStyleProfile } from "../characters/schema.ts";
import { characterRenderStyle } from "../characters/render-style.ts";
import { createStudioSessions, type ChatSession } from "../chat/session.ts";
import { chatMemorySchema } from "../chat/memory.ts";
import { visualSceneSchema } from "../chat/visual-scene.ts";
import { timelineSchema } from "../chat/timeline.ts";
import { storyStateSchema } from "../novel/state.ts";
import { readerMentionsSchema } from "../novel/reader-name.ts";
import { speechStyleSchema } from "../chat/speech.ts";
import { uniqueGalleryIds } from "../characters/gallery.ts";
const message = z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(20000), checkinId: z.uuid().optional() });
const session = z.object({ documentId: z.uuid().optional(), lastJobId: z.uuid().optional(), committed: z.array(message).max(1000), archive: z.array(message).max(1000).optional(), input: z.string().max(2000).default(""), started: z.boolean(), storyState: storyStateSchema.optional(), storyPage: z.number().int().min(0).max(1000).optional(), speechStyle: speechStyleSchema.optional(), speechPreference: speechStyleSchema.optional(), chatMemory: chatMemorySchema.optional(), visualScene: visualSceneSchema.optional(), latestVisualChange: z.boolean().optional(), visualDetected: z.boolean().optional() });
const storyMessage = message.extend({ content: z.string(), readerNickname: z.string().trim().min(1).max(80).nullable().optional(), readerMentions: readerMentionsSchema.optional() }).refine(value => value.role === "assistant" || value.content.length <= 20000);
const storySession = session.extend({ committed: z.array(storyMessage).max(1000), archive: z.array(storyMessage).max(1000).optional() });
export const snapshotSchema = z.object({
  version: z.literal(1), id: z.uuid(), rewindToken: z.uuid().optional(),
  art: z.object({ title: z.string().max(120), summary: z.string().max(2000), prompt: z.string().max(12000), style: characterStyleProfile, renderStyle: characterRenderStyle.optional(), description: z.string().max(6000), profile: characterProfileSchema, width: z.number(), height: z.number(), jobId: z.uuid().optional(), listingId: z.uuid().optional() }),
  chat: session, story: storySession, timeline: timelineSchema,
  gallery: z.array(z.object({ id: z.string().max(100), title: z.string().max(120), kind: z.enum(["character", "illustration", "outfit"]), jobId: z.uuid().optional(), scene: z.object({ novelId: z.uuid(), chapter: z.number().int().min(1).max(1000) }).optional(), composition: z.object({ pose: z.string().max(240), framing: z.string().max(160) }).optional() })).max(24).default([]),
  backgrounds: z.object({ chat: z.string().max(100).optional(), story: z.string().max(100).optional() }).default({}),
}).transform(value => ({ ...value, gallery: uniqueGalleryIds(value.gallery) }));
export type StudioSnapshot = z.infer<typeof snapshotSchema>;
export function restoreSessions(data: StudioSnapshot) {
  const sessions = createStudioSessions();
  for (const mode of ["chat", "story"] as const) Object.assign(sessions[mode], data[mode], { messages: data[mode].archive ?? data[mode].committed, notice: "" });
  sessions.chat.timeline.state = data.timeline;
  return sessions;
}
export function sessionSnapshot(saved: ChatSession) {
  return { documentId: saved.documentId, lastJobId: saved.lastJobId, committed: saved.committed, archive: saved.archive, input: saved.input, started: saved.started, storyState: saved.storyState, storyPage: saved.storyPage, speechStyle: saved.speechStyle, speechPreference: saved.speechPreference, chatMemory: saved.chatMemory, visualScene: saved.visualScene, visualDetected: saved.visualDetected, latestVisualChange: saved.latestVisualChange };
}
async function localDb() {
  return new Promise<IDBDatabase>((resolve, reject) => { const open = indexedDB.open("maite-mobile-v1", 1); open.onupgradeneeded = () => { open.result.createObjectStore("studio"); }; open.onerror = () => reject(open.error); open.onsuccess = () => resolve(open.result); });
}
export type LocalSnapshot = { snapshot: StudioSnapshot; blob: Blob; gallery?: { id: string; blob: Blob }[] };
export async function localSnapshot(owner: string, value?: LocalSnapshot) {
  const db = await localDb();
  try {
    return await new Promise<LocalSnapshot | undefined>((resolve, reject) => {
      const transaction = db.transaction("studio", value ? "readwrite" : "readonly"); const store = transaction.objectStore("studio");
      const request = value ? store.put(value, owner) : store.get(owner);
      transaction.oncomplete = () => resolve(value ?? request.result); transaction.onerror = () => reject(transaction.error); transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}
