import { marketingMetadata } from "@/lib/seo";
import { FaqPage } from "../../components/MarketingPages";

export const metadata = marketingMetadata("faq", "ar");

export default function Page() {
  return <FaqPage locale="ar" />;
}
