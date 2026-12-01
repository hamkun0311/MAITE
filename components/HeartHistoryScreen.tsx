"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronLeft, Heart } from "lucide-react";
import { PRODUCTS } from "@/lib/account/policy";
import { jsonApi } from "@/lib/platform/commerce";
import { useAccount } from "./AccountProvider";
import HeartText from "./HeartText";
import { useScreenLoading } from "./ScreenLoading";
import WalletBalance from "./WalletBalance";

type Entry = { entry: string; reason: string; created_at: string; transferable: number; bonus: number };
export type HistoryPage = { entries: Entry[]; next?: string };
const reasons: Record<string, string> = {
  signup: "가입 보상", attendance: "출석 보상", pass: "패스 보상", ad_reward: "광고 보상",
  character: "캐릭터 생성", chat: "캐릭터 대화", story: "소설 생성", illustration: "소설 삽화 생성", outfit: "대화 이미지 생성",
  store_purchase: "서점 구매", store_sale: "서점 판매 수익", settlement_request: "정산 요청", settlement_cancelled: "정산 취소",
  generation_failed: "생성 실패 반환", generation_expired: "생성 만료 반환",
  image_policy_penalty: "이미지 생성 정책 위반 차감", character_policy_penalty: "캐릭터 생성 정책 위반 차감", admin_grant: "관리자 지급",
};
const date = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Seoul" });

function HeartChange({ amount, blue = false }: { amount: number; blue?: boolean }) {
  return <span className={blue ? "blue-heart" : undefined} aria-label={`${blue ? "파란" : "빨간"} 하트 ${Math.abs(amount)}개 ${amount > 0 ? "획득" : "사용"}`}>
    <Heart size={15} fill="currentColor" aria-hidden="true"/>{amount > 0 ? "+" : "−"}{Math.abs(amount).toLocaleString()}
  </span>;
}

export function HeartHistoryEntries({ entries }: { entries: Entry[] }) {
  if (!entries.length) return <p>아직 사용하거나 받은 내역이 없어요.</p>;
  return <ul className="heart-history-list">{entries.map(entry => {
    const product = PRODUCTS.find(product => product.id === entry.reason || ("legacyPlayIds" in product && product.legacyPlayIds.some(id => id === entry.reason)));
    const label = product ? ("dailyHearts" in product ? "패스 구매" : "하트 충전") : reasons[entry.reason] ?? "잔액 변동";
    return <li key={entry.entry}><div><strong><HeartText text={label}/></strong><time dateTime={entry.created_at}>{date.format(new Date(entry.created_at))}</time></div>
      <div className="heart-history-amounts">{entry.transferable !== 0 && <HeartChange amount={entry.transferable}/>} {entry.bonus !== 0 && <HeartChange amount={entry.bonus} blue/>}</div></li>;
  })}</ul>;
}

export default function HeartHistoryScreen() {
  const { user, account } = useAccount();
  const [history, setHistory] = useState<HistoryPage>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useScreenLoading(!!user && !history && !error);

  async function load(before?: string) {
    setBusy(true);
    setError("");
    try {
      const page: HistoryPage = await jsonApi(`/api/account?history=1${before ? `&before=${encodeURIComponent(before)}` : ""}`);
      setHistory(current => ({ ...page, entries: before ? [...(current?.entries ?? []), ...page.entries] : page.entries }));
    } catch (error) { setError(error instanceof Error ? error.message : "이력을 불러오지 못했습니다."); }
    finally { setBusy(false); }
  }
  useEffect(() => { if (user) void load(); }, [user?.id]);

  return <main className="native-page account-page heart-history-page">
    <Link className="native-back" href="/ideal/mypage"><ChevronLeft size={18}/>내 정보</Link>
    <div className="native-page-title"><h1><HeartText text="하트 사용 이력"/></h1></div>
    <section className="native-wallet"><span><HeartText text="보유 하트"/></span><WalletBalance wallet={account?.wallet}/></section>
    <section className="account-panel" aria-label="하트 사용 및 획득 내역" aria-busy={busy}>
      {!user && <p>로그인하면 사용 및 획득 내역을 확인할 수 있어요.</p>}
      {history && <HeartHistoryEntries entries={history.entries}/>}
      {error && <p role="alert"><HeartText text={error}/></p>}
      {(history?.next || error) && <button type="button" disabled={busy} onClick={() => void load(history?.next)}>{error ? "다시 시도" : "더 보기"}</button>}
    </section>
  </main>;
}
