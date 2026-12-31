"use client";

import { useRef } from "react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { DeficiencyBadges } from "@/components/testing/DeficiencyBadges";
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
        <CardDescription className="text-text-secondary">
          Deficiencies found in this run
        </CardDescription>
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
                <div className="text-center py-12 text-text-secondary">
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
                      <div className="flex items-start justify-between gap-4 mb-3">
                        <div className="flex min-w-0 items-center gap-2">
                          <AlertTriangle className="w-5 h-5 text-red-400 flex-shrink-0" />
                          <span className="min-w-0 font-medium">
                            {deficiency.title}
                          </span>
                        </div>
                        <DeficiencyBadges deficiency={deficiency} />
                      </div>
                      <p className="text-sm text-text-secondary mb-3">
                        {deficiency.description}
                      </p>
                      <div className="text-xs text-text-secondary space-y-1">
                        {deficiency.state_name && (
                          <div>State: {deficiency.state_name}</div>
                        )}
                      </div>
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
