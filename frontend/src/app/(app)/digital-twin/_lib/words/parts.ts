/**
 * What each part of the twin is called, and one sentence on it, for a person
 * who has never seen the product (plan
 * `2026-12-24-digital-twin-presented-wording-and-catalogue-names` D7).
 *
 * A name says what the part is about, never that it works: that is the status
 * word's job. Names hold at most 22 characters and sentences at most 100, so a
 * cell and the "All parts" list show them whole.
 *
 * Every key is an id in `subspaces.manifest.json`. A manifest row with no entry
 * here is not an error: it shows its id and says that no description is
 * written, so a session adding a row is never stopped by this file.
 */

/** A part's presented name and sentence. */
export interface PartWords {
  readonly name: string;
  readonly sentence: string;
}

export const PRESENTED_PARTS: Readonly<Record<string, PartWords>> = {
  dom: {
    name: "Page elements",
    sentence:
      "The buttons, fields and other elements on a page, each with a lasting name agents can use.",
  },
  fs: {
    name: "Files",
    sentence:
      "The files on disk, their contents and what has changed but is not saved to history.",
  },
  git: {
    name: "Branches",
    sentence:
      "Whether branches and pull requests are in the state the last recorded events say they are.",
  },
  proc: {
    name: "Running programs",
    sentence:
      "The programs running on a machine and the network ports they listen on.",
  },
  coord: {
    name: "Agent coordination",
    sentence:
      "Who has claimed which files, what each agent said it would do, and on which machine.",
  },
  ast: {
    name: "Code structure",
    sentence:
      "The functions, classes and imports in the code, read from its grammar.",
  },
  type: {
    name: "Type checks",
    sentence:
      "Whether the code's types fit together, as the language's own checker reports it.",
  },
  ci: {
    name: "Test runs",
    sentence:
      "Whether the automatic checks on a change, or on the main branch, pass right now.",
  },
  ci_overview: {
    name: "Test capacity",
    sentence:
      "Whether automatic checks get machines in time, and where they queue.",
  },
  health: {
    name: "Service health",
    sentence: "What each running service reports about its own health.",
  },
  log: {
    name: "Error log",
    sentence: "Errors reported while the software runs.",
  },
  deps: {
    name: "Dependencies",
    sentence:
      "The versions of shared packages each project uses, and whether they are safe to update.",
  },
  schema: {
    name: "Database structure",
    sentence: "Whether the database has the structure the code expects.",
  },
  infra: {
    name: "Infrastructure",
    sentence: "Whether the cloud setup matches what was declared.",
  },
  infra_health: {
    name: "Service levels",
    sentence:
      "Whether services are as available and as fast as their declared targets.",
  },
  config: {
    name: "Settings",
    sentence:
      "Which features are switched on, and which look on but have no effect.",
  },
  release: {
    name: "Releases",
    sentence:
      "Whether a given version is live in each place it is meant to run.",
  },
  route_serving: {
    name: "Web addresses served",
    sentence: "Whether each web address that should answer does answer.",
  },
  origin_resolution: {
    name: "Domains",
    sentence:
      "Which domain name leads to which server, and which app answers there.",
  },
  auth: {
    name: "Access rules",
    sentence:
      "The declared rules on who may sign in and which groups hold which role.",
  },
  client_telemetry: {
    name: "Browser reports",
    sentence:
      "Whether the error reports sent from visitors' browsers arrive as they should.",
  },
  cascade: {
    name: "Follow-on changes",
    sentence:
      "When one change lands, whether the changes that build on it were updated as predicted.",
  },
  worktree: {
    name: "Working copies",
    sentence:
      "The separate copies of the code agents work in, as recorded and as found on disk.",
  },
  build: {
    name: "Builds",
    sentence:
      "What went into each built program, and how builds wait for one another.",
  },
  cost: {
    name: "Account capacity",
    sentence:
      "How much of the AI model accounts' allowance is used, and the test minutes each change takes.",
  },
  queue: {
    name: "Message queues",
    sentence:
      "How far message handling is behind, and what is waiting or set aside.",
  },
  doc: {
    name: "Plans",
    sentence:
      "How many plans are drafted, reviewed and finished, and how they flow through.",
  },
  memory: {
    name: "Agent memory",
    sentence:
      "What agents have stored to remember later: how much, and how much of it can be searched.",
  },
  delivery: {
    name: "Delivery",
    sentence:
      "Whether a piece of work really landed: its status, its merged changes and its release.",
  },
  work_units: {
    name: "Work items",
    sentence:
      "All recorded pieces of work, counted by the stage each has reached.",
  },
  gates: {
    name: "Waiting points",
    sentence:
      "Work held until a stated condition is met, and whether that condition was met.",
  },
  sessions: {
    name: "Agent sessions",
    sentence:
      "What each agent session is doing, what blocks it and what changed since.",
  },
  session_load: {
    name: "Session load",
    sentence:
      "How long each kind of work holds a session, and how many sessions each machine carries.",
  },
  harness: {
    name: "Agent setup",
    sentence:
      "What an agent session really ran with, compared with what was declared for it.",
  },
  merge_train: {
    name: "Merge train",
    sentence:
      "Whether changes are landing in each project, or are slow or stuck.",
  },
  train_activity: {
    name: "Merge activity",
    sentence:
      "The merge train of every project side by side, with its open pull requests.",
  },
  merge_economics: {
    name: "Merge cost",
    sentence:
      "How long checks take, how often changes land and what each one costs in test minutes.",
  },
  scheduler_trace: {
    name: "Merge decisions",
    sentence: "What the merge train decided at each step, and why.",
  },
  workers: {
    name: "Background jobs",
    sentence:
      "Whether each background job is still running, and when it last did.",
  },
  webhook_pulse: {
    name: "GitHub events",
    sentence: "Whether GitHub is still sending its event messages.",
  },
  outbound: {
    name: "Outside services",
    sentence:
      "How much of its GitHub allowance the system has used, and whether it is slowing down for it.",
  },
  secrets_broker: {
    name: "Secrets handling",
    sentence: "Which secrets agents have used, and which are due for renewal.",
  },
  capability_holders: {
    name: "Machine credentials",
    sentence:
      "Which machines hold a given credential. Only whether it is there, never its value.",
  },
  fleet_placement: {
    name: "Work placement",
    sentence:
      "Which machine the system would give each kind of work to, as a trial that moves nothing.",
  },
  computers: {
    name: "Machines",
    sentence:
      "Each machine: how fresh its report is, its spare capacity and the services it runs.",
  },
  action_expectations: {
    name: "Expected outcomes",
    sentence:
      "What usually happens after a given kind of action, learned from past ones.",
  },
  graduation: {
    name: "Readiness to automate",
    sentence:
      "Whether each area is ready to run on its own, or what still stands in the way.",
  },
  twin_fidelity: {
    name: "The twin's self-check",
    sentence: "Where the twin's picture differs from what is really there.",
  },
  findings: {
    name: "Findings",
    sentence:
      "What sessions learned and recorded for one another, and which problems keep coming back.",
  },
  fix_effect: {
    name: "Effect of fixes",
    sentence:
      "How often a problem came back before and after its fix went live.",
  },
  review: {
    name: "Reviews",
    sentence:
      "Reviews made before a plan is built or a change lands, and what they decided.",
  },
  verification: {
    name: "Re-checked work",
    sentence:
      "Whether finished work held up when it was checked again independently.",
  },
  observer_calibration: {
    name: "Accuracy of checks",
    sentence:
      "At least how often a change that passed its checks still failed for the people who use it.",
  },
  process_log: {
    name: "Event history",
    sentence:
      "One replayable history that joins work, changes, sessions and releases.",
  },
  flow: {
    name: "Flow of work",
    sentence:
      "How much work is under way at each stage, how fast it moves and how long it waits.",
  },
  registers: {
    name: "Open problems",
    sentence:
      "What is wrong or waiting, how much of it there is and whether it is going down.",
  },
  intent: {
    name: "Declared intent",
    sentence:
      "The written goals, measures and decisions the work is meant to serve.",
  },
  spec_claims: {
    name: "Checked statements",
    sentence:
      "Statements in the specifications that are checked again and again against the code.",
  },
  operator_touches: {
    name: "Human steps",
    sentence: "The moments an agent stopped and a person had to act.",
  },
  metrics: {
    name: "Measurements",
    sentence: "Single measurements the system takes of itself while it runs.",
  },
  arch: {
    name: "Architecture layers",
    sentence:
      "Which layer each piece of code belongs to, as judged by an AI model. Advice only.",
  },
  layering: {
    name: "Layer violations",
    sentence: "Where code reaches across layers it should not. Advice only.",
  },
  domain: {
    name: "Business areas",
    sentence:
      "Which business area each piece of code serves, as judged by an AI model. Advice only.",
  },
  test: {
    name: "Test history",
    sentence:
      "The result of each test over time, and which tests fail only sometimes.",
  },
  data: {
    name: "Data checks",
    sentence: "Whether what the screen shows matches what the database holds.",
  },
  cloud_audit: {
    name: "Cloud action log",
    sentence:
      "Every action taken in the local test copy of the cloud, and the session that took it.",
  },
  cloud_world: {
    name: "Cloud copies",
    sentence:
      "Saved and branched copies of the local test cloud, used to try changes out.",
  },
  rehearsal: {
    name: "Rehearsals",
    sentence:
      "What an action would do, tried first in a copy of the local test cloud.",
  },
  conformance: {
    name: "Test cloud accuracy",
    sentence: "How closely the local test cloud behaves like the real one.",
  },
  authz: {
    name: "Cloud permissions",
    sentence:
      "Which cloud permissions are granted, which are needed and which are used.",
  },
  vendor: {
    name: "Vendor changes",
    sentence: "Which changes in outside vendors' interfaces affect our code.",
  },
  performance_budgets: {
    name: "Test time limits",
    sentence:
      "Which test runs a time limit stopped, and whether other changes were hitting the same limit.",
  },
};

export const NO_PART_SENTENCE =
  "No plain description is written for this part yet.";

export function presentedPart(id: string): PartWords {
  return (
    PRESENTED_PARTS[id] ?? {
      name: id.replace(/_/g, " "),
      sentence: NO_PART_SENTENCE,
    }
  );
}
