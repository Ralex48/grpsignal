import { marketingMetadata } from "@/lib/seo";
import { PricingPage } from "../components/MarketingPages";

export const metadata = marketingMetadata("pricing", "en");

export default function Page() {
  return <PricingPage locale="en" />;
}
