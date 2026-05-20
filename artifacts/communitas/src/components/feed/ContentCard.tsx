import { getApiBaseUrl } from "@/lib/capacitor";
import { assertArray } from "@/lib/api-shape";
import { getAuthenticatedMediaUrl } from "@/lib/storage-api";
import { formatDistanceToNow, format } from "date-fns";
import { Heart, MessageCircle, MoreHorizontal, Calendar, MapPin, BarChart3, Radio, ShoppingCart, Video, DollarSign, CheckCircle2, Loader2, Pencil, Trash2, ChevronRight, Sparkles } from "lucide-react";
import { useLocation } from "wouter";
import type { Card } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { useToggleLike, useUpdateCard, useDeleteCard, useProductCheckout, useGetProductPurchases } from "@workspace/api-client-react";
import { useToast } from "@/hooks/use-toast";
import { useState, useMemo, Fragment } from "react";
import { GatedCardOverlay } from "@/components/feed/GatedCardOverlay";
import { CommentList } from "@/components/feed/CommentList";
import { RoleBadges } from "@/components/unified/RoleBadges";
import { useAuth } from "@/hooks/use-auth";
import { useQueryClient } from "@tanstack/react-query";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { AdaptiveMedia } from "@/components/feed/AdaptiveMedia";
import { ShareToChatButton } from "@/components/messaging/ShareToChatButton";
import { ContentSafetyMenu } from "@/components/safety/ContentSafetyMenu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

interface ContentCardProps {
  card: Card & { userVotedOption?: number | null };
  onCommentClick?: () => void;
}

function MediaImage({ src }: { src: string }) {
  const [failedAsImage, setFailedAsImage] = useState(false);
  if (failedAsImage) {
    return (
      <video
        src={src}
        controls
        playsInline
        preload="metadata"
        className="w-full h-full absolute inset-0 object-contain bg-black"
      />
    );
  }
  return (
    <img
      src={src}
      alt="Attachment"
      className="object-cover w-full h-full absolute inset-0"
      onError={() => setFailedAsImage(true)}
    />
  );
}

function linkifyContent(text: string) {
  const urlRegex = /(https?:\/\/[^\s<]+|www\.[^\s<]+\.[^\s<]+)/gi;
  const parts = text.split(urlRegex);
  return parts.map((part, i) => {
    urlRegex.lastIndex = 0;
    if (urlRegex.test(part)) {
      urlRegex.lastIndex = 0;
      const href = part.startsWith("http") ? part : `https://${part}`;
      return (
        <a key={`lk-${i}`} href={href} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline break-all">
          {part}
        </a>
      );
    }
    return <Fragment key={`lk-${i}`}>{part}</Fragment>;
  });
}

function FormattedContent({ content }: { content: string }) {
  const paragraphs = content.split(/\n{2,}/);
  return (
    <div className="space-y-3">
      {paragraphs.map((para, i) => {
        const lines = para.split(/\n/);
        return (
          <p key={`p-${i}`} className="text-foreground/90">
            {lines.map((line, j) => (
              <Fragment key={`l-${i}-${j}`}>
                {j > 0 && <br />}
                {linkifyContent(line)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

export function ContentCard({ card, onCommentClick }: ContentCardProps) {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const toggleLikeMutation = useToggleLike();
  const updateCardMutation = useUpdateCard();
  const deleteCardMutation = useDeleteCard();

  const [isLiked, setIsLiked] = useState(card.isLiked || false);
  const [likeCount, setLikeCount] = useState(card.likeCount || 0);
  const [showComments, setShowComments] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(card.title || "");
  const [editContent, setEditContent] = useState(card.content || "");
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);

  const isAuthor = user?.id === card.authorId;
  const isAdmin = user?.role === "admin";
  const canModify = isAuthor || isAdmin;

  const handleLike = () => {
    setIsLiked(!isLiked);
    setLikeCount(prev => isLiked ? Math.max(0, prev - 1) : prev + 1);

    toggleLikeMutation.mutate(
      { id: card.id },
      {
        onError: () => {
          setIsLiked(!isLiked);
          setLikeCount(prev => !isLiked ? Math.max(0, prev - 1) : prev + 1);
          toast({ variant: "destructive", title: "Error", description: "Could not update like status." });
        },
      }
    );
  };

  const handleCommentClick = () => {
    if (onCommentClick) {
      onCommentClick();
    } else {
      setShowComments(!showComments);
    }
  };

  const handleSaveEdit = () => {
    updateCardMutation.mutate(
      { id: card.id, data: { title: editTitle, content: editContent } },
      {
        onSuccess: () => {
          setIsEditing(false);
          toast({ description: "Post updated." });
          queryClient.invalidateQueries({ queryKey: ["/api/feed"] });
        },
        onError: (err: any) => {
          toast({ variant: "destructive", title: "Error", description: err.message || "Could not update post." });
        },
      }
    );
  };

  const handleDelete = () => {
    deleteCardMutation.mutate(
      { id: card.id },
      {
        onSuccess: () => {
          setShowDeleteDialog(false);
          toast({ description: "Post deleted." });
          queryClient.invalidateQueries({ queryKey: ["/api/feed"] });
        },
        onError: (err: any) => {
          toast({ variant: "destructive", title: "Error", description: err.message || "Could not delete post." });
        },
      }
    );
  };

  const getAuthorInitials = () => {
    if (card.author?.firstName) {
      return `${card.author.firstName[0]}${card.author.lastName?.[0] || ""}`.toUpperCase();
    }
    return card.author?.email?.[0].toUpperCase() || "?";
  };

  const authorName = card.author?.firstName
    ? `${card.author.firstName} ${card.author.lastName || ""}`
    : card.author?.username || "Unknown Member";

  return (
    <article id={`post-${card.id}`} className="bg-card rounded-xl border shadow-sm overflow-hidden flex flex-col mb-6 transition-all hover:shadow-md">
      <div className="p-5">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <Avatar className="w-10 h-10 border border-border">
              <AvatarImage src={card.author?.avatarUrl} />
              <AvatarFallback className="bg-primary/10 text-primary text-sm font-medium">
                {getAuthorInitials()}
              </AvatarFallback>
            </Avatar>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-medium text-sm text-foreground">{authorName}</span>
                {card.author?.roles && <RoleBadges roles={card.author.roles} size="sm" />}
              </div>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span>{formatDistanceToNow(new Date(card.createdAt), { addSuffix: true })}</span>
                {card.topicName && (
                  <>
                    <span>•</span>
                    <span className="bg-secondary px-2 py-0.5 rounded-full text-secondary-foreground">{card.topicName}</span>
                  </>
                )}
              </div>
            </div>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="text-muted-foreground" data-testid={`button-card-menu-${card.id}`}>
                <MoreHorizontal className="w-4 h-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" style={{ backgroundColor: 'hsl(220 12% 20%)', borderColor: 'hsl(220 10% 26%)' }}>
              {canModify && (
                <>
                  <DropdownMenuItem onClick={() => setIsEditing(true)} style={{ color: 'white' }} data-testid={`menu-edit-card-${card.id}`}>
                    <Pencil className="w-4 h-4 mr-2" />
                    Edit
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setShowDeleteDialog(true)} style={{ color: 'hsl(0 84% 60%)' }} data-testid={`menu-delete-card-${card.id}`}>
                    <Trash2 className="w-4 h-4 mr-2" />
                    Delete
                  </DropdownMenuItem>
                </>
              )}
              {!isAuthor && (
                <>
                  {canModify && <DropdownMenuSeparator />}
                  <ContentSafetyMenu
                    targetType="card"
                    targetId={card.id}
                    targetLabel="this post"
                    authorId={card.authorId}
                    authorName={authorName}
                    invalidateKey={["/api/feed"]}
                  />
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {isEditing ? (
          <div className="space-y-3">
            {(card.type !== "post" || card.title) && (
              <Input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} placeholder="Title" />
            )}
            <Textarea value={editContent} onChange={(e) => setEditContent(e.target.value)} rows={4} placeholder="Content" />
            <div className="flex items-center gap-2 justify-end">
              <Button variant="ghost" size="sm" onClick={() => { setIsEditing(false); setEditTitle(card.title || ""); setEditContent(card.content || ""); }}>
                Cancel
              </Button>
              <Button size="sm" onClick={handleSaveEdit} disabled={updateCardMutation.isPending}>
                {updateCardMutation.isPending && <Loader2 className="w-4 h-4 animate-spin mr-1" />}
                Save
              </Button>
            </div>
          </div>
        ) : (
          <>
            {card.title && <h3 className="text-lg font-serif font-semibold mb-2">{card.title}</h3>}

            {card.isGated && card.type !== "product" ? (
              <GatedCardOverlay gateReason={card.gateReason} />
            ) : card.isGated && card.type === "product" ? (
              <>
                {card.title && <p className="text-sm text-muted-foreground mb-2">Purchase to access this content</p>}
                <ProductBody cardId={card.id} metadata={card.metadata} />
              </>
            ) : (
              <>
                <div className="prose prose-sm dark:prose-invert max-w-none">
                  {card.content && <FormattedContent content={card.content} />}

                  {card.mediaUrls && card.mediaUrls.length > 0 && (
                    <div className={`grid gap-2 mt-4 ${card.mediaUrls.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
                      {card.mediaUrls.map((url, i) => {
                        const mediaTypes = (card.metadata as any)?.mediaTypes as string[] | undefined;
                        const mimeType = mediaTypes?.[i] || "";
                        const isVideoMedia = mimeType.startsWith("video/") || /\.(mp4|webm|mov|m4v)(\?|$)/i.test(url);
                        const storedRatios = (card.metadata as any)?.mediaAspectRatios as number[] | undefined;
                        const storedRatio = storedRatios?.[i];
                        return (
                          <AdaptiveMedia
                            key={`${card.id}-media-${i}`}
                            url={getAuthenticatedMediaUrl(url)}
                            isVideo={isVideoMedia}
                            storedAspectRatio={storedRatio}
                            isAuthor={isAuthor}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>

                {card.type === "event" && <EventBody metadata={card.metadata} />}
                {card.type === "poll" && <PollBody cardId={card.id} metadata={card.metadata} userVotedOption={card.userVotedOption ?? null} />}
                {card.type === "live_stream" && <LiveStreamBody metadata={card.metadata} />}
                {card.type === "product" && <ProductBody cardId={card.id} metadata={card.metadata} />}
                {card.type === "recording" && (
                  <RecordingBody
                    metadata={card.metadata as Record<string, unknown> | null}
                    hasContent={!!card.content}
                    hostName={authorName}
                    hostAvatarUrl={card.author?.avatarUrl ?? null}
                  />
                )}
              </>
            )}
          </>
        )}
      </div>

      {!card.isGated && !isEditing && (
        <div className="px-5 py-3 border-t border-border bg-muted/20 flex items-center gap-6">
          <button
            onClick={handleLike}
            className={`flex items-center gap-1.5 text-sm font-medium transition-colors ${
              isLiked ? "text-primary" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Heart className={`w-4 h-4 ${isLiked ? "fill-current" : ""}`} />
            <span>{likeCount}</span>
          </button>
          <button
            onClick={handleCommentClick}
            className={`flex items-center gap-1.5 text-sm font-medium transition-colors ${
              showComments ? "text-primary" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <MessageCircle className="w-4 h-4" />
            <span>{card.commentCount || 0}</span>
          </button>
          <ShareToChatButton
            variant="text"
            label="Share"
            shareRef={{
              kind: "feed_post",
              id: card.id,
              snapshot: {
                title: card.title || (card.type ? `${card.type} post` : "Post"),
                subtitle: card.content?.toString().slice(0, 80) || "",
                thumbnail: card.mediaUrls?.[0] || undefined,
              },
            }}
          />
        </div>
      )}

      {showComments && !card.isGated && <CommentList cardId={card.id} />}

      <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete post</AlertDialogTitle>
            <AlertDialogDescription>
              This action cannot be undone. This will permanently remove the post from the feed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {deleteCardMutation.isPending && <Loader2 className="w-4 h-4 animate-spin mr-1" />}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </article>
  );
}

function EventBody({ metadata }: { metadata?: Record<string, unknown> | null }) {
  if (!metadata) return null;
  const eventDate = metadata.date as string | undefined;
  const location = metadata.location as string | undefined;
  const rsvpCount = metadata.rsvpCount as number | undefined;

  return (
    <div className="mt-4 bg-secondary/50 rounded-lg p-4 space-y-2 border border-border/50">
      {eventDate && !isNaN(new Date(eventDate).getTime()) && (
        <div className="flex items-center gap-2 text-sm text-foreground">
          <Calendar className="w-4 h-4 text-primary" />
          <span>{format(new Date(eventDate), "EEEE, MMMM d 'at' h:mm a")}</span>
        </div>
      )}
      {location && (
        <div className="flex items-center gap-2 text-sm text-foreground">
          <MapPin className="w-4 h-4 text-primary" />
          <span>{location}</span>
        </div>
      )}
      {rsvpCount !== undefined && (
        <p className="text-xs text-muted-foreground mt-1">{rsvpCount} attending</p>
      )}
    </div>
  );
}

function LiveStreamBody({ metadata }: { metadata?: Record<string, unknown> | null }) {
  const [, setLocation] = useLocation();
  if (!metadata) return null;
  const isLive = metadata.isLive as boolean | undefined;

  // Task #273: live cards are now ephemeral. The feed query already hides
  // ended ones via the `metadata.isLive = 'true'` filter on the server, so
  // we should never render this branch in practice — but we keep this
  // defensive bail-out so a stale react-query cache cannot show a dead tile.
  if (!isLive) return null;

  return (
    <button
      type="button"
      onClick={() => setLocation("/app/stream")}
      className="mt-4 w-full text-left bg-red-50 dark:bg-red-950/30 hover:bg-red-100 dark:hover:bg-red-950/50 active:bg-red-100 dark:active:bg-red-950/60 rounded-lg p-4 border border-red-200 dark:border-red-900/50 transition-colors flex items-center gap-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
      data-testid="feed-live-card-cta"
      aria-label="Join the live stream"
    >
      <div className="w-3 h-3 bg-red-500 rounded-full animate-pulse shrink-0" />
      <Radio className="w-4 h-4 text-red-500 shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="text-sm font-semibold text-red-700 dark:text-red-300">LIVE NOW</div>
        <div className="text-xs text-red-700/70 dark:text-red-300/70">Tap to join the stream</div>
      </div>
      <ChevronRight className="w-4 h-4 text-red-500 shrink-0" />
    </button>
  );
}

function ProductBody({ cardId, metadata }: { cardId: string; metadata?: Record<string, unknown> | null }) {
  const { toast } = useToast();
  const checkoutMutation = useProductCheckout();
  const { data: purchasesData } = useGetProductPurchases({
    query: { queryKey: ["/api/billing/product-purchases"] },
  });

  if (!metadata) return null;
  const price = metadata.price as number | undefined;
  const inventory = metadata.inventory as number | null | undefined;
  const soldOut = inventory !== null && inventory !== undefined && inventory <= 0;

  const purchases = assertArray<{ cardId: string }>(purchasesData?.data, "/api/products/purchases");
  const alreadyPurchased = purchases.some((p) => p.cardId === cardId);

  const handlePurchase = () => {
    checkoutMutation.mutate(
      { data: { cardId } },
      {
        onSuccess: (response) => {
          const data = response?.data as { url?: string } | undefined;
          const url = data?.url;
          if (url) {
            window.location.href = url;
          } else {
            toast({ variant: "destructive", title: "Error", description: "Could not start checkout." });
          }
        },
        onError: (err: Error) => {
          toast({ variant: "destructive", title: "Error", description: err.message || "Purchase failed." });
        },
      }
    );
  };

  return (
    <div className="mt-4 bg-secondary/50 rounded-lg p-4 border border-border/50 flex items-center justify-between">
      <div className="flex items-center gap-3">
        <ShoppingCart className="w-5 h-5 text-primary" />
        <div>
          {price !== undefined && (
            <div className="flex items-center gap-1 text-lg font-semibold text-foreground">
              <DollarSign className="w-4 h-4" />
              {(price / 100).toFixed(2)}
            </div>
          )}
          {inventory !== null && inventory !== undefined && (
            <p className="text-xs text-muted-foreground">{inventory} in stock</p>
          )}
        </div>
      </div>
      {alreadyPurchased ? (
        <span className="inline-flex items-center gap-1.5 text-green-600 text-sm font-medium px-4 py-2">
          <CheckCircle2 className="w-4 h-4" />
          Purchased
        </span>
      ) : soldOut ? (
        <span className="text-muted-foreground text-sm font-medium px-4 py-2">Sold Out</span>
      ) : (
        <button
          onClick={handlePurchase}
          disabled={checkoutMutation.isPending}
          className="bg-primary text-primary-foreground px-4 py-2 rounded-md text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-50 inline-flex items-center gap-2"
        >
          {checkoutMutation.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
          Purchase
        </button>
      )}
    </div>
  );
}

function formatRecordingDuration(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return null;
  const totalSec = Math.round(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${totalSec}s`;
}

/**
 * Task #273: recording cards are lightweight teasers. They show the AI
 * summary (already in `card.content`), duration, and a CTA into Past
 * Streams — never an embedded <video> player. The actual playback URL is
 * resolved in Past Streams via the proxy endpoint.
 */
function RecordingBody({
  metadata,
  hasContent,
  hostName,
  hostAvatarUrl,
}: {
  metadata?: Record<string, unknown> | null;
  hasContent: boolean;
  hostName?: string | null;
  hostAvatarUrl?: string | null;
}) {
  const [, setLocation] = useLocation();
  const durationMs = (metadata?.durationMs as number | undefined) ?? null;
  const durationLabel = formatRecordingDuration(durationMs);
  // Task #273: explicit thumbnail. Prefer the host avatar; fall back to
  // a stylized play-icon poster so the teaser always renders a visual
  // hook rather than just text + button. We never embed the recording
  // itself here — Past Streams owns playback.
  const initials = (hostName ?? "")
    .split(/\s+/)
    .map((s) => s[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();

  return (
    <div className="mt-4 bg-secondary/50 rounded-lg p-4 border border-border/50 space-y-3">
      <button
        type="button"
        onClick={() => setLocation("/app/past-streams")}
        className="relative w-full aspect-video rounded-lg overflow-hidden bg-gradient-to-br from-primary/20 via-secondary to-background flex items-center justify-center group"
        data-testid="feed-recording-thumbnail"
        aria-label="Watch recording in Past Streams"
      >
        {hostAvatarUrl ? (
          <img
            src={hostAvatarUrl}
            alt={hostName ?? "Host"}
            className="absolute inset-0 w-full h-full object-cover opacity-50"
          />
        ) : initials ? (
          <span className="text-4xl font-bold text-primary/40">{initials}</span>
        ) : null}
        <span className="absolute inset-0 bg-black/30" aria-hidden="true" />
        <span className="relative z-10 flex items-center justify-center w-14 h-14 rounded-full bg-primary text-primary-foreground shadow-lg group-hover:scale-110 transition-transform">
          <Video className="w-6 h-6" />
        </span>
        {durationLabel && (
          <span className="absolute bottom-2 right-2 z-10 px-2 py-0.5 rounded bg-black/70 text-white text-xs font-medium tabular-nums">
            {durationLabel}
          </span>
        )}
      </button>
      <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground uppercase tracking-wide">
        <Sparkles className="h-3.5 w-3.5" />
        <span>AI Summary</span>
      </div>
      {!hasContent && (
        <p className="text-sm text-muted-foreground italic">
          Summary is being generated. It will appear here shortly.
        </p>
      )}
      <Button
        size="sm"
        variant="default"
        className="w-full sm:w-auto"
        onClick={() => setLocation("/app/past-streams")}
        data-testid="feed-recording-watch-cta"
      >
        <Video className="w-4 h-4 mr-2" />
        Watch in Past Streams
      </Button>
    </div>
  );
}

function PollBody({ cardId, metadata, userVotedOption }: { cardId: string; metadata?: Record<string, unknown> | null; userVotedOption: number | null }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [votedIndex, setVotedIndex] = useState<number | null>(userVotedOption);
  const [isVoting, setIsVoting] = useState(false);
  const [localOptions, setLocalOptions] = useState<Array<{ label: string; votes: number }> | null>(null);

  if (!metadata) return null;
  const options = localOptions || (metadata.options as Array<{ label: string; votes: number }> | undefined);
  if (!options || options.length === 0) return null;

  const hasVoted = votedIndex !== null;
  const totalVotes = options.reduce((sum, opt) => sum + (opt.votes || 0), 0);

  const handleVote = async (optionIndex: number) => {
    if (hasVoted || isVoting) return;
    setIsVoting(true);

    try {
      const token = localStorage.getItem("lns_auth_token");
      const res = await fetch(`${getApiBaseUrl()}api/feed/cards/${cardId}/vote`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ optionIndex }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Vote failed");
      }

      const result = await res.json();
      setVotedIndex(optionIndex);
      if (result.data?.metadata?.options) {
        setLocalOptions(result.data.metadata.options);
      }
      queryClient.invalidateQueries({ queryKey: ["/api/feed"] });
    } catch (err: any) {
      toast({ variant: "destructive", title: "Error", description: err.message || "Could not submit vote." });
    } finally {
      setIsVoting(false);
    }
  };

  return (
    <div className="mt-4 space-y-2">
      <div className="flex items-center gap-2 text-sm font-medium text-foreground mb-3">
        <BarChart3 className="w-4 h-4 text-primary" />
        <span>Poll</span>
      </div>
      {options.map((opt, i) => {
        const pct = totalVotes > 0 ? Math.round((opt.votes / totalVotes) * 100) : 0;
        const isSelected = votedIndex === i;

        if (hasVoted) {
          return (
            <div key={`opt-${i}`} className={`relative rounded-md overflow-hidden border ${isSelected ? "border-primary" : "border-border/50"} bg-secondary/50`}>
              <div
                className={`absolute inset-y-0 left-0 transition-all ${isSelected ? "bg-primary/20" : "bg-primary/10"}`}
                style={{ width: `${pct}%` }}
              />
              <div className="relative px-3 py-2 flex justify-between items-center">
                <span className={`text-sm ${isSelected ? "font-medium" : ""}`}>
                  {isSelected && <CheckCircle2 className="w-3.5 h-3.5 inline mr-1.5 text-primary" />}
                  {opt.label}
                </span>
                <span className="text-xs font-medium text-muted-foreground">{pct}% ({opt.votes})</span>
              </div>
            </div>
          );
        }

        return (
          <button
            key={`opt-${i}`}
            onClick={() => handleVote(i)}
            disabled={isVoting}
            className="w-full text-left relative bg-secondary/50 rounded-md overflow-hidden border border-border/50 hover:border-primary/50 transition-colors disabled:opacity-50"
          >
            <div className="relative px-3 py-2 flex justify-between items-center">
              <span className="text-sm">{opt.label}</span>
              {isVoting && <Loader2 className="w-3 h-3 animate-spin text-muted-foreground" />}
            </div>
          </button>
        );
      })}
      <p className="text-xs text-muted-foreground mt-1">{totalVotes} total votes</p>
    </div>
  );
}
