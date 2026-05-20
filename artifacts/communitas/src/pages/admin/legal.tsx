import { useEffect, useMemo, useState } from "react";
import { Loader2, FileText, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { legalApi, type LegalVersionListItem } from "@/lib/safety-api";
import { LEGAL_KIND_TITLES } from "@/lib/legal-fallback";
import type { LegalKind } from "@/lib/legal-fallback";

interface VersionWithBody extends LegalVersionListItem {
  body: string;
}

const KINDS: LegalKind[] = ["coc", "terms", "privacy"];

/**
 * /admin/legal — admin-only page for publishing new versions of the
 * three legal documents (Code of Conduct, Terms of Use, Privacy
 * Policy).
 *
 * Each kind has its own tab. Selecting a tab loads the version history
 * (newest first) and pre-fills the editor with the current published
 * body. Publishing requires a unique version label and a non-empty
 * body. The server enforces uniqueness on (kind, version) and
 * atomically demotes any prior current row inside one transaction.
 *
 * Existing acceptance rows are intentionally NOT touched on publish:
 * the in-app `CodeOfConductGate` detects the version mismatch on the
 * member's next visit and prompts for re-acceptance.
 */
export default function AdminLegalPage() {
  const { toast } = useToast();
  const [activeKind, setActiveKind] = useState<LegalKind>("coc");
  const [versions, setVersions] = useState<VersionWithBody[]>([]);
  const [loading, setLoading] = useState(false);
  const [version, setVersion] = useState("");
  const [body, setBody] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    // Clear the previous tab's data immediately so a failed or slow load
    // never leaves stale content (e.g. the CoC body) sitting under the
    // wrong tab title (e.g. "Terms"). The spinner takes over until the
    // new tab's data arrives.
    setVersions([]);
    setBody("");
    setVersion("");
    legalApi
      .adminListVersions(activeKind)
      .then((rows) => {
        if (cancelled) return;
        const list = rows as VersionWithBody[];
        setVersions(list);
        // Pre-populate the editor with the current body so the admin
        // can use it as a starting point for a small revision rather
        // than retyping the whole document.
        const current = list.find((r) => r.isCurrent);
        if (current) {
          setBody(current.body);
        } else {
          setBody("");
        }
      })
      .catch((err: Error) => {
        if (cancelled) return;
        toast({ variant: "destructive", title: "Could not load versions", description: err.message });
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [activeKind, reloadKey, toast]);

  const currentVersion = useMemo(
    () => versions.find((v) => v.isCurrent)?.version ?? null,
    [versions],
  );

  const canPublish = version.trim().length > 0
    && body.trim().length > 0
    && !submitting
    && version.trim() !== currentVersion;

  const handlePublish = async () => {
    if (!canPublish) return;
    setSubmitting(true);
    try {
      const created = await legalApi.adminPublish(activeKind, {
        version: version.trim(),
        body,
      });
      toast({
        title: "Published",
        description: `${LEGAL_KIND_TITLES[activeKind]} version ${created.version} is now live.`,
      });
      setVersion("");
      setReloadKey((k) => k + 1);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Could not publish.";
      toast({ variant: "destructive", title: "Publish failed", description: msg });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="admin-legal-page">
      <div className="flex items-center gap-3">
        <FileText className="w-6 h-6 text-primary" />
        <div>
          <h1 className="text-2xl font-serif font-bold">Legal documents</h1>
          <p className="text-sm text-muted-foreground">
            Publish new versions of the Code of Conduct, Terms of Use, and Privacy Policy.
            Members will be prompted to re-accept the next time they open the app.
          </p>
        </div>
      </div>

      <div className="flex gap-2 border-b border-border" role="tablist">
        {KINDS.map((kind) => (
          <button
            key={kind}
            type="button"
            role="tab"
            aria-selected={activeKind === kind}
            data-testid={`tab-legal-${kind}`}
            onClick={() => setActiveKind(kind)}
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors -mb-px ${
              activeKind === kind
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {LEGAL_KIND_TITLES[kind]}
          </button>
        ))}
      </div>

      <div className="grid lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-4">
          <div>
            <label htmlFor="legal-version" className="block text-sm font-medium mb-1.5">
              New version label
            </label>
            <Input
              id="legal-version"
              data-testid="input-legal-version"
              placeholder={currentVersion ? `e.g. ${nextVersionGuess(currentVersion)}` : "1.0"}
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              maxLength={32}
              autoComplete="off"
            />
            <p className="text-xs text-muted-foreground mt-1">
              Letters, digits, dots, dashes, or underscores. Must be different from the current version
              {currentVersion ? ` (${currentVersion})` : ""}.
            </p>
          </div>
          <div>
            <label htmlFor="legal-body" className="block text-sm font-medium mb-1.5">
              Document body (Markdown)
            </label>
            <Textarea
              id="legal-body"
              data-testid="textarea-legal-body"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={24}
              className="font-mono text-sm"
              placeholder={`Write the full ${LEGAL_KIND_TITLES[activeKind].toLowerCase()} here…`}
            />
          </div>
          <div className="flex items-center gap-3">
            <Button
              onClick={handlePublish}
              disabled={!canPublish}
              data-testid="button-publish-legal"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Publishing…
                </>
              ) : (
                "Publish new version"
              )}
            </Button>
            {currentVersion && version.trim() === currentVersion && (
              <span className="text-xs text-muted-foreground">
                Bump the version label to publish.
              </span>
            )}
          </div>
        </div>

        <aside className="space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
            Version history
          </h2>
          {loading ? (
            <div className="flex justify-center py-6">
              <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
            </div>
          ) : versions.length === 0 ? (
            <p className="text-sm text-muted-foreground">No versions published yet.</p>
          ) : (
            <ul className="space-y-2" data-testid="list-legal-versions">
              {versions.map((v) => (
                <li
                  key={v.version}
                  className={`rounded-md border p-3 text-sm ${
                    v.isCurrent ? "border-primary/40 bg-primary/5" : "border-border"
                  }`}
                  data-testid={`version-item-${v.version}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{v.version}</span>
                    {v.isCurrent && (
                      <span className="inline-flex items-center gap-1 text-xs text-primary">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Current
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    Published {new Date(v.publishedAt).toLocaleString()}
                  </p>
                  <button
                    type="button"
                    onClick={() => setBody(v.body)}
                    className="text-xs text-primary mt-2 underline-offset-2 hover:underline"
                    data-testid={`button-load-${v.version}`}
                  >
                    Load this version into the editor
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>
    </div>
  );
}

/**
 * Suggest the next version label by incrementing the trailing numeric
 * segment of the current version (e.g. "1.0" → "1.1", "2026.04" →
 * "2026.05"). Falls back to appending ".1" when no numeric tail can be
 * found. Purely a UX hint — the admin can type whatever label they
 * want.
 */
function nextVersionGuess(current: string): string {
  const m = current.match(/^(.*?)(\d+)$/);
  if (!m) return `${current}.1`;
  const [, prefix, n] = m;
  return `${prefix}${parseInt(n, 10) + 1}`;
}
