import type { Metadata } from "next";
import { AccountContent } from "./AccountContent";

export const metadata: Metadata = {
  title: "grpsignal account",
  robots: { index: false, follow: false },
};

export default function Page() {
  return <AccountContent />;
}
