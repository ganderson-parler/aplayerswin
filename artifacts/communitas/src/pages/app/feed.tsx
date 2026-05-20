import { useListTopics, getFeed } from "@workspace/api-client-react";
import type { GetFeedParams } from "@workspace/api-client-react";
import { ContentCard } from "@/components/feed/ContentCard";
import { CreatePostForm } from "@/components/feed/CreatePostForm";
import { useState, useEffect, useRef } from "react";
import { Loader2, Radio, AlertCircle, Sparkles } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { streamingApi } from "@/lib/streaming-api";
import { useLocation, useSearch } from "wouter";
import { Button } from "@/components/ui/button";
import { useQueryClient, useInfiniteQuery } from "@tanstack/react-query";
import { assertArray } from "@/lib/api-shape";

interface LiveStatusData {
  isLive: boolean;
  session?: { hostName?: string; viewerCount?: number } | null;
}

function LiveBanner() {
  const [liveStatus, setLiveStatus] = useState<LiveStatusData | null>(null);
  const [, setLocation] = useLocation();
  const wasLiveRef = useRef(false);
  const queryClient = useQueryClient();

  useEffect(() => {
    const poll = () => {
      streamingApi.getStatus().then((status: LiveStatusData) => {
        if (wasLiveRef.current && !status.isLive) {
          queryClient.invalidateQueries({ queryKey: ["/api/feed"] });
        }
        wasLiveRef.current = status.isLive;
        setLiveStatus(status);
      }).catch(() => {});
    };
    poll();
    const interval = setInterval(poll, 5000);
    return () => clearInterval(interval);
  }, [queryClient]);

  if (!liveStatus?.isLive) return null;

  return (
    <div className="mb-4 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 rounded-xl p-4 flex items-center gap-3">
      <div className="w-3 h-3 bg-red-500 rounded-full animate-pulse" />
      <Radio className="w-5 h-5 text-red-500" />
      <div className="flex-1">
        <p className="font-medium text-foreground">
          {liveStatus.session?.hostName || "Someone"} is streaming live!
        </p>
        <p className="text-sm text-muted-foreground">
          {liveStatus.session?.viewerCount || 0} watching
        </p>
      </div>
      <Button size="sm" onClick={() => setLocation("/app/stream")}>
        Join Stream
      </Button>
    </div>
  );
}

export default function AppFeed() {
  const [activeTopic, setActiveTopic] = useState<string | undefined>(undefined);
  const search = useSearch();
  const [, setLocation] = useLocation();
  const highlightedPostId = new URLSearchParams(search).get("post");
  const handledPostRef = useRef<string | null>(null);

  const { data: topicsData } = useListTopics();
  const topics = assertArray<any>((topicsData as any)?.data, "/api/feed/topics");

  // Cursor-based infinite query: each page fetches the next cursor from the previous response
  const {
    data: feedPages,
    isLoading,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
    isError,
    refetch,
  } = useInfiniteQuery({
    queryKey: ["/api/feed", activeTopic],
    queryFn: async ({ pageParam }: { pageParam: string | undefined }) => {
      const params: GetFeedParams = { topicId: activeTopic };
      if (pageParam) params.cursor = pageParam;
      return getFeed(params);
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => {
      if (lastPage.hasMore && lastPage.nextCursor) return lastPage.nextCursor;
      return undefined;
    },
    staleTime: 5 * 60 * 1000,
    gcTime: 30 * 60 * 1000,
  });

  // Flatten all pages into a single array of cards
  const cards = feedPages?.pages.flatMap((page) => assertArray(page?.data, "/feed")) ?? [];

  useEffect(() => {
    if (!highlightedPostId || highlightedPostId === handledPostRef.current || isLoading || cards.length === 0) return;
    const el = document.getElementById(`post-${highlightedPostId}`);
    if (!el) return;
    handledPostRef.current = highlightedPostId;
    let timer: ReturnType<typeof setTimeout>;
    requestAnimationFrame(() => {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.style.boxShadow = "0 0 0 3px hsl(0, 85%, 50%)";
      el.style.transition = "box-shadow 0.3s ease";
      timer = setTimeout(() => {
        el.style.boxShadow = "";
        setLocation("/app", { replace: true });
      }, 3000);
    });
    return () => clearTimeout(timer);
  }, [highlightedPostId, isLoading, cards.length, setLocation]);

  return (
    <div className="max-w-3xl mx-auto">
      <LiveBanner />

      {topics.length > 0 && (
        <div className="flex overflow-x-auto pb-4 mb-4 gap-2 scrollbar-none border-b border-border">
          <button
            onClick={() => setActiveTopic(undefined)}
            className={`whitespace-nowrap px-4 py-2 rounded-full text-sm font-medium transition-colors ${
              activeTopic === undefined
                ? "bg-foreground text-background"
                : "bg-muted text-muted-foreground hover:bg-secondary hover:text-foreground"
            }`}
          >
            All Updates
          </button>
          {topics.map((topic: any) => (
            <button
              key={topic.id}
              onClick={() => setActiveTopic(topic.id)}
              className={`whitespace-nowrap px-4 py-2 rounded-full text-sm font-medium transition-colors ${
                activeTopic === topic.id
                  ? "bg-foreground text-background"
                  : "bg-muted text-muted-foreground hover:bg-secondary hover:text-foreground"
              }`}
            >
              {topic.name}
            </button>
          ))}
        </div>
      )}

      <CreatePostForm activeTopic={activeTopic} topics={topics} />

      <div className="space-y-2">
        {isLoading ? (
          <div className="flex justify-center p-12">
            <Loader2 className="w-8 h-8 animate-spin text-primary/50" />
          </div>
        ) : isError && cards.length === 0 ? (
          <div className="bg-card border border-destructive/30 rounded-xl p-12 text-center flex flex-col items-center">
            <AlertCircle className="w-8 h-8 text-destructive mb-3" />
            <h3 className="text-lg font-medium text-foreground mb-2">Unable to load feed</h3>
            <p className="text-muted-foreground max-w-sm mb-4">
              Something went wrong while fetching the feed. Please try again.
            </p>
            <Button variant="outline" onClick={() => refetch()}>
              Retry
            </Button>
          </div>
        ) : cards.length > 0 ? (
          <>
            {cards.map((card: any) => (
              <ContentCard key={card.id} card={card} />
            ))}

            {/* Load more button — shown when the API signals more pages exist */}
            {hasNextPage && (
              <div className="flex flex-col items-center gap-2 py-6">
                {isError && cards.length > 0 ? (
                  <div className="flex items-center gap-2 text-sm text-destructive mb-2">
                    <AlertCircle className="w-4 h-4" />
                    <span>Failed to load more posts.</span>
                  </div>
                ) : null}
                <Button
                  variant="outline"
                  onClick={() => fetchNextPage()}
                  disabled={isFetchingNextPage}
                  className="min-w-[160px]"
                >
                  {isFetchingNextPage ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin mr-2" />
                      Loading…
                    </>
                  ) : (
                    "Load more"
                  )}
                </Button>
              </div>
            )}
          </>
        ) : (
          <EmptyState
            icon={Sparkles}
            title="It's quiet here…"
            description="Be the first to share something with the brotherhood."
          />
        )}
      </div>
    </div>
  );
}
