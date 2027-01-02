"use client";

/**
 * One product: its logo, what is not decided yet, its main colours and its
 * typefaces first; everything else it is made of below them (plan
 * `2027-01-01-every-ui-project-keeps-style-and-media-in-one-layout-and-the-overview-shows-it`,
 * "Audience and questions").
 */

import Link from "next/link";
import { useId, useState, type ReactNode } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadFailure } from "@/components/overview/LoadFailure";
import {
  useOverviewHref,
  useOverviewPin,
  useOverviewView,
} from "@/components/overview/view-context";
import { useOverviewProject } from "../../_hooks/useOverviewProject";
import { useStyleProduct } from "../../_hooks/useStyle";
import { cn } from "@/lib/utils";
import { formatBytes } from "../../_lib/pages";
import { saveBlob } from "../../_lib/save-blob";
import {
  DEVICE_TYPEFACE,
  NAMED_AFTER_REPOSITORY,
  fileKind,
  isDeviceTypeface,
  isNotDecided,
  maybeChanged,
  partNamed,
  productName,
  shownInstead,
  stateSentence,
  typefaceSource,
  typefaceSummary,
  undecidedParts,
  undecidedSentence,
  versionOf,
  versionSentence,
  whyNotShown,
} from "../../_lib/style";
import {
  StyleRequestError,
  fetchStyleFile,
  type StyleApp,
  type StyleCompiled,
  type StyleLook,
  type StyleMainColour,
} from "../../_lib/style-api";
import { CopyValue, Swatch, SwatchStrip } from "./Colour";
import {
  DesignerDetails,
  HEADING,
  OtherColours,
  StyleFiles,
} from "./StyleDetails";
import { StyleFailure } from "./StyleFailure";
import { StylePicture } from "./StylePicture";
import { TypefaceSample } from "./TypefaceSample";

function useProductName(app: StyleApp) {
  const isTeam = useOverviewView().audience === "team";
  return {
    name: productName(app, isTeam),
    note:
      isTeam && app.name_source === "repository"
        ? NAMED_AFTER_REPOSITORY
        : null,
  };
}

function ProductName({ app }: { app: StyleApp }) {
  const { name, note } = useProductName(app);
  return (
    <>
      <h2
        className="break-words font-[family-name:var(--font-overview-serif)] text-2xl leading-tight text-foreground sm:text-3xl"
        data-ui-bridge-id="overview.style-product.name"
      >
        {name}
      </h2>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </>
  );
}

function DownloadLogo({
  app,
  logo,
  uiBridgeId = "overview.style-product.logo.download",
}: {
  app: StyleApp;
  logo: NonNullable<StyleApp["logo"]>;
  /** The page holds the button twice, for a wide and for a narrow screen. */
  uiBridgeId?: string;
}) {
  const pin = useOverviewPin();
  const { name } = useProductName(app);
  const [state, setState] = useState<"idle" | "busy" | { problem: string }>(
    "idle"
  );
  const kind = fileKind(logo.path);
  const download = async () => {
    setState("busy");
    try {
      const blob = await fetchStyleFile(app.app_id, logo.sha256, { pin });
      // A plain file, so nothing that opens its address draws or runs it.
      const file = new Blob([blob], { type: "application/octet-stream" });
      saveBlob(file, `${name} logo.${kind.toLowerCase()}`);
      setState("idle");
    } catch (err) {
      setState({
        problem:
          err instanceof StyleRequestError &&
          err.code === "style_file_still_loading"
            ? "The file is still loading. Try again in a moment."
            : `The logo could not be downloaded. ${whyNotShown(err instanceof StyleRequestError ? err.reason : null)}`,
      });
    }
  };
  return (
    <div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={state === "busy"}
        onClick={() => void download()}
        data-ui-bridge-id={uiBridgeId}
      >
        <Download className="mr-1.5 size-4" aria-hidden />
        Download the logo ({kind}
        {logo.bytes ? `, ${formatBytes(logo.bytes)}` : ""})
      </Button>
      {typeof state === "object" && (
        <p role="alert" className="mt-1 text-xs text-muted-foreground">
          {state.problem}
        </p>
      )}
    </div>
  );
}

function NotDecided({ look }: { look: StyleLook }) {
  const parts = undecidedParts(look);
  const heading = useId();
  if (parts.length === 0)
    return (
      <p
        className="text-sm text-muted-foreground"
        data-ui-bridge-id="overview.style-product.decided"
      >
        Every part of the look is decided.
      </p>
    );
  return (
    <section
      aria-labelledby={heading}
      data-ui-bridge-id="overview.style-product.undecided"
    >
      <h3 id={heading} className={HEADING}>
        Not decided yet
      </h3>
      <ul className="mt-1 space-y-0.5 sm:mt-1.5 sm:space-y-1">
        {parts.map((part) => (
          <li
            key={part.part}
            className="text-sm leading-snug text-foreground"
            data-ui-bridge-id={`overview.style-product.undecided.${part.part}`}
          >
            {undecidedSentence(part)}
          </li>
        ))}
      </ul>
    </section>
  );
}

const NotDecidedMark = () => (
  <span className="text-xs text-muted-foreground">Not decided yet</span>
);

function MainColour({ colour }: { colour: StyleMainColour }) {
  return (
    <li className="flex items-start gap-3">
      <Swatch value={colour.value} className="mt-0.5 size-10 rounded-md" />
      <div className="min-w-0">
        <p className="text-sm font-medium leading-snug text-foreground">
          {colour.name}
        </p>
        <p className="text-xs leading-snug text-muted-foreground">
          {colour.used_for}
        </p>
        <div className="flex flex-wrap items-center gap-x-2">
          {colour.value && (
            <CopyValue
              value={colour.value}
              uiBridgeId={`overview.style-product.copy.${colour.path}`}
            />
          )}
          {isNotDecided(colour.state) && <NotDecidedMark />}
        </div>
      </div>
    </li>
  );
}

function MainColours({ look }: { look: StyleLook }) {
  const heading = useId();
  return (
    <section
      aria-labelledby={heading}
      data-ui-bridge-id="overview.style-product.colours"
    >
      <h3 id={heading} className={HEADING}>
        Main colours
      </h3>
      {look.main_colours.length > 0 ? (
        <ul className="mt-2 grid gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
          {look.main_colours.map((colour) => (
            <MainColour key={colour.path} colour={colour} />
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-sm text-muted-foreground">
          No main colours are recorded for this product.
        </p>
      )}
    </section>
  );
}

function Typefaces({ appId, style }: { appId: string; style: StyleCompiled }) {
  const heading = useId();
  const { look, media } = style;
  const parts = (["typeface", "code_typeface"] as const).flatMap(
    (id) => partNamed(look, id) ?? []
  );
  return (
    <section
      aria-labelledby={heading}
      data-ui-bridge-id="overview.style-product.typefaces"
    >
      <h3 id={heading} className={HEADING}>
        Typefaces
      </h3>
      <dl className="mt-2 grid gap-x-10 gap-y-4 sm:grid-cols-2">
        {parts.map((part) => {
          // A stylesheet's names for "the device's own" are one typeface.
          const own = look.typefaces.filter(
            (t) => t.part === part.part && t.family
          );
          const named = own.filter((t) => !isDeviceTypeface(t.family ?? ""));
          const device = own.length > named.length;
          return (
            <div key={part.part} className="min-w-0">
              <dt className="text-sm text-muted-foreground">
                {part.name}
                {isNotDecided(part.state) && (
                  <span className="ml-3 text-xs">
                    Not decided yet — {shownInstead(part)}
                  </span>
                )}
              </dt>
              <dd className="mt-0.5 space-y-1.5">
                {part.state === "none" && (
                  <p className="text-sm text-muted-foreground">
                    This product has none.
                  </p>
                )}
                {named.map((typeface) => (
                  <div key={typeface.path}>
                    <p className="text-[15px] font-medium text-foreground">
                      {typeface.family}
                    </p>
                    <TypefaceSample
                      appId={appId}
                      source={typefaceSource(typeface, media)}
                    />
                  </div>
                ))}
                {device && (
                  <p className="text-[15px] font-medium text-foreground first-letter:uppercase">
                    {named.length > 0 ? "otherwise " : ""}
                    {DEVICE_TYPEFACE}
                  </p>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

function Recorded({
  app,
  style,
  readAt,
}: {
  app: StyleApp;
  style: StyleCompiled;
  readAt: Date;
}) {
  const { name } = useProductName(app);
  const typeface = typefaceSummary(style.look);
  const words = (sentence?: ReactNode) => (
    <div className="min-w-0 flex-1">
      <ProductName app={app} />
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 sm:hidden">
        <SwatchStrip colours={style.look.main_colours} />
        {typeface && <span className="text-sm">{typeface}</span>}
      </div>
      <p
        className="mt-1 text-xs leading-snug text-muted-foreground sm:text-sm"
        data-ui-bridge-id="overview.style-product.version"
      >
        {versionSentence(app, readAt)}
      </p>
      {sentence}
      {app.logo && (
        <div className="mt-2 hidden sm:block">
          <DownloadLogo app={app} logo={app.logo} />
        </div>
      )}
    </div>
  );
  return (
    <>
      <div className="space-y-3.5 sm:space-y-5">
        {/* Side by side where there is room, so that the colours and every
            typeface still stand on the first screen. */}
        <div
          className={cn(
            "space-y-3.5 sm:space-y-5",
            undecidedParts(style.look).length > 0 &&
              "xl:grid xl:grid-cols-2 xl:gap-x-10 xl:space-y-0"
          )}
        >
          <header className="flex items-start gap-4">
            {app.logo ? (
              <StylePicture
                appId={app.app_id}
                file={app.logo}
                alt={app.logo.alt ?? `The logo of ${name}`}
                className="size-14 p-1.5 sm:size-24 sm:p-2"
                beside={words}
              />
            ) : (
              words()
            )}
          </header>
          <NotDecided look={style.look} />
        </div>
        <MainColours look={style.look} />
        <Typefaces appId={app.app_id} style={style} />
        {app.logo && (
          <div className="sm:hidden">
            <DownloadLogo
              app={app}
              logo={app.logo}
              uiBridgeId="overview.style-product.logo.download-narrow"
            />
          </div>
        )}
      </div>
      <div className="mt-10 space-y-10">
        <OtherColours style={style} />
        <StyleFiles appId={app.app_id} style={style} />
        <DesignerDetails style={style} />
      </div>
    </>
  );
}

export function ProductStyle({
  appId,
  withList = false,
}: {
  appId: string;
  /** There is a list of products to go back to. */
  withList?: boolean;
}) {
  const { projectId, hold } = useOverviewProject();
  const { data, readAt, error } = useStyleProduct(appId, projectId, hold);
  const listHref = useOverviewHref("/style");

  return (
    <article
      className="max-w-[72rem]"
      data-ui-bridge-id="overview.style-product"
    >
      {withList && (
        <p className="-mt-3 mb-1.5 sm:-mt-2 sm:mb-2">
          <Link
            href={listHref}
            className="rounded-sm text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-ui-bridge-id="overview.style-product.back"
          >
            All products
          </Link>
        </p>
      )}
      {data?.compiled && readAt ? (
        <Recorded app={data.app} style={data.compiled} readAt={readAt} />
      ) : data && readAt ? (
        <div className="space-y-2">
          <ProductName app={data.app} />
          <p
            className="text-[15px] leading-relaxed text-foreground"
            data-ui-bridge-id="overview.style-product.state"
          >
            {stateSentence(data.app)}
          </p>
          {!versionOf(data.app, readAt).newest && (
            <p className="text-sm text-muted-foreground">
              {maybeChanged(versionOf(data.app, readAt).date)}
            </p>
          )}
        </div>
      ) : error ? (
        <StyleFailure
          error={error}
          of="product"
          what="what this product looks like"
          uiBridgeId="overview.style-product.error"
        />
      ) : (
        <div
          className="space-y-4"
          role="status"
          aria-label="Loading what this product looks like"
          data-ui-bridge-id="overview.style-product.loading"
        >
          <Skeleton className="h-16 w-full max-w-md" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      )}
      {data && error && (
        <div className="mt-8">
          <LoadFailure
            what="the latest update"
            message={error.message}
            uiBridgeId="overview.style-product.update.error"
            announce={false}
          />
        </div>
      )}
    </article>
  );
}
