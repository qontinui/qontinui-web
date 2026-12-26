import { ImpressumPage } from "../_landing/impressum-page";
import { COMPANY } from "../_landing/company";
import { pageMetadata } from "../_landing/page-metadata";

export const generateMetadata = pageMetadata(
  "Impressum — Qontinui",
  `Legal notice for qontinui.io: ${COMPANY.name}, ${COMPANY.city}, ${COMPANY.country}.`
);

export default function Impressum() {
  return <ImpressumPage />;
}
