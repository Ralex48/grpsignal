import type { Metadata } from "next";
import { CancelContent } from "./CancelContent";

export const metadata: Metadata = {
  title: "Early access",
  robots: { index: false, follow: false },
};

export default function BillingCancel() {
  return <CancelContent />;
}
