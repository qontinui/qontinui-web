import { pageMetadata } from "../_landing/page-metadata";
import { WorkPage } from "../_landing/work-page";

export const generateMetadata = pageMetadata(
  "Work — two products built by the Qontinui factory",
  "An online ordering site for Portofino Pizzeria in Essen and a B2B trade portal on sample data: what the factory built, screen by screen, with sources."
);

export default function Work() {
  return <WorkPage />;
}
