# Testing Dashboard

Which of a project's automations need someone and why, every run they made, and the deficiencies they found.

## Directory Structure

```
frontend/src/
├── app/(app)/testing/
│   ├── page.tsx                    # The dashboard: TestingDashboard
│   ├── runs/
│   │   ├── page.tsx                # All runs: TestRunsList
│   │   └── [id]/
│   │       └── page.tsx            # Individual test run details
│   ├── compare/
│   │   └── page.tsx                # Two runs of an automation, step by step
│   └── deficiencies/
│       └── page.tsx                # Deficiency management page
├── components/testing/
│   ├── index.ts                    # Component exports
│   ├── TestingDashboard.tsx        # The dashboard of both sets of pages
│   ├── AutomationsOverview.tsx     # Which automations need someone, and why
│   ├── RunMarks.tsx                # An automation's last ten runs as marks
│   ├── FailingSteps.tsx            # The steps that fail, how often, with which error
│   ├── TestRunsList.tsx            # Every run of a project, with filters
│   ├── PagedList.tsx               # A list read page by page: filters, buttons, failures
│   ├── paths.ts                    # The addresses of the two sets of pages
│   ├── utils.tsx                   # How a run and an automation are judged
│   ├── TestRunDetails.tsx          # Detailed view of a test run
│   ├── StillGoing.tsx              # Until when a run that is going was read
│   ├── automation-choice.ts        # How an automation is named, chosen and asked for
│   ├── ComparisonSelector.tsx      # Chooses an automation and two of its runs
│   ├── TestRunComparison.tsx       # What the later of two runs broke
│   ├── RunOutcome.tsx              # How the steps ended, and why the run broke
│   ├── RunStatusBadge.tsx          # The status a run reported, coloured by runVerdict
│   ├── RunLoadFailure.tsx          # Why a part of a run cannot be shown
│   ├── ExportRunButton.tsx         # Saves a run as a file
│   ├── StepMark.tsx                # The mark of one step's outcome
│   ├── DeficiencyList.tsx          # Filterable list of deficiencies
│   ├── DeficiencyCard.tsx          # Expandable deficiency card
│   ├── WhoseDeficiencies.tsx       # Whether they are those of a project or of one run
│   └── StateGraphVisualization.tsx # The states a run went through
├── hooks/
│   └── useTesting.ts               # React Query hooks for testing data
└── services/
    ├── fetch-all-pages.ts          # Reads a paginated list to its end
    ├── automation-overview.ts      # Automations and failing steps
    ├── run-comparison.ts           # Compares two runs step by step
    ├── test-run-steps.ts           # What the outcome of a step means
    └── testing-service.ts          # API service for testing endpoints
```

## Features

### 1. Dashboard

- **One sentence**: "2 of 7 automations need you.", with those that have not run for longer than usual
- **One row for each automation**: how its last run ended and why, and its last ten runs as marks
- **Steps that fail**: in how many of the last ten runs or of those that reached the step, when last, and with which error; at most 50
- **Left open**: reads itself again every 30 seconds while a run is going, otherwise every five minutes

A run did its job when it ended as completed and none of its steps failed. `runVerdict`, `isLate` and `isUnused` in `components/testing/utils.tsx` hold the rules. What is usual comes from the last ten runs, and from the long pauses of two weeks for the weekdays on which an automation rests. Such a pause counts only when it came in both weeks, because once can be an outage; for an automation younger than two weeks once is enough. A week without a run on that weekday, as with a holiday, is left out, and the other week decides alone. When neither week had one, or one pause began on that weekday and lasted over the next, what was left of the pause from that weekday on decides. One pause over both weekdays counts for nothing, and neither does the time between a first try and the regular runs.

### All runs

- Every run of every type, newest first, with its status, "1 failed of 12" and the reason
- Filters for automation, type and status; `automation-choice.ts` tells two automations with one name apart
- Export of each run as JSON

### 2. Test Run Details

- **Comprehensive Overview**: Status, how the steps ended, the first failed step with its reason, duration, deficiencies
- **Steps**: Every step of the run with status and timing
- **States**: Coverage of the run, the graph of its states, per-state visit counts and success rates
- **Deficiencies**: All deficiencies found during the run
- **Error Messages**: The error of each failed step, or why the run stopped
- **Failed Reads**: What could not be read and why, with a button to read it again
- **Still going**: A run that has not ended is read again every ten seconds until it has

### 3. State Graph Visualization

- **From the steps of one run**: The states they name, in the States tab above the list of states
- **Arrows**: How often a way was gone, and how many of these steps failed: "3 times, 1 failed"
- **Not there** when no step recorded a state
- **Always readable**: It begins at 80 % of its size or more. A larger graph begins at its first state, and the reader drags it
- **As text**: A folded list below it names every arrow

### Comparison of two runs

- Compares two runs of one automation: what broke, what still fails, what was repaired, each with its error
- A step has the same name, type and repeat in both runs; "New in the later run" marks one that only the later run has
- Steps that the later run did not reach, and steps that neither succeeded nor failed, are counted apart
- `services/run-comparison.ts` holds the rules

### 4. Deficiency Management

- **Filterable List**: Filter by severity, status, and search
- **Status Updates**: Update deficiency status (open, in progress, resolved, won't fix); the page says when this takes a deficiency from the list
- **One run**: `?run=` shows those of one run, with a link to all
- **Detailed Cards**: Expandable cards with full information
- **Reproduction Steps**: Step-by-step instructions
- **Export**: Export all deficiencies the filters match, as CSV

## Components

### TestingDashboard

**Props:**

- `projectId: string | null` - The project
- `paths: TestingPaths` - `globalPaths` or `projectPaths` of `paths.ts`

### TestRunsList

**Props:**

- `projectId: string` - The project; another one starts the list anew
- `runHref: (runId: string) => string` - The page of a run

### PagedList

What a list does with its rows when another page is read, a read fails or a page is empty. The caller keeps the filters and the page, and hands over a read with `last`, as `useTestRuns` returns it.

### TestRunDetails

**Props:**

- `runId: string` - Test run ID

**Features:**

- Overview card: status, how the steps ended, duration, deficiencies
- Tabbed interface (Steps, States, Deficiencies)
- Every step with its status, duration and error
- State coverage statistics
- Deficiency list
- Reads the run, its steps and its deficiencies apart, so the run stays on screen when one of its lists fails

### DeficiencyList

**Props:**

- `projectId?: string` - Filter by project
- `testRunId?: string` - Filter by test run

**Features:**

- Search functionality
- Severity filtering (critical, high, medium, low)
- Status filtering (open, in progress, resolved, won't fix)
- Pagination (20 items per page)
- Export all deficiencies the filters match

### DeficiencyCard

**Props:**

- `deficiency: Deficiency` - Deficiency object

**Features:**

- Expandable/collapsible
- Status update dropdown
- Steps to reproduce, read when the card is opened

### StateGraphVisualization

**Props:**

- `steps: TransitionResult[]` - The steps of one run

## API Hooks

All hooks use `@tanstack/react-query` for caching and state management:

### useTestRuns(filters)

Read one page of the runs of a project. `last` is the answer of the last read that worked, also of another page or filter.

### useAutomations(projectId, isLive?)

Read the automations of a project and how their last runs ended.

### useFailingSteps(projectId, interval)

Read the steps that failed in the last ten runs of their automation.

### useOpenDeficiencyCount(projectId, interval)

Count the open deficiencies of a project.

### useTestRunOverview(id: string)

Fetch what a test run says about itself: name, status, times, counts, coverage, and why it stopped.

### useTestRun(id: string)

The run, its steps and its deficiencies for a page that follows a run while it is going. A list that had arrived before the read began that first shows the end is read again.

### useTestRunSteps(id: string)

Fetch every step of a test run, and the state coverage worked out from them.

### useTestRunDeficiencies(id: string)

Fetch every deficiency of a test run.

### useTestRunComparison(run1Id: string, run2Id: string)

Fetch two test runs with all of their steps, and compare them.

### useDeficiencies(filters?: DeficiencyFilters)

Fetch paginated list of deficiencies with optional filters.

### useUpdateDeficiency()

Mutation hook to update deficiency status and details.

### useExportTestRun()

Mutation hook to export a test run with every step and every deficiency (JSON), or its key figures (CSV).

### useExportDeficiencies()

Mutation hook to export every deficiency the filters match (JSON, CSV).

## API Endpoints

The testing service (`src/services/testing-service.ts`) reads the execution
store; no `/api/v1/testing/*` route backs it:

### Test Runs

- `GET /api/v1/execution/runs` - List test runs (with filters), at most 100
  to a request
- `GET /api/v1/execution/runs/workflows` - The automations, with how their last
  runs ended
- `GET /api/v1/execution/runs/:id` - Get a test run: its counts are in `stats`,
  its coverage in `coverage`
- `GET /api/v1/execution/runs/:id/actions` - Get its steps, at most 500 to a
  request
- `GET /api/v1/execution/runs/:id/issues` - Get its deficiencies, at most 100 to
  a request
- Export is built client-side from the run with both lists (`exportTestRun`)

The API answers 422 to a `limit` above these numbers. A list that is needed
whole is read page after page; `src/services/fetch-all-pages.ts` says when that
ends.

### Deficiencies

- `GET /api/v1/execution/issues` - List deficiencies (with filters), at most
  100 to a request
- `PUT /api/v1/execution/issues/:id` - Update deficiency

### Analytics

- `GET /api/v1/execution/analytics/reliability` - The steps that fail
- The state graph is drawn from the steps of the run on screen

## Styling

All components use:

- **Tailwind CSS** for styling
- **Dark theme** with gradient backgrounds
- **Color scheme**:
  - Primary: `#00D9FF` (cyan)
  - Secondary: `#BD00FF` (purple)
  - Success: `#00FF88` (green)
  - Error: Red variants
  - Warning: Yellow variants
- **Responsive design** (mobile-friendly)
- **shadcn/ui** components for consistency

## Navigation

```
/testing                    # Main dashboard
/testing/runs               # All test runs
/testing/runs/:id           # Test run details
/testing/compare            # Two runs compared
/testing/deficiencies       # Deficiency management
```

`/projects/:projectId/testing` has the same pages for the project in its address.
The addresses of the pages that were removed lead here (`redirects()` in
`next.config.mjs`).

Query parameters:

- `?project=:id` - Filter by project
- `?run=:id` - Filter by test run
- `?automation=:id&run1=:id&run2=:id` - What `/testing/compare` compares; the two runs alone are enough

The page of a run needs none of them: the run says which project it belongs to.

The lists of integration tests (`/integration-testing` and
`/projects/:projectId/testing/integration`) lead to these pages of a run, too,
and send an older address with `?run=:id` on to them.

## Dependencies

- `@tanstack/react-query` - Data fetching and caching
- `@xyflow/react` - State graph visualization
- `dagre` - Graph layout algorithm
- `date-fns` - Date formatting
- `lucide-react` - Icons
- `sonner` - Toast notifications

## Usage Example

```tsx
import { TestRunsList } from "@/components/testing";

function MyTestingPage() {
  const projectId = "project-123";

  return (
    <div>
      <TestRunsList
        projectId={projectId}
        runHref={(id) => `/testing/runs/${id}`}
      />
    </div>
  );
}
```

## Future Enhancements

- Real-time test run updates via WebSockets
- Deficiency assignment to team members
- Comments/discussion on deficiencies
- Automated deficiency categorization
- Integration with issue tracking systems
- PDF report generation
- Email notifications for critical deficiencies
