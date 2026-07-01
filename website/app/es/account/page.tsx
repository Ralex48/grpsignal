import type { Metadata } from "next";
import { AccountContent } from "../../account/AccountContent";

export const metadata: Metadata = {
  title: "Cuenta de grpsignal",
  robots: { index: false, follow: false },
};

export default function Page() {
  return <AccountContent localeOverride="es" />;
}
