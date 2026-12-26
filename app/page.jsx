import ReviewApp from "@/components/ReviewApp";
import { loadReviewData } from "@/lib/data";

export const dynamic = "force-dynamic";

export default async function Page() {
  const initial = await loadReviewData();
  return <ReviewApp initial={initial} />;
}