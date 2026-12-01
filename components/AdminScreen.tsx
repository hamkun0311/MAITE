"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ChevronLeft, ShieldCheck } from "lucide-react";
import { jsonApi } from "@/lib/platform/commerce";
import { useAccount } from "./AccountProvider";
import { useActionConfirm } from "./ActionConfirm";
import { NoticeBoard } from "./NoticeScreen";
import { InquiryBoard } from "./SupportScreen";
import { SettlementBoard } from "./SettlementScreen";
import { HeartHistoryEntries, type HistoryPage } from "./HeartHistoryScreen";
import WalletBalance from "./WalletBalance";
import AdminAccountContent from "./AdminAccountContent";

const sections = ["공지사항", "문의", "정산", "캐릭터 판매", "소설 판매", "사용자 계정"] as const;
type Section = typeof sections[number];
const errorText = (error: unknown) => error instanceof Error ? error.message : "요청을 완료하지 못했습니다.";
const dateFormat = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeZone: "Asia/Seoul" });

export default function AdminScreen() {
  const { user } = useAccount();
  return <main className="account-page native-page support-page admin-page">
    <Link className="native-back" href="/ideal/mypage"><ChevronLeft size={18}/>내 정보</Link>
    <div className="native-page-title"><div><h1>관리자 페이지</h1></div><ShieldCheck size={25}/></div>
    {user ? <AdminWorkspace key={user.id} operatorId={user.id}/> : <p>관리자 계정으로 로그인해주세요.</p>}
  </main>;
}

function AdminWorkspace({ operatorId }: { operatorId: string }) {
  const [section, setSection] = useState<Section>("공지사항");
  const [access, setAccess] = useState<{ ok: boolean; error?: string }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    void jsonApi("/api/admin").then(() => { if (active) setAccess({ ok: true }); })
      .catch(error => { if (active) setAccess({ ok: false, error: errorText(error) }); });
    return () => { active = false; };
  }, [retry]);
  if (!access) return <p role="status">관리자 권한 확인 중…</p>;
  if (!access.ok) return <section className="account-panel"><p role="alert">{access.error}</p>
    <button type="button" onClick={() => { setAccess(undefined); setRetry(value => value + 1); }}>다시 확인</button></section>;
  return <>
    <nav className="admin-nav" aria-label="관리자 메뉴">{sections.map(item =>
      <button key={item} type="button" aria-pressed={section === item} onClick={() => setSection(item)}>{item}</button>)}
    </nav>
    {section === "공지사항" && <NoticeBoard/>}
    {section === "문의" && <InquiryBoard moderation/>}
    {section === "정산" && <SettlementBoard moderation/>}
    {section === "캐릭터 판매" && <ListingBoard key="character" kind="character"/>}
    {section === "소설 판매" && <ListingBoard key="chapter" kind="chapter"/>}
    {section === "사용자 계정" && <AccountBoard operatorId={operatorId}/>}
  </>;
}

type Listing = { id: string; title: string; active: boolean; moderated_at: string | null; chapter: number | null;
  novel_title: string | null; author: string | null; created_at: string };
type Listings = { listings: Listing[]; hasMore: boolean };

function ListingBoard({ kind }: { kind: "character" | "chapter" }) {
  const confirm = useActionConfirm();
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [list, setList] = useState<Listings>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ section: "listings", kind, search, page: String(page) });
    void jsonApi(`/api/admin?${params}`).then((data: Listings) => { if (active) setList(data); })
      .catch(error => { if (active) { setList(undefined); setError(errorText(error)); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [kind, search, page, revision]);

  async function stop(item: Listing) {
    setSaving(true);
    setMessage("");
    setError("");
    try {
      if (!await confirm({
        title: "판매를 중지할까요?", description: kind === "chapter"
          ? "이 소설의 모든 등록 회차를 중지합니다. 기존 구매자는 계속 읽을 수 있어요."
          : "이 캐릭터의 판매 등록을 중지합니다. 기존 구매자는 계속 이용할 수 있어요.",
        lines: [{ label: "작품", value: item.novel_title ?? item.title }], confirmLabel: "판매 중지", danger: true,
      })) return;
      await jsonApi("/api/admin", { action: "stopSale", kind, listingId: item.id });
      setMessage("판매를 중지했습니다.");
      setRevision(value => value + 1);
    } catch (error) { setError(errorText(error)); }
    finally { setSaving(false); }
  }

  return <section className="account-panel support-form" aria-busy={loading}>
    <h2>{kind === "character" ? "캐릭터 판매" : "소설 판매"}</h2>
    <form className="support-form" onSubmit={event => {
      event.preventDefault(); setSearch(draft.trim()); setPage(0); setRevision(value => value + 1); setMessage("");
    }}>
      <label>작품 제목<input maxLength={120} type="search" value={draft} onChange={event => setDraft(event.target.value)}/></label>
      <div className="support-actions"><button className="native-primary" disabled={loading || saving}>검색</button></div>
    </form>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {loading && !list && <p role="status">판매 목록 불러오는 중…</p>}
    {list && !list.listings.length && <p>해당하는 판매 상품이 없어요.</p>}
    {list?.listings.map(item => <article key={item.id} className="admin-listing">
      <div><h3>{item.novel_title ?? item.title}{item.chapter ? ` · ${item.chapter}화` : ""}</h3>
        <small>{item.author ? `${item.author} · ` : ""}{item.active ? "판매 중" : item.moderated_at ? "관리자 판매 중지" : "판매 중지"} · {dateFormat.format(new Date(item.created_at))}</small></div>
      {!item.moderated_at && <button type="button" disabled={loading || saving} onClick={() => void stop(item)}>판매 중지</button>}
    </article>)}
    <div className="support-actions">
      {page > 0 && <button type="button" disabled={loading || saving} onClick={() => setPage(page - 1)}>이전</button>}
      {list?.hasMore && <button type="button" disabled={loading || saving} onClick={() => setPage(page + 1)}>다음</button>}
      {error && !list && <button type="button" onClick={() => setRevision(value => value + 1)}>다시 불러오기</button>}
    </div>
  </section>;
}

type UserDetails = { id: string; email: string | null; display_name: string; created_at: string; transferable: number; bonus: number; free_chats: number };
type AccountList = { accounts: Pick<UserDetails, "id" | "email" | "display_name">[]; hasMore: boolean };
const emptyGrant = { kind: "bonus", amount: "", note: "" };
const findAccount = async (lookup: string): Promise<UserDetails> =>
  (await jsonApi("/api/admin", { action: "findAccount", lookup })).account;
const readHistory = (id: string, before?: string): Promise<HistoryPage> =>
  jsonApi(`/api/admin?${new URLSearchParams({ section: "history", id, ...(before ? { before } : {}) })}`);

function AccountBoard({ operatorId }: { operatorId: string }) {
  const confirm = useActionConfirm();
  const { refresh } = useAccount();
  const [lookup, setLookup] = useState("");
  const [list, setList] = useState<AccountList & { page: number }>();
  const [target, setTarget] = useState<UserDetails>();
  const [history, setHistory] = useState<HistoryPage>();
  const [grant, setGrant] = useState(emptyGrant);
  const [deletionEmail, setDeletionEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; message: string }>();
  const pending = useRef<{ payload: string; id: string } | undefined>(undefined);

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setFeedback(undefined);
    try { await work(); }
    catch (error) { setFeedback({ error: true, message: errorText(error) }); }
    finally { setBusy(false); }
  }

  function clearSelection() {
    setTarget(undefined);
    setHistory(undefined);
    setGrant(emptyGrant);
    setDeletionEmail("");
  }

  async function loadPage(page: number) {
    const result: AccountList = await jsonApi(`/api/admin?section=accounts&page=${page}`);
    setList({ ...result, page });
  }

  async function showAccount(lookup: string) {
    const found = await findAccount(lookup);
    setTarget(found);
    setHistory(await readHistory(found.id));
  }

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(async () => {
      clearSelection();
      const term = lookup.trim();
      if (!term) {
        await loadPage(1);
        return;
      }
      setList(undefined);
      await showAccount(term);
    });
  }

  async function grantHearts(event: FormEvent<HTMLFormElement>, account: UserDetails) {
    event.preventDefault();
    await run(async () => {
      const amount = Number(grant.amount);
      const input = { action: "grantHearts", userId: account.id, kind: grant.kind, amount, note: grant.note.trim() };
      if (!await confirm({ title: "하트를 지급할까요?", description: "지급 내역이 사용자의 하트 이력에 기록됩니다.", lines: [
        { label: "사용자", value: account.email ?? account.id },
        { label: "지급 수량", value: `${grant.kind === "bonus" ? "파란" : "빨간"} 하트 ${amount.toLocaleString()}개` },
      ], confirmLabel: "하트 지급" })) return;
      const payload = JSON.stringify(input);
      if (pending.current?.payload !== payload) pending.current = { payload, id: crypto.randomUUID() };
      await jsonApi("/api/admin", { ...input, id: pending.current.id });
      pending.current = undefined;
      setGrant(emptyGrant);
      setHistory(undefined);
      setFeedback({ error: false, message: "하트를 지급했습니다." });
      if (account.id === operatorId) void refresh().catch(() => undefined);
      try {
        const [updated, entries] = await Promise.all([findAccount(account.id), readHistory(account.id)]);
        setTarget(updated);
        setHistory(entries);
      } catch { setFeedback({ error: false, message: "하트를 지급했습니다. 최신 잔액은 계정을 다시 조회하면 볼 수 있어요." }); }
    });
  }

  async function removeAccount(event: FormEvent<HTMLFormElement>, account: UserDetails) {
    event.preventDefault();
    if (!account.email || deletionEmail.trim().toLowerCase() !== account.email.toLowerCase()) return;
    await run(async () => {
      if (!await confirm({
        title: "이 계정을 삭제할까요?",
        description: "로그인 계정, 보관함, 하트 잔액과 이력이 삭제됩니다. 구매자가 보유한 작품과 이미 처리된 정산 기록은 보존됩니다.",
        lines: [{ label: "이메일", value: account.email ?? "" }], confirmLabel: "계정 삭제", danger: true,
      })) return;
      await jsonApi("/api/admin", { action: "deleteAccount", userId: account.id, email: deletionEmail.trim() });
      clearSelection();
      setLookup("");
      setFeedback({ error: false, message: "계정 삭제 요청을 처리했습니다." });
      if (list) {
        const page = list.page > 1 && list.accounts.length === 1 && !list.hasMore ? list.page - 1 : list.page;
        setList(current => current && { ...current, accounts: current.accounts.filter(row => row.id !== account.id) });
        try { await loadPage(page); }
        catch { setFeedback({ error: false, message: "계정을 삭제했습니다. 계정 조회를 눌러 목록을 다시 불러올 수 있어요." }); }
      }
    });
  }

  return <div aria-busy={busy}>
    <form className="account-panel support-form" onSubmit={search}>
      <h2>사용자 계정 조회</h2>
      <label>이메일 또는 계정 ID<input maxLength={320} value={lookup} disabled={busy} onChange={event => setLookup(event.target.value)}/></label>
      <small>검색어를 비워 두면 전체 사용자를 15명씩 조회합니다.</small>
      <div className="support-actions"><button className="native-primary" disabled={busy}>계정 조회</button></div>
    </form>
    {list && !target && <section className="account-panel support-form" aria-label="전체 사용자">
      <h2>전체 사용자</h2>
      {!list.accounts.length && <p>이 페이지에 표시할 사용자가 없습니다.</p>}
      {list.accounts.map(account => <article className="admin-listing admin-account-row" key={account.id}>
        <div><h3>{account.display_name || "사용자"}</h3><small>{account.email ?? account.id}</small></div>
        <button type="button" disabled={busy} aria-label={`${account.email ?? account.id} 계정 보기`}
          onClick={() => void run(() => showAccount(account.id))}>계정 보기</button>
      </article>)}
      <nav className="support-actions" aria-label="사용자 목록 페이지">
        <button type="button" disabled={busy || list.page === 1} onClick={() => void run(() => loadPage(list.page - 1))}>이전</button>
        <span aria-current="page">{list.page}페이지</span>
        <button type="button" disabled={busy || !list.hasMore} onClick={() => void run(() => loadPage(list.page + 1))}>다음</button>
      </nav>
    </section>}
    {target && <>
      <section className="account-panel support-form">
        {list && <button className="native-outline" type="button" disabled={busy} onClick={() => { clearSelection(); setFeedback(undefined); }}>목록으로</button>}
        <h2>{target.display_name || "사용자"}</h2>
        <dl className="settlement-details">
          <dt>이메일</dt><dd>{target.email ?? "–"}</dd><dt>계정 ID</dt><dd>{target.id}</dd>
          <dt>가입일</dt><dd>{dateFormat.format(new Date(target.created_at))}</dd>
          <dt>보유 하트</dt><dd><WalletBalance wallet={target}/></dd>
        </dl>
      </section>
      <AdminAccountContent key={target.id} userId={target.id}/>
      <section className="account-panel support-form heart-history-page">
        <h2>하트 사용 이력</h2>
        {history && <HeartHistoryEntries entries={history.entries}/>}
        {(!history || history.next) && <div className="support-actions"><button type="button" disabled={busy} onClick={() => void run(async () => {
          const next = await readHistory(target.id, history?.next);
          setHistory({ ...next, entries: [...(history?.entries ?? []), ...next.entries] });
        })}>{history ? "이력 더 보기" : "이력 불러오기"}</button></div>}
      </section>
      <form className="account-panel support-form" onSubmit={event => void grantHearts(event, target)}>
        <h2>하트 지급</h2>
        <label>하트 종류<select value={grant.kind} disabled={busy} onChange={event => setGrant({ ...grant, kind: event.target.value })}>
          <option value="bonus">파란 하트</option><option value="transferable">빨간 하트</option></select></label>
        <label>수량<input type="number" required min={1} max={1_000_000} step={1} value={grant.amount} disabled={busy} onChange={event => setGrant({ ...grant, amount: event.target.value })}/></label>
        <label>지급 사유<textarea required maxLength={500} value={grant.note} disabled={busy} onChange={event => setGrant({ ...grant, note: event.target.value })}/></label>
        <div className="support-actions"><button className="native-primary" disabled={busy || !grant.note.trim()}>하트 지급</button></div>
      </form>
      {target.id !== operatorId && target.email && <form className="account-panel support-form" onSubmit={event => void removeAccount(event, target)}>
        <h2>계정 삭제 요청 처리</h2>
        <label>삭제 요청 이메일<input type="email" required maxLength={320} value={deletionEmail} disabled={busy} onChange={event => setDeletionEmail(event.target.value)}/></label>
        <div className="support-actions"><button className="admin-danger" disabled={busy || target.email.toLowerCase() !== deletionEmail.trim().toLowerCase()}>계정 삭제</button></div>
      </form>}
    </>}
    {feedback && <p className="account-panel" role={feedback.error ? "alert" : "status"}>{feedback.message}</p>}
  </div>;
}
