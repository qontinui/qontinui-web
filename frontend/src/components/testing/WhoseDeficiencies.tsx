import Link from "next/link";

interface WhoseDeficienciesProps {
  /** The page shows those of the run in its address. */
  isOneRun: boolean;
  /** The same page for the whole project. */
  allHref: string;
}

/** Stands above a list of deficiencies: which ones it holds. */
export function WhoseDeficiencies({
  isOneRun,
  allHref,
}: WhoseDeficienciesProps) {
  return (
    <p className="mb-6 text-sm text-muted-foreground">
      {isOneRun ? (
        <>
          Deficiencies of one run.{" "}
          <Link href={allHref} className="underline underline-offset-4">
            All deficiencies of this project
          </Link>
        </>
      ) : (
        "Deficiencies of this project."
      )}
    </p>
  );
}
