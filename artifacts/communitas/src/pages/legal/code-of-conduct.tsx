import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Link } from "wouter";
import { legalApi, type LegalDocResponse } from "@/lib/safety-api";
import { Button } from "@/components/ui/button";

export default function CodeOfConductPage() {
  const [doc, setDoc] = useState<LegalDocResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    // getWithFallback never throws — it returns the bundled CoC body if
    // the API is unreachable, which keeps this page useful offline and
    // avoids leaving the member staring at a destructive error string
    // for what is supposed to be a static, always-available document.
    legalApi
      .getWithFallback("coc")
      .then((d) => { if (!cancelled) setDoc(d); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-3xl mx-auto px-4 py-10">
        <div className="mb-8">
          <h1 className="text-3xl font-serif font-bold">Community Code of Conduct</h1>
          {doc && doc.publishedAt && (
            <p className="text-sm text-muted-foreground mt-2" data-testid="text-coc-version">
              Version {doc.version} · Published {new Date(doc.publishedAt).toLocaleDateString()}
            </p>
          )}
          {doc && !doc.publishedAt && (
            <p className="text-sm text-muted-foreground mt-2" data-testid="text-coc-version">
              Version {doc.version}
            </p>
          )}
        </div>
        {loading ? (
          <div className="flex justify-center py-12"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
        ) : doc ? (
          <article
            className="prose prose-sm dark:prose-invert max-w-none whitespace-pre-wrap leading-relaxed"
            data-testid="article-coc-body"
          >
            {doc.body}
          </article>
        ) : null}
        <div className="mt-10 flex items-center gap-3">
          <Button variant="outline" onClick={() => window.history.back()}>Back</Button>
          <Link href="/app/settings"><Button variant="ghost">Settings</Button></Link>
        </div>
      </div>
    </div>
  );
}
