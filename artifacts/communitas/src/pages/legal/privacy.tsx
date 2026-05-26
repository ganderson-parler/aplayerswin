import { useEffect, useState } from "react";
import { Loader2, ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { legalApi, type LegalDocResponse } from "@/lib/safety-api";

/**
 * Public Privacy Policy page.
 *
 * Renders the current published version of the Privacy Policy (admin-
 * editable via /admin/legal). The fetch falls through to the bundled
 * fallback if the API is unreachable so the page is never broken — App
 * Review, mobile clients on flaky networks, and search-engine crawlers
 * all need to see content here every time.
 */
export default function PrivacyPage() {
  const [doc, setDoc] = useState<LegalDocResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    legalApi
      .getWithFallback("privacy")
      .then((d) => { if (!cancelled) setDoc(d); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  return (
    <div className="h-full overflow-y-auto bg-background">
      <div className="sticky top-0 z-10 bg-background border-b border-border px-4 py-3 flex items-center gap-3">
        <Button variant="ghost" size="sm" className="gap-1.5 -ml-1" onClick={() => window.history.back()}>
          <ArrowLeft className="w-4 h-4" />
          Back
        </Button>
      </div>
      <div className="max-w-3xl mx-auto px-4 py-8">
        <h1 className="text-3xl font-serif font-bold mb-2">Privacy Policy</h1>
        {doc && doc.publishedAt && (
          <p className="text-sm text-muted-foreground mb-8" data-testid="text-privacy-version">
            Version {doc.version} · Published {new Date(doc.publishedAt).toLocaleDateString()}
          </p>
        )}
        {doc && !doc.publishedAt && (
          <p className="text-sm text-muted-foreground mb-8" data-testid="text-privacy-version">
            Version {doc.version}
          </p>
        )}

        {loading ? (
          <div className="flex justify-center py-12"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
        ) : doc ? (
          <article
            className="prose prose-sm dark:prose-invert max-w-none whitespace-pre-wrap leading-relaxed"
            data-testid="article-privacy-body"
          >
            {doc.body}
          </article>
        ) : null}

        <div className="mt-10">
          <Button variant="outline" onClick={() => window.history.back()}>Back</Button>
        </div>
      </div>
    </div>
  );
}
