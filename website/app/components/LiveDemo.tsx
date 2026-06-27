"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale } from "./LocaleProvider";
import { Reveal } from "./Reveal";
import { translations, type Locale } from "@/lib/translations";

/** One act of the loop = one focal panel. Keep in sync with --act-ms below. */
const ACT_MS = 5200;

type DemoMock = (typeof translations)["en"]["demo"]["mock"];

function FeedPanel({ mock }: { mock: DemoMock }) {
  return (
    <div className="demo-win demo-feed">
      <div className="demo-tab">
        <span className="demo-tab-dots" aria-hidden="true"><i /><i /><i /></span>
        <span className="demo-tab-url">web.telegram.org/k/#@nycapartments</span>
      </div>
      <div className="demo-chat-head">
        <span className="demo-chat-av" aria-hidden="true">NY</span>
        <span className="demo-chat-name">
          {mock.sources.hot}
          <small>{mock.chatMembers}</small>
        </span>
      </div>
      <div className="demo-msgs">
        <div className="demo-msg" dir="auto">{mock.feedMessages[0]} <span>14:31</span></div>
        <div className="demo-msg" dir="auto">{mock.feedMessages[1]} <span>14:33</span></div>
        <div className="demo-msg" dir="auto">{mock.feedMessages[2]} <span>14:35</span></div>
        <div className="demo-msg demo-post">
          <b className="demo-match-badge">{mock.matchBadge}</b>
          <mark>{mock.post.beds}</mark> {mock.post.areaText} <mark>{mock.post.noFee}</mark>{mock.post.noFeeSeparator}{mock.post.ownerText}
          {" "}<mark>{mock.post.price}</mark> {mock.post.tail}
          <span>14:37</span>
        </div>
      </div>
    </div>
  );
}

function HelperPanel({ mock }: { mock: DemoMock }) {
  return (
    <div className="demo-win demo-helper">
      <div className="demo-hp-top">
        <span className="demo-hp-dot" aria-hidden="true" />
        <b>grpsignal</b>
        <span className="demo-hp-suffix">{mock.helperLabel}</span>
        <span className="demo-hp-api"><i aria-hidden="true" />api :17872</span>
      </div>
      <div className="demo-slots">
        <div className="demo-slot demo-slot-hot">
          <div className="demo-slot-head">
            <span className="demo-slot-num">Chrome</span>
            <span className="demo-pill demo-pill-active"><i aria-hidden="true" />{mock.active}</span>
          </div>
          <h4>{mock.sources.hot}</h4>
          <span className="demo-slot-url">web.telegram.org/k/#@nycapartments</span>
          <div className="demo-slot-match"><b>{mock.post.noFee}</b> | {mock.justNow}</div>
        </div>
        <div className="demo-slot">
          <div className="demo-slot-head">
            <span className="demo-slot-num">Firefox</span>
            <span className="demo-pill demo-pill-active"><i aria-hidden="true" />{mock.active}</span>
          </div>
          <h4>{mock.sources.second}</h4>
          <span className="demo-slot-url">web.telegram.org/k/#@abudhabirentals</span>
        </div>
        <div className="demo-slot">
          <div className="demo-slot-head">
            <span className="demo-slot-num">Edge</span>
            <span className="demo-pill demo-pill-flip">
              <i aria-hidden="true" />
              <span className="demo-pill-was">{mock.notConfirmed}</span>
              <span className="demo-pill-now">{mock.active}</span>
            </span>
          </div>
          <h4>{mock.sources.third}</h4>
          <span className="demo-slot-url">web.telegram.org/k/#@sgbuysell</span>
        </div>
        {/* standby lives in dock rows, like the real Helper */}
        <div className="demo-slot demo-slot-standby">
          <span className="demo-slot-num">Chrome</span>
          <h4>nycroom</h4>
          <span className="demo-slot-url">web.telegram.org/k/#@nycroom</span>
          <span className="demo-pill demo-pill-standby"><i aria-hidden="true" />{mock.standby}</span>
        </div>
        <div className="demo-slot demo-slot-standby">
          <span className="demo-slot-num">Firefox</span>
          <h4>{mock.sources.fifth}</h4>
          <span className="demo-slot-url">web.telegram.org/k/#@berlinflats</span>
          <span className="demo-pill demo-pill-standby"><i aria-hidden="true" />{mock.standby}</span>
        </div>
      </div>
    </div>
  );
}

function PhonePanel({ replyFirst, mock }: { replyFirst: string; mock: DemoMock }) {
  return (
    <div className="demo-phone-wrap">
      <div className="demo-phone">
        <span className="demo-phone-notch" aria-hidden="true" />
        <div className="demo-bot-head">
          <span className="demo-bot-av" aria-hidden="true">
            <svg viewBox="0 0 1024 1024" focusable="false">
              <rect className="demo-bot-av-bg" x="41" y="41" width="942" height="942" rx="220" />
              <circle className="demo-bot-av-ring" cx="512" cy="512" r="329" />
              <circle className="demo-bot-av-field" cx="512" cy="512" r="284" />
              <circle className="demo-bot-av-core" cx="512" cy="512" r="185" />
            </svg>
          </span>
          <span className="demo-bot-name">grpsignal <small>{mock.botLabel}</small></span>
        </div>
        <div className="demo-bot-chat">
          <span className="demo-day">{mock.today}</span>
          <div className="demo-bubble">
            <p>
              grpsignal<br />
              {mock.sources.hot}<br />
              {mock.keywordLabel}: {mock.post.noFee}
            </p>
            <p>
              {mock.post.beds} {mock.post.areaText} {mock.post.noFee}{mock.post.noFeeSeparator}{mock.post.ownerText} {mock.post.price} {mock.post.tail}
            </p>
            <p>
              <span className="demo-link demo-link-msg">
                {mock.openMessage}: https://t.me/nycapartments/48213
                <i className="demo-tap" aria-hidden="true" />
              </span>
              <span className="demo-link">{mock.openProfile}: tg://user?id=712345678</span>
              <span className="demo-detected">{mock.detected}: 12 Jun 2026, 14:37</span>
            </p>
            <span className="demo-bubble-time">14:37</span>
          </div>
        </div>
      </div>
      <span className="demo-reply-chip">{replyFirst}</span>
    </div>
  );
}

export function LiveDemo({ localeOverride }: { localeOverride?: Locale }) {
  const { d: contextDict } = useLocale();
  const d = localeOverride ? translations[localeOverride] : contextDict;
  const [act, setAct] = useState(0);
  const [running, setRunning] = useState(false);
  const [started, setStarted] = useState(false);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  const hostRef = useRef<HTMLDivElement | null>(null);

  // Run the loop only while the stage is on screen; latch `started` on the
  // first sighting so the act-0 choreography doesn't play below the fold.
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) =>
        entries.forEach((e) => {
          setRunning(e.isIntersecting);
          if (e.isIntersecting) setStarted(true);
        }),
      { threshold: 0.25 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Reduced motion → show the whole story as one static frame.
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setReduced(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  // Advance acts; depending on `act` resets the clock after a manual jump too.
  // Hover or keyboard focus holds the current act (WCAG 2.2.2 pause).
  useEffect(() => {
    if (!running || reduced || paused) return;
    const t = setInterval(() => setAct((a) => (a + 1) % 3), ACT_MS);
    return () => clearInterval(t);
  }, [running, reduced, paused, act]);

  const renderStep = (s: (typeof d.demo.steps)[number], i: number, mobile = false) => (
    <button
      key={`${mobile ? "mobile" : "rail"}-${s.h}`}
      type="button"
      className={`demo-step${mobile ? " demo-step-mobile" : ""}${act === i && started && !reduced ? " on" : ""}`}
      onMouseEnter={() => {
        if (!reduced) {
          setAct(i);
          setPaused(true);
        }
      }}
      onFocus={() => {
        if (!reduced) setAct(i);
      }}
      onClick={() => setAct(i)}
      disabled={reduced}
      aria-pressed={reduced ? undefined : act === i}
    >
      <span className="demo-step-bar" aria-hidden="true"><i /></span>
      <h3>{s.h}</h3>
      <p>{s.p}</p>
    </button>
  );

  return (
    <section
      className="section"
      id="demo"
      style={{ "--act-ms": `${ACT_MS}ms` } as React.CSSProperties}
    >
      <div className="container">
        <Reveal as="div" className="section-head">
          <span className="eyebrow">{d.demo.eyebrow}</span>
          <h2 className="display">
            {d.demo.title1}<em>{d.demo.titleEm}</em>.
          </h2>
          <p className="lede">{d.demo.lede}</p>
        </Reveal>

        <div
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
          onFocus={() => setPaused(true)}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setPaused(false);
          }}
        >
          <Reveal delay={1}>
            <div
              className="demo-board"
              data-act={reduced ? "static" : act}
              data-running={started ? "true" : "false"}
              dir="ltr"
              ref={hostRef}
            >
              <div className="demo-panel-stack demo-panel-stack-feed">
                <FeedPanel mock={d.demo.mock} />
                {renderStep(d.demo.steps[0], 0, true)}
              </div>
              <div className="demo-panel-stack demo-panel-stack-helper">
                <HelperPanel mock={d.demo.mock} />
                {renderStep(d.demo.steps[1], 1, true)}
              </div>
              <div className="demo-panel-stack demo-panel-stack-phone">
                <PhonePanel replyFirst={d.demo.replyFirst} mock={d.demo.mock} />
                {renderStep(d.demo.steps[2], 2, true)}
              </div>
              <div className="demo-wire" aria-hidden="true"><i /><b /></div>
              <span className="demo-timer"><bdi>{d.demo.timer}</bdi> · ≈2s</span>
            </div>
          </Reveal>

          <div className={`demo-rail${reduced ? " static" : ""}`}>
            {d.demo.steps.map((s, i) => renderStep(s, i))}
          </div>
        </div>
      </div>
    </section>
  );
}
