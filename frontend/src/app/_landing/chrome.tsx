import type { CSSProperties, ReactNode } from "react";
import Link from "next/link";

import { COMPANY, COMPANY_ADDRESS } from "./company";
import { CONTACT_EMAIL, contactMailto } from "./contact";
import { QMark } from "./q-mark";
import { SignInButton } from "./sign-in-button";
// The compiled design-token layer (design/language.dtcg.json → design-kit compile). The pages'
// colours are its `color.landing` and `color.logo` groups; landing.css reads only those variables.
import "@/config/tokens.css";
import "./landing.css";

/**
 * What the public pages in the landing look share (`/`, `/work`, `/play`, `/signup`, `/impressum`): the header, the footer
 * and a few small pieces. Server components; the look itself is `landing.css`.
 */

export type Hue = "cyan" | "blue" | "indigo" | "violet" | "magenta";
const INK: Record<Hue, string> = {
  cyan: "var(--ql-cyan-ink)",
  blue: "var(--ql-blue)",
  indigo: "var(--ql-indigo)",
  violet: "var(--ql-violet)",
  magenta: "var(--ql-magenta-ink)",
};
const BRIGHT: Record<Hue, string> = {
  cyan: "var(--ql-cyan)",
  blue: "var(--ql-blue)",
  indigo: "var(--ql-indigo)",
  violet: "var(--ql-violet)",
  magenta: "var(--ql-magenta)",
};

export function hueStyle(hue: Hue, bright = false): CSSProperties {
  return { "--c": bright ? BRIGHT[hue] : INK[hue] } as CSSProperties;
}

export function External({
  href,
  children,
  className,
}: {
  href: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <a
      className={`ql-ext${className ? ` ${className}` : ""}`}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      {children}
      <span className="ql-visually-hidden"> (opens in a new tab)</span>
    </a>
  );
}

/**
 * A link to the sign-up page. A plain anchor, not `next/link`: the pages that link there load
 * analytics and `/signup` must not, so the way over is a new document
 * (`src/lib/marketing-analytics-paths.ts`). Going there inside the app would load the page twice.
 */
export function SignupLink({
  children,
  className,
  id,
}: {
  children: ReactNode;
  className: string;
  id: string;
}) {
  return (
    <a className={className} href="/signup" data-ui-bridge-id={id}>
      {children}
    </a>
  );
}

type Page = "home" | "work" | "play" | "signup" | "impressum";
/** The film and the game end on the call to action, and the sign-up page is where it leads. */
const HAS_ITS_OWN: readonly Page[] = ["home", "play", "signup"];

/**
 * On a page that ends on the call to action its visitor first watches the film or plays, so the header
 * leaves it out.
 * Per width: every item above 700 px; Work, Sign in and the call to action below. The footer carries
 * the rest.
 */
export function LandingHeader({ current }: { current: Page }) {
  return (
    <header className="ql-top">
      <div className="ql-wrap">
        <Link className="ql-brand" href="/" aria-label="Qontinui home">
          <QMark id="ql-brand-gradient" />
          <span className="ql-wordmark">Qontinui</span>
        </Link>
        <nav className="ql-nav" aria-label="Main">
          <Link
            href="/work"
            aria-current={current === "work" ? "page" : undefined}
          >
            Work
          </Link>
          <Link className="ql-hide-sm" href="/#film">
            How it works
          </Link>
          <SignInButton />
          {HAS_ITS_OWN.includes(current) ? null : (
            <SignupLink
              className="ql-btn ql-btn-primary"
              id="landing-header-start-project"
            >
              Start a project
            </SignupLink>
          )}
        </nav>
      </div>
    </header>
  );
}

export function LandingFooter({ children }: { children?: ReactNode }) {
  return (
    <footer className="ql-footer">
      <div className="ql-wrap">
        <div className="ql-foot-row">
          <p>
            Qontinui builds software with AI agents.
            <br />
            {COMPANY.name}, {COMPANY_ADDRESS}
            <br />
            <a href={contactMailto("Qontinui")}>{CONTACT_EMAIL}</a>
          </p>
          <nav className="ql-foot-links" aria-label="More from Qontinui">
            <Link href="/work">Work</Link>
            <Link href="/how-it-works">How the factory works</Link>
            <External href="https://github.com/qontinui">GitHub</External>
            <Link href="/impressum">Impressum</Link>
            <Link href="/privacy">Privacy</Link>
            <Link href="/terms">Terms</Link>
            <Link href="/acceptable-use">Acceptable use</Link>
            <Link href="/responsible-use">Responsible use</Link>
          </nav>
        </div>
        <p className="ql-foundations">
          The{" "}
          <External href="https://github.com/qontinui/qontinui-runner">
            runner
          </External>
          ,{" "}
          <External href="https://github.com/qontinui/ui-bridge">
            UI Bridge
          </External>{" "}
          and the{" "}
          <External href="https://qontinui.github.io/multistate/">
            multistate
          </External>{" "}
          library behind the factory are open source. The mathematical models of
          software development are inspired by many of the concepts in the
          developer&apos;s latest publication in Springer&apos;s{" "}
          <External href="https://link.springer.com/article/10.1007/s10270-025-01319-9">
            <i>Software and Systems Modeling</i>
          </External>{" "}
          (2025).
        </p>
        {children}
      </div>
    </footer>
  );
}
