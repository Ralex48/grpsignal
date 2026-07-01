import type { Metadata } from "next";
import { EarlyAccessContent } from "../../early-access/EarlyAccessContent";

export const metadata: Metadata = {
  title: "Бесплатный пилот grpsignal",
  description: "Запустите бесплатный пилотный доступ grpsignal без платежного метода.",
};

export default function Page() {
  return <EarlyAccessContent localeOverride="ru" />;
}
