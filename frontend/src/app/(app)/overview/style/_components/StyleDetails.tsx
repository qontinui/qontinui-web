"use client";

/** What stands below a product's first screen: its other colours, every file
 *  and library it uses, and the numbers a designer asks for. */

import { useId, type ReactNode } from "react";
import { useOverviewView } from "@/components/overview/view-context";
import {
  designerDetails,
  fileKind,
  fileTitle,
  groupFiles,
  isNotDecided,
  libraryTitle,
  notListed,
  otherColours,
  rightOfUse,
  rightsNotices,
  useOfAi as aiSentence,
  type DesignerDetail,
} from "../../_lib/style";
import type {
  StyleCompiled,
  StyleLeaf,
  StyleLibrary,
  StyleMedia,
} from "../../_lib/style-api";
import { formatBytes } from "../../_lib/pages";
import { CopyValue, Swatch } from "./Colour";
import { StylePicture } from "./StylePicture";
import { StyleVideo } from "./StyleVideo";
import { TypefaceSample } from "./TypefaceSample";

export const HEADING =
  "font-[family-name:var(--font-overview-serif)] text-lg leading-snug text-foreground sm:text-xl";

/** Closed until the reader opens it. */
function Fold({
  title,
  uiBridgeId,
  children,
}: {
  title: string;
  uiBridgeId: string;
  children: ReactNode;
}) {
  return (
    <details data-ui-bridge-id={uiBridgeId}>
      <summary
        className={`${HEADING} cursor-pointer select-none rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
        data-ui-bridge-id={`${uiBridgeId}.toggle`}
      >
        {title}
      </summary>
      <div className="mt-4">{children}</div>
    </details>
  );
}

const hasValue = (colour: StyleLeaf) => !!colour.css;

/** Colours that are still only a place for one: a square each says nothing. */
function NoValueYet({ colours }: { colours: readonly StyleLeaf[] }) {
  const open = colours.filter((c) => !hasValue(c)).length;
  if (open === 0) return null;
  return (
    <p className="mt-2 text-xs text-muted-foreground">
      {open === 1 ? "1 more is" : `${open} more are`} not decided yet
    </p>
  );
}

export function OtherColours({ style }: { style: StyleCompiled }) {
  const groups = otherColours(style.look, style.leaves);
  const total = groups.reduce((n, g) => n + g.colours.length, 0);
  if (total === 0) return null;
  return (
    <Fold
      title={`All other colours (${total})`}
      uiBridgeId="overview.style-product.other-colours"
    >
      <div className="space-y-6">
        {groups.map((group) => (
          <section key={group.title}>
            <h4 className="text-sm font-medium text-foreground">
              {group.title}
            </h4>
            <ul className="mt-2 grid gap-x-6 gap-y-2 sm:grid-cols-2 xl:grid-cols-3">
              {group.colours.filter(hasValue).map((colour) => (
                <li key={colour.path} className="flex items-center gap-2">
                  <Swatch value={colour.css} className="size-6" />
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2">
                    <CopyValue value={colour.css ?? ""} />
                    {isNotDecided(colour.state) && (
                      <span className="text-xs text-muted-foreground">
                        Not decided yet
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            <NoValueYet colours={group.colours} />
          </section>
        ))}
      </div>
    </Fold>
  );
}

/** The right of use, and AI where it was or may have been used. */
function Rights({
  item,
}: {
  item: Pick<StyleMedia, "licence" | "licence_note" | "ai_generated">;
}) {
  const ai = aiSentence(item.ai_generated);
  return (
    <p className="text-xs leading-relaxed text-muted-foreground">
      {rightOfUse(item)}
      {ai && ` · ${ai}`}
    </p>
  );
}

function FileWords({
  media,
  children,
}: {
  media: StyleMedia;
  children?: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <p className="break-words text-sm font-medium leading-snug text-foreground">
        {fileTitle(media)}{" "}
        <span className="text-xs font-normal text-muted-foreground">
          {fileKind(media.path)}, {formatBytes(media.bytes)}
        </span>
      </p>
      {media.used_for && (
        <p className="text-sm leading-snug text-muted-foreground">
          {media.used_for}
        </p>
      )}
      <Rights item={media} />
      {children}
    </div>
  );
}

function FileSection({
  title,
  files,
  className,
  children,
}: {
  title: string;
  files: readonly StyleMedia[];
  className: string;
  children: (media: StyleMedia) => ReactNode;
}) {
  const heading = useId();
  if (files.length === 0) return null;
  return (
    <section aria-labelledby={heading}>
      <h4 id={heading} className="text-[15px] font-medium text-foreground">
        {title}
      </h4>
      <ul className={`mt-3 ${className}`}>
        {files.map((media) => (
          <li key={media.path}>{children(media)}</li>
        ))}
      </ul>
    </section>
  );
}

const CARDS = "grid gap-6 sm:grid-cols-2 xl:grid-cols-3";
const ROWS = "grid gap-5 sm:grid-cols-2";

function PictureCard({ appId, media }: { appId: string; media: StyleMedia }) {
  return (
    <div className="space-y-2">
      <StylePicture
        appId={appId}
        file={media}
        alt={media.alt ?? ""}
        className="h-44 w-full p-2"
      />
      <FileWords media={media} />
    </div>
  );
}

function Library({ library }: { library: StyleLibrary }) {
  return (
    <li>
      <p className="text-sm font-medium leading-snug text-foreground">
        {libraryTitle(library)}
      </p>
      {library.used_for && (
        <p className="text-sm leading-snug text-muted-foreground">
          {library.used_for}
        </p>
      )}
      <Rights item={library} />
    </li>
  );
}

export function StyleFiles({
  appId,
  style,
}: {
  appId: string;
  style: StyleCompiled;
}) {
  const isTeam = useOverviewView().audience === "team";
  const heading = useId();
  const files = groupFiles(style.media);
  const shipped = style.media.filter((m) => m.placement !== "sources");
  const notices = rightsNotices([...shipped, ...style.libraries]);
  return (
    <section
      aria-labelledby={heading}
      data-ui-bridge-id="overview.style-product.files"
    >
      <h3 id={heading} className={HEADING}>
        Pictures, icons, videos and typefaces
      </h3>
      {notices.length > 0 && (
        <ul
          className="mt-2 border-l-2 border-border pl-4 text-sm leading-relaxed text-foreground"
          data-ui-bridge-id="overview.style-product.files.notices"
        >
          {notices.map((notice) => (
            <li key={notice}>{notice}</li>
          ))}
        </ul>
      )}
      {!style.media_recorded ? (
        <p className="mt-2 text-sm text-muted-foreground">
          No list of files recorded yet. The team adds it.
        </p>
      ) : (
        shipped.length === 0 &&
        style.libraries.length === 0 && (
          <p className="mt-2 text-sm text-muted-foreground">
            This product uses no picture, icon, video or typeface of its own.
          </p>
        )
      )}
      <div className="mt-5 space-y-8">
        <FileSection title="Pictures" files={files.pictures} className={CARDS}>
          {(media) => <PictureCard appId={appId} media={media} />}
        </FileSection>
        <FileSection title="Icons" files={files.icons} className={ROWS}>
          {(media) => (
            <div className="flex items-start gap-3">
              <StylePicture
                appId={appId}
                file={media}
                alt={media.alt ?? ""}
                className="size-16 p-1.5"
                beside={(sentence) => (
                  <FileWords media={media}>{sentence}</FileWords>
                )}
              />
            </div>
          )}
        </FileSection>
        <FileSection title="Videos" files={files.videos} className={CARDS}>
          {(media) => (
            <div className="space-y-2">
              <StyleVideo appId={appId} media={media} className="h-44 w-full" />
              <FileWords media={media} />
            </div>
          )}
        </FileSection>
        <FileSection
          title="Typeface files"
          files={files.fonts}
          className={ROWS}
        >
          {(media) => (
            <div className="space-y-1">
              <TypefaceSample
                appId={appId}
                source={{ from: "file", file: media }}
              />
              <FileWords media={media} />
            </div>
          )}
        </FileSection>
        {style.libraries.length > 0 && (
          <section>
            <h4 className="text-[15px] font-medium text-foreground">
              From elsewhere
            </h4>
            <ul className={`mt-3 ${ROWS}`}>
              {style.libraries.map((library) => (
                <Library
                  key={`${library.kind}:${library.name}`}
                  library={library}
                />
              ))}
            </ul>
          </section>
        )}
        {isTeam && files.sources.length > 0 && (
          <Fold
            title={`The team’s originals, not part of the product (${files.sources.length})`}
            uiBridgeId="overview.style-product.sources"
          >
            <ul className={CARDS}>
              {files.sources.map((media) => (
                <li key={media.path}>
                  <PictureCard appId={appId} media={media} />
                </li>
              ))}
            </ul>
          </Fold>
        )}
      </div>
      <p
        className="mt-6 text-sm text-muted-foreground"
        data-ui-bridge-id="overview.style-product.files.not-listed"
      >
        {notListed(style.excluded)}
      </p>
    </section>
  );
}

/** What a value looks like, where looking says more than the number. */
function Shape({ kind, css }: { kind: DesignerDetail["kind"]; css: string }) {
  if (kind === "movement") return null;
  if (kind === "spacing")
    return (
      <span
        aria-hidden
        className="h-2 max-w-24 shrink-0 bg-primary/60"
        style={{ width: css }}
      />
    );
  return (
    <span
      aria-hidden
      className="size-8 shrink-0 border border-border bg-muted"
      style={kind === "corners" ? { borderRadius: css } : { boxShadow: css }}
    />
  );
}

export function DesignerDetails({ style }: { style: StyleCompiled }) {
  return (
    <Fold
      title="Details for designers"
      uiBridgeId="overview.style-product.designers"
    >
      <div className="grid gap-8 sm:grid-cols-2">
        {designerDetails(style.leaves).map((detail) => (
          <section key={detail.kind}>
            <h4 className="text-[15px] font-medium text-foreground">
              {detail.title}
            </h4>
            {detail.undecided && (
              <p className="text-xs text-muted-foreground">
                {detail.values.length > 0
                  ? "Not decided yet — these are in use today"
                  : "Not decided yet"}
              </p>
            )}
            <dl className="mt-2 space-y-1.5">
              {detail.values.map((value) => (
                <div key={value.path} className="flex items-center gap-3">
                  <dt className="w-28 shrink-0 text-sm text-muted-foreground">
                    {value.label}
                  </dt>
                  <dd className="flex min-w-0 items-center gap-3">
                    <code className="break-all font-mono text-xs text-foreground">
                      {value.css}
                    </code>
                    <Shape kind={detail.kind} css={value.css} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Fold>
  );
}
