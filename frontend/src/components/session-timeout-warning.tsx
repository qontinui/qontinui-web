"use client";

import { useEffect, useState } from "react";
import { createLogger } from "@/lib/logger";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { presenterSafetyProps } from "@/components/console/presenterSafety";
import { allowUnload, mayLeave } from "@/hooks/use-leave-guard";
import { Clock, LogOut } from "lucide-react";
import { authService } from "@/services/service-factory";

const logger = createLogger("SessionTimeoutWarning");

export function SessionTimeoutWarning() {
  const [showWarning, setShowWarning] = useState(false);
  const [timeRemaining, setTimeRemaining] = useState(180); // 3 minutes in seconds
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLoggedOut, setIsLoggedOut] = useState(false);

  useEffect(() => {
    const handleSessionExpiring = (event: CustomEvent) => {
      const minutes = event.detail?.minutesRemaining || 3;
      logger.debug("Session expiring event received:", {
        timestamp: new Date().toISOString(),
        minutesRemaining: minutes,
        secondsRemaining: minutes * 60,
      });

      setTimeRemaining(minutes * 60);
      setIsLoggedOut(false); // Reset logged out state when showing new warning
      setShowWarning(true);
      logger.debug("Warning dialog displayed");
    };

    logger.debug("Registering session-expiring event listener");
    window.addEventListener(
      "session-expiring",
      handleSessionExpiring as EventListener
    );

    return () => {
      logger.debug("Removing session-expiring event listener");
      window.removeEventListener(
        "session-expiring",
        handleSessionExpiring as EventListener
      );
    };
  }, []);

  useEffect(() => {
    if (showWarning && timeRemaining > 0 && !isLoggedOut) {
      const timer = setInterval(() => {
        setTimeRemaining((prev) => {
          if (prev <= 1) {
            // When time expires, mark as logged out instead of just hiding
            setIsLoggedOut(true);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);

      return () => clearInterval(timer);
    }
    return undefined;
  }, [showWarning, timeRemaining, isLoggedOut]);

  const handleExtendSession = async () => {
    logger.debug('User clicked "Continue Working"');
    setIsRefreshing(true);
    try {
      logger.debug("Attempting to refresh access token...");
      const refreshed = await authService.refreshAccessToken();
      logger.debug("Token refresh result:", refreshed);

      if (refreshed) {
        logger.debug("Session extended successfully, hiding warning dialog");
        setShowWarning(false);
        setTimeRemaining(180);
        setIsLoggedOut(false);
      } else {
        logger.error("Token refresh returned false - user is logged out");
        setIsLoggedOut(true);
      }
    } catch (error) {
      logger.error("Failed to extend session:", error);
      setIsLoggedOut(true);
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleLogout = async () => {
    logger.debug('User clicked "Logout"');
    // An expired session ends in any case.
    if (isLoggedOut) allowUnload();
    else if (!(await mayLeave())) return;
    await authService.logout();
    logger.debug("Redirecting to landing page");
    window.location.href = "/";
  };

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, "0")}`;
  };

  return (
    <Dialog open={showWarning} onOpenChange={setShowWarning} modal={true}>
      {/* A decision, not a notice: its two buttons are the only way out. No
          corner close button, and neither an outside click nor Escape
          dismisses it — dismissing it without choosing let the session run
          out unannounced, and in presentation mode the decision's two buttons
          are the only controls it may show (`presenterSafety.ts`). */}
      <DialogContent
        className="sm:max-w-md"
        showCloseButton={false}
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <div className="flex items-center gap-2">
            {isLoggedOut ? (
              <LogOut className="h-5 w-5 text-destructive" />
            ) : (
              <Clock className="h-5 w-5 text-warning" />
            )}
            <DialogTitle>
              {isLoggedOut ? "Session Expired" : "Session Expiring Soon"}
            </DialogTitle>
          </div>
          <DialogDescription>
            {isLoggedOut
              ? "Your session has expired. Please log in again to continue working."
              : `Your session will expire in ${formatTime(timeRemaining)}. Would you like to continue working?`}
          </DialogDescription>
        </DialogHeader>
        {/* The presenter's own safety controls: presentation mode keeps them
            live (`presenterSafety.ts`) — a session that expires mid-
            presentation must still be extendable, or ended. */}
        <DialogFooter className="gap-2">
          {isLoggedOut ? (
            <Button
              {...presenterSafetyProps("session-sign-out")}
              onClick={handleLogout}
              className="flex items-center gap-2"
            >
              <LogOut className="h-4 w-4" />
              Go to Login
            </Button>
          ) : (
            <>
              <Button
                {...presenterSafetyProps("session-sign-out")}
                variant="outline"
                onClick={handleLogout}
                disabled={isRefreshing}
                className="flex items-center gap-2"
              >
                <LogOut className="h-4 w-4" />
                Logout
              </Button>
              <Button
                {...presenterSafetyProps("session-continue")}
                onClick={handleExtendSession}
                disabled={isRefreshing}
                className="flex items-center gap-2"
              >
                {isRefreshing ? <>Extending...</> : <>Continue Working</>}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
