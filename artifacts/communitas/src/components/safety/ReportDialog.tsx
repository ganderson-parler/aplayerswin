import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useToast } from "@/hooks/use-toast";
import { safetyApi, type ReportPayload } from "@/lib/safety-api";

const REASONS: Array<{ value: ReportPayload["reason"]; label: string }> = [
  { value: "spam", label: "Spam or scam" },
  { value: "harassment", label: "Harassment or bullying" },
  { value: "hate_speech", label: "Hate speech or discrimination" },
  { value: "violence", label: "Threats or violence" },
  { value: "sexual_content", label: "Sexually explicit content" },
  { value: "self_harm", label: "Self-harm or suicide" },
  { value: "impersonation", label: "Impersonation" },
  { value: "illegal", label: "Illegal activity / IP violation" },
  { value: "other", label: "Other (please describe below)" },
];

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  targetType: ReportPayload["targetType"];
  targetId: string;
  targetLabel?: string;
  onReported?: (ticketCode: string) => void;
}

export function ReportDialog({ open, onOpenChange, targetType, targetId, targetLabel, onReported }: Props) {
  const { toast } = useToast();
  const [reason, setReason] = useState<ReportPayload["reason"]>("spam");
  const [details, setDetails] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [ticketCode, setTicketCode] = useState<string | null>(null);

  const reset = () => {
    setReason("spam");
    setDetails("");
    setTicketCode(null);
  };

  const handleSubmit = async () => {
    setSubmitting(true);
    try {
      const result = await safetyApi.report({ targetType, targetId, reason, details: details.trim() || undefined });
      setTicketCode(result.ticketCode);
      onReported?.(result.ticketCode);
      toast({
        title: "Report received",
        description: `We'll review within 24 hours. Reference #${result.ticketCode}.`,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Could not submit report.";
      toast({ variant: "destructive", title: "Report failed", description: msg });
    } finally {
      setSubmitting(false);
    }
  };

  const handleClose = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-md">
        {ticketCode ? (
          <>
            <DialogHeader>
              <DialogTitle>Report submitted</DialogTitle>
              <DialogDescription>
                Thank you. Our moderators will review this report within 24 hours and take appropriate action.
              </DialogDescription>
            </DialogHeader>
            <div className="rounded-md border bg-muted/40 p-4 text-center">
              <div className="text-xs uppercase tracking-wide text-muted-foreground">Reference</div>
              <div className="text-2xl font-semibold tracking-wider mt-1" data-testid="text-ticket-code">{ticketCode}</div>
            </div>
            <DialogFooter>
              <Button onClick={() => handleClose(false)} data-testid="button-close-report-confirmation">Done</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Report content</DialogTitle>
              <DialogDescription>
                {targetLabel ? `Report ${targetLabel}.` : "Report this content."} Your report is private. We aim to act on objectionable content within 24 hours.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <Label className="text-sm font-medium">Why are you reporting this?</Label>
                <RadioGroup value={reason} onValueChange={(v) => setReason(v as ReportPayload["reason"])} className="mt-2 space-y-2">
                  {REASONS.map((r) => (
                    <div key={r.value} className="flex items-center gap-2">
                      <RadioGroupItem value={r.value} id={`reason-${r.value}`} data-testid={`radio-reason-${r.value}`} />
                      <Label htmlFor={`reason-${r.value}`} className="font-normal cursor-pointer">{r.label}</Label>
                    </div>
                  ))}
                </RadioGroup>
              </div>
              <div>
                <Label htmlFor="report-details" className="text-sm font-medium">Additional details (optional)</Label>
                <Textarea
                  id="report-details"
                  value={details}
                  onChange={(e) => setDetails(e.target.value)}
                  placeholder="Any context that helps our reviewers."
                  rows={3}
                  maxLength={2000}
                  className="mt-1"
                  data-testid="textarea-report-details"
                />
              </div>
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={() => handleClose(false)} disabled={submitting} data-testid="button-cancel-report">Cancel</Button>
              <Button onClick={handleSubmit} disabled={submitting} data-testid="button-submit-report">
                {submitting ? "Submitting…" : "Submit report"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
