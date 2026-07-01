import type { Metadata } from "next";
import { EarlyAccessContent } from "../../early-access/EarlyAccessContent";

export const metadata: Metadata = {
  title: "تجربة grpsignal المجانية",
  description: "ابدأ وصول grpsignal التجريبي المجاني بدون طريقة دفع.",
};

export default function Page() {
  return <EarlyAccessContent localeOverride="ar" />;
}
