import { marketingMetadata } from "@/lib/seo";
import { DownloadPage } from "../components/MarketingPages";

export const metadata = marketingMetadata("download", "en");

export default function Page() {
  return <DownloadPage locale="en" />;
}
