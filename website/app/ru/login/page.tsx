import type { Metadata } from "next";
import { LoginContent } from "../../login/LoginContent";

export const metadata: Metadata = {
  title: "Вход в grpsignal",
  robots: { index: false, follow: false },
};

export default function Page() {
  return <LoginContent localeOverride="ru" />;
}
