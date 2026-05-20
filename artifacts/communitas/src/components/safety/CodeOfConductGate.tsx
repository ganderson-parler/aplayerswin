import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Loader2 } from "lucide-react";
import { safetyApi, legalApi, type CodeOfConductDoc } from "@/lib/safety-api";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";

/**
 * Mounted near the App root. After login, checks whether the current user has accepted
 * the latest Code of Conduct. If not, shows a blocking acceptance dialog.
 */
export function CodeOfConductGate() {
  const { user, logout } = useAuth();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState<string | null>(null);
  const [doc, setDoc] = useState<CodeOfConductDoc | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!user) {
      setOpen(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    safetyApi.getCodeOfConductStatus()
      .then(async (status) => {
        if (cancelled) return;
        if (status.needsAcceptance && status.currentVersion) {
          setVersion(status.currentVersion);
          // Use the bundled-fallback variant so the gate dialog always
          // has body text to render even if the public read fails on
          // a flaky network — the version comes from the status call
          // above (which already succeeded) and the body is purely
          // for display.
          const fullDoc = await legalApi.getWithFallback("coc").catch(() => null);
          if (!cancelled) {
            setDoc(fullDoc);
            setOpen(true);
          }
        }
      })
      .catch(() => {
        // Fail-closed: if we cannot confirm acceptance status, open the
        // gate without a version. The Accept button stays disabled (no
        // version to send) and the user must use Decline & Sign Out.
        if (!cancelled) {
          setVersion(null);
          setDoc(null);
          setOpen(true);
          toast({
            variant: "destructive",
            title: "Could not verify Code of Conduct",
            description: "Please sign out and sign in again to retry.",
          });
        }
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [user?.id]);

  const handleAccept = async () => {
    if (!version || !agreed) return;
    setSubmitting(true);
    try {
      await safetyApi.acceptCodeOfConduct(version);
      setOpen(false);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Could not record acceptance.";
      toast({ variant: "destructive", title: "Error", description: msg });
    } finally {
      setSubmitting(false);
    }
  };

  if (!user || !open) return null;

  return (
    <Dialog open={open} onOpenChange={() => { /* not dismissable */ }}>
      <DialogContent className="max-w-2xl max-h-[85vh] flex flex-col" onInteractOutside={(e) => e.preventDefault()} onEscapeKeyDown={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>Updated Community Code of Conduct</DialogTitle>
          <DialogDescription>
            Please review and accept the latest community standards to continue using the brotherhood.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto rounded-md border p-4 my-2 bg-muted/30">
          {loading && !doc ? (
            <div className="flex justify-center py-8"><Loader2 className="w-5 h-5 animate-spin" /></div>
          ) : doc ? (
            <div className="prose prose-sm dark:prose-invert max-w-none whitespace-pre-wrap leading-relaxed">{doc.body}</div>
          ) : null}
        </div>

        <div className="flex items-start gap-2 px-1">
          <Checkbox id="coc-agree" checked={agreed} onCheckedChange={(c) => setAgreed(c === true)} data-testid="checkbox-coc-agree" />
          <label htmlFor="coc-agree" className="text-sm leading-relaxed cursor-pointer">
            I have read and agree to the Community Code of Conduct. I understand there is a zero-tolerance
            policy for objectionable content and abusive behavior.
          </label>
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            variant="outline"
            onClick={() => { setOpen(false); logout(); }}
            disabled={submitting}
            data-testid="button-decline-coc"
          >
            Decline & Sign Out
          </Button>
          <Button onClick={handleAccept} disabled={!agreed || submitting} data-testid="button-accept-coc">
            {submitting ? "Saving…" : "I Agree & Continue"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
