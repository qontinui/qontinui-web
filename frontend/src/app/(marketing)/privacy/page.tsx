import type { Metadata } from "next";

import { COMPANY, COMPANY_ADDRESS } from "../../_landing/company";

export const metadata: Metadata = {
  title: "Privacy Policy - Qontinui",
  description:
    "Privacy policy for qontinui.io: error reports, analytics and the project proposals you send us.",
};

export default function PrivacyPolicy() {
  return (
    <div className="legal-page min-h-screen bg-white">
      <div className="max-w-4xl mx-auto px-4 py-12">
        <h1 className="text-4xl font-bold mb-2">Privacy Policy</h1>
        <p className="text-sm text-text-muted mb-8">Last updated: 2027-01-01</p>

        <div className="space-y-8 text-muted-foreground">
          <section data-testid="privacy-overview-section">
            <h2 className="text-2xl font-semibold mb-4">Overview</h2>
            <p>
              Qontinui is an open-source software factory: a fleet of AI agents
              that plans, writes, tests and merges software. qontinui.io is its
              website and web console. This page explains how qontinui.io
              handles your data: the technical error reports your browser sends,
              the analytics on our public pages, and the project proposals
              people send us. It also covers your account and the projects you
              order.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">
              Error and security telemetry
            </h2>
            <p>
              When you use qontinui.io, your browser may automatically report
              technical error events to us — for example, that a page script
              failed, a network request was blocked, or a sign-in redirect did
              not complete. We use these reports solely to keep the service
              working and secure (our legitimate interest under Art. 6(1)(f)
              GDPR): they let us detect outages and misconfigurations that only
              occur in real browsers and would otherwise go unnoticed. These
              reports are engineered to contain no personal content: no names,
              emails or account identifiers, no form input, no message text, no
              full web addresses (only the site area, e.g. /users/:id), and no
              cookies or identifiers stored on your device. Your IP address is
              used only to transport the report and is discarded on receipt, not
              stored. Raw reports are kept for at most 30 days (aggregate,
              non-identifying statistics longer) and are processed on our behalf
              by Sentry (Functional Software, Inc.), acting under a
              data-processing agreement with data stored in the European Union.
              You can opt out at any time by enabling Global Privacy Control
              (GPC) or &apos;Do Not Track&apos; in your browser — your browser
              will then send no reports at all — and you have the right to
              object by contacting us.
            </p>
          </section>

          <section data-testid="privacy-analytics-section">
            <h2 className="text-2xl font-semibold mb-4">
              Analytics on our public pages
            </h2>
            <p>
              Our public pages — the home page, the product pages, the game, and
              the legal pages — load analytics from two other companies. Neither
              loads on the sign-in page, on the sign-up page, on the page you
              return to after signing in, or anywhere inside the application.
              The Sign In button at the top of our public pages opens a box over
              the page you are on, where Google Analytics is still running; you
              then type your sign-in details on a separate sign-in page,
              auth.qontinui.io, which Amazon Cognito runs for us.
            </p>
            <p className="mt-4">
              Vercel Web Analytics, from Vercel, which hosts this site, counts
              visits to these pages, except the home page. It sets no cookies.
              Vercel says that it recognises a visitor by a hash of the request,
              which it discards after 24 hours, and that it records the page
              address, the referring page, the browser, the operating system,
              the device type and an approximate location.
            </p>
            <p className="mt-4">
              Google Analytics, from Google, runs on all of these pages. It
              stores identifiers on your device in cookies whose names begin
              with <code>_ga</code>. It sends Google these identifiers and how
              many visits you have made, the address and the title of the page,
              the referring page, how long you look at the page, whether you
              scroll down nearly to its end, which links to other sites you
              click, and that you start or submit a form on the home page, but
              not what you write in it. It also sends your browser, operating
              system, screen size and language. From your IP address, Google
              works out an approximate location.
            </p>
            <p className="mt-4">
              The game keeps your decisions in this browser tab. They are not
              sent to us.
            </p>
            <p className="mt-4">
              Global Privacy Control and Do Not Track stop the error reports
              described above. This site does not use them to turn off either
              analytics service.
            </p>
          </section>

          <section id="proposals" data-testid="privacy-proposals-section">
            <h2 className="text-2xl font-semibold mb-4">
              Project proposals from the sign-up page
            </h2>
            <p>
              When you send a proposal on the{" "}
              <a href="/signup" className="text-blue-600 hover:underline">
                sign-up page
              </a>
              , we store what you typed there: your name, your email address,
              your company if you gave one, and the proposal itself, with the
              time it arrived. We use it to answer you, to prepare the timeline
              and the cost estimate you asked for, and to open your account
              (steps taken at your request before a contract, Art. 6(1)(b)
              GDPR). We send nothing to you automatically and do not add your
              address to any mailing list.
            </p>
            <p className="mt-4">
              Our server also records the internet (IP) address and the browser
              it was sent from, to limit how many proposals one network can send
              in an hour and to keep the service secure (our legitimate
              interest, Art. 6(1)(f) GDPR).
            </p>
            <p className="mt-4">
              Your proposal reaches our server through Cloudflare. We email it
              to our own team: Amazon Web Services sends that email, and Google
              hosts our mailbox. We keep it until you ask us to delete it. To
              have a proposal corrected or deleted, write to the address below,
              and quote its reference if you have it.
            </p>
            <p className="mt-4">
              While you write, your browser keeps the text and your name, email
              address and company in its own storage for this tab, so that
              nothing is lost when you go back or reload. It is deleted when you
              send the proposal, and normally when you close the tab; a browser
              that reopens closed tabs can bring it back. No analytics run on
              the sign-up page. Google Analytics does run on the home page,
              where you can start writing your proposal.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">
              Your account and your projects
            </h2>
            <p>
              If you have an account, we store your name, your email address and
              what you do and save in the application. If you order a project,
              we also store your contract, invoice and payment details. We use
              this to provide the service and to carry out the contract with you
              (Art. 6(1)(b) GDPR), or with the company you work for (our
              legitimate interest, Art. 6(1)(f) GDPR), and to meet our duties
              under tax and commercial law (Art. 6(1)(c) GDPR).
            </p>
            <p className="mt-4">
              Amazon Cognito runs the sign-in for us. Before you add a credit
              card, we tell you which payment provider processes it. We delete
              account data when the account is closed, except for records the
              law requires us to keep, such as invoices.
            </p>
            <p className="mt-4">
              Personal data inside the documents and software of your project we
              process only on your instructions, under a data processing
              agreement (Art. 28 GDPR). It also names the other companies
              involved.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-semibold mb-4">Contact</h2>
            <p>
              {COMPANY.name}, {COMPANY_ADDRESS}, is responsible for the
              processing described above (the controller under the GDPR).
            </p>
            <p className="mt-4">
              For questions about this privacy policy, or to exercise your right
              to object to the processing described above:
            </p>
            <ul className="list-disc pl-6 space-y-2 mt-2">
              <li>
                Email:{" "}
                <a
                  href="mailto:info@qontinui.com"
                  className="text-blue-600 hover:underline"
                >
                  info@qontinui.com
                </a>
              </li>
              <li>
                Website:{" "}
                <a
                  href="https://qontinui.io"
                  className="text-blue-600 hover:underline"
                >
                  qontinui.io
                </a>
              </li>
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
