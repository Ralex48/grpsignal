import type { Metadata } from "next";
import { EarlyAccessContent } from "./EarlyAccessContent";

export const metadata: Metadata = {
  title: "Start grpsignal free pilot",
  description: "Start free grpsignal pilot access without a payment method.",
};

export default function Page() {
  return <EarlyAccessContent />;
}
