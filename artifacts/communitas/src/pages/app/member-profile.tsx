import { useParams, useLocation } from "wouter";
import { useGetUser, useGetFeed, getGetUserQueryKey, getGetFeedQueryKey } from "@workspace/api-client-react";
import type { Card, UserProfile } from "@workspace/api-client-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { RoleBadges } from "@/components/unified/RoleBadges";
import { ContentCard } from "@/components/feed/ContentCard";
import { VideoPlayer } from "@/components/lesson/VideoPlayer";
import { ArrowLeft, MapPin, Link as LinkIcon, Calendar, Loader2, BookOpen, CheckCircle2, Instagram, Twitter, Linkedin, Target, Gift, FileText, ShieldOff, Flag } from "lucide-react";
import { ShareToChatButton } from "@/components/messaging/ShareToChatButton";
import { format } from "date-fns";
import { shortenLocation } from "@/lib/shortenLocation";
import { assertArray } from "@/lib/api-shape";
import { EmptyState } from "@/components/ui/empty-state";
import { BlockUserDialog } from "@/components/safety/BlockUserDialog";
import { ReportDialog } from "@/components/safety/ReportDialog";
import { useAuth } from "@/hooks/use-auth";
import { useEffect, useState } from "react";
import { safetyApi } from "@/lib/safety-api";
import { useToast } from "@/hooks/use-toast";

export default function MemberProfilePage() {
  const params = useParams<{ id: string }>();
  const [, navigate] = useLocation();
  const userId = parseInt(params.id, 10);
  const { user: currentUser } = useAuth();
  const { toast } = useToast();
  const [isBlocked, setIsBlocked] = useState(false);
  const [blockOpen, setBlockOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const isSelf = currentUser?.id === userId;

  useEffect(() => {
    if (isSelf || isNaN(userId)) return;
    safetyApi.listBlocks().then((blocks) => {
      setIsBlocked(blocks.some((b) => b.id === userId));
    }).catch(() => {});
  }, [userId, isSelf]);

  const handleUnblock = async () => {
    try {
      await safetyApi.unblockUser(userId);
      setIsBlocked(false);
      toast({ description: "Member unblocked." });
    } catch (err: unknown) {
      toast({ variant: "destructive", title: "Could not unblock", description: err instanceof Error ? err.message : "" });
    }
  };

  const { data: userData, isLoading: userLoading } = useGetUser(userId, {
    query: {
      queryKey: getGetUserQueryKey(userId),
      enabled: !isNaN(userId),
      staleTime: 20 * 60 * 1000,
      gcTime: 30 * 60 * 1000,
    },
  });

  const feedParams = { authorId: userId, limit: 10, status: "published" };
  const { data: feedData, isLoading: feedLoading } = useGetFeed(
    feedParams,
    {
      query: {
        queryKey: getGetFeedQueryKey(feedParams),
        enabled: !isNaN(userId),
        staleTime: 20 * 60 * 1000,
        gcTime: 30 * 60 * 1000,
      },
    }
  );

  const user = userData?.data;
  const posts: Card[] = assertArray<Card>(feedData?.data, "/api/feed");

  if (userLoading) {
    return (
      <div className="flex justify-center p-12">
        <Loader2 className="w-8 h-8 animate-spin text-primary/50" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="max-w-3xl mx-auto text-center py-12">
        <p className="text-muted-foreground">Member not found.</p>
        <Button variant="ghost" className="mt-4" onClick={() => navigate("/app/members")}>
          <ArrowLeft className="w-4 h-4 mr-2" />
          Back to Directory
        </Button>
      </div>
    );
  }

  const initials = user.firstName
    ? `${user.firstName[0]}${user.lastName?.[0] || ""}`.toUpperCase()
    : (user.username?.[0] || "?").toUpperCase();

  const name = user.firstName
    ? `${user.firstName} ${user.lastName || ""}`
    : user.username || "Unknown";

  const enrollments = user.courseEnrollments || [];
  const profile: UserProfile | undefined = user.profile;
  const interests: string[] = profile?.interests || [];
  const socialLinks = [
    { url: profile?.instagramUrl, icon: Instagram, label: "Instagram" },
    { url: profile?.twitterUrl, icon: Twitter, label: "Twitter" },
    { url: profile?.linkedinUrl, icon: Linkedin, label: "LinkedIn" },
  ].filter(l => l.url);

  return (
    <div className="max-w-3xl mx-auto">
      <Button
        variant="ghost"
        size="sm"
        className="mb-6 -ml-2 text-muted-foreground hover:text-foreground"
        onClick={() => navigate("/app/members")}
      >
        <ArrowLeft className="w-4 h-4 mr-1.5" />
        Back to Directory
      </Button>

      <div className="bg-card rounded-xl border border-border p-6 md:p-8 mb-8">
        <div className="flex flex-col sm:flex-row gap-6 items-start">
          <Avatar className="w-24 h-24 border-4 border-background shadow-md ring-2 ring-primary/10">
            <AvatarImage src={user.profile?.avatarUrl} />
            <AvatarFallback className="bg-primary/10 text-primary text-2xl font-medium">
              {initials}
            </AvatarFallback>
          </Avatar>

          <div className="flex-1 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <h1 className="text-2xl font-serif font-bold text-foreground">{name}</h1>
              <div className="flex items-center gap-2">
                <ShareToChatButton
                  variant="text"
                  label="Share profile"
                  shareRef={{
                    kind: "member_profile",
                    id: userId,
                    snapshot: {
                      title: name,
                      subtitle: user.username ? `@${user.username}` : "",
                      thumbnail: user.profile?.avatarUrl || undefined,
                    },
                  }}
                />
                {!isSelf && (
                  <>
                    <Button variant="outline" size="sm" onClick={() => setReportOpen(true)} data-testid="button-report-member">
                      <Flag className="w-4 h-4 mr-1.5" /> Report
                    </Button>
                    {isBlocked ? (
                      <Button variant="outline" size="sm" onClick={handleUnblock} data-testid="button-unblock-member">
                        <ShieldOff className="w-4 h-4 mr-1.5" /> Unblock
                      </Button>
                    ) : (
                      <Button variant="outline" size="sm" onClick={() => setBlockOpen(true)} data-testid="button-block-member">
                        <ShieldOff className="w-4 h-4 mr-1.5" /> Block
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>
            {!isSelf && isBlocked && (
              <div className="mt-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" data-testid="banner-blocked-member">
                You've blocked this member. Their posts and messages are hidden, and they can't contact you.
              </div>
            )}
            {user.username && (
              <p className="text-muted-foreground">@{user.username}</p>
            )}

            <RoleBadges roles={user.roles} size="md" />

            {user.profile?.bio && (
              <p className="text-foreground/80 mt-3 whitespace-pre-wrap">{user.profile.bio}</p>
            )}

            <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-muted-foreground pt-3">
              {user.profile?.location && (
                <div className="flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5" />
                  <span>{shortenLocation(user.profile.location)}</span>
                </div>
              )}
              {user.profile?.website && (
                <div className="flex items-center gap-1.5">
                  <LinkIcon className="w-3.5 h-3.5" />
                  <a
                    href={user.profile.website}
                    target="_blank"
                    rel="noreferrer"
                    className="hover:text-primary transition-colors"
                  >
                    {user.profile.website.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                  </a>
                </div>
              )}
              <div className="flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5" />
                <span>Joined {format(new Date(user.createdAt), "MMMM yyyy")}</span>
              </div>
            </div>

            {socialLinks.length > 0 && (
              <div className="flex gap-3 pt-3">
                {socialLinks.map(({ url, icon: Icon, label }) => (
                  <a
                    key={label}
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-muted-foreground hover:text-primary transition-colors"
                    title={label}
                  >
                    <Icon className="w-5 h-5" />
                  </a>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {profile?.introVideoUrl && (
        <section className="mb-8">
          <h2 className="text-lg font-serif font-semibold text-foreground mb-4">Intro Video</h2>
          <div className="bg-card rounded-xl border border-border overflow-hidden">
            <VideoPlayer src={profile.introVideoUrl} />
          </div>
        </section>
      )}

      {interests.length > 0 && (
        <section className="mb-8">
          <h2 className="text-lg font-serif font-semibold text-foreground mb-4">Interests</h2>
          <div className="flex flex-wrap gap-2">
            {interests.map((interest: string) => (
              <Badge key={interest} variant="secondary">
                {interest}
              </Badge>
            ))}
          </div>
        </section>
      )}

      {(profile?.lookingFor || profile?.haveToOffer) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 mb-8">
          {profile?.lookingFor && (
            <div className="bg-card rounded-xl border border-border p-5">
              <div className="flex items-center gap-2 mb-3">
                <Target className="w-4 h-4 text-primary" />
                <h3 className="font-semibold text-sm text-foreground">What I'm looking for</h3>
              </div>
              <p className="text-foreground/80 text-sm whitespace-pre-wrap">{profile.lookingFor}</p>
            </div>
          )}
          {profile?.haveToOffer && (
            <div className="bg-card rounded-xl border border-border p-5">
              <div className="flex items-center gap-2 mb-3">
                <Gift className="w-4 h-4 text-primary" />
                <h3 className="font-semibold text-sm text-foreground">What I have to offer</h3>
              </div>
              <p className="text-foreground/80 text-sm whitespace-pre-wrap">{profile.haveToOffer}</p>
            </div>
          )}
        </div>
      )}

      {enrollments.length > 0 && (
        <section className="mb-8">
          <h2 className="text-lg font-serif font-semibold text-foreground mb-4">Course Enrollments</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {enrollments.map((enrollment) => (
              <div
                key={enrollment.id}
                className="bg-card rounded-xl border border-border p-4 flex items-start gap-3"
              >
                <div className="mt-0.5">
                  {enrollment.status === "completed" ? (
                    <CheckCircle2 className="w-5 h-5 text-green-600" />
                  ) : (
                    <BookOpen className="w-5 h-5 text-primary" />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-sm text-foreground truncate">{enrollment.courseName}</p>
                  <div className="mt-2">
                    <div className="flex items-center justify-between text-xs text-muted-foreground mb-1">
                      <span className="capitalize">{enrollment.status}</span>
                      <span>{Math.round(enrollment.progress * 100)}%</span>
                    </div>
                    <div className="w-full bg-secondary rounded-full h-1.5">
                      <div
                        className="bg-primary rounded-full h-1.5 transition-all"
                        style={{ width: `${Math.round(enrollment.progress * 100)}%` }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <BlockUserDialog
        open={blockOpen}
        onOpenChange={setBlockOpen}
        userId={userId}
        userName={name}
        onBlocked={() => setIsBlocked(true)}
      />

      <ReportDialog
        open={reportOpen}
        onOpenChange={setReportOpen}
        targetType="profile"
        targetId={String(userId)}
        targetLabel={name}
      />

      <section>
        <h2 className="text-lg font-serif font-semibold text-foreground mb-4">Recent Posts</h2>
        {feedLoading ? (
          <div className="flex justify-center p-8">
            <Loader2 className="w-6 h-6 animate-spin text-primary/50" />
          </div>
        ) : posts.length > 0 ? (
          <div>
            {posts.map((card) => (
              <ContentCard key={card.id} card={card} />
            ))}
          </div>
        ) : (
          <EmptyState
            icon={FileText}
            title="No posts yet"
            description="When this member shares something, it will show up here."
          />
        )}
      </section>
    </div>
  );
}
