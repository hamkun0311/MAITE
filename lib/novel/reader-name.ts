import { z } from "zod";

const particles = [
  ["으로", "로"], ["이랑", "랑"], ["이나", "나"],
  ["이라고", "라고"], ["이에요", "예요"],
  ["은", "는"], ["이", "가"], ["을", "를"], ["과", "와"], ["아", "야"],
] as const;
const fixedParticles = ["한테서", "에게서", "으로부터", "로부터", "한테", "에게", "께서", "에서", "부터", "까지", "처럼", "보다", "의", "도", "만", "께", "에"];
const particlePattern = [...particles.flat(), ...fixedParticles].sort((a, b) => b.length - a.length).join("|");
const escapePattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const followingParticle = new RegExp(`^(${particlePattern})([는도만]?)(?![\\p{L}\\p{M}\\p{N}_])`, "u");
export const readerMarker = "{{reader}}";
export const readerMentionsSchema = z.array(z.number().int().nonnegative()).max(1000);

function namedReference(nickname: string, particle = "", suffix = "") {
  const last = nickname.charCodeAt(nickname.length - 1) - 0xac00;
  const final = last >= 0 && last <= 11171 ? last % 28 : undefined;
  if (!particle || final === undefined) return nickname + particle + suffix;
  if (particle === "로" || particle === "으로") return nickname + (final === 0 || final === 8 ? "로" : "으로") + suffix;
  const pair = particles.find(pair => pair.some(form => form === particle));
  return nickname + (pair ? pair[final ? 0 : 1] : particle) + suffix;
}

/** Replace only model-marked references, recording offsets into the stored author prose. */
export function renderReaderDraft(draft: string, nickname: string) {
  const readerMentions: number[] = [];
  let text = "", cursor = 0;
  for (let index = draft.indexOf(readerMarker); index !== -1; index = draft.indexOf(readerMarker, cursor)) {
    text += draft.slice(cursor, index);
    readerMentions.push(text.length);
    const end = index + readerMarker.length;
    const particle = followingParticle.exec(draft.slice(end));
    text += namedReference(nickname, particle?.[1], particle?.[2]);
    cursor = end + (particle?.[0].length ?? 0);
  }
  return { text: text + draft.slice(cursor), readerMentions };
}

export function renderMarkedReaderMentions(text: string, authorNickname: string, buyerNickname: string, offsets: unknown) {
  const parsed = readerMentionsSchema.safeParse(offsets);
  if (!parsed.success || !authorNickname || !buyerNickname || buyerNickname === authorNickname) return text;
  let result = "", cursor = 0;
  for (const index of parsed.data) {
    if (index < cursor || !text.startsWith(authorNickname, index)) return text;
    const end = index + authorNickname.length;
    const particle = followingParticle.exec(text.slice(end));
    result += text.slice(cursor, index) + namedReference(buyerNickname, particle?.[1], particle?.[2]);
    cursor = end + (particle?.[0].length ?? 0);
  }
  return result + text.slice(cursor);
}

export function personalizeNovelText(text: string, authorNickname: string, buyerNickname: string) {
  if (!authorNickname || !buyerNickname || authorNickname === buyerNickname) return text;
  const name = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])${escapePattern(authorNickname)}(?:(${particlePattern})([는도만]?))?(?![\\p{L}\\p{M}\\p{N}_])`, "gu");
  return text.replace(name, (_match, particle: string | undefined, suffix: string | undefined) => namedReference(buyerNickname, particle, suffix));
}
