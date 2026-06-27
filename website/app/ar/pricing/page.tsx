import { marketingMetadata } from "@/lib/seo";
import { PricingPage } from "../../components/MarketingPages";

export const metadata = marketingMetadata("pricing", "ar");

export default function Page() {
  return <PricingPage locale="ar" />;
}
