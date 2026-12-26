/** Said beside a Save button that is off because the settings did not load. */
export function SettingsLoadAlert({
  error,
  onRetry,
}: {
  error: string | null;
  onRetry: () => void;
}) {
  return (
    <span className="text-sm text-destructive" role="alert">
      Settings failed to load{error ? ` (${error})` : ""} — Save is disabled.{" "}
      <button type="button" className="underline" onClick={onRetry}>
        Retry
      </button>
    </span>
  );
}
