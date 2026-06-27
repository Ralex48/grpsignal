import { marketingMetadata } from "@/lib/seo";
import { DownloadPage } from "../../components/MarketingPages";

export const metadata = marketingMetadata("download", "ru");

export default function Page() {
  return <DownloadPage locale="ru" />;
}
