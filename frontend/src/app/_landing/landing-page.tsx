import { Play } from "lucide-react";
import Link from "next/link";

import { BuiltPicture } from "./built-picture";
import { External, LandingFooter, LandingHeader } from "./chrome";
import { FilmInWords } from "./film/film-in-words";
import { FilmStage } from "./film/film-stage";
import { Opening } from "./opening/opening";
import { playIsOn } from "./play/switch";
import { SignedInRedirect } from "./signed-in-redirect";
import { StartPrompt } from "./start/start-prompt";
import { WhatHappens } from "./start/what-happens";
import { BUILT, TAPE_FIGURES, longMonth } from "./tape-stats";
import { TryIt } from "./try-it/try-it";
import "./sections.css";

/**
 * The public landing page at `/`: the customer's experience of Qontinui, from the first sentence to
 * a working application. Plan 2026-12-25-the-landing-page-shows-the-customer-experience-as-a-film
 * (qontinui-dev-notes) carries the audience derivation and the design brief.
 */
export function LandingPage() {
  return (
    <div className="qn-landing">
      <SignedInRedirect />
      <LandingHeader current="home" />
      <main>
        {/* One step only: the film. Signing up comes after it (operator, 2026-12-26). */}
        <Opening
          next={
            <a
              className="ql-btn ql-btn-primary ql-to-film"
              href="#film"
              data-ui-bridge-id="landing-hero-watch-film"
            >
              <Play aria-hidden="true" />
              An example project
            </a>
          }
        />
        <FilmStage />

        <div className="ql-try ql-blueprint">
          <div className="ql-wrap">
            <FilmInWords />
            <section id="try" aria-labelledby="ql-try-title">
              <div className="ql-try-head">
                <h2 id="ql-try-title" data-ui-bridge-id="landing-try-title">
                  Click anything and write what should change.
                </h2>
                <p>
                  This is the project from the film on day 14, with the same
                  figures. The example can carry out only the changes it
                  suggests, and nothing you write here is sent to us. On your
                  own project Qontinui does the work, and that takes longer.
                </p>
              </div>
              <TryIt />
            </section>
          </div>
        </div>

        {playIsOn() ? (
          <section className="ql-own" aria-labelledby="ql-own-title">
            <div className="ql-wrap">
              <h2 id="ql-own-title" data-ui-bridge-id="landing-play-title">
                What would it take with your own team?
              </h2>
              <div>
                <p>
                  Two companies need the same program: Halvorn orders it from
                  us, you build it with your own people.
                </p>
                <Link
                  className="ql-btn ql-btn-plain"
                  href="/play"
                  data-ui-bridge-id="landing-play-link"
                >
                  Play it: about five minutes
                </Link>
              </div>
            </div>
          </section>
        ) : null}

        <section className="ql-built" aria-labelledby="ql-built-title">
          <div className="ql-wrap">
            <h2 id="ql-built-title" data-ui-bridge-id="landing-built-title">
              Two products the factory built.
            </h2>
            <div className="ql-built-pair">
              <article className="ql-built-one">
                <BuiltPicture
                  wide="/landing/portofino-desktop.webp"
                  phone="/landing/portofino-phone-menu.webp"
                />
                <h3>Portofino Pizzeria</h3>
                <p>
                  An online ordering site for a pizzeria in Essen. The main
                  development took {BUILT.portofino.main.weeksInWords} weeks, in{" "}
                  {longMonth(BUILT.portofino.main.from)}.
                </p>
                <p className="ql-built-links">
                  <Link
                    href="/work#portofino"
                    data-ui-bridge-id="landing-built-portofino"
                  >
                    See how it was built
                    <span className="ql-visually-hidden">
                      : Portofino Pizzeria
                    </span>
                  </Link>
                  <External href="https://portofino-essen.com/">
                    Open portofino-essen.com
                  </External>
                </p>
              </article>
              <article className="ql-built-one">
                <BuiltPicture
                  wide="/landing/b2b-hero.webp"
                  phone="/landing/b2b-phone.webp"
                />
                <h3>B2B trade portal</h3>
                <p>
                  A showcase on sample data, built to a real tender
                  specification. Planning began in{" "}
                  {longMonth(BUILT.portal.planningFrom)}, and the code took{" "}
                  {TAPE_FIGURES.codeDays} days. No retailer uses it yet.
                </p>
                <p className="ql-built-links">
                  <Link href="/work#b2b" data-ui-bridge-id="landing-built-b2b">
                    See how it was built
                    <span className="ql-visually-hidden">
                      : B2B trade portal
                    </span>
                  </Link>
                </p>
              </article>
            </div>
          </div>
        </section>

        <section
          className="ql-start ql-blueprint"
          id="start"
          aria-labelledby="ql-start-title"
        >
          <div className="ql-wrap">
            <StartPrompt />
            <WhatHappens />
          </div>
        </section>
      </main>
      <LandingFooter />
    </div>
  );
}
