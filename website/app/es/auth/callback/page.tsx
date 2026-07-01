import type { Metadata } from "next";
import { Suspense } from "react";
import { CallbackContent } from "../../../auth/callback/CallbackContent";

export const metadata: Metadata = {
  title: "Inicio de sesión",
  robots: { index: false, follow: false },
};

export default function Page() {
  return (
    <Suspense fallback={null}>
      <CallbackContent localeOverride="es" />
    </Suspense>
  );
}
