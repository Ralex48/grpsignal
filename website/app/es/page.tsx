import { marketingMetadata } from "@/lib/seo";
import { HomePage } from "../components/MarketingPages";

export const metadata = marketingMetadata("home", "es");

export default function Page() {
  return <HomePage locale="es" />;
}
