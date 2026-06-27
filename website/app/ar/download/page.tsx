import { marketingMetadata } from "@/lib/seo";
import { DownloadPage } from "../../components/MarketingPages";

export const metadata = marketingMetadata("download", "ar");

export default function Page() {
  return <DownloadPage locale="ar" />;
}
