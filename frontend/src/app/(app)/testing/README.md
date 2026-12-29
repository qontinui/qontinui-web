# Testing Dashboard

A comprehensive testing dashboard for viewing historical test results, coverage trends, reliability metrics, and deficiency management in the Qontinui platform.

## Directory Structure

```
frontend/src/
├── app/(app)/testing/
│   ├── page.tsx                    # Main testing dashboard
│   ├── runs/
│   │   ├── page.tsx                # All test runs list
│   │   └── [id]/
│   │       └── page.tsx            # Individual test run details
│   └── deficiencies/
│       └── page.tsx                # Deficiency management page
├── components/testing/
│   ├── index.ts                    # Component exports
│   ├── TestRunsList.tsx            # Paginated table of test runs
│   ├── TestRunDetails.tsx          # Detailed view of a test run
│   ├── RunOutcome.tsx              # How the steps ended, and why the run broke
│   ├── RunStatusBadge.tsx          # The status a run reported
│   ├── RunLoadFailure.tsx          # Why a part of a run cannot be shown
│   ├── ExportRunButton.tsx         # Saves a run as a file
│   ├── StepMark.tsx                # The mark of one step's outcome
│   ├── DeficiencyList.tsx          # Filterable list of deficiencies
│   ├── DeficiencyCard.tsx          # Expandable deficiency card
│   ├── CoverageTrendChart.tsx      # Line chart for coverage trends
│   ├── ReliabilityStats.tsx        # Transition reliability metrics
│   └── StateGraphVisualization.tsx # Interactive state graph
├── hooks/
│   └── useTesting.ts               # React Query hooks for testing data
└── services/
    ├── fetch-all-pages.ts          # Reads a paginated list to its end
    ├── test-run-steps.ts           # What the outcome of a step means
    └── testing-service.ts          # API service for testing endpoints
```

## Features

### 1. Test Runs Dashboard

- **Paginated List**: View all test runs, newest first, filtered by status
- **Status Indicators**: The status each run reported; "Completed" says that a run ended, not that it passed
- **Start and Duration**: When each run started and how long it took
- **Export Functionality**: Export a test run as JSON

The API sends no counts and no coverage with a list of runs. They are on the page of the run.

### 2. Test Run Details

- **Comprehensive Overview**: Status, how the steps ended, the first failed step with its reason, duration, deficiencies
- **Transition Results**: Every step of the run with status and timing
- **State Coverage**: Coverage of the run, per-state visit counts and success rates
- **Deficiencies**: All deficiencies found during the run
- **Error Messages**: The error of each failed step, or why the run stopped
- **Failed Reads**: What could not be read and why, with a button to read it again

### 3. Coverage Trends

- **Line Chart**: Interactive chart showing coverage over time
- **Multiple Metrics**: Coverage %, states covered, test run count
- **Date Range Filtering**: View trends for specific periods
- **Summary Statistics**: Average coverage, total runs, latest coverage

### 4. Reliability Statistics

- **Overall Success Rate**: Aggregate success metrics
- **Most Reliable Transitions**: Top performing transitions
- **Least Reliable Transitions**: Problematic transitions needing attention
- **State Reliability**: Per-state success rates and visit counts
- **Average Transition Time**: Performance metrics

### 5. State Graph Visualization

- **Interactive Graph**: Visual representation of state transitions
- **Color-Coded Nodes**: Success rates indicated by color
- **Edge Labels**: Success rates and action types on transitions
- **Layout**: Dagre automatic layout for optimal viewing
- **MiniMap**: Navigate large graphs easily
- **Statistics**: Total states, transitions, and average success rate

### 6. Deficiency Management

- **Filterable List**: Filter by severity, status, and search
- **Status Updates**: Update deficiency status (open, in progress, resolved, won't fix)
- **Detailed Cards**: Expandable cards with full information
- **Expected vs Actual**: Side-by-side comparison
- **Reproduction Steps**: Step-by-step instructions
- **Export**: Export all deficiencies the filters match, as CSV

## Components

### TestRunsList

**Props:**

- `projectId?: string` - Filter by project
- `workflowId?: string` - Filter by workflow

**Features:**

- Columns: status, workflow, started, duration
- Newest run first
- Pagination (10 items per page)
- Status filtering (all, completed, failed, running)
- Export individual runs
- Click to view details

### TestRunDetails

**Props:**

- `runId: string` - Test run ID

**Features:**

- Overview card: status, how the steps ended, duration, deficiencies
- Tabbed interface (Transitions, State Coverage, Deficiencies)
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
- Expected vs actual behavior
- Reproduction steps
- Error messages

### CoverageTrendChart

**Props:**

- `projectId: string` - Project to show trends for
- `startDate?: string` - Start date filter
- `endDate?: string` - End date filter

**Features:**

- Multi-line chart (coverage, states, runs)
- Interactive tooltips
- Date range filtering
- Summary statistics

### ReliabilityStats

**Props:**

- `projectId: string` - Project to show stats for
- `workflowId?: string` - Optional workflow filter

**Features:**

- Overall success rate
- Top 5 most reliable transitions
- Top 5 least reliable transitions
- State reliability table
- Average transition times

### StateGraphVisualization

**Props:**

- `projectId: string` - Project ID
- `workflowId: string` - Workflow ID

**Features:**

- Interactive graph using @xyflow/react
- Dagre automatic layout
- Color-coded nodes by success rate
- Animated edges for problematic transitions
- MiniMap for navigation
- Controls for zoom/pan
- Summary statistics

## API Hooks

All hooks use `@tanstack/react-query` for caching and state management:

### useTestRuns(filters?: TestRunFilters)

Fetch paginated list of test runs with optional filters.

### useTestRunOverview(id: string)

Fetch what a test run says about itself: name, status, times, counts, coverage, and why it stopped.

### useTestRunSteps(id: string)

Fetch every step of a test run, and the state coverage worked out from them.

### useTestRunDeficiencies(id: string)

Fetch every deficiency of a test run.

### useTestRunComparison(run1Id: string, run2Id: string)

Fetch two test runs with all of their steps and deficiencies, and compare them.

### useDeficiencies(filters?: DeficiencyFilters)

Fetch paginated list of deficiencies with optional filters.

### useUpdateDeficiency()

Mutation hook to update deficiency status and details.

### useCoverageTrends(projectId, startDate?, endDate?, enabled?)

Fetch coverage trends over time for a project.

### useReliabilityStats(projectId, workflowId?, enabled?)

Fetch reliability statistics for a project/workflow.

### useStateGraph(projectId, workflowId, enabled?)

Fetch state graph data for visualization.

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
- `GET /api/v1/execution/runs/:id` - Get a test run: its counts are in `stats`,
  its coverage in `coverage`
- `GET /api/v1/execution/runs/:id/actions` - Get its steps, at most 500 to a
  request
- `GET /api/v1/execution/runs/:id/issues` - Get its deficiencies, at most 100 to
  a request
- Export is built client-side from the run with both lists (`exportTestRun`)

The API answers 422 to a `limit` above these numbers. A list that is needed
whole is read page after page until `pagination.has_more` is false
(`src/services/fetch-all-pages.ts`).

### Deficiencies

- `GET /api/v1/execution/issues` - List deficiencies (with filters), at most
  100 to a request
- `PUT /api/v1/execution/issues/:id` - Update deficiency

### Analytics

- `GET /api/v1/execution/analytics/trends` - Get coverage trends
- `GET /api/v1/execution/analytics/reliability` - Get reliability statistics
- The state graph is built client-side from recent runs' actions (`getStateGraph`)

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
/testing/deficiencies       # Deficiency management
```

Query parameters:

- `?project=:id` - Filter by project
- `?run=:id` - Filter by test run
- `?workflow=:id` - Filter by workflow

The page of a run needs none of them: the run says which project it belongs to.

## Dependencies

- `@tanstack/react-query` - Data fetching and caching
- `@xyflow/react` - State graph visualization
- `dagre` - Graph layout algorithm
- `recharts` - Coverage trend charts
- `date-fns` - Date formatting
- `lucide-react` - Icons
- `sonner` - Toast notifications

## Usage Example

```tsx
import {
  TestRunsList,
  CoverageTrendChart,
  ReliabilityStats,
} from "@/components/testing";

function MyTestingPage() {
  const projectId = "project-123";

  return (
    <div>
      <TestRunsList projectId={projectId} />
      <CoverageTrendChart projectId={projectId} />
      <ReliabilityStats projectId={projectId} />
    </div>
  );
}
```

## Future Enhancements

- Real-time test run updates via WebSockets
- Deficiency assignment to team members
- Comments/discussion on deficiencies
- Test run comparison
- Trend analysis and predictions
- Automated deficiency categorization
- Integration with issue tracking systems
- PDF report generation
- Email notifications for critical deficiencies
