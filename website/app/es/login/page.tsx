import type { Metadata } from "next";
import { LoginContent } from "../../login/LoginContent";

export const metadata: Metadata = {
  title: "Iniciar sesión en grpsignal",
  robots: { index: false, follow: false },
};

export default function Page() {
  return <LoginContent localeOverride="es" />;
}
