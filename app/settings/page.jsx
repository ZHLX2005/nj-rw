import SettingsApp from "@/components/SettingsApp";
import { getSettingsInfo } from "@/lib/settings";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "nj-rw 评审台 · 设置",
};

export default async function Page() {
  const info = await getSettingsInfo();
  return <SettingsApp initial={info} />;
}