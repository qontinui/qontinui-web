"use client";

import { useVisitor } from "./visitor";

/** Windows only, like the installer. The steps hold with or without a warning. */
const STEPS = [
  "Download the installer.",
  "Compare its SHA-256 with the one on this page. If it differs, delete the file and do not run it.",
  "Run the installer. If Windows shows a warning, choose “More info” and “Run anyway”.",
  "Follow the installation wizard.",
  "Start Qontinui Runner from the Start menu and sign in with your Qontinui account.",
];

export function InstallSteps() {
  const { platform, phone } = useVisitor();
  const elsewhere = phone || (platform !== null && platform !== "windows");
  return (
    <div className="space-y-3">
      {elsewhere && (
        <p className="text-foreground">On your Windows computer:</p>
      )}
      <ol className="space-y-3">
        {STEPS.map((step, index) => (
          <li key={step} className="flex gap-3 text-muted-foreground">
            <span className="font-semibold text-primary">{index + 1}.</span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
