import { pageMetadata } from "../_landing/page-metadata";
import { SignupPage } from "../_landing/signup/signup-page";

export const generateMetadata = pageMetadata(
  "Sign up — tell Qontinui what you want built",
  "Describe the software you need and get a timeline and a cost estimate. Nothing is built or charged until you add a card."
);

export default function Signup() {
  return <SignupPage />;
}
