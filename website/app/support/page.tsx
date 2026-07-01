import type { Metadata } from "next";
import { Footer } from "@/app/components/Footer";
import { SubHeader } from "@/app/components/SubHeader";
import { site } from "@/lib/site";

export const metadata: Metadata = {
  title: "Support",
  description: "Support contact and safe diagnostic guidance for grpsignal.",
};

export default function SupportPage() {
  return (
    <>
      <SubHeader />
      <main className="section">
        <div className="container prose">
          <span className="eyebrow">Support</span>
          <h1 className="display" style={{ marginTop: 14 }}>grpsignal support</h1>

          <section>
            <h2>Contact</h2>
            <p>
              For pilot support, setup help, account questions, or deletion requests,
              email <a href={`mailto:${site.support.email}`}>{site.support.email}</a>.
            </p>
            <p>
              Support is manual during the early public pilot. Include your browser,
              operating system, and the safe Support diagnostics text from the
              extension or Helper when relevant.
            </p>
          </section>

          <section>
            <h2>What to include</h2>
            <ul>
              <li>What you expected to happen.</li>
              <li>What happened instead.</li>
              <li>Whether you were using the browser extension, Workspace Helper, or grpsignal bot alerts.</li>
              <li>Safe diagnostics copied from the app or extension.</li>
            </ul>
          </section>

          <section>
            <h2>What not to send</h2>
            <ul>
              <li>Do not send Telegram passwords, API keys, license keys, bot tokens, or payment credentials.</li>
              <li>Do not send raw group message text unless support specifically asks and you choose to share it.</li>
              <li>Do not send full browser storage exports or raw DOM dumps.</li>
            </ul>
          </section>

          <section>
            <h2>Privacy reminder</h2>
            <p>
              grpsignal monitoring is local-first. Optional grpsignal bot alerts send
              matched alert text through the grpsignal relay and Telegram only after
              you connect the bot.
            </p>
          </section>
        </div>
      </main>
      <Footer />
    </>
  );
}
