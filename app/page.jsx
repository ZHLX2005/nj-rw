import ReviewApp from "@/components/ReviewApp";
import { loadReviewDataState } from "@/lib/data";

export const dynamic = "force-dynamic";

export default async function Page() {
  const state = await loadReviewDataState();
  return <ReviewApp initial={state.data} initialEtag={state.etag} />;
}