import { getApiBaseUrl } from "@/lib/capacitor";
import { useState, useEffect } from "react";
import { useToast } from "@/hooks/use-toast";
import { referralApi } from "@/lib/billing-api";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Link2, Loader2, Copy, CheckCircle, Users, Gift,
  TrendingUp, MousePointerClick, Trophy,
} from "lucide-react";
import { format } from "date-fns";
import { EmptyState } from "@/components/ui/empty-state";

type ReferralData = {
  code: string;
  activeReferrals: number;
  totalClicks: number;
  currentDiscountPercent: number;
  maxDiscountPercent: number;
  referrals: {
    id: number; status: string; discountPercent: number;
    createdAt: string; deactivatedAt: string | null;
    referredUser: { id: number; firstName: string; lastName: string; email: string };
  }[];
};

type Leader = {
  userId: number; firstName: string; lastName: string; activeReferrals: number;
};

export default function ReferralsPage() {
  const { toast } = useToast();
  const [data, setData] = useState<ReferralData | null>(null);
  const [leaders, setLeaders] = useState<Leader[]>([]);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const [tab, setTab] = useState<"overview" | "leaderboard">("overview");

  const loadData = async () => {
    setLoading(true);
    try {
      const [refData, leaderData] = await Promise.all([
        referralApi.getMyReferral(),
        referralApi.getLeaderboard(),
      ]);
      setData(refData);
      setLeaders(leaderData);
    } catch {
      toast({ variant: "destructive", description: "Failed to load referral data" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadData(); }, []);

  const referralLink = data ? `${getApiBaseUrl()}api/referral/invite/${data.code}` : "";

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(referralLink);
      setCopied(true);
      toast({ description: "Referral link copied!" });
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({ variant: "destructive", description: "Failed to copy" });
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );
  }

  if (!data) return null;

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      <header>
        <h1 className="text-3xl font-serif font-bold text-foreground mb-2">Refer & Earn</h1>
        <p className="text-muted-foreground">
          Invite others to join the Brotherhood and earn discounts on your subscription.
        </p>
      </header>

      <div className="bg-card border border-primary/20 rounded-xl p-6">
        <div className="flex items-center gap-2 mb-3">
          <Link2 className="w-5 h-5 text-primary" />
          <h2 className="font-semibold text-foreground">Your Referral Link</h2>
        </div>
        <div className="flex gap-2">
          <Input value={referralLink} readOnly className="font-mono text-sm bg-muted" />
          <Button onClick={copyLink} variant="outline" className="shrink-0 gap-1">
            {copied ? <CheckCircle className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground mt-2">
          Share this link with friends. When they sign up, you both benefit!
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="bg-card border border-border rounded-xl p-5">
          <div className="flex items-center gap-2 mb-2">
            <Users className="w-4 h-4 text-primary" />
            <p className="text-sm text-muted-foreground">Active Referrals</p>
          </div>
          <p className="text-3xl font-bold text-foreground">{data.activeReferrals}</p>
        </div>
        <div className="bg-card border border-border rounded-xl p-5">
          <div className="flex items-center gap-2 mb-2">
            <MousePointerClick className="w-4 h-4 text-blue-500" />
            <p className="text-sm text-muted-foreground">Link Clicks</p>
          </div>
          <p className="text-3xl font-bold text-foreground">{data.totalClicks}</p>
        </div>
        <div className="bg-card border border-border rounded-xl p-5">
          <div className="flex items-center gap-2 mb-2">
            <Gift className="w-4 h-4 text-green-500" />
            <p className="text-sm text-muted-foreground">Your Discount</p>
          </div>
          <p className="text-3xl font-bold text-foreground">{Math.round(data.currentDiscountPercent * 100)}%</p>
        </div>
        <div className="bg-card border border-border rounded-xl p-5">
          <div className="flex items-center gap-2 mb-2">
            <TrendingUp className="w-4 h-4 text-amber-500" />
            <p className="text-sm text-muted-foreground">Max Discount</p>
          </div>
          <p className="text-3xl font-bold text-foreground">{Math.round(data.maxDiscountPercent * 100)}%</p>
        </div>
      </div>

      <div className="flex gap-1 bg-muted p-1 rounded-lg w-fit">
        <button
          onClick={() => setTab("overview")}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-all ${
            tab === "overview" ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <Users className="w-4 h-4" /> My Referrals
        </button>
        <button
          onClick={() => setTab("leaderboard")}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-all ${
            tab === "leaderboard" ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <Trophy className="w-4 h-4" /> Leaderboard
        </button>
      </div>

      {tab === "overview" && (
        <div className="bg-card border border-border rounded-xl">
          {data.referrals.length === 0 ? (
            <EmptyState
              variant="bare"
              icon={Users}
              title="No referrals yet"
              description="Share your referral link to start earning discounts."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Member</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Discount</TableHead>
                  <TableHead>Joined</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.referrals.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>
                      <p className="font-medium">{r.referredUser.firstName} {r.referredUser.lastName}</p>
                    </TableCell>
                    <TableCell>
                      <Badge variant={r.status === "active" ? "default" : "secondary"}>
                        {r.status}
                      </Badge>
                    </TableCell>
                    <TableCell>{Math.round(r.discountPercent * 100)}%</TableCell>
                    <TableCell className="text-muted-foreground text-sm">
                      {format(new Date(r.createdAt), "MMM d, yyyy")}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      )}

      {tab === "leaderboard" && (
        <div className="bg-card border border-border rounded-xl">
          {leaders.length === 0 ? (
            <EmptyState
              variant="bare"
              icon={Trophy}
              title="No leaders yet"
              description="Be the first to refer someone."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-12">Rank</TableHead>
                  <TableHead>Member</TableHead>
                  <TableHead className="text-right">Referrals</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {leaders.map((l, i) => (
                  <TableRow key={l.userId}>
                    <TableCell>
                      <span className={`text-lg font-bold ${i === 0 ? "text-amber-500" : i === 1 ? "text-gray-400" : i === 2 ? "text-amber-700" : "text-muted-foreground"}`}>
                        {i + 1}
                      </span>
                    </TableCell>
                    <TableCell className="font-medium">{l.firstName} {l.lastName}</TableCell>
                    <TableCell className="text-right font-medium">{l.activeReferrals}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      )}
    </div>
  );
}
