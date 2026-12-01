"use client";
import { formatStoryForReading } from "@/lib/novel/scene-headings";
import { useEffect, useRef, useState, type ReactNode, type FormEvent } from "react";
import { CheckinDot, useCheckinInbox } from "./CheckinInbox";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAccount } from "./AccountProvider";
import { useStudioSession } from "./CharacterStudio";
import { jsonApi, invalidateApiReads } from "@/lib/platform/commerce";
import { trackAnalyticsEvent } from "@/lib/platform/analytics";
import { accountEnabled } from "@/lib/account/client";
import { libraryNovelComplete, libraryNovels, novelChapters, novelComplete } from "@/lib/account/library";
import { snapshotSchema, type StudioSnapshot } from "@/lib/platform/snapshot";
import { STORE_PRICE } from "@/lib/account/policy";
import { UserRound, Heart, ChevronDown, ChevronLeft, ChevronRight, MessageCircle, BookOpen, LogOut, Pencil, Trash2, LoaderCircle, RefreshCw, X, Images } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionConfirm } from "./ActionConfirm";
import NotificationSettings from "./NotificationSettings";
import CachedImage from "./CachedImage";
import { imageAssetKey } from "@/lib/platform/image-cache";
import { novelIllustration } from "@/lib/characters/gallery";
import { readChapter, saveChapter } from "@/lib/account/reading-progress";
import {useScreenLoading} from "./ScreenLoading";
import HeartText from "./HeartText";
import WalletBalance from "./WalletBalance";
import { invalidateCharacterPreviews } from "@/lib/platform/character-previews";

const errorText = (error: unknown) => error instanceof Error ? error.message : "요청을 완료하지 못했습니다.";
function DemoNotice() { return <p className="library-notice">로그인·저장 기능을 사용하려면 계정 모드를 설정해주세요.</p>; }
type SaleMedia = { original?: string; originalThumbnail?: string; gallery?: Record<string, string>; thumbnails?: Record<string, string> };
type SaleStatus = { listingId: string; active: boolean; count: number };

export function MyPageScreen() {
  const { user, account, logout, editProfile } = useAccount(); const { flushSave } = useStudioSession();
  const [notice, setNotice] = useState(""); const [busy, setBusy] = useState(false);
  useScreenLoading(busy);
  useEffect(() => { if (user) void flushSave().catch(error => setNotice(errorText(error))); }, []);
  async function run(work: () => Promise<unknown>) { if (busy) return; setBusy(true); setNotice(""); try { await work(); } catch (error) { setNotice(errorText(error)); } finally { setBusy(false); } }
  return <main className="native-page account-page"><div className="native-page-title"><h1>내 정보</h1></div><section className="native-profile-card"><div className="native-avatar large">{account?.avatarUrl ? <CachedImage src={account.avatarUrl} cacheKey={`profile:${account.avatarUrl.split("?")[0]}`} alt=""/> : <UserRound size={36}/>}</div><h2>{account?.profile?.display_name || "당신"}</h2><p>{account?.email ?? user?.email ?? "나만의 이야기를 만들어보세요"}</p><button className="native-outline" disabled={!account} onClick={editProfile}><Pencil size={14}/>프로필 수정</button></section>
    <Link className="native-reward-entry" href="/ideal/notices">공지사항 <ChevronRight size={18}/></Link>
    <Link className="native-reward-entry" href="/ideal/rewards">출석보상 <ChevronRight size={18}/></Link>
    <Link className="native-reward-entry" href="/ideal/support">문의하기 <ChevronRight size={18}/></Link>
    <Link className="native-reward-entry" href="/ideal/settlements">정산요청 <ChevronRight size={18}/></Link>
    {user && account?.isAdmin && <Link className="native-reward-entry" href="/ideal/admin">관리자 페이지 <ChevronRight size={18}/></Link>}
    <section className="native-wallet"><span><HeartText text="보유 하트"/></span><WalletBalance wallet={account?.wallet}/><Link className="native-account-primary" href="/ideal/heart-history" aria-label="하트 사용 이력"><HeartText text="하트 사용 이력"/> <ChevronRight size={16}/></Link></section>
    <section className="native-settings-list"><h2>내 계정정보</h2><dl><div><dt>닉네임</dt><dd>{account?.profile?.display_name || "당신"}</dd></div><div><dt>성별</dt><dd>{account?.profile?.gender || "선택 안 함"}</dd></div><div><dt>무료 대화</dt><dd>{account?.wallet.free_chats ?? 0}회</dd></div></dl><p>대화와 소설은 캐릭터를 선택하면 볼 수 있어요.</p></section>
    <NotificationSettings/>
    {!accountEnabled() && <DemoNotice/>}<div className="native-account-actions"><button className="native-account-primary" type="button" disabled={busy || !account} onClick={() => void run(logout)}><LogOut size={16}/>로그아웃</button></div>{notice && <p role="alert"><HeartText text={notice}/></p>}</main>;
}

export function LibraryDetailScreen({ kind }: { kind: "character" | "novel" }) {
  const unread=useCheckinInbox();
  const path = usePathname(); const id = path.split("/").at(-1)!;
  const { loadDocument, deleteCharacter } = useStudioSession(); const { refresh, account, user } = useAccount(); const router = useRouter(); const confirm = useActionConfirm();
  const [saleOpen, setSaleOpen] = useState(false);
  const [sale, setSale] = useState<SaleStatus | null>();
  const [saleError, setSaleError] = useState("");
  const [saleMedia, setSaleMedia] = useState<SaleMedia>();
  const [sourceGallery, setSourceGallery] = useState<StudioSnapshot["gallery"]>([]);
  const [coverJobId, setCoverJobId] = useState<string>();
  const [tab, setTab] = useState<"chat" | "novel">("chat");
  const [snapshot, setSnapshot] = useState<StudioSnapshot>(); const [image, setImage] = useState("");
  const [title, setTitle] = useState(""); const [description, setDescription] = useState("");
  const [selected, setSelected] = useState(1); const [notice, setNotice] = useState(""); const [busy, setBusy] = useState(false);
  const [loading,setLoading]=useState(accountEnabled);
  useScreenLoading(loading);
  const saleUrl = `/api/store?saleDocument=${id}&kind=${kind}`;
  async function fetchSale() {
    const result: { sale: SaleStatus | null } = await jsonApi(saleUrl);
    return result.sale;
  }
  useEffect(() => {
    let active = true; setSnapshot(undefined); setSaleOpen(false); setSaleMedia(undefined); setSourceGallery([]); setCoverJobId(undefined); setImage(""); setNotice(""); setSelected(kind === "novel" ? readChapter(user?.id ?? "demo", id) : 1);
    if (!accountEnabled()) return;
    setLoading(true);
    void (async () => {
      const doc = await jsonApi(`/api/account?document=${id}${kind === "character" ? "&media=1" : ""}`); const parsed = snapshotSchema.safeParse(doc.payload);
      if (!parsed.success) throw new Error("저장된 작품을 열 수 없습니다. 캐릭터 목록에서 다시 선택해주세요.");
      const saved = parsed.data;
      if (!active) return;
      const available = novelChapters(saved);
      if (kind === "novel" && available.length) { const stored=readChapter(user?.id ?? "demo",id); setSelected(available.some(chapter=>chapter.chapter===stored)?stored:1); }
      setSnapshot(saved); setTitle((kind === "character" ? saved.art.profile.name : doc.title).slice(0, 100)); setDescription(saved.art.summary);
      if (kind === "character") {
        setSaleMedia(doc.media);
        const art = doc.media?.original ? { imageUrl: doc.media.original } : await jsonApi(saved.art.jobId ? `/api/account?job=${saved.art.jobId}` : `/api/store?id=${saved.art.listingId}`);
        if (active) setImage(art.imageUrl ?? "");
      }
    })().catch(error => { if (active) setNotice(errorText(error)); }).finally(()=>{if(active)setLoading(false);});
    return () => { active = false; };
  }, [id, kind, user?.id]);
  useEffect(() => {
    let active = true;
    setSale(undefined); setSaleError("");
    if (accountEnabled() && user) void fetchSale().then(result => { if (active) setSale(result); })
      .catch(error => { if (active) setSaleError(errorText(error)); });
    return () => { active = false; };
  }, [saleUrl, user?.id]);
  useEffect(() => {
    if (kind !== "novel" || !saleOpen || !snapshot) return;
    let active = true;
    const loadMedia = (docId: string) => jsonApi(`/api/account?document=${docId}&media=1`).catch(() => undefined);
    void Promise.all([loadMedia(id), snapshot.id !== id ? loadMedia(snapshot.id) : undefined]).then(([novel, character]) => {
      if (!active) return;
      const source = snapshotSchema.safeParse(character?.payload);
      if (source.success) setSourceGallery(source.data.gallery);
      setSaleMedia({ ...novel?.media, gallery: {...character?.media?.gallery,...novel?.media?.gallery}, thumbnails: {...character?.media?.thumbnails,...novel?.media?.thumbnails} });
    });
    return () => { active = false; };
  }, [id, kind, saleOpen, snapshot]);
  async function run(work: () => Promise<unknown>, success: string) { if (busy) return; setBusy(true); setNotice(""); try { await work(); setNotice(success); return true; } catch (error) { setNotice(errorText(error)); return false; } finally { setBusy(false); } }
  async function publish(event: FormEvent) {
    event.preventDefault();
    if (busy || !canPublish || !title.trim()) return;
    if (kind === "character" && !await confirm({ title: "캐릭터를 서점에 등록할까요?", description: title.trim(), lines: [{ label: "판매금액", value: `${price.price}하트` }, { label: "판매 수수료", value: `-${price.sellerFee}하트` }, { label: "판매 후 수령", value: `${price.proceeds}하트` }], confirmLabel: "판매 등록" })) return;
    const success = await run(async () => { await jsonApi("/api/store", { action: kind === "novel" ? "publishNovel" : "publishCharacter", documentId: id, title: title.trim(), description: description.trim(), ...(coverJobId ? {coverJobId} : {}) }); await Promise.all([refresh(), fetchSale().then(setSale)]); }, "서점에 판매 등록했습니다.");
    if (success) setSaleOpen(false);
  }
  const chapters = snapshot ? novelChapters(snapshot) : [];
  const complete = !!snapshot && novelComplete(snapshot);
  const canPublish = sale !== undefined && (kind === "character" ? !!snapshot?.art.jobId && !sale : chapters.length > (sale?.count ?? 0));
  const price = STORE_PRICE[kind === "character" ? "character" : "chapter"];
  const author = account?.profile?.display_name || "당신";
  const saleCoverAndTitle = snapshot && <SaleCoverPicker snapshot={snapshot} sourceGallery={sourceGallery} media={saleMedia} original={image} selected={coverJobId} onSelect={setCoverJobId} disabled={busy}>
    <p className="sale-byline">{kind === "character" && `${snapshot.art.profile.name} · ${snapshot.art.profile.age}세 · `}작가 {author}</p>
    <label>{kind === "novel" ? "소설 제목" : "판매 제목"}<input required maxLength={100} value={title} onChange={event => setTitle(event.target.value)} disabled={busy}/></label>
  </SaleCoverPicker>;
  const novels = libraryNovels(account?.documents ?? []).filter(doc => doc.source_id === snapshot?.id || (!!snapshot?.story.documentId && (doc.id === snapshot.story.documentId || doc.novel_id === snapshot.story.documentId)));
  const saleToggle = sale && <button type="button" className="store-sale-switch" role="switch" aria-label="판매 상태" aria-checked={sale.active} disabled={busy} onClick={() => void run(async () => {
    await jsonApi("/api/store", { action: "setSaleStatus", listingId: sale.listingId, active: !sale.active, ...(kind === "character" ? { documentId: id } : {}) });
    setSale(await fetchSale());
  }, sale.active ? "판매를 중지했습니다." : "판매를 다시 시작했습니다.")}><span className="store-sale-track" aria-hidden="true"/>{sale.active ? "판매 중" : "판매 중지"}</button>;
  return <main className={`account-page native-page${kind === "novel" ? " novel-detail-page" : ""}`}><div className="library-detail-toolbar"><Link className="native-back native-library-back" href={kind === "novel" ? "/ideal/library" : "/ideal/characters"}><ChevronLeft size={18} aria-hidden="true" /><span>{kind === "novel" ? "서고" : "나의 캐릭터"}</span></Link>{kind === "novel" && <div className="library-sale-actions">{saleToggle}{(!sale || canPublish) && <button type="button" className="novel-sale-trigger" aria-label="서점에 판매 등록" disabled={busy || !canPublish} onClick={() => setSaleOpen(true)}>{sale ? "새 회차 등록" : "판매 등록"}</button>}</div>}</div>
    {saleError && <p role="status">{saleError}</p>}
    {!accountEnabled() ? <DemoNotice/> : !snapshot ? notice&&<p role="alert">{notice}</p> : <>
      {kind === "character" ? <><section className="account-panel character-detail">{image && <CachedImage src={image} cacheKey={imageAssetKey(snapshot.art)} alt={snapshot.art.profile.name}/>}<div><div className="character-name-row"><h2>{snapshot.art.profile.name}</h2>{unread[id]>0&&<CheckinDot/>}</div><p>{snapshot.art.profile.age}세 · {snapshot.art.profile.gender}</p><p>{snapshot.art.profile.personality}</p><p>{snapshot.art.profile.concept}</p></div></section>
      <div className="native-tabs" role="tablist" aria-label="캐릭터의 이야기"><button role="tab" aria-selected={tab === "chat"} onClick={() => setTab("chat")}>대화</button><button role="tab" aria-selected={tab === "novel"} onClick={() => setTab("novel")}>소설</button></div>
      {tab === "chat" ? <section className="native-session-list" role="tabpanel" aria-label="대화 목록"><button disabled={busy} onClick={() => void run(async () => { await loadDocument(id); router.push("/ideal/chat"); }, "대화를 열었습니다.")}><MessageCircle size={26}/><div><h3 className="character-name-row">{snapshot.art.profile.name}와의 대화 {unread[id]>0&&<CheckinDot/>}</h3><p>{snapshot.chat.archive?.filter(message => message.role === "assistant").at(-1)?.content.slice(0, 70) || "첫마디로 둘만의 이야기를 시작해보세요."}</p></div><ChevronRight size={18}/></button></section>
      : <section className="native-session-list" role="tabpanel" aria-label="소설 목록">{novels.map(doc => <Link href={`/ideal/novels/${doc.id}`} key={doc.id}><BookOpen size={28}/><div><h3>{doc.title}</h3><p>{doc.chapter}편 · {libraryNovelComplete(doc) ? "완결" : "연재 중"}</p></div><ChevronRight size={18}/></Link>)}<button disabled={busy} onClick={() => void run(async () => { await loadDocument(id); router.push("/ideal/story"); }, "이야기를 열었습니다.")}><BookOpen size={24}/><div><h3>{snapshot.story.storyState?.chapter ? "이야기 이어 쓰기" : "새 이야기 시작하기"}</h3><p>다음 이야기의 컨셉을 추가할 수 있어요.</p></div><ChevronRight size={18}/></button></section>}</>
      : <section className="account-panel novel-reading-panel"><h2>{title || "나의 소설"}</h2><p>{snapshot.art.profile.name}의 이야기 · {snapshot.story.storyState?.chapter ?? 0}편 · {complete ? "완결" : "연재 중"}</p>
        {chapters.length > 0 && <SavedNovelPages chapters={chapters} selected={selected} onSelect={chapter => { setSelected(chapter); saveChapter(user?.id ?? "demo",id,chapter); }} snapshot={snapshot} />}
        {!chapters.length && <p>이야기를 한 회차 이상 생성하고 저장하면 판매할 수 있어요.</p>}
      </section>}
      {kind === "novel" ? saleOpen && <BookshopDialog titleId="novel-sale-title" closeLabel="판매 등록 닫기" className="novel-sale-dialog" busy={busy} onClose={() => setSaleOpen(false)}>
        <h2 id="novel-sale-title">소설 판매 등록</h2><p>이 작품의 갤러리 삽화도 회차 구매자에게 함께 제공돼요. 연재 중인 소설도 판매할 수 있어요.</p>
        <dl className="novel-sale-prices"><div><dt>회차별 판매금액</dt><dd><HeartText text={`${price.price}하트`}/></dd></div><div><dt>판매 수수료</dt><dd><HeartText text={`−${price.sellerFee}하트`}/></dd></div><div><dt>판매 후 수령</dt><dd><HeartText text={`${price.proceeds}하트 / 회차`}/></dd></div></dl>
        <form className="publish-form sale-form" onSubmit={event => void publish(event)}>{saleCoverAndTitle}<label>작품 소개<textarea maxLength={2000} value={description} onChange={event => setDescription(event.target.value)} disabled={busy}/></label><button disabled={busy || !canPublish || !title.trim()}>{busy ? "등록 중…" : "판매 등록하기"}</button></form>
        {notice && <p role="status"><HeartText text={notice}/></p>}
      </BookshopDialog> : <section className="account-panel sale-panel"><h2>캐릭터 판매</h2>
        {snapshot.art.jobId ? <p>현재 캐릭터 갤러리의 이미지와 판매 등록 후 이 캐릭터에 추가하는 이미지가 구매자에게 공유돼요.</p> : <p>직접 생성한 캐릭터만 판매할 수 있습니다.</p>}
        {sale ? saleToggle : <>
        <form className="publish-form sale-form" onSubmit={event => void publish(event)}>{saleCoverAndTitle}<label>캐릭터 설명<textarea maxLength={2000} value={description} onChange={event => setDescription(event.target.value)} disabled={busy}/></label><button disabled={busy || !canPublish || !title.trim()}>{busy ? "등록 중…" : "서점에 판매 등록"}</button></form>
      </>}
      </section>}
      {kind === "character" && <button className="native-delete-character" disabled={busy} onClick={() => void (async () => {
        if (!await confirm({ title: "캐릭터를 삭제할까요?", description: "내 보관함의 캐릭터와 연결된 대화·소설이 삭제되고, 해당 작품의 판매가 중지됩니다. 기존 구매자의 작품과 결제·생성 작업 내역은 보존됩니다.", confirmLabel: "캐릭터 삭제", danger: true })) return;
        await run(() => deleteCharacter(id), "캐릭터를 삭제했습니다.");
      })()}>{busy ? <LoaderCircle size={16} className="spin"/> : <Trash2 size={16}/>}캐릭터 삭제</button>}
    </>}{snapshot && notice && !saleOpen && <p role="status"><HeartText text={notice}/></p>}</main>;
}

function SaleCoverPicker({snapshot, sourceGallery, media, original, selected, onSelect, disabled, children}: {snapshot: StudioSnapshot; sourceGallery: StudioSnapshot["gallery"]; media?: SaleMedia; original: string; selected?: string; onSelect: (id?: string) => void; disabled: boolean; children: ReactNode}) {
  const [expanded, setExpanded] = useState(false);
  const seen = new Set<string>();
  const images = [...sourceGallery, ...snapshot.gallery].flatMap(asset => {
    if (!asset.jobId || asset.jobId === snapshot.art.jobId || seen.has(asset.jobId)) return [];
    seen.add(asset.jobId);
    const url = media?.thumbnails?.[asset.jobId] || media?.gallery?.[asset.jobId];
    return url ? [{asset, url, jobId: asset.jobId}] : [];
  });
  const choice = images.find(image => image.jobId === selected);
  const defaultUrl = media?.originalThumbnail || media?.original || original;
  const preview = choice?.url || defaultUrl;
  const thumbnails = <div className="sale-cover-options" role="group" aria-label="갤러리 표지 선택">
    <button type="button" aria-label="기본 표지" aria-pressed={!selected} disabled={disabled} onClick={() => { onSelect(); setExpanded(false); }}>
      {defaultUrl ? <CachedImage src={defaultUrl} cacheKey={imageAssetKey(snapshot.art, media?.originalThumbnail ? "thumbnail" : "original")} alt=""/> : <Images size={19} aria-hidden="true"/>}
    </button>
    {images.map(({asset, url, jobId}) => <button key={jobId} type="button" aria-label={`표지 선택 ${asset.title}`} aria-pressed={selected === jobId} disabled={disabled} onClick={() => { onSelect(jobId); setExpanded(false); }}>
      <CachedImage src={url} cacheKey={imageAssetKey(asset, media?.thumbnails?.[jobId] ? "thumbnail" : "original")} alt="" loading="lazy"/>
    </button>)}
  </div>;
  return <div className="sale-cover-picker"><div className="sale-cover-row"><button type="button" className="store-cover sale-cover-preview" aria-label="갤러리에서 표지 선택" title="갤러리에서 표지 선택" aria-expanded={expanded} disabled={disabled} onClick={() => setExpanded(!expanded)}>
    {preview && <CachedImage src={preview} cacheKey={choice ? imageAssetKey(choice.asset, media?.thumbnails?.[choice.jobId] ? "thumbnail" : "original") : imageAssetKey(snapshot.art, media?.originalThumbnail ? "thumbnail" : "original")} alt=""/>}
    <span className="sale-cover-icon" aria-hidden="true"><Images size={12}/>표지</span>
  </button><div className="sale-heading-fields">{children}</div></div>
  {expanded && (images.length || defaultUrl ? thumbnails : <p role="status">선택할 갤러리 이미지가 없어요.</p>)}</div>;
}

function BookshopDialog({children,busy,onClose,titleId,closeLabel,className}:{children:ReactNode;busy:boolean;onClose:()=>void;titleId:string;closeLabel:string;className?:string}){
 const dialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{const element=dialog.current;const overflow=document.body.style.overflow;document.body.style.overflow="hidden";element?.showModal();return()=>{element?.close();document.body.style.overflow=overflow;};},[]);
 return <dialog ref={dialog} className={`bookshop-dialog ${className ?? ""}`} aria-labelledby={titleId} onCancel={event=>{event.preventDefault();if(!busy)onClose();}} onClose={event=>{if(!event.currentTarget.open&&!busy)onClose();}}><button type="button" className="sheet-close" aria-label={closeLabel} disabled={busy} onClick={onClose}><X size={20}/></button>{children}</dialog>;
}

function SavedNovelPages({ chapters, selected, onSelect, snapshot }: { chapters: { chapter: number; text: string }[]; selected: number; onSelect: (chapter: number) => void; snapshot: StudioSnapshot }) {
  const [start, setStart] = useState<{ x: number; y: number } | null>(null);
  const [background, setBackground] = useState<{ key: string; url: string }>();
  const illustration = novelIllustration(snapshot.gallery, snapshot.story.documentId, selected, snapshot.backgrounds.story);
  const backgroundAsset = illustration ?? snapshot.art;
  const backgroundJob = backgroundAsset.jobId;
  const backgroundListing = "listingId" in backgroundAsset ? backgroundAsset.listingId : undefined;
  const backgroundKey = imageAssetKey(backgroundAsset);
  useEffect(() => {
    let active = true;
    const endpoint = backgroundJob ? `/api/account?job=${backgroundJob}` : backgroundListing ? `/api/store?id=${backgroundListing}` : undefined;
    if (endpoint) void jsonApi(endpoint).then(data => { if (active && data.imageUrl) setBackground({ key: backgroundKey, url: data.imageUrl }); }).catch(() => { /* The manuscript stays readable if an image cannot be loaded. */ });
    return () => { active = false; };
  }, [backgroundJob, backgroundListing, backgroundKey]);
  const index = Math.max(0, chapters.findIndex(chapter => chapter.chapter === selected));
  const move = (delta: number) => onSelect(chapters[Math.max(0, Math.min(chapters.length - 1, index + delta))].chapter);
  return <div className="novel-reader-shell">
    <div className="story-page-navigation novel-side-navigation" role="group" aria-label="이야기 페이지 이동">
      <button type="button" aria-label="이전 이야기 보기" disabled={index === 0} onClick={() => move(-1)}><ChevronLeft size={18} aria-hidden="true" /></button>
      <button type="button" aria-label="다음 이야기 보기" disabled={index === chapters.length - 1} onClick={() => move(1)}><ChevronRight size={18} aria-hidden="true" /></button>
    </div>
    <article className="novel-reader story-pages saved-novel-reader" tabIndex={0}
      onKeyDown={event => { if (["ArrowLeft", "ArrowRight"].includes(event.key)) { event.preventDefault(); move(event.key === "ArrowLeft" ? -1 : 1); } }}
      onTouchStart={event => setStart(event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null)}
      onTouchCancel={() => setStart(null)}
      onTouchEnd={event => {
        setStart(null); if (!start || !event.changedTouches.length || event.touches.length) return;
        const dx = event.changedTouches[0].clientX - start.x, dy = event.changedTouches[0].clientY - start.y;
        if (Math.abs(dx) >= 60 && Math.abs(dx) > Math.abs(dy) * 1.5) move(dx < 0 ? 1 : -1);
      }}>{background?.key === backgroundKey && <CachedImage className="saved-novel-background" src={background.url} cacheKey={backgroundKey} alt=""/>}<div key={selected} className="story-page novel-text-scroll" tabIndex={0} aria-label="소설 본문"><h3>이야기 #{chapters[index].chapter}</h3><p>{formatStoryForReading(chapters[index].text)}</p></div></article>
  </div>;
}

type Listing = { id: string; seller_id: string | null; kind: "character" | "chapter"; title: string; description: string; active: boolean; created_at?: string; purchaseCount?: number; authorNickname?: string; characterName?: string; characterAge?: number; thumbnailUrl?: string; chapter?: number; novel?: { id: string; title: string; chapters: number } };

const HOT_PURCHASE_COUNT = 10;
const NEW_LISTING_AGE_MS = 7 * 24 * 60 * 60 * 1000;
function ListingBadges({ count = 0, registeredAt }: { count?: number; registeredAt?: string }) {
  const age = Date.now() - Date.parse(registeredAt ?? "");
  return <span className="bookshop-badges">
    {count >= HOT_PURCHASE_COUNT && <span className="bookshop-badge bookshop-badge-hot">Hot</span>}
    {age >= 0 && age < NEW_LISTING_AGE_MS && <span className="bookshop-badge bookshop-badge-new">New</span>}
  </span>;
}
export function StoreScreen() {
  const { user, account, refresh } = useAccount();
  const confirm = useActionConfirm(); const [filter, setFilter] = useState<"character" | "chapter">("character");
  const [data, setData] = useState<{ listings: Listing[]; owned: string[] }>(); const [notice, setNotice] = useState(""); const [busy, setBusy] = useState(false);
  const [expandedNovels, setExpandedNovels] = useState<string[]>([]);
  const [selectedCharacterId, setSelectedCharacterId] = useState<string>();
  const [loading, setLoading] = useState(accountEnabled);
  async function load(fresh = false) {
    setLoading(true);
    try {
      if (fresh) invalidateApiReads();
      setData(await jsonApi("/api/store"));
    } finally { setLoading(false); }
  }
  useEffect(() => { if (accountEnabled()) void load().catch(error => setNotice(errorText(error))); }, []);
  async function reloadCatalog() {
    setNotice("");
    try { await load(true); setNotice("서점을 새로고침했습니다."); }
    catch (error) { setNotice(errorText(error)); }
  }
  async function run(work: () => Promise<unknown>, success: string) { if (busy) return; setBusy(true); setNotice(""); try { await work(); await refresh(true); setNotice(success); } catch (error) { setNotice(errorText(error)); } finally { setBusy(false); } }
  const authorName = (listing: Listing) => listing.authorNickname?.trim();
  async function buy(listing: Listing) {
    const price = STORE_PRICE[listing.kind];
    if (!await confirm({ title: "이 작품을 구매할까요?", description: listing.title, lines: [{ label: "사용 하트", value: `${price.price}하트` }], confirmLabel: "구매하기" })) return;
    const character = listing.kind === "character";
    await run(async () => {
      await jsonApi("/api/store", { action: "buy", id: crypto.randomUUID(), listingId: listing.id });
      if (character && user) invalidateCharacterPreviews(user.id, listing.id);
      trackAnalyticsEvent(character ? "character_purchased" : "chapter_purchased");
      await load();
    }, character ? "구매한 캐릭터를 내 캐릭터에 등록했어요." : "구매했습니다.");
  }
  function listingAction(listing: Listing) {
    const price = STORE_PRICE[listing.kind]; const purchased = data?.owned.includes(listing.id);
    const character = listing.kind === "character";
    const registered = character && account?.documents.find(doc => doc.kind !== "chapter" && doc.listing_id === listing.id);
    return purchased ? character
          ? registered ? <Link className="bookshop-read-link" href={`/ideal/characters/${registered.id}`}>캐릭터 보기</Link> : <span>구매 완료</span>
          : <Link className="bookshop-read-link" href={`/ideal/library/${listing.novel?.id ?? listing.id}?listing=${listing.id}`}>회차 읽기</Link>
        : <button type="button" className="native-primary bookshop-purchase" aria-label={`${price.price}하트 구매`} disabled={busy || !listing.active} onClick={() => void buy(listing)}><span className="purchase-heart-amount">{price.price}<Heart size={13} fill="currentColor" aria-hidden="true"/></span> 구매</button>;
  }
  function listingCard(listing: Listing) {
    return <article className="store-listing bookshop-row" key={listing.id}>
      <div className="bookshop-copy"><h3>{listing.title}</h3>
      {listing.description && <p className="bookshop-description" title={listing.description}>{listing.description}</p>}</div>
      {listingAction(listing)}
    </article>;
  }
  const catalog = data?.listings.filter(item => item.seller_id !== user?.id) ?? [];
  const characters = catalog.filter(item => item.kind === "character");
  const selectedCharacter = characters.find(item => item.id === selectedCharacterId);
  const selectedAuthor = selectedCharacter && authorName(selectedCharacter);
  const groups = new Map<string, Listing[]>();
  for (const listing of catalog.filter(item => item.kind === "chapter")) { const id = listing.novel?.id ?? listing.id; groups.set(id, [...(groups.get(id) ?? []), listing]); }
  return <main className="account-page native-page"><div className="native-page-title"><div><h1>서점</h1><p>새로운 인연, 또 다른 이야기</p></div>{accountEnabled() ? <button type="button" className="native-title-icon" aria-label="서점 새로고침" title="서점 새로고침" disabled={busy || loading} onClick={() => void reloadCatalog()}><RefreshCw size={21} aria-hidden="true"/></button> : <BookOpen size={26}/>}</div><div className="native-tabs" role="tablist" aria-label="서점 분류"><button role="tab" aria-selected={filter === "character"} onClick={() => setFilter("character")}>캐릭터</button><button role="tab" aria-selected={filter === "chapter"} onClick={() => setFilter("chapter")}>소설</button></div>{!accountEnabled() ? <DemoNotice/> : <>
    {loading && <p role="status">판매 목록을 불러오는 중…</p>}
    {filter === "character" ? <section className="account-panel bookshop-character-panel" aria-label="서점 캐릭터">
      <div className="bookshop-character-grid">{characters.map(listing => <button type="button" className="bookshop-character-tile" key={listing.id} onClick={() => { setNotice(""); setSelectedCharacterId(listing.id); }}>
        <span className="store-cover">
          {listing.thumbnailUrl ? <CachedImage src={listing.thumbnailUrl} cacheKey={`listing-preview:${listing.id}:thumbnail`} loading="lazy" alt=""/> : <UserRound size={24} aria-hidden="true"/>}
          <ListingBadges count={listing.purchaseCount} registeredAt={listing.created_at}/>
        </span>
        <span className="bookshop-character-name" title={listing.characterName || listing.title}>{listing.characterName || listing.title}</span>
      </button>)}</div>
      {data && !characters.length && <div className="native-empty"><UserRound size={38}/><p>새로운 캐릭터를 기다리고 있어요.</p></div>}
      {selectedCharacter && <BookshopDialog titleId="bookshop-character-title" closeLabel="캐릭터 상세 닫기" className="bookshop-character-dialog" busy={busy} onClose={() => setSelectedCharacterId(undefined)}>
        <h2 id="bookshop-character-title">{selectedCharacter.characterName || selectedCharacter.title}</h2>
        {selectedCharacter.thumbnailUrl && <span className="store-cover"><CachedImage src={selectedCharacter.thumbnailUrl} cacheKey={`listing-preview:${selectedCharacter.id}:thumbnail`} alt=""/></span>}
        <p>{[selectedCharacter.characterAge ? `${selectedCharacter.characterAge}세` : undefined, selectedAuthor ? `작가 ${selectedAuthor}` : "작가 정보 없음"].filter(Boolean).join(" · ")}</p>
        {selectedCharacter.description && <p>{selectedCharacter.description}</p>}
        {listingAction(selectedCharacter)}
        {notice && <p role="status"><HeartText text={notice}/></p>}
      </BookshopDialog>}
    </section>
    : <section className="account-panel bookshop-list">{[...groups].map(([id, chapters]) => {
      const ordered = [...chapters].sort((a,b) => (a.chapter ?? 0) - (b.chapter ?? 0));
      const latest = ordered.at(-1)!;
      const cover = ordered.findLast(chapter => chapter.thumbnailUrl);
      const title = latest.novel?.title ?? latest.title;
      const author = ordered.map(authorName).findLast(Boolean);
      const expanded = expandedNovels.includes(id);
      return <div className="store-novel-group" key={id}><div className="bookshop-row">
        <button className="bookshop-novel-trigger" type="button" aria-expanded={expanded} onClick={() => setExpandedNovels(current => expanded ? current.filter(novel => novel !== id) : [...current, id])}>
          <span className="store-cover">{cover?.thumbnailUrl ? <CachedImage src={cover.thumbnailUrl} cacheKey={`listing-preview:${cover.id}:thumbnail`} loading="lazy" alt={`${title} 표지`}/> : <BookOpen size={24} aria-hidden="true"/>}</span>
          <span className="bookshop-copy">
            <strong>{title}</strong>
            <small className="store-byline">
              {author ? `작가 ${author}` : "작가 정보 없음"} ·{" "}
              <span className="bookshop-chapter-count">
                <span>{latest.novel?.chapters ?? ordered.length}편</span>
                <ListingBadges count={ordered.reduce((total, chapter) => total + (chapter.purchaseCount ?? 0), 0)} registeredAt={ordered.find(chapter => (chapter.chapter ?? 1) === 1)?.created_at}/>
              </span>
            </small>
          </span><ChevronDown size={16} aria-hidden="true"/>
        </button>
      </div>{expanded && <div className="bookshop-chapters">{ordered.map(listingCard)}</div>}</div>;
    })}{data && !groups.size && <div className="native-empty"><BookOpen size={38}/><p>첫 번째 이야기를 기다리고 있어요.</p></div>}</section>}
  </>}{notice && !selectedCharacter && <p role="status"><HeartText text={notice}/></p>}</main>;
}
