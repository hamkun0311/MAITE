"use client";

import { useEffect, useState } from "react";
import { adminContentKinds, type AdminContentDetail, type AdminContentKind, type AdminContentPage, type AdminImageKind } from "@/lib/account/admin-content";
import { jsonApi } from "@/lib/platform/commerce";

const kindLabels: Record<AdminContentKind, string> = { characters: "캐릭터", novels: "소설", images: "이미지" };
const imageLabels: Record<AdminImageKind, string> = { character: "캐릭터 이미지", illustration: "소설 삽화", outfit: "대화 장면 이미지" };
const dateFormat = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeZone: "Asia/Seoul" });
const errorText = (error: unknown) => error instanceof Error ? error.message : "작품을 불러오지 못했습니다.";

export default function AdminAccountContent({ userId }: { userId: string }) {
  const [kind, setKind] = useState<AdminContentKind>();
  return <section className="account-panel support-form" aria-label="사용자가 만든 콘텐츠">
    <h2>사용자가 만든 콘텐츠</h2>
    <nav className="admin-nav" aria-label="콘텐츠 종류">
      {adminContentKinds.map(item => <button type="button" key={item} aria-pressed={kind === item} onClick={() => setKind(item)}>
        {kindLabels[item]}
      </button>)}
    </nav>
    {kind && <ContentList key={kind} userId={userId} kind={kind}/>}
  </section>;
}

function ContentList({ userId, kind }: { userId: string; kind: AdminContentKind }) {
  const [page, setPage] = useState(0);
  const [result, setResult] = useState<{ page: number; data: AdminContentPage }>();
  const [selected, setSelected] = useState<string>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    const params = new URLSearchParams({ section: "content", userId, kind, page: String(page) });
    void jsonApi(`/api/admin?${params}`).then((data: AdminContentPage) => {
      if (active) setResult({ page, data });
    }).catch(error => { if (active) setError(errorText(error)); });
    return () => { active = false; };
  }, [userId, kind, page, retry]);
  if (selected) return <>
    <div className="support-actions"><button type="button" onClick={() => setSelected(undefined)}>작품 목록으로</button></div>
    <ContentDetail userId={userId} kind={kind} id={selected}/>
  </>;
  const list = result?.page === page ? result.data : undefined;
  const loading = !list && !error;
  return <>
    {loading && <p role="status">작품 목록을 불러오는 중…</p>}
    {error && <div><p role="alert">{error}</p><button type="button" onClick={() => setRetry(value => value + 1)}>다시 불러오기</button></div>}
    {list?.items.length === 0 && <p>이 페이지에 표시할 작품이 없습니다.</p>}
    {list?.items.map(item => <article className="admin-listing admin-account-row" key={item.id}>
      <div className="admin-content-summary">
        {item.thumbnailUrl && <img className="admin-content-thumb" alt="" src={item.thumbnailUrl} loading="lazy" referrerPolicy="no-referrer"/>}
        <div><h3>{item.title}</h3><small>
          {item.imageKind && `${imageLabels[item.imageKind]} · `}
          {item.chapters !== undefined && `${item.chapters}편 · `}
          {dateFormat.format(new Date(item.updated_at))}
        </small></div>
      </div>
      <button type="button" onClick={() => setSelected(item.id)} aria-label={`${item.title} 보기`}>보기</button>
    </article>)}
    <nav className="support-actions" aria-label="작품 목록 페이지">
      <button type="button" disabled={loading || page === 0} onClick={() => setPage(page - 1)}>이전</button>
      <span aria-current="page">{page + 1}페이지</span>
      <button type="button" disabled={!list?.hasMore} onClick={() => setPage(page + 1)}>다음</button>
    </nav>
  </>;
}

function ContentDetail({ userId, kind, id }: { userId: string; kind: AdminContentKind; id: string }) {
  const [detail, setDetail] = useState<AdminContentDetail>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [selectedChapter, setSelectedChapter] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    const params = new URLSearchParams({ section: "content-detail", userId, kind, id });
    void jsonApi(`/api/admin?${params}`).then((data: AdminContentDetail) => { if (active) setDetail(data); })
      .catch(error => { if (active) setError(errorText(error)); });
    return () => { active = false; };
  }, [userId, kind, id, retry]);
  if (error) return <div><p role="alert">{error}</p><button type="button" onClick={() => setRetry(value => value + 1)}>다시 불러오기</button></div>;
  if (!detail) return <p role="status">작품을 불러오는 중…</p>;
  return <>
    <h3>{detail.title}</h3>
    {detail.kind !== "novels" && detail.imageUrl &&
      <img className="admin-content-original" src={detail.imageUrl} alt={detail.title} referrerPolicy="no-referrer"/>}
    {detail.kind === "characters" && <dl className="settlement-details admin-content-text">
      {([["나이", detail.age], ["성별", detail.gender], ["외모", detail.appearance], ["성격", detail.personality],
        ["컨셉", detail.concept], ["재미요소", detail.funElement]] as const).map(([label, value]) => value &&
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>}
    {detail.kind === "novels" && (detail.chapters.length ? <>
      <label>회차 선택<select value={selectedChapter} onChange={event => setSelectedChapter(Number(event.target.value))}>
        {detail.chapters.map((chapter, index) => <option key={chapter.chapter} value={index}>{chapter.chapter}화</option>)}
      </select></label>
      <p className="admin-content-text">{detail.chapters[selectedChapter]?.text}</p>
    </> : <p>저장된 원고가 없습니다.</p>)}
  </>;
}
