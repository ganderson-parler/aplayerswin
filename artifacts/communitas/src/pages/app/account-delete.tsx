import { Link } from "wouter";
import { ArrowLeft } from "lucide-react";
import { SafetyAccountSection } from "@/components/safety/SafetyAccountSection";

/**
 * Standalone account-deletion page (Task #259).
 *
 * Whitelisted in `RequireActiveSubscription` so a member who has been
 * forced into recovery mode (lapsed/cancelled subscription) still has a
 * reachable, non-looping path to delete their account. Without this, the
 * recovery banner's "Delete account" link would land on `/app/settings`,
 * which the gate would immediately bounce back to `/app/billing?recover=1`,
 * trapping the user.
 *
 * The page intentionally renders only the SafetyAccountSection so it does
 * not expose any other gated functionality (profile edit, password
 * change, etc.) to a paywalled-out member.
 */
export default function AccountDeletePage() {
  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      <header>
        <Link
          href="/app/billing?recover=1"
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground mb-4"
          data-testid="link-back-to-billing"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to membership
        </Link>
        <h1 className="text-3xl font-serif font-bold text-foreground mb-2">Delete account</h1>
        <p className="text-muted-foreground">
          Permanently remove your account and member data. You can cancel within the grace window if you change your mind.
        </p>
      </header>
      <SafetyAccountSection />
    </div>
  );
}
