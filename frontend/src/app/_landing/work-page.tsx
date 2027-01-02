import type { CSSProperties, ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";

import {
  External,
  LandingFooter,
  LandingHeader,
  SignupLink,
  hueStyle,
  type Hue,
} from "./chrome";
import { contactMailto } from "./contact";
import { CopyEmail } from "./copy-email";
import { ProductionTape } from "./production-tape";
import { TAPE_FIGURES, count, longDate, shortDate } from "./tape-stats";
import "./work-page.css";

/**
 * `/work`: the record of two products the factory built. It was the landing page's body until
 * 2026-12-25 (plan 2026-12-08-qontinui-io-landing-page-shows-the-factorys-built-products), when `/`
 * became the customer's experience and this moved here whole. Its rules came with it: no customer is
 * named but Portofino, no number appears without its source, and the B2B demo is offered as a
 * walkthrough because each demo access is the operator's go.
 */

const F = TAPE_FIGURES;
const AS_OF = shortDate(F.asOf);
const CODE_WINDOW = `${longDate(F.firstCommit, false)} to ${longDate(F.lastCommit)}`;
const WIDE = "(max-width: 900px) 100vw, (max-width: 1760px) 73vw, 1308px";
/** The portal's screens, of which a phone shows a part. */
const PORTAL =
  "(max-width: 560px) 240vw, (max-width: 900px) 100vw, (max-width: 1760px) 73vw, 1308px";
const HALF =
  "(max-width: 560px) 240vw, (max-width: 900px) 50vw, (max-width: 1760px) 36vw, 640px";
/** The whole record is public as data; there is no page that shows it. */
const RECORD = "https://api.qontinui.io/api/v1/public/build-records/portofino";

export function WorkPage() {
  return (
    <div className="qn-landing">
      <LandingHeader current="work" />

      <main>
        <section className="ql-hero" aria-labelledby="ql-work-title">
          <div className="ql-wrap">
            <div>
              <h1 id="ql-work-title" data-ui-bridge-id="work-title">
                Two products the factory built.
              </h1>
              <p className="ql-lede">
                One is live. The other is a showcase, built to a real tender on
                sample data. Every figure on this page is counted from the
                products&apos; own records.
              </p>
              <div className="ql-actions">
                <SignupLink
                  className="ql-btn ql-btn-primary"
                  id="work-start-project"
                >
                  Start a project
                </SignupLink>
                <Link className="ql-btn ql-btn-plain" href="/#film">
                  Watch an example project
                </Link>
              </div>
            </div>
            <div className="ql-hero-pics">
              <a href="#b2b">
                <Browser address="B2B trade portal">
                  <Image
                    src="/landing/b2b-hero.webp"
                    width={1600}
                    height={1000}
                    sizes="(max-width: 860px) 1px, (max-width: 1760px) 42vw, 700px"
                    alt="To the B2B trade portal"
                  />
                </Browser>
              </a>
              <a href="#portofino">
                <div className="ql-phone">
                  <Image
                    src="/landing/portofino-phone-menu.webp"
                    width={780}
                    height={1688}
                    sizes="210px"
                    alt="To Portofino Pizzeria"
                  />
                </div>
              </a>
            </div>
          </div>
        </section>

        <section
          className="ql-case"
          id="portofino"
          aria-labelledby="ql-pf-title"
        >
          <div className="ql-wrap">
            <p className="ql-kind">Restaurant ordering, Essen, Germany</p>
            <h2 id="ql-pf-title" data-ui-bridge-id="landing-portofino-title">
              Portofino Pizzeria
            </h2>
            <p className="ql-spec">
              <span>
                <External
                  className="ql-live"
                  href="https://portofino-essen.com/"
                >
                  live at portofino-essen.com
                </External>
              </span>
              <span>
                the web version is live; the same code builds iOS and Android
                apps
              </span>
              <span>3 weeks of main development, September 2026</span>
              <span>73 pull requests merged in those weeks</span>
            </p>
            <p className="ql-intro">
              Online ordering for a pizzeria. Diners can browse the menu, order
              for delivery and pay online. The kitchen sees each order, and the
              owner can change the menu, opening hours and legal pages without
              calling a developer.
            </p>

            <div className="ql-annotated">
              <div className="ql-shots">
                <figure className="ql-shot">
                  <Browser
                    address="portofino-essen.com"
                    zoom={1.45}
                    from={0.145}
                  >
                    <Image
                      src="/landing/portofino-desktop.webp"
                      width={1600}
                      height={1000}
                      sizes={WIDE}
                      alt="Portofino's live home page: the restaurant's illustrated mascot, a status line saying ordering is closed until 12:00 tomorrow, and the menu's category tabs."
                    />
                    <Mark
                      n={1}
                      hue="cyan"
                      box={[19.8, 40.6, 48.5, 45.8]}
                      at={43.2}
                    />
                    <Mark
                      n={2}
                      hue="blue"
                      box={[19.8, 79.4, 81.6, 85.6]}
                      at={82.5}
                    />
                  </Browser>
                </figure>
                <figure className="ql-shot">
                  <Browser
                    address={
                      <>
                        portofino-essen.com · <span lang="de">Speisekarte</span>
                      </>
                    }
                    zoom={1.85}
                    from={0.14}
                  >
                    <Image
                      src="/landing/portofino-desktop-menu.webp"
                      width={1600}
                      height={780}
                      sizes={WIDE}
                      alt="Portofino's menu: pizzas with photos, toppings, allergen labels and a button for each size and price."
                    />
                    <Mark
                      n={3}
                      hue="indigo"
                      box={[19.8, 27.9, 36.9, 32.1]}
                      at={30}
                    />
                    <Mark
                      n={4}
                      hue="violet"
                      box={[19.8, 32.9, 63.6, 40.4]}
                      at={36.6}
                      side="right"
                    />
                  </Browser>
                </figure>
              </div>
              <div className="ql-notes-col">
                <h3>What the agents built, on Portofino&apos;s screens</h3>
                <ol className="ql-notes">
                  <li style={hueStyle("cyan")}>
                    <span>
                      <strong>Live opening status.</strong> Open or closed, and
                      when ordering starts again, worked out from the hours the
                      owner sets.
                    </span>
                  </li>
                  <li style={hueStyle("blue")}>
                    <span>
                      <strong>The restaurant&apos;s menu.</strong> Categories,
                      dishes and prices come from data the owner edits, not from
                      code.
                    </span>
                  </li>
                  <li style={hueStyle("indigo")}>
                    <span>
                      <strong>Allergen labels</strong> on every dish, in the
                      format German menus use.
                    </span>
                  </li>
                  <li style={hueStyle("violet")}>
                    <span>
                      <strong>One button per size,</strong> each with its own
                      price, straight into the cart.
                    </span>
                  </li>
                </ol>
                <div>
                  <div className="ql-phone">
                    <Image
                      src="/landing/portofino-phone-menu.webp"
                      width={780}
                      height={1688}
                      sizes="210px"
                      alt="The same menu on a phone."
                    />
                  </div>
                  <p className="ql-small-cap">The same site on a phone</p>
                </div>
              </div>
            </div>

            <dl className="ql-also" aria-label="Also built for Portofino">
              <div>
                <dt>Online payment</dt>
                <dd>
                  Checkout on Stripe&apos;s hosted page, so card details never
                  reach the restaurant&apos;s servers.
                </dd>
              </div>
              <div>
                <dt>Kitchen dashboard</dt>
                <dd>
                  Incoming orders, moved through their stages as they are made
                  and sent out.
                </dd>
              </div>
              <div>
                <dt>Owner editor</dt>
                <dd>
                  Menu, opening hours, holidays and special days, address and
                  the legal notice (Impressum).
                </dd>
              </div>
              <div>
                <dt>Order status</dt>
                <dd>
                  After paying, diners follow their order from a confirmation
                  page.
                </dd>
              </div>
              <div>
                <dt>Deploys that check themselves</dt>
                <dd>
                  Each landed change deploys itself. Then the live site is
                  checked for that exact version, and again every 30 minutes.
                </dd>
              </div>
              <div>
                <dt>One codebase</dt>
                <dd>
                  Expo and React Native, so the same code can ship as iOS and
                  Android apps, on a TypeScript API with Postgres, hosted on
                  AWS.
                </dd>
              </div>
            </dl>

            <div className="ql-confess">
              <div>
                <p className="ql-confess-lead">
                  The privacy policy was written against what the app actually
                  does. Where the two disagreed, the agents changed the app
                  first.
                </p>
                <p className="ql-confess-foot">
                  Before the main change was proposed, an independent reviewer,
                  a separate AI agent that saw the change but not its
                  author&apos;s reasoning, raised 13 findings. All 13 were fixed
                  before it merged.
                </p>
              </div>
              <ul
                className="ql-fixes"
                aria-label="What the privacy work changed in the app"
              >
                <li>
                  Order details are readable only with the order&apos;s own
                  access token.
                </li>
                <li>
                  Server logs keep as little as possible and expire after 14
                  days.
                </li>
                <li>Order data expires on a schedule, and erasure works.</li>
                <li>
                  The owner&apos;s editor finds, exports and erases one
                  person&apos;s data on request.
                </li>
              </ul>
            </div>

            <figure className="ql-ledger">
              <div className="ql-ledger-head">
                <h3>From Portofino&apos;s public build record</h3>
                <p>
                  One line per change: what it did, when it landed, how long its
                  checks ran, how many attempts it took.
                </p>
              </div>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Landed (UTC)</th>
                    <th scope="col">Change</th>
                    <th scope="col">Where</th>
                    <th scope="col" className="ql-num">
                      Checks ran for
                    </th>
                    <th scope="col" className="ql-num">
                      Attempts
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {LEDGER.map((row) => (
                    <tr key={row.where}>
                      <td className="ql-when">{row.landed}</td>
                      <td className="ql-change">{row.plain}</td>
                      <td>{row.where}</td>
                      <td className="ql-num">
                        <span>checks </span>
                        {row.ci}
                      </td>
                      <td className="ql-num">
                        {row.runs}
                        <span> attempts</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="ql-foot-note">
                The <External href={RECORD}>whole record</External> is public as
                data, including what it could not establish. So is the{" "}
                <External href="https://github.com/portofino-pizzeria">
                  source on GitHub
                </External>
                .
              </p>
            </figure>
          </div>
        </section>

        <section
          className="ql-case ql-tint"
          id="b2b"
          aria-labelledby="ql-b2b-title"
        >
          <div className="ql-wrap">
            <p className="ql-kind">B2B commerce, showcase build</p>
            <h2 id="ql-b2b-title" data-ui-bridge-id="landing-b2b-title">
              B2B trade portal
            </h2>
            <p className="ql-spec">
              <span>no retailer uses it yet</span>
              <span>{F.codeDays} days of code</span>
              <span>{count(F.acceptanceSpecs)} acceptance checks</span>
            </p>
            <p className="ql-intro">
              A self-service portal for the building firms that buy from a
              retailer. They manage their people and roles, follow each building
              site&apos;s orders and costs, find every invoice and delivery
              note, and reorder materials.
            </p>
            <p className="ql-intro">
              It was built to a real tender specification and runs on sample
              data. It has not been connected to a retailer&apos;s systems; it
              is designed so that connecting one means writing adapters, not
              rebuilding modules. Planning started on 16 October 2026; the code
              was written from {CODE_WINDOW}.
            </p>

            <figure className="ql-video">
              <video
                data-ui-bridge-id="work-b2b-video"
                src="/landing/b2b-portal.mp4"
                poster="/landing/b2b-portal-poster.webp"
                width={1920}
                height={1080}
                controls
                muted
                playsInline
                preload="none"
                aria-label="The B2B trade portal in use: the overview shows what each building site still needs, the missing material goes into the cart, the overview then lists the new order, an overdue invoice is found by the start of its number, and the search result is exported as a CSV file."
              />
              <figcaption className="ql-small-cap">
                45 seconds, without sound: reordering a building site&apos;s
                missing material, then finding an overdue invoice and exporting
                it as a CSV file. Made from screens of the portal running on its
                sample data; the checkout is not shown.
              </figcaption>
            </figure>

            <div className="ql-annotated">
              <div className="ql-shots">
                <figure className="ql-shot">
                  <Browser
                    address={<span lang="de">Übersicht</span>}
                    zoom={2.4}
                    from={0.225}
                  >
                    <Image
                      src="/landing/b2b-hero.webp"
                      width={1600}
                      height={1000}
                      sizes={PORTAL}
                      alt="The portal's overview for a sample building firm: overdue and open invoices, each building site's missing material, and recent orders."
                    />
                    <Mark
                      n={1}
                      hue="cyan"
                      box={[23.9, 20.5, 94.9, 26.8]}
                      at={23.6}
                    />
                    <Mark
                      n={2}
                      hue="blue"
                      box={[23.9, 27.5, 94.9, 76.9]}
                      at={52}
                    />
                  </Browser>
                </figure>
                <div className="ql-shots-2">
                  <figure className="ql-shot">
                    <Browser
                      address={<span lang="de">Rechnungen und Belege</span>}
                      zoom={2.4}
                      from={0.575}
                    >
                      <Image
                        src="/landing/b2b-documents.webp"
                        width={1600}
                        height={1000}
                        sizes={HALF}
                        alt="The documents table: invoices, delivery notes and credit notes with payment status, e-invoice format and PDF links."
                      />
                      <Mark
                        n={3}
                        hue="indigo"
                        box={[81.4, 17.2, 94.7, 98.8]}
                        at={30}
                        side="right"
                      />
                      <Mark
                        n={4}
                        hue="violet"
                        box={[23.9, 6.9, 94.9, 13.6]}
                        at={10.2}
                      />
                    </Browser>
                  </figure>
                  <figure className="ql-shot">
                    <Browser
                      address={<span lang="de">Analysen & Reports</span>}
                      zoom={2.4}
                      from={0.225}
                    >
                      <Image
                        src="/landing/b2b-analytics.webp"
                        width={1600}
                        height={1000}
                        sizes={HALF}
                        alt="Analytics: invoiced amounts per month across all projects, then per project and month."
                      />
                      <Mark
                        n={5}
                        hue="magenta"
                        box={[23, 30.2, 95.8, 72.4]}
                        at={56}
                      />
                    </Browser>
                  </figure>
                </div>
              </div>
              <div className="ql-notes-col">
                <h3>What the agents built, on the portal&apos;s screens</h3>
                <ol className="ql-notes">
                  <li style={hueStyle("cyan")}>
                    <span>
                      <strong>What needs attention:</strong> overdue and open
                      invoices and pending invitations, counted for this firm.
                    </span>
                  </li>
                  <li style={hueStyle("blue")}>
                    <span>
                      <strong>Material per building site:</strong> what is still
                      to order, what is on its way and what has arrived, with a
                      one-click reorder.
                    </span>
                  </li>
                  <li style={hueStyle("indigo")}>
                    <span>
                      <strong>E-invoices</strong> in XRechnung and ZUGFeRD
                      wherever the source provides them, beside every PDF.
                    </span>
                  </li>
                  <li style={hueStyle("violet")}>
                    <span>
                      <strong>CSV and ZIP export</strong> of any selection, and
                      the payment status on every invoice.
                    </span>
                  </li>
                  <li style={hueStyle("magenta")}>
                    <span>
                      <strong>Invoiced costs</strong> by month and by building
                      site, each row linked to its documents.
                    </span>
                  </li>
                </ol>
                <p className="ql-small-cap">
                  Screens from the portal running on its sample data. The sample
                  firm is &ldquo;Musterbau GmbH&rdquo;.
                </p>
              </div>
            </div>

            <table className="ql-modules">
              <caption>Four parts of the portal</caption>
              <tbody>
                {MODULES.map((m) => (
                  <tr key={m.de}>
                    <th scope="row">
                      <span className="ql-de" lang="de">
                        {m.de}
                      </span>
                      <span className="ql-en">{m.en}</span>
                    </th>
                    <td>{m.does}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="ql-foot-note">
              Each of the {count(F.acceptanceSpecs)} acceptance criteria is an
              executable check that drives the real interface, alongside{" "}
              {count(F.testFiles)} test files.{" "}
              <a href={contactMailto("Walkthrough: B2B trade portal")}>
                Ask us for a walkthrough.
              </a>
            </p>
          </div>
        </section>

        <section className="ql-tape" aria-labelledby="ql-tape-title">
          <div className="ql-wrap">
            <div className="ql-tape-head">
              <div>
                <h2 className="ql-tape-title" id="ql-tape-title">
                  {F.codeDays} days of work on the B2B trade portal
                </h2>
                <p className="ql-tape-note">
                  Counted from its private repository, as of {AS_OF}; it has no
                  public build record yet.
                </p>
              </div>
              <dl className="ql-tape-stats">
                <div>
                  <dt>pull requests merged</dt>
                  <dd>{count(F.mergedPullRequests)}</dd>
                </div>
                <div>
                  <dt>
                    acceptance criteria run as checks in the real interface
                  </dt>
                  <dd>{count(F.acceptanceSpecs)}</dd>
                </div>
                <div>
                  <dt>days with commits</dt>
                  <dd>
                    {F.activeDays} of {F.days}
                  </dd>
                </div>
              </dl>
            </div>
            <figure className="ql-tape-chart">
              <ProductionTape />
              <figcaption className="ql-tape-cap">
                Every commit to the portal&apos;s main branch (
                {count(F.commits)} commits in {count(F.mergedPullRequests)}{" "}
                merged pull requests), by the time it was written, {CODE_WINDOW}
                ; {F.nightPercent}% of them were written between 22:00 and 06:00
                Berlin time.{" "}
                <span className="ql-by-hour">
                  Each bar is an hour, and the shaded bands are nights. Point at
                  a bar, or focus the chart and use the arrow keys, to see what
                  was written then.
                </span>
                <span className="ql-by-day">
                  Each bar is a day, and the shaded ones are weekends. Tap a bar
                  to see what was written then.
                </span>
              </figcaption>
            </figure>
          </div>
        </section>

        <section
          className="ql-method"
          id="method"
          aria-labelledby="ql-method-title"
        >
          <div className="ql-wrap">
            <h2 id="ql-method-title" data-ui-bridge-id="landing-method-title">
              How the factory works
            </h2>
            <p className="ql-intro">
              You set the goals, make the business decisions and review the
              results. Many agents do the rest at once, each on its own branch;
              a coordinator keeps them out of each other&apos;s way, and nothing
              lands until its checks pass.
            </p>
            <div className="ql-diagram">
              <MethodDiagram />
            </div>
            <ol className="ql-stages">
              {STAGES.map((s) => (
                <li key={s.title} style={hueStyle(s.hue, true)}>
                  <h3>{s.title}</h3>
                  <p>{s.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section
          className="ql-contact"
          id="contact"
          aria-labelledby="ql-contact-title"
        >
          <div className="ql-wrap">
            <h2 id="ql-contact-title" data-ui-bridge-id="landing-contact-title">
              Tell us what you want built.
            </h2>
            <p className="ql-intro">
              Write a few lines: who will use it, what it must do, and when you
              need it. Ordering and booking apps, customer portals and business
              tools are all good starting points.
            </p>
            <div className="ql-actions">
              <SignupLink
                className="ql-btn ql-btn-primary"
                id="work-send-proposal"
              >
                Send a proposal
              </SignupLink>
            </div>
            <CopyEmail />
          </div>
        </section>
      </main>

      <LandingFooter>
        <details className="ql-sources">
          <summary>Sources, as of {AS_OF}</summary>
          <p>
            Chart: author times of all {count(F.commits)} commits on the B2B
            portal&apos;s main branch; night is 22:00 to 06:00 and weekend is
            Saturday and Sunday, Berlin time. B2B portal: merged pull requests,
            commit dates, acceptance specs and test files in its private
            repository, which has no public build record yet; planning started
            with the first commit of its private planning repository on 16
            October 2026. Portofino: merged pull requests in
            portofino-pizzeria/mobile (44), backend (26), infra (9) and web (1)
            on GitHub. Of these 80, 73 were merged in the three weeks from 10 to
            30 September 2026; a first version came before, from June to August,
            and three smaller changes followed in October. The change table is
            from{" "}
            <External href={RECORD}>
              build record &ldquo;portofino&rdquo; v1
            </External>
            , published 18 Nov 2026 (content sha256 8b0ed000…ab22f2); the
            privacy work, its 13 review findings and the 14-day log expiry are
            from the privacy plan in portofino-pizzeria/mobile
            (plans/2026-09-20-portofino-privacy-policy-and-the-data-it-describes.md);
            the 30-minute live-site check is the web-site-current workflow
            described in that repository&apos;s README. Screens: the live
            Portofino site, captured 8 Dec 2026; the B2B portal running locally
            on its sample data; the video&apos;s screens were captured on 30 Dec
            2026. No customer data was used to build or show the B2B portal.
          </p>
        </details>
      </LandingFooter>
    </div>
  );
}

/** `change` is the title in the public record, which the test compares; the page says it in plain words. */
export const LEDGER = [
  {
    landed: "19 Sep 23:50",
    change:
      "fix(seed): seed the menu once per database; boot never erases owner edits",
    plain: "The owner's menu changes survive every update and restart.",
    where: "backend #19",
    ci: "10m 58s",
    runs: 2,
  },
  {
    landed: "20 Sep 04:34",
    change: "feat(admin): the restaurant editor and the Impressum",
    plain:
      "A screen for editing the restaurant's details, and the legal notice.",
    where: "mobile #32",
    ci: "2m 24s",
    runs: 2,
  },
  {
    landed: "20 Sep 07:35",
    change:
      "feat(shop): the owner edits hours, special days, address and the Impressum",
    plain:
      "The owner can change the opening hours, special days and the address.",
    where: "backend #22",
    ci: "12m 58s",
    runs: 2,
  },
  {
    landed: "20 Sep 13:15",
    change:
      "docs(plans): the privacy policy, and fixing the four things it would otherwise confess",
    plain:
      "The plan for the privacy page, and for four faults to repair before it could be true.",
    where: "mobile #33",
    ci: "5m 30s",
    runs: 4,
  },
  {
    landed: "25 Sep 15:45",
    change:
      "fix(privacy): the Bridge phone search goes through the screen's own search",
    plain:
      "A search by phone number no longer leaves the previous order's details on screen.",
    where: "mobile #44",
    ci: "8m 33s",
    runs: 4,
  },
];

const MODULES = [
  {
    de: "Firmenkonto & Rollen",
    en: "Company account and roles",
    does: "Company profile, users and email invitations, and owner, purchasing and accounting roles that decide who may order and who sees invoices.",
  },
  {
    de: "Projekte",
    en: "Projects and building sites",
    does: "Each site with its delivery address and reference, the orders and documents assigned to it, and its costs.",
  },
  {
    de: "Rechnungen & Belege",
    en: "Invoices and documents",
    does: "Search, filter and download invoices, credit notes and delivery notes, with e-invoices where the source provides them and CSV export.",
  },
  {
    de: "Nachbestellung",
    en: "Reorder",
    does: "Order history, reorder from history or a building site, and shopping lists, ready to hand over to a retailer's own cart and checkout.",
  },
];

const STAGES: Array<{ title: string; hue: Hue; text: string }> = [
  {
    title: "Intent",
    hue: "cyan",
    text: "You tell us who the software is for and what counts as done. We write it down as plans and acceptance criteria you can read and change.",
  },
  {
    title: "Build",
    hue: "blue",
    text: "Agents build in parallel, each on its own branch. A coordinator tracks who is changing what, so their work does not collide.",
  },
  {
    title: "Check",
    hue: "indigo",
    text: "Agents operate the running app the way a user does, through UI Bridge: they click, type and read the screen. Every acceptance criterion runs as a check.",
  },
  {
    title: "Land",
    hue: "violet",
    text: "A merge queue lands changes one at a time, only with their checks green. A failed check goes back to an agent to fix.",
  },
  {
    title: "Review",
    hue: "magenta",
    text: "You see the product working, early and often, with a record of every change: when it landed, what checked it, and what is still unknown.",
  },
];

/**
 * A frame around the part of a screen that the note with the same number describes. `box` is its left,
 * top, right and bottom edge in percent of the picture. The number stands beside the frame, never on
 * what it names: `at` percent down the picture, on the left or on the right.
 */
function Mark({
  n,
  hue,
  box,
  at,
  side = "left",
}: {
  n: number;
  hue: Hue;
  box: readonly [left: number, top: number, right: number, bottom: number];
  at: number;
  side?: "left" | "right";
}) {
  const [left, top, right, bottom] = box.map((edge) => `${edge}%`);
  const place = {
    "--l": left,
    "--t": top,
    "--r": right,
    "--b": bottom,
    "--at": `${at}%`,
    ...hueStyle(hue),
  };
  return (
    <span
      className="ql-mark"
      data-side={side}
      style={place as CSSProperties}
      aria-hidden="true"
    >
      <i />
      <b>{n}</b>
    </span>
  );
}

/** A screen in a browser window. On a phone it is shown `zoom` times as wide, from `from` of its width on. */
function Browser({
  address,
  zoom = 1,
  from = 0,
  children,
}: {
  address: ReactNode;
  zoom?: number;
  from?: number;
  children: ReactNode;
}) {
  return (
    <div className="ql-browser">
      <div className="ql-browser-bar">
        <span className="ql-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="ql-address">{address}</span>
      </div>
      <div
        className="ql-pinned"
        style={{ "--zoom": zoom, "--from": from } as CSSProperties}
      >
        {children}
      </div>
    </div>
  );
}

/** The method as the branch graph the agents work in, drawn in the logo gradient. */
function MethodDiagram() {
  const lanes = [
    { fork: 250, y: 74, end: 900, merge: 990 },
    { fork: 270, y: 128, end: 850, merge: 934 },
    { fork: 290, y: 182, end: 800, merge: 878 },
    { fork: 310, y: 230, end: 750, merge: 822 },
  ];
  return (
    <svg viewBox="0 0 1200 350" role="img" aria-labelledby="ql-diagram-title">
      <title id="ql-diagram-title">
        Intent becomes a plan; the plan fans out into parallel agent branches;
        each branch passes checks in the running app; branches merge one at a
        time into the product; you review it.
      </title>
      <defs>
        <linearGradient
          id="ql-logo-gradient"
          x1="70"
          y1="0"
          x2="1130"
          y2="0"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" style={{ stopColor: "var(--ql-cyan)" }} />
          <stop offset="0.3" style={{ stopColor: "var(--ql-blue)" }} />
          <stop offset="0.58" style={{ stopColor: "var(--ql-indigo)" }} />
          <stop offset="0.78" style={{ stopColor: "var(--ql-violet)" }} />
          <stop offset="1" style={{ stopColor: "var(--ql-magenta)" }} />
        </linearGradient>
      </defs>
      <g
        fill="none"
        stroke="url(#ql-logo-gradient)"
        strokeWidth={4}
        strokeLinecap="round"
      >
        <path d="M90 262 H1120" />
        {lanes.map((l) => {
          const rise = l.fork + 90;
          return (
            <path
              key={l.y}
              d={`M${l.fork} 262 C${l.fork + 50} 262 ${l.fork + 40} ${l.y} ${rise} ${l.y} H${l.end} C${l.end + 50} ${l.y} ${l.end + 40} 262 ${l.merge} 262`}
            />
          );
        })}
      </g>
      <g
        stroke="url(#ql-logo-gradient)"
        strokeWidth={4}
        style={{ fill: "var(--ql-paper)" }}
      >
        <circle cx={90} cy={262} r={13} />
        <circle cx={210} cy={262} r={10} />
        {lanes.map((l) => (
          <circle key={`check-${l.y}`} cx={620} cy={l.y} r={10} />
        ))}
        {lanes.map((l) => (
          <circle key={`merge-${l.y}`} cx={l.merge} cy={262} r={7} />
        ))}
        <circle cx={1120} cy={262} r={13} />
      </g>
      <g
        fill="none"
        style={{ stroke: "var(--ql-indigo-ink)" }}
        strokeWidth={2.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {lanes.map((l) => (
          <path key={`tick-${l.y}`} d={`M614 ${l.y} l4 5 l8 -10`} />
        ))}
      </g>
      <text x={90} y={312} textAnchor="middle">
        Intent
      </text>
      <text x={210} y={312} textAnchor="middle" className="ql-sub">
        plan
      </text>
      <text x={470} y={44} textAnchor="middle">
        Build
      </text>
      <text x={470} y={64} textAnchor="middle" className="ql-sub">
        one branch per agent
      </text>
      <text x={620} y={44} textAnchor="middle">
        Check
      </text>
      <text x={906} y={312} textAnchor="middle">
        Land
      </text>
      <text x={906} y={338} textAnchor="middle" className="ql-sub">
        one at a time
      </text>
      <text x={1120} y={312} textAnchor="middle">
        Review
      </text>
    </svg>
  );
}
