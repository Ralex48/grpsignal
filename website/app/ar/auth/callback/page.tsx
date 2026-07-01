import type { Metadata } from "next";
import { Suspense } from "react";
import { CallbackContent } from "../../../auth/callback/CallbackContent";

export const metadata: Metadata = {
  title: "تسجيل الدخول",
  robots: { index: false, follow: false },
};

export default function Page() {
  return (
    <Suspense fallback={null}>
      <CallbackContent localeOverride="ar" />
    </Suspense>
  );
}
