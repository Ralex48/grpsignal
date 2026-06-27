import { marketingMetadata } from "@/lib/seo";
import { PricingPage } from "../../components/MarketingPages";

export const metadata = marketingMetadata("pricing", "ru");

export default function Page() {
  return <PricingPage locale="ru" />;
}
