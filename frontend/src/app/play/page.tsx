import { pageMetadata } from "../_landing/page-metadata";
import { PlayPage } from "../_landing/play/play-page";
import { PAGE } from "../_landing/play/words";

export const generateMetadata = pageMetadata(PAGE.title, PAGE.description);

export default function Play() {
  return <PlayPage />;
}
