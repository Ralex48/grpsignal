import type { Metadata } from "next";
import { EarlyAccessContent } from "../../early-access/EarlyAccessContent";

export const metadata: Metadata = {
  title: "Piloto gratis de grpsignal",
  description: "Inicia el acceso piloto gratuito de grpsignal sin método de pago.",
};

export default function Page() {
  return <EarlyAccessContent localeOverride="es" />;
}
