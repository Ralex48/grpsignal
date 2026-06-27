import { marketingMetadata } from "@/lib/seo";
import { HomePage } from "../components/MarketingPages";

export const metadata = marketingMetadata("home", "ar");

export default function Page() {
  return <HomePage locale="ar" />;
}
