export const adminContentKinds = ["characters", "novels", "images"] as const;
export type AdminContentKind = typeof adminContentKinds[number];
export const adminImageKinds = ["character", "illustration", "outfit"] as const;
export type AdminImageKind = typeof adminImageKinds[number];

export type AdminContentItem = {
  id: string;
  title: string;
  updated_at: string;
  chapters?: number;
  imageKind?: AdminImageKind;
  thumbnailUrl?: string;
};

export type AdminContentPage = { items: AdminContentItem[]; hasMore: boolean };
export type AdminContentDetail =
  | { kind: "characters"; title: string; imageUrl?: string; age?: number; gender?: string;
      appearance?: string; personality?: string; concept?: string; funElement?: string }
  | { kind: "novels"; title: string; chapters: { chapter: number; text: string }[] }
  | { kind: "images"; title: string; imageUrl: string };
