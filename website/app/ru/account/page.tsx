import type { Metadata } from "next";
import { AccountContent } from "../../account/AccountContent";

export const metadata: Metadata = {
  title: "Аккаунт grpsignal",
  robots: { index: false, follow: false },
};

export default function Page() {
  return <AccountContent localeOverride="ru" />;
}
