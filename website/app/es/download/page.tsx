import { marketingMetadata } from "@/lib/seo";
import { DownloadPage } from "../../components/MarketingPages";

export const metadata = marketingMetadata("download", "es");

export default function Page() {
  return <DownloadPage locale="es" />;
}
