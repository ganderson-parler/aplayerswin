import { useState, useEffect } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useResendVerification } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Mail, X, Loader2, CheckCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";

export function EmailVerificationBanner() {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [location] = useLocation();
  const [dismissed, setDismissed] = useState(false);
  const resendMutation = useResendVerification();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const status = params.get("emailVerification");
    if (!status) return;

    const url = new URL(window.location.href);
    url.searchParams.delete("emailVerification");
    window.history.replaceState({}, "", url.pathname + url.search);

    if (status === "success" || status === "already-verified") {
      toast({ description: status === "success" ? "Your email has been verified successfully!" : "Your email is already verified." });
      queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
    } else if (status === "expired") {
      toast({ variant: "destructive", description: "Your verification link has expired. Please request a new one." });
    } else if (status === "invalid") {
      toast({ variant: "destructive", description: "Invalid verification link." });
    }
  }, [location]);

  if (!user || user.emailVerified || dismissed) {
    return null;
  }

  const handleResend = () => {
    resendMutation.mutate(undefined, {
      onSuccess: () => {
        toast({ description: "Verification email sent! Check your inbox." });
      },
      onError: () => {
        toast({ variant: "destructive", description: "Failed to send verification email. Please try again." });
      },
    });
  };

  return (
    <div className="bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-800 px-4 py-3">
      <div className="flex items-center justify-between gap-3 max-w-5xl mx-auto">
        <div className="flex items-center gap-3 min-w-0">
          <Mail className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
          <p className="text-sm text-amber-800 dark:text-amber-200">
            Please verify your email address. Check your inbox for a verification link.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button
            variant="outline"
            size="sm"
            onClick={handleResend}
            disabled={resendMutation.isPending}
            className="h-7 text-xs border-amber-300 dark:border-amber-700 text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/50"
          >
            {resendMutation.isPending ? (
              <Loader2 className="w-3 h-3 animate-spin mr-1" />
            ) : resendMutation.isSuccess ? (
              <CheckCircle className="w-3 h-3 mr-1" />
            ) : (
              <Mail className="w-3 h-3 mr-1" />
            )}
            {resendMutation.isSuccess ? "Sent" : "Resend"}
          </Button>
          <button
            onClick={() => setDismissed(true)}
            className="text-amber-500 hover:text-amber-700 dark:hover:text-amber-300"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
