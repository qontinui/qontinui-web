/** Windows only, like the installer. The steps hold with or without a warning. */
const STEPS = [
  "Download the installer above and run it.",
  "If Windows shows a warning, compare the SHA-256 first. Then choose “More info” and “Run anyway”.",
  "Follow the installation wizard.",
  "Start Qontinui Runner from the Start menu and sign in with your Qontinui account.",
];

export function InstallSteps() {
  return (
    <ol className="space-y-3">
      {STEPS.map((step, index) => (
        <li key={step} className="flex gap-3 text-muted-foreground">
          <span className="font-semibold text-primary">{index + 1}.</span>
          <span>{step}</span>
        </li>
      ))}
    </ol>
  );
}
