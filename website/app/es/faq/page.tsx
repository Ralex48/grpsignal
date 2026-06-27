import { marketingMetadata } from "@/lib/seo";
import { FaqPage } from "../../components/MarketingPages";

export const metadata = marketingMetadata("faq", "es");

export default function Page() {
  return <FaqPage locale="es" />;
}
