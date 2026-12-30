"use client";

import { useRef } from "react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { CheckCircle2, AlertTriangle } from "lucide-react";
import type { QueryRead } from "@/hooks/use-query-read";
import type { Deficiency } from "@/services/testing-service";
import { LoadedList } from "./LoadedList";

interface DeficienciesTabProps {
  deficiencies: QueryRead<Deficiency[]>;
}

export function DeficienciesTab({ deficiencies }: DeficienciesTabProps) {
  const titleRef = useRef<HTMLDivElement>(null);
  return (
    <Card className="bg-muted border-border">
      <CardHeader>
        <CardTitle ref={titleRef}>Deficiencies Found</CardTitle>
        <CardDescription>Deficiencies found in this run</CardDescription>
      </CardHeader>
      <CardContent>
        <LoadedList
          what="the deficiencies"
          read={deficiencies}
          titleRef={titleRef}
        >
          {(found) => (
            <ScrollArea className="h-[600px] pr-4">
              {found.length === 0 ? (
                <div className="text-center py-12 text-muted-foreground">
                  <CheckCircle2 className="w-12 h-12 mx-auto mb-3 text-green-500" />
                  No deficiencies found in this test run
                </div>
              ) : (
                <ul aria-label="Deficiencies" className="space-y-4">
                  {found.map((deficiency) => (
                    <li
                      key={deficiency.id}
                      className="p-4 rounded-lg bg-background/50 border border-red-500/30"
                    >
                      <div className="flex items-start justify-between mb-3">
                        <div className="flex min-w-0 items-center gap-2">
                          <AlertTriangle className="w-5 h-5 text-red-400 flex-shrink-0" />
                          <span className="min-w-0 font-medium">
                            {deficiency.title}
                          </span>
                        </div>
                        <Badge
                          variant={
                            deficiency.severity === "critical" ||
                            deficiency.severity === "high"
                              ? "destructive"
                              : "outline"
                          }
                          className={
                            deficiency.severity === "medium"
                              ? "bg-yellow-500/20 text-yellow-400 border-yellow-500/30"
                              : deficiency.severity === "low"
                                ? "bg-blue-500/20 text-blue-400 border-blue-500/30"
                                : ""
                          }
                        >
                          {deficiency.severity}
                        </Badge>
                      </div>
                      <p className="text-sm text-muted-foreground mb-3">
                        {deficiency.description}
                      </p>
                      <div className="text-xs text-muted-foreground space-y-1">
                        {deficiency.state_name && (
                          <div>State: {deficiency.state_name}</div>
                        )}
                        {deficiency.transition_from &&
                          deficiency.transition_to && (
                            <div>
                              Transition: {deficiency.transition_from} &rarr;{" "}
                              {deficiency.transition_to}
                            </div>
                          )}
                      </div>
                      {deficiency.error_message && (
                        <div className="mt-3 bg-red-500/10 border border-red-500/30 rounded p-3">
                          <div className="text-xs text-red-400 mb-1 font-semibold">
                            Stack Trace
                          </div>
                          <pre className="text-xs text-red-300 font-mono whitespace-pre-wrap max-h-40 overflow-y-auto">
                            {deficiency.error_message}
                          </pre>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </ScrollArea>
          )}
        </LoadedList>
      </CardContent>
    </Card>
  );
}
