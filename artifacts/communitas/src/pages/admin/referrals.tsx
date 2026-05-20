import { useState, useEffect } from "react";
import { useToast } from "@/hooks/use-toast";
import { referralApi } from "@/lib/billing-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Users, Link2, Loader2, Settings, BarChart3, List,
  TrendingUp, MousePointerClick, UserPlus, Percent,
} from "lucide-react";
import { format } from "date-fns";
import { EmptyState } from "@/components/ui/empty-state";

type ReferralSettings = {
  id: number;
  discountPerReferral: number;
  maxDiscountPercent: number;
  referralWindowDays: number;
  cookieDurationDays: number;
  isActive: boolean;
  updatedAt: string | null;
};

type ReferralStats = {
  totalReferrals: number;
  activeReferrals: number;
  totalClicks: number;
  conversions: number;
  conversionRate: string;
  topReferrers: {
    userId: number; firstName: string; lastName: string; email: string; referralCount: number;
  }[];
};

type LedgerEntry = {
  id: number; status: string; discountPercent: number;
  createdAt: string; deactivatedAt: string | null;
  referrer: { id: number; firstName: string; lastName: string; email: string };
};

type TabMode = "overview" | "settings" | "ledger";

export default function AdminReferralsPage() {
  const { toast } = useToast();
  const [tab, setTab] = useState<TabMode>("overview");
  const [loading, setLoading] = useState(true);

  const [stats, setStats] = useState<ReferralStats | null>(null);
  const [settings, setSettings] = useState<ReferralSettings | null>(null);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [ledgerCursor, setLedgerCursor] = useState<string | null>(null);
  const [ledgerHasMore, setLedgerHasMore] = useState(false);

  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);
  const [discountPerRef, setDiscountPerRef] = useState("");
  const [maxDiscount, setMaxDiscount] = useState("");
  const [windowDays, setWindowDays] = useState("");
  const [cookieDays, setCookieDays] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [s, st] = await Promise.all([
        referralApi.adminGetSettings(),
        referralApi.adminGetStats(),
      ]);
      setSettings(s);
      setStats(st);
    } catch {
      toast({ variant: "destructive", description: "Failed to load referral data" });
    } finally {
      setLoading(false);
    }
  };

  const loadLedger = async (append = false) => {
    try {
      const result = await referralApi.adminGetLedger({
        cursor: append ? ledgerCursor || undefined : undefined,
      });
      const items = result.data;
      setLedger(prev => append ? [...prev, ...items] : items);
      setLedgerCursor(result.nextCursor || null);
      setLedgerHasMore(result.hasMore || false);
    } catch {
      toast({ variant: "destructive", description: "Failed to load ledger" });
    }
  };

  useEffect(() => { loadAll(); }, []);
  useEffect(() => { if (tab === "ledger") loadLedger(); }, [tab]);

  const openSettingsDialog = () => {
    if (!settings) return;
    setDiscountPerRef(String(Math.round(settings.discountPerReferral * 100)));
    setMaxDiscount(String(Math.round(settings.maxDiscountPercent * 100)));
    setWindowDays(String(settings.referralWindowDays));
    setCookieDays(String(settings.cookieDurationDays));
    setIsActive(settings.isActive);
    setSettingsDialogOpen(true);
  };

  const saveSettings = async () => {
    setSaving(true);
    try {
      const data = {
        discountPerReferral: (parseInt(discountPerRef) || 10) / 100,
        maxDiscountPercent: (parseInt(maxDiscount) || 100) / 100,
        referralWindowDays: parseInt(windowDays) || 30,
        cookieDurationDays: parseInt(cookieDays) || 90,
        isActive,
      };
      await referralApi.adminUpdateSettings(data);
      toast({ description: "Referral settings updated" });
      setSettingsDialogOpen(false);
      loadAll();
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );
  }

  const tabs = [
    { id: "overview" as TabMode, label: "Overview", icon: BarChart3 },
    { id: "settings" as TabMode, label: "Settings", icon: Settings },
    { id: "ledger" as TabMode, label: "Ledger", icon: List },
  ];

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <header className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <h1 className="text-3xl font-serif font-bold text-foreground mb-2">Referral Program</h1>
          <p className="text-muted-foreground">Track referrals, manage settings, and view the referral ledger.</p>
        </div>
        <Badge variant={settings?.isActive ? "default" : "secondary"} className="text-xs">
          {settings?.isActive ? "Active" : "Inactive"}
        </Badge>
      </header>

      <div className="flex gap-1 bg-muted p-1 rounded-lg w-fit">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-all ${
              tab === t.id ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <t.icon className="w-4 h-4" />
            {t.label}
          </button>
        ))}
      </div>

      {tab === "overview" && stats && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="bg-card border border-border rounded-xl p-5">
              <div className="flex items-center gap-2 mb-2">
                <UserPlus className="w-4 h-4 text-primary" />
                <p className="text-sm text-muted-foreground">Total Referrals</p>
              </div>
              <p className="text-3xl font-bold text-foreground">{stats.totalReferrals}</p>
            </div>
            <div className="bg-card border border-border rounded-xl p-5">
              <div className="flex items-center gap-2 mb-2">
                <TrendingUp className="w-4 h-4 text-green-500" />
                <p className="text-sm text-muted-foreground">Active Referrals</p>
              </div>
              <p className="text-3xl font-bold text-foreground">{stats.activeReferrals}</p>
            </div>
            <div className="bg-card border border-border rounded-xl p-5">
              <div className="flex items-center gap-2 mb-2">
                <MousePointerClick className="w-4 h-4 text-blue-500" />
                <p className="text-sm text-muted-foreground">Total Clicks</p>
              </div>
              <p className="text-3xl font-bold text-foreground">{stats.totalClicks}</p>
            </div>
            <div className="bg-card border border-border rounded-xl p-5">
              <div className="flex items-center gap-2 mb-2">
                <Percent className="w-4 h-4 text-amber-500" />
                <p className="text-sm text-muted-foreground">Conversion Rate</p>
              </div>
              <p className="text-3xl font-bold text-foreground">{stats.conversionRate}%</p>
            </div>
          </div>

          {stats.topReferrers.length > 0 && (
            <div className="bg-card border border-border rounded-xl p-5">
              <h3 className="font-semibold text-foreground mb-4">Top Referrers</h3>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Rank</TableHead>
                    <TableHead>Member</TableHead>
                    <TableHead>Email</TableHead>
                    <TableHead className="text-right">Referrals</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {stats.topReferrers.map((r, i) => (
                    <TableRow key={r.userId}>
                      <TableCell className="font-medium">{i + 1}</TableCell>
                      <TableCell>{r.firstName} {r.lastName}</TableCell>
                      <TableCell className="text-muted-foreground">{r.email}</TableCell>
                      <TableCell className="text-right font-medium">{r.referralCount}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          {stats.topReferrers.length === 0 && (
            <EmptyState
              icon={Link2}
              title="No referrals yet"
              description="Members can share their unique referral links to earn discounts on their subscription."
            />
          )}
        </div>
      )}

      {tab === "settings" && settings && (
        <div className="space-y-6">
          <div className="bg-card border border-border rounded-xl p-6">
            <div className="flex items-center justify-between mb-6">
              <h3 className="font-semibold text-foreground">Program Settings</h3>
              <Button size="sm" onClick={openSettingsDialog} className="gap-1">
                <Settings className="w-4 h-4" /> Edit Settings
              </Button>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="p-4 bg-muted/50 rounded-lg">
                <p className="text-sm text-muted-foreground mb-1">Discount per Referral</p>
                <p className="text-xl font-bold text-foreground">{Math.round(settings.discountPerReferral * 100)}%</p>
              </div>
              <div className="p-4 bg-muted/50 rounded-lg">
                <p className="text-sm text-muted-foreground mb-1">Max Discount</p>
                <p className="text-xl font-bold text-foreground">{Math.round(settings.maxDiscountPercent * 100)}%</p>
              </div>
              <div className="p-4 bg-muted/50 rounded-lg">
                <p className="text-sm text-muted-foreground mb-1">Attribution Window</p>
                <p className="text-xl font-bold text-foreground">{settings.referralWindowDays} days</p>
              </div>
              <div className="p-4 bg-muted/50 rounded-lg">
                <p className="text-sm text-muted-foreground mb-1">Cookie Duration</p>
                <p className="text-xl font-bold text-foreground">{settings.cookieDurationDays} days</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === "ledger" && (
        <div className="bg-card border border-border rounded-xl">
          {ledger.length === 0 ? (
            <EmptyState
              variant="bare"
              icon={Users}
              title="No referral entries"
              description="Entries will appear here as members invite others to the brotherhood."
            />
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Referrer</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Discount</TableHead>
                    <TableHead>Date</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {ledger.map((entry) => (
                    <TableRow key={entry.id}>
                      <TableCell>
                        <div>
                          <p className="font-medium">{entry.referrer.firstName} {entry.referrer.lastName}</p>
                          <p className="text-xs text-muted-foreground">{entry.referrer.email}</p>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant={entry.status === "active" ? "default" : "secondary"}>
                          {entry.status}
                        </Badge>
                      </TableCell>
                      <TableCell>{Math.round(entry.discountPercent * 100)}%</TableCell>
                      <TableCell className="text-muted-foreground text-sm">
                        {format(new Date(entry.createdAt), "MMM d, yyyy")}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {ledgerHasMore && (
                <div className="p-4 text-center border-t border-border">
                  <Button variant="outline" size="sm" onClick={() => loadLedger(true)}>
                    Load More
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      <Dialog open={settingsDialogOpen} onOpenChange={setSettingsDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Referral Settings</DialogTitle>
            <DialogDescription>Configure how the referral program works.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Discount per Referral (%)</Label>
              <Input type="number" value={discountPerRef} onChange={(e) => setDiscountPerRef(e.target.value)} placeholder="10" />
            </div>
            <div>
              <Label>Max Discount (%)</Label>
              <Input type="number" value={maxDiscount} onChange={(e) => setMaxDiscount(e.target.value)} placeholder="100" />
            </div>
            <div>
              <Label>Attribution Window (days)</Label>
              <Input type="number" value={windowDays} onChange={(e) => setWindowDays(e.target.value)} placeholder="30" />
            </div>
            <div>
              <Label>Cookie Duration (days)</Label>
              <Input type="number" value={cookieDays} onChange={(e) => setCookieDays(e.target.value)} placeholder="90" />
            </div>
            <div className="flex items-center gap-2">
              <Switch checked={isActive} onCheckedChange={setIsActive} />
              <Label>Program Active</Label>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSettingsDialogOpen(false)}>Cancel</Button>
            <Button onClick={saveSettings} disabled={saving}>
              {saving && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
              Save Settings
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
