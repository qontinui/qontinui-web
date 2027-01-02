/**
 * Refuses an element query the in-page matcher would not fully read.
 *
 * `@qontinui/ui-bridge-auto` ignores a query key it does not know, so a
 * misspelt key does not fail: the query just gets wider. Fifteen committed
 * criteria spelled `text_contains`, which the matcher reads as `textContains`.
 * Beside an `id` the text went unchecked, beside a `role` the query matched the
 * first element of that role, and alone it matched the first element (plan
 * 2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail,
 * Phase 4).
 */
import type { ElementQuery } from "@qontinui/ui-bridge-auto";

/**
 * Every key of the matcher's own query type, so a package bump that adds or
 * removes one fails `npm run type-check:spec-ci`:
 * - `filters`: a non-matching value excludes the element.
 * - `modifier`: only tunes `fuzzyText`; alone it does nothing.
 * - `refused`: accepted by the type, but never excludes an element
 *   (`visibilityRatio` only ranks; `_compiledIndex` is internal).
 */
export const QUERY_KEYS = {
  id: "filters",
  role: "filters",
  tagName: "filters",
  text: "filters",
  textContains: "filters",
  textPattern: "filters",
  ariaLabel: "filters",
  ariaSelected: "filters",
  ariaExpanded: "filters",
  ariaPressed: "filters",
  attributes: "filters",
  visible: "filters",
  enabled: "filters",
  checked: "filters",
  focused: "filters",
  within: "filters",
  visibilityRatio: "refused",
  parent: "filters",
  ancestor: "filters",
  hasChild: "filters",
  style: "filters",
  and: "filters",
  or: "filters",
  not: "filters",
  fuzzyText: "filters",
  fuzzyThreshold: "modifier",
  purpose: "filters",
  semanticType: "filters",
  alias: "filters",
  near: "filters",
  _compiledIndex: "refused",
} as const satisfies Record<
  keyof ElementQuery,
  "filters" | "modifier" | "refused"
>;

/**
 * `parent`, `ancestor` and `hasChild` are matched against a bare DOM element by
 * a second function in the package, which reads these keys and no others: an
 * `id` there is dropped.
 */
export const RAW_ELEMENT_KEYS = [
  "tagName",
  "role",
  "text",
  "textContains",
  "ariaLabel",
  "attributes",
] as const satisfies ReadonlyArray<keyof ElementQuery>;

/** Keys the IR or older specs use for something the matcher spells otherwise. */
const SPELLED_AS: Record<string, string> = {
  text_contains: "textContains",
  text_pattern: "textPattern",
  tag_name: "tagName",
  aria_label: "ariaLabel",
  accessibleName: "ariaLabel",
  accessible_name: "ariaLabel",
};

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function queryKind(key: string): "filters" | "modifier" | "refused" | null {
  return Object.hasOwn(QUERY_KEYS, key)
    ? QUERY_KEYS[key as keyof typeof QUERY_KEYS]
    : null;
}

function unreadKey(at: string, key: string): string {
  const spelling = Object.hasOwn(SPELLED_AS, key) ? SPELLED_AS[key] : undefined;
  return `${at}: the matcher does not read "${key}"${spelling ? ` (use "${spelling}")` : ""}`;
}

/**
 * An empty map or string, which every element satisfies: `textContains: ""` is
 * in any text, and `attributes: {}` asks for nothing.
 */
function isEmptyValue(value: unknown): boolean {
  return value === "" || (isObject(value) && Object.keys(value).length === 0);
}

/** A query on a bare DOM element: `parent`, `ancestor` or `hasChild`. */
function checkRawQuery(query: unknown, at: string, problems: string[]): void {
  if (!isObject(query)) {
    problems.push(`${at}: not an element query`);
    return;
  }
  const keys = Object.keys(query);
  if (keys.length === 0) problems.push(`${at}: empty, so it matches anything`);
  for (const key of keys) {
    if (isEmptyValue(query[key])) {
      problems.push(`${at}: "${key}" is empty, so it excludes nothing`);
    }
    if (!(RAW_ELEMENT_KEYS as readonly string[]).includes(key)) {
      problems.push(
        queryKind(key) === null
          ? unreadKey(at, key)
          : `${at}: the matcher does not read "${key}" on a parent, ancestor or child (only ${RAW_ELEMENT_KEYS.join(", ")})`
      );
    }
  }
}

/**
 * Every problem with one element query, each naming where it is. `near` is read
 * only at the top of a query that picks an element, never inside `and`, `or` or
 * `not` nor in a query tested per element (`excludedElements`): `readsNear`.
 */
export function checkQuery(
  query: unknown,
  at: string,
  problems: string[] = [],
  readsNear = true
): string[] {
  if (!isObject(query)) {
    problems.push(`${at}: not an element query`);
    return problems;
  }
  const before = problems.length;
  let filters = 0;
  for (const [key, value] of Object.entries(query)) {
    const kind = queryKind(key);
    if (kind === null) {
      problems.push(unreadKey(at, key));
      continue;
    }
    if (kind === "refused") {
      problems.push(`${at}: "${key}" never excludes an element`);
      continue;
    }
    if (kind === "modifier") {
      if (query.fuzzyText === undefined) {
        problems.push(`${at}: "${key}" does nothing without "fuzzyText"`);
      }
      continue;
    }
    filters++;
    const inner = `${at}.${key}`;
    const isQuery = ["parent", "ancestor", "hasChild", "not"].includes(key);
    if (!isQuery && isEmptyValue(value)) {
      problems.push(`${at}: "${key}" is empty, so it excludes nothing`);
    } else if (key === "near" && !readsNear) {
      problems.push(`${at}: the matcher does not read "near" here`);
    } else if (key === "parent" || key === "ancestor" || key === "hasChild") {
      checkRawQuery(value, inner, problems);
    } else if (key === "not") {
      checkQuery(value, inner, problems, false);
    } else if (key === "and" || key === "or") {
      if (!Array.isArray(value) || value.length === 0) {
        problems.push(`${inner}: not a list of element queries`);
      } else {
        value.forEach((q, i) =>
          checkQuery(q, `${inner}[${i}]`, problems, false)
        );
      }
    } else if (key === "near") {
      checkQuery(
        isObject(value) ? value.query : undefined,
        `${inner}.query`,
        problems
      );
    }
  }
  if (Object.keys(query).length === 0) {
    problems.push(`${at}: empty, so it matches the first element`);
  } else if (filters === 0 && problems.length === before) {
    problems.push(`${at}: no key excludes an element`);
  }
  return problems;
}

/** What `waitAfter` types the runtime knows; those that watch an element. */
const WAIT_TYPES = ["idle", "time", "element", "vanish", "change", "stable"];
const ELEMENT_WAITS = ["element", "vanish", "change", "stable"];

/**
 * A wait of an unknown type is dropped, and one that watches an element but
 * names none returns at once: either way the transition passes unchecked.
 */
function checkWait(wait: unknown, at: string, problems: string[]): void {
  if (wait === undefined) return;
  const type = isObject(wait) ? wait.type : undefined;
  if (!isObject(wait) || !WAIT_TYPES.includes(type as string)) {
    problems.push(`${at}: the runtime has no wait of type "${String(type)}"`);
    return;
  }
  if (wait.query !== undefined) {
    checkQuery(wait.query, `${at}.query`, problems);
  } else if (ELEMENT_WAITS.includes(type as string)) {
    problems.push(
      `${at}: a "${String(type)}" wait with no query waits for nothing`
    );
  }
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function named(value: unknown, i: number): string {
  return isObject(value) && typeof value.id === "string" ? value.id : `[${i}]`;
}

/**
 * Every element query in `doc` the run hands the matcher, checked: assertion
 * criteria, `excludedElements`, `conditions`, action targets, `waitAfter` and
 * explicit settle anchors. Empty when the matcher reads all of them.
 */
export function specQueryProblems(doc: unknown): string[] {
  const problems: string[] = [];
  if (!isObject(doc)) return problems;
  list(doc.states).forEach((state, s) => {
    if (!isObject(state)) return;
    const at = `state ${named(state, s)}`;
    list(state.assertions).forEach((assertion, a) => {
      if (!isObject(assertion)) return;
      const target = isObject(assertion.target) ? assertion.target : {};
      checkQuery(
        target.criteria,
        `${at} assertion ${named(assertion, a)} target.criteria`,
        problems
      );
    });
    list(state.excludedElements).forEach((query, i) =>
      checkQuery(query, `${at} excludedElements[${i}]`, problems, false)
    );
    list(state.conditions).forEach((condition, i) =>
      checkQuery(
        isObject(condition) ? condition.element : undefined,
        `${at} conditions[${i}].element`,
        problems
      )
    );
  });
  list(doc.transitions).forEach((transition, t) => {
    if (!isObject(transition)) return;
    const at = `transition ${named(transition, t)}`;
    list(transition.actions).forEach((action, i) => {
      if (!isObject(action)) return;
      checkQuery(action.target, `${at} actions[${i}].target`, problems);
      checkWait(action.waitAfter, `${at} actions[${i}].waitAfter`, problems);
    });
  });
  const metadata = isObject(doc.metadata) ? doc.metadata : {};
  list(metadata.settleUntilPresent).forEach((query, i) =>
    checkQuery(query, `metadata.settleUntilPresent[${i}]`, problems)
  );
  return problems;
}
