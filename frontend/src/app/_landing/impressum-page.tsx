import { LandingFooter, LandingHeader } from "./chrome";
import { COMPANY } from "./company";
import { CONTACT_EMAIL, contactMailto } from "./contact";
import "./impressum.css";

/** `/impressum`: the legal notice German law asks of a commercial site. Only facts the operator gave. */
export function ImpressumPage() {
  return (
    <div className="qn-landing">
      <LandingHeader current="impressum" />
      <main className="ql-impressum">
        <div className="ql-wrap">
          <h1>Impressum</h1>
          <p>Legal notice for qontinui.io</p>
          <h2>Company</h2>
          <address>
            {COMPANY.name}
            <br />
            {COMPANY.street}
            <br />
            {COMPANY.postcode} {COMPANY.city}
            <br />
            {COMPANY.country}
          </address>
          <h2>Contact</h2>
          <p>
            <a href={contactMailto("Qontinui")}>{CONTACT_EMAIL}</a>
          </p>
        </div>
      </main>
      <LandingFooter />
    </div>
  );
}
