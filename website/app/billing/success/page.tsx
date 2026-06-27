import type { Metadata } from "next";
import { SuccessContent } from "./SuccessContent";

export const metadata: Metadata = {
  title: "Early access",
  robots: { index: false, follow: false },
};

export default function BillingSuccess() {
  return <SuccessContent />;
}
