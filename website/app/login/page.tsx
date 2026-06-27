import type { Metadata } from "next";
import { LoginContent } from "./LoginContent";

export const metadata: Metadata = {
  title: "Log in to grpsignal",
  robots: { index: false, follow: false },
};

export default function Page() {
  return <LoginContent />;
}
