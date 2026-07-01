import type { Metadata } from "next";
import { LoginContent } from "../../login/LoginContent";

export const metadata: Metadata = {
  title: "تسجيل الدخول إلى grpsignal",
  robots: { index: false, follow: false },
};

export default function Page() {
  return <LoginContent localeOverride="ar" />;
}
