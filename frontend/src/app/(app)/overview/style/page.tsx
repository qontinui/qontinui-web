"use client";

/**
 * Project Overview — Style. What each product of the project looks like today,
 * and what about its look nobody has decided (plan
 * `2027-01-01-every-ui-project-keeps-style-and-media-in-one-layout-and-the-overview-shows-it`,
 * Phase 5).
 *
 * Read only, from `GET /api/v1/overview/style`. A product with no recorded
 * style, one that could not be read, and a repository that is still being
 * collected are all said, each in its own words.
 */

import Link from "next/link";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadFailure } from "@/components/overview/LoadFailure";
import {
  useOverviewHref,
  useOverviewView,
} from "@/components/overview/view-context";
import { useOverviewProject } from "../_hooks/useOverviewProject";
import { useStyles } from "../_hooks/useStyle";
import {
  NAMED_AFTER_REPOSITORY,
  PARTS_MEAN,
  SEEN_ONLINE,
  inListOrder,
  listSummary,
  maybeChanged,
  namesAPartToExplain,
  productName,
  sharedNames,
  stateSentence,
  typefaceSummary,
  undecidedParts,
  undecidedSummary,
  unreadNames,
  unreadSummary,
  versionOf,
} from "../_lib/style";
import type { StyleApp, StyleList } from "../_lib/style-api";
import { SwatchStrip } from "./_components/Colour";
import { ProductStyle } from "./_components/ProductStyle";
import { StyleFailure } from "./_components/StyleFailure";
import { StylePicture } from "./_components/StylePicture";

function ProductRow({
  app,
  ambiguous,
}: {
  app: StyleApp;
  /** Another product has the same name. */
  ambiguous: boolean;
}) {
  const href = useOverviewHref(`/style/${encodeURIComponent(app.app_id)}`);
  const id = `overview.style.product-${app.app_id}`;
  const isTeam = useOverviewView().audience === "team";
  const name = productName(app, isTeam);
  const { look } = app;
  const { newest, date } = versionOf(app);
  return (
    <li
      className="relative grid grid-cols-[2.5rem_1fr_auto] items-center gap-x-3 gap-y-1 py-3 hover:bg-muted/40 sm:-mx-3 sm:grid-cols-[2.5rem_minmax(9rem,1.1fr)_9.5rem_minmax(8rem,1fr)_minmax(12rem,1.6fr)] sm:gap-x-5 sm:rounded-md sm:px-3"
      data-ui-bridge-id={id}
    >
      {app.logo ? (
        <StylePicture
          appId={app.app_id}
          file={app.logo}
          alt={app.logo.alt ?? `The logo of ${name}`}
          className="size-10 p-1"
          beside={(sentence) =>
            sentence && (
              <div className="order-last col-span-full sm:col-start-2">
                {sentence}
              </div>
            )
          }
        />
      ) : (
        <span
          aria-hidden
          className="size-10 rounded-md border border-dashed border-border"
        />
      )}
      <div className="min-w-0">
        <Link
          href={href}
          // The whole row opens the product.
          className="break-words text-[15px] font-medium leading-snug text-foreground after:absolute after:inset-0 after:rounded-md focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring"
          data-ui-bridge-id={`${id}.open`}
        >
          {name}
        </Link>
        {isTeam && (app.name_source === "repository" || ambiguous) && (
          <span className="block text-xs text-muted-foreground">
            {app.name_source === "repository"
              ? NAMED_AFTER_REPOSITORY
              : app.repo.split("/").pop()}
          </span>
        )}
        {newest && date && (
          <p className="hidden text-xs text-muted-foreground sm:block">
            {date}
          </p>
        )}
      </div>
      {look ? (
        <>
          <SwatchStrip colours={look.main_colours} />
          <div className="col-span-3 text-sm leading-snug text-muted-foreground sm:col-span-1">
            {typefaceSummary(look)}
            {newest && date && <span className="sm:hidden"> · {date}</span>}
          </div>
          <div className="col-span-3 text-sm leading-snug sm:col-span-1">
            <p
              className={
                undecidedParts(look).length > 0
                  ? "text-foreground"
                  : "text-muted-foreground"
              }
              data-ui-bridge-id={`${id}.undecided`}
            >
              {undecidedSummary(look)}
            </p>
            {!newest && (
              <p className="text-xs text-muted-foreground">
                {maybeChanged(date)}
              </p>
            )}
          </div>
        </>
      ) : (
        <div className="col-span-3 text-sm leading-snug sm:col-span-3">
          <p data-ui-bridge-id={`${id}.state`}>{stateSentence(app)}</p>
          {!newest && date && (
            <p className="text-xs text-muted-foreground">
              {maybeChanged(date)}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

function Products({ styles }: { styles: StyleList }) {
  const apps = inListOrder(styles.apps);
  const shared = sharedNames(apps);
  const more = styles.unread.length > 0;
  const isTeam = useOverviewView().audience === "team";
  return (
    <>
      <div className="max-w-[48rem] space-y-1">
        {apps.length > 0 && (
          <p className="text-sm text-muted-foreground">
            {/* An older row says so itself, and then this is not true of all. */}
            {apps.every((app) => versionOf(app).newest) &&
              "From the newest version. "}
            {SEEN_ONLINE}
          </p>
        )}
        {(apps.length > 0 || !more) && (
          <p
            className="text-[15px] leading-snug text-foreground"
            data-ui-bridge-id="overview.style.summary"
          >
            {apps.length > 0
              ? listSummary(apps, more)
              : "No product with screens is known in this project."}
          </p>
        )}
        {more && (
          <div
            className="text-sm leading-snug text-muted-foreground"
            data-ui-bridge-id="overview.style.unread"
          >
            <p>{unreadSummary(styles.unread)}</p>
            {isTeam && <p className="text-xs">{unreadNames(styles.unread)}</p>}
          </div>
        )}
      </div>
      {apps.length > 0 && (
        <ul
          aria-label="Products"
          className="mt-2 divide-y divide-border border-y border-border sm:mt-4 sm:divide-y-0 sm:border-y-0"
          data-ui-bridge-id="overview.style.products"
        >
          {apps.map((app) => (
            <ProductRow
              key={app.app_id}
              app={app}
              ambiguous={shared.has(app.name)}
            />
          ))}
        </ul>
      )}
      {namesAPartToExplain(apps) && (
        <p
          className="mt-3 text-sm leading-snug text-muted-foreground"
          data-ui-bridge-id="overview.style.parts-explained"
        >
          {PARTS_MEAN}
        </p>
      )}
    </>
  );
}

export default function StylePage() {
  const { projectId, hold, tenantsError, unresolved } = useOverviewProject();
  const { data, error } = useStyles(projectId, hold);

  if (tenantsError)
    return (
      <LoadFailure
        what={unresolved}
        message={tenantsError}
        uiBridgeId="overview.style.tenants.error"
      />
    );

  // One product needs no list. While a repository could still hold another one,
  // nobody knows that there is only one.
  const only =
    data?.apps.length === 1 && data.unread.length === 0 ? data.apps[0] : null;
  if (only) return <ProductStyle appId={only.app_id} />;

  return (
    <div data-ui-bridge-id="overview.style">
      <h2 className="sr-only">What each product looks like</h2>
      {data ? (
        <Products styles={data} />
      ) : error ? (
        <StyleFailure
          error={error}
          of="list"
          what="what the products look like"
          uiBridgeId="overview.style.error"
        />
      ) : (
        <div
          className="space-y-4"
          role="status"
          aria-label="Loading what each product looks like"
          data-ui-bridge-id="overview.style.loading"
        >
          <Skeleton className="h-4 w-72 max-w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      )}
      {data && error && (
        <div className="mt-8">
          <LoadFailure
            what="the latest update"
            message={error.message}
            uiBridgeId="overview.style.update.error"
            announce={false}
          />
        </div>
      )}
    </div>
  );
}
