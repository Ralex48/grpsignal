import type { Metadata } from "next";
import { TermsContent } from "./TermsContent";

export const metadata: Metadata = { title: "Terms" };

export default function Terms() {
  return <TermsContent />;
}
