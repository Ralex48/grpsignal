import type { Metadata } from "next";
import { Suspense } from "react";
import { CallbackContent } from "./CallbackContent";

export const metadata: Metadata = {
  title: "Signing in",
  robots: { index: false, follow: false },
};

export default function Page() {
  return (
    <Suspense fallback={null}>
      <CallbackContent />
    </Suspense>
  );
}
