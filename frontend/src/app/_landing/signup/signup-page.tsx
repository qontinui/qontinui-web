import { LandingFooter, LandingHeader } from "../chrome";
import { Signup } from "./signup";
import "./signup.css";

/**
 * `/signup`: an account and the first project proposal, asked for together. Someone who is signed in
 * already may stay: they can propose another project here.
 */
export function SignupPage() {
  return (
    <div className="qn-landing">
      <LandingHeader current="signup" />
      <main className="ql-signup ql-blueprint">
        <div className="ql-wrap">
          <Signup />
        </div>
      </main>
      <LandingFooter />
    </div>
  );
}
