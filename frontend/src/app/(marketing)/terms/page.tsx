import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { COMPANY, COMPANY_ADDRESS } from "../../_landing/company";
import { CONTACT_EMAIL, contactMailto } from "../../_landing/contact";

export const metadata: Metadata = {
  title: "Terms of Service - Qontinui",
  description:
    "The terms for software projects ordered from Qontinui Technologies GmbH and for accounts on qontinui.io.",
};

/**
 * The terms for the software projects customers order and for their accounts. Written on 2026-12-27
 * for the company the operator named (a German GmbH) and for business customers only; no lawyer has
 * reviewed them. They repeat what the sign-up page and the film promise: an estimate first, no work
 * and no charge before a card is added, daily updates, and a new estimate for a large change. When a
 * page changes one of those promises, change it here too.
 */

interface Clause {
  title: string;
  body: ReactNode;
}

const CLAUSES: readonly Clause[] = [
  {
    title: "Who these terms are for",
    body: (
      <>
        <p>
          These terms apply between you and {COMPANY.name}, {COMPANY_ADDRESS}{" "}
          (&quot;we&quot;). They cover the software projects you order from us
          and your account on qontinui.io.
        </p>
        <p>
          We work only for businesses: entrepreneurs within the meaning of
          section 14 of the German Civil Code (BGB), legal entities under public
          law and special funds under public law. We do not enter into contracts
          with consumers.
        </p>
        <p>
          Your own terms of business apply only if we have agreed to them in
          text form, for example by email. Anything we agree with you
          individually comes before these terms.
        </p>
      </>
    ),
  },
  {
    title: "From your proposal to a contract",
    body: (
      <>
        <p>
          Sending us a proposal is free and commits neither of us to anything.
        </p>
        <p>
          If we can take the project on, we answer with a first report: the
          project plan, a timeline and the expected total cost. That report is
          our offer, and it refers to these terms. It stays open for 30 days
          unless it names another period.
        </p>
        <p>
          The contract is made when you accept the offer and add a credit card.
          Until then we build nothing and charge nothing.
        </p>
      </>
    ),
  },
  {
    title: "How we work",
    body: (
      <>
        <p>
          The accepted project plan describes what we build. AI agents plan,
          write, test and review the software, largely without a person taking
          part in each step. We remain responsible to you for the result under
          these terms.
        </p>
        <p>
          We may use other companies for this, such as providers of AI models
          and of hosting.
        </p>
        <p>
          While the project runs, your project page shows the work done, the
          timeline and the cost so far. We update it every day.
        </p>
      </>
    ),
  },
  {
    title: "Timeline and cost estimate",
    body: (
      <>
        <p>
          The timeline and the expected cost are careful estimates. They are a
          fixed price or a guaranteed date only where the offer says so in those
          words.
        </p>
        <p>
          If we see that the cost will go above the highest amount named in the
          estimate, we tell you without delay. We do not go above that amount
          without your agreement. If we cannot agree on how to go on within 14
          days, either of us can end the project. You then pay for the work done
          up to that point, at most the highest amount agreed.
        </p>
      </>
    ),
  },
  {
    title: "Changes you ask for",
    body: (
      <p>
        You can ask for changes at any time. We carry out small ones within the
        plan. For a large one we first send you a new timeline and a new cost
        estimate, and we start on it when you accept them. If you decline, the
        plan stays as it was.
      </p>
    ),
  },
  {
    title: "Payment",
    body: (
      <>
        <p>
          You pay for the work done, as shown on your project page. The offer
          says how the cost is calculated and when we charge your card. All
          prices are in the currency the offer names, plus value added tax where
          it applies. We send invoices electronically.
        </p>
        <p>
          If a payment fails, we ask you to pay within a reasonable period. If
          that period passes without payment, we may pause the work until you
          have paid. The statutory rules on late payment apply.
        </p>
        <p>
          You may set off only claims that are undisputed, that a court has
          finally confirmed, or that come from the same contract.
        </p>
      </>
    ),
  },
  {
    title: "What we need from you",
    body: (
      <>
        <p>
          You give us the information, documents and access the project needs,
          name one person who can decide, and answer questions in reasonable
          time. If something is late, the timeline moves accordingly.
        </p>
        <p>
          You make sure that you may give us these materials and that our using
          them for your project infringes nobody&apos;s rights. Please keep your
          own copies of everything you send us.
        </p>
      </>
    ),
  },
  {
    title: "Early versions and acceptance",
    body: (
      <>
        <p>
          During the project you can use early versions of the software. They
          are unfinished and meant for trying out, not for your daily business.
        </p>
        <p>
          When the software is finished we tell you, and you have 14 days to
          test it. You accept it if it does what the project plan describes.
          Minor defects are no reason to refuse; we fix those as well.
        </p>
        <p>
          If you do not refuse acceptance within these 14 days and name at least
          one defect, the software counts as accepted. We point this out when we
          tell you that it is finished.
        </p>
      </>
    ),
  },
  {
    title: "Who owns the result",
    body: (
      <>
        <p>
          The software we build for you is yours, including its source code. As
          soon as you have paid for a piece of work, you receive the exclusive
          right to use it, without limits of time, place or purpose. You may
          change it, pass it on and license it to others. Before that, you may
          use it for testing.
        </p>
        <p>This does not cover:</p>
        <ul className="list-disc pl-6 space-y-2">
          <li>open-source components, which come under their own licences;</li>
          <li>
            our platform, tools, methods and general know-how, which stay ours.
            Where a part of them is built into your software, you may use that
            part with the software, without a time limit.
          </li>
        </ul>
        <p>
          The law may not protect every part that AI has written by copyright.
          We claim no rights against you in those parts.
        </p>
        <p>What you give us stays yours. We use it only for your project.</p>
      </>
    ),
  },
  {
    title: "Defects",
    body: (
      <>
        <p>
          If the software has a defect, tell us what happens and how to see it.
          We then fix it or deliver a version without the defect, within a
          reasonable period. If that fails, you have the rights the law gives
          you. The next section governs claims for damages.
        </p>
        <p>
          Claims for defects expire one year after acceptance. The statutory
          period applies instead where we acted with intent or gross negligence,
          concealed a defect fraudulently or gave a guarantee, for injury to
          life, body or health, and under the Product Liability Act.
        </p>
        <p>
          We are not responsible for defects that come from changes made by you
          or by others you engaged, or from services of other companies that you
          chose.
        </p>
      </>
    ),
  },
  {
    title: "Liability",
    body: (
      <>
        <p>We are liable without limit:</p>
        <ul className="list-disc pl-6 space-y-2">
          <li>for intent and gross negligence;</li>
          <li>for injury to life, body or health;</li>
          <li>under the Product Liability Act;</li>
          <li>where we gave a guarantee or concealed a defect fraudulently.</li>
        </ul>
        <p>
          In cases of slight negligence we are otherwise liable only if we
          breach an essential obligation, meaning one that makes the proper
          performance of the contract possible in the first place and on which
          you may regularly rely. Our liability is then limited to the damage
          that is typical for this kind of contract and was foreseeable when it
          was made.
        </p>
        <p>
          If data is lost through slight negligence, we are liable, within the
          limits above, for the effort of restoring it that would have been
          needed had you kept proper backups.
        </p>
        <p>
          Any further liability is excluded. These rules also apply in favour of
          our employees, representatives and the companies we use.
        </p>
      </>
    ),
  },
  {
    title: "Confidentiality",
    body: (
      <>
        <p>
          Each of us keeps the other&apos;s confidential information secret,
          uses it only for the project and passes it on only to people and
          companies that need it for the project and are bound to secrecy too.
          This continues for three years after the project ends. It does not
          cover information that is public, that was already known, or that the
          law requires to be disclosed.
        </p>
        <p>
          We name you as a customer or show your project only if you have
          agreed.
        </p>
      </>
    ),
  },
  {
    title: "Personal data",
    body: (
      <>
        <p>
          Our{" "}
          <Link href="/privacy" className="text-blue-600 hover:underline">
            Privacy Policy
          </Link>{" "}
          describes how we handle data on qontinui.io.
        </p>
        <p>
          If we process personal data for you in a project, such as a list of
          your employees, we first sign a data processing agreement under
          Article 28 of the General Data Protection Regulation (GDPR). Please do
          not send us such data before then.
        </p>
      </>
    ),
  },
  {
    title: "After the project",
    body: (
      <p>
        Hosting, maintenance and further development after acceptance are part
        of the contract only where the offer includes them or we agree on them
        separately.
      </p>
    ),
  },
  {
    title: "Ending a project",
    body: (
      <>
        <p>
          You can end a project at any time, in text form and without giving a
          reason. You then pay for the work done up to that point and for costs
          we already took on for your project and cannot cancel. You receive the
          work you have paid for, in the state it is in.
        </p>
        <p>
          Each of us can end the contract without notice for good cause. Good
          cause for us includes payment that is still missing after a reminder
          and a reasonable further period, and a project that turns out to be
          unlawful.
        </p>
        <p>
          If a project ends early, we keep it available for 30 days so that you
          can copy it. Then we delete it, except for what the law requires us to
          keep. After acceptance we may keep a copy for as long as you can claim
          defects.
        </p>
      </>
    ),
  },
  {
    title: "Your account and our platform",
    body: (
      <>
        <p>
          Keep your sign-in details secret and tell us at once if someone else
          may have used your account. You are responsible for what the people
          you give access do with it, unless you are not at fault.
        </p>
        <p>
          We work to keep qontinui.io available, but we do not promise a
          particular level of availability. We may develop the platform further
          as long as your running projects do not suffer from it.
        </p>
        <p>
          The{" "}
          <Link
            href="/acceptable-use"
            className="text-blue-600 hover:underline"
          >
            Acceptable Use Policy
          </Link>{" "}
          applies to the use of the platform. Where it differs from these terms,
          these terms apply. The open-source parts of Qontinui are governed by
          their own licences.
        </p>
      </>
    ),
  },
  {
    title: "What we do not build",
    body: (
      <p>
        You may not use Qontinui for anything unlawful. That includes malware,
        unauthorised access to other systems, AI practices that European law
        prohibits, infringing the rights of others, and business that sanctions
        or export rules forbid. We may decline or stop such work.
      </p>
    ),
  },
  {
    title: "Events outside our control",
    body: (
      <p>
        Neither of us is responsible for delays caused by events that could not
        be foreseen or avoided, such as natural disasters, war, official orders
        or a widespread failure of networks. Dates move by the length of the
        disruption. If it lasts longer than two months, each of us can end the
        contract.
      </p>
    ),
  },
  {
    title: "Changes to these terms",
    body: (
      <p>
        A project keeps the version of these terms that was in force when you
        accepted the offer. For your account, we tell you about a change by
        email at least 30 days before it takes effect. Where a change needs your
        agreement, we ask for it.
      </p>
    ),
  },
  {
    title: "Law and place of jurisdiction",
    body: (
      <>
        <p>
          German law applies, without the UN Convention on Contracts for the
          International Sale of Goods. The contract language is English.
        </p>
        <p>
          If you are a merchant, a legal entity under public law or a special
          fund under public law, or if you have no general place of jurisdiction
          in Germany, the courts responsible for Neuss, Germany, decide
          disputes. We may also bring a claim at your place of business.
        </p>
        <p>
          If one of these terms is invalid, the others stay in force, and the
          law applies in its place.
        </p>
      </>
    ),
  },
  {
    title: "Contact",
    body: (
      <p>
        {COMPANY.name}, {COMPANY_ADDRESS}
        <br />
        <a
          href={contactMailto("Terms of Service")}
          className="text-blue-600 hover:underline"
        >
          {CONTACT_EMAIL}
        </a>
        <br />
        More about the company is in the{" "}
        <Link href="/impressum" className="text-blue-600 hover:underline">
          Impressum
        </Link>
        .
      </p>
    ),
  },
];

export default function TermsOfService() {
  return (
    <div className="legal-page min-h-screen bg-white">
      <div className="max-w-4xl mx-auto px-4 py-12">
        <h1 className="text-4xl font-bold mb-8">Terms of Service</h1>
        <p className="text-sm text-text-muted mb-8">Last updated: 2026-12-27</p>
        <div className="space-y-8 text-muted-foreground">
          {CLAUSES.map(({ title, body }, i) => (
            <section key={title}>
              <h2 className="text-2xl font-semibold mb-4">
                {i + 1}. {title}
              </h2>
              <div className="space-y-3">{body}</div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
