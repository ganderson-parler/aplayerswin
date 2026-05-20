import { useState, useCallback, useEffect } from "react";
import { assertArray } from "@/lib/api-shape";
import { 
  useGetFeed, 
  useUpdateCardStatus, 
  useDeleteCard,
  useGetFeedStats,
  useCreateCard,
  useListTopics,
} from "@workspace/api-client-react";
import type { Card } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { 
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow 
} from "@/components/ui/table";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator
} from "@/components/ui/dropdown-menu";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDistanceToNow } from "date-fns";
import { 
  MoreVertical, FileText, Loader2, CheckCircle2, 
  XCircle, Clock, Trash2, Eye, Plus, DollarSign, ShoppingCart,
  Package, ChevronDown
} from "lucide-react";
import { ImageUploader } from "@/components/upload/ImageUploader";

const PAGE_SIZE = 50;

function CreateProductDialog({ onSuccess }: { onSuccess: () => void }) {
  const [open, setOpen] = useState(false);
  const { toast } = useToast();
  const createCardMutation = useCreateCard();
  const { data: topicsData } = useListTopics(undefined, {
    query: { queryKey: ["/api/feed/topics"] }
  });
  const topics = assertArray<any>(topicsData?.data, "/topics");

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [price, setPrice] = useState("");
  const [inventory, setInventory] = useState("");
  const [stripePriceId, setStripePriceId] = useState("");
  const [topicId, setTopicId] = useState("");
  const [visibility, setVisibility] = useState<"public" | "members" | "paid" | "private">("members");
  const [status, setStatus] = useState<"draft" | "published">("draft");
  const [mediaUrls, setMediaUrls] = useState<string[]>([]);

  const resetForm = () => {
    setTitle("");
    setDescription("");
    setPrice("");
    setInventory("");
    setStripePriceId("");
    setTopicId("");
    setVisibility("members");
    setStatus("draft");
    setMediaUrls([]);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!topicId || !title || !price) return;

    const priceInCents = Math.round(parseFloat(price) * 100);
    if (isNaN(priceInCents) || priceInCents < 1) {
      toast({ variant: "destructive", title: "Invalid price", description: "Price must be at least $0.01" });
      return;
    }

    const metadata: Record<string, unknown> = {
      price: priceInCents,
      purchaseCount: 0,
    };
    if (inventory.trim()) {
      const inv = parseInt(inventory);
      if (!isNaN(inv) && inv >= 0) metadata.inventory = inv;
    } else {
      metadata.inventory = null;
    }
    if (stripePriceId.trim()) metadata.stripePriceId = stripePriceId.trim();

    createCardMutation.mutate(
      {
        data: {
          topicId,
          type: "product" as const,
          title,
          content: description || undefined,
          visibility,
          status,
          metadata,
          mediaUrls: mediaUrls.length > 0 ? mediaUrls : undefined,
        },
      },
      {
        onSuccess: () => {
          toast({ description: "Product card created successfully." });
          resetForm();
          setOpen(false);
          onSuccess();
        },
        onError: (err: Error) => {
          toast({ variant: "destructive", title: "Error", description: err.message || "Failed to create product." });
        },
      }
    );
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="gap-2">
          <Plus className="w-4 h-4" />
          Create Product
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShoppingCart className="w-5 h-5" />
            Create Product Card
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="product-title">Title</Label>
            <Input id="product-title" value={title} onChange={e => setTitle(e.target.value)} placeholder="Product name" required />
          </div>

          <div className="space-y-2">
            <Label htmlFor="product-description">Description</Label>
            <Textarea id="product-description" value={description} onChange={e => setDescription(e.target.value)} placeholder="Product description" rows={3} />
          </div>

          <div className="space-y-2">
            <Label>Product Image</Label>
            <ImageUploader
              compact
              onUploadComplete={(result) => setMediaUrls([result.url])}
              onRemove={() => setMediaUrls([])}
              existingUrl={mediaUrls[0]}
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="product-price">Price (USD)</Label>
              <div className="relative">
                <DollarSign className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input id="product-price" type="number" step="0.01" min="0.01" value={price} onChange={e => setPrice(e.target.value)} placeholder="9.99" className="pl-8" required />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="product-inventory">Inventory</Label>
              <Input id="product-inventory" type="number" min="0" value={inventory} onChange={e => setInventory(e.target.value)} placeholder="Unlimited" />
              <p className="text-xs text-muted-foreground">Leave empty for unlimited</p>
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="product-stripe-price">Stripe Price ID (optional)</Label>
            <Input id="product-stripe-price" value={stripePriceId} onChange={e => setStripePriceId(e.target.value)} placeholder="price_..." />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Topic</Label>
              <Select value={topicId} onValueChange={setTopicId}>
                <SelectTrigger>
                  <SelectValue placeholder="Select topic" />
                </SelectTrigger>
                <SelectContent>
                  {topics.map((t) => (
                    <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Visibility</Label>
              <Select value={visibility} onValueChange={(v) => setVisibility(v as typeof visibility)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="public">Public</SelectItem>
                  <SelectItem value="members">Members</SelectItem>
                  <SelectItem value="paid">Paid</SelectItem>
                  <SelectItem value="private">Private</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-2">
            <Label>Status</Label>
            <Select value={status} onValueChange={(v) => setStatus(v as typeof status)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="draft">Draft</SelectItem>
                <SelectItem value="published">Published</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={createCardMutation.isPending}>
              {createCardMutation.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}
              Create Product
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function AdminContentPage() {
  const [statusFilter, setStatusFilter] = useState<string>("published");
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [accumulatedCards, setAccumulatedCards] = useState<Card[]>([]);
  const [persistentHasMore, setPersistentHasMore] = useState(false);
  const [persistentNextCursor, setPersistentNextCursor] = useState<string | null>(null);

  const handleTabChange = useCallback((newStatus: string) => {
    setStatusFilter(newStatus);
    setAccumulatedCards([]);
    setCursor(undefined);
    setPersistentHasMore(false);
    setPersistentNextCursor(null);
  }, []);

  const { data: statsData } = useGetFeedStats({
    query: { queryKey: ["/api/feed/stats"] }
  });
  
  const { data: feedData, isLoading, isFetching } = useGetFeed(
    { status: statusFilter, limit: PAGE_SIZE, cursor },
    {
      query: { queryKey: ["/api/feed", statusFilter, cursor] }
    }
  );

  const updateStatusMutation = useUpdateCardStatus();
  const deleteCardMutation = useDeleteCard();

  const result = feedData;
  const currentPageData = assertArray<Card>(result?.data, "/feed");
  const stats = statsData?.data;

  useEffect(() => {
    if (isLoading || isFetching) return;
    setPersistentHasMore(result?.hasMore ?? false);
    setPersistentNextCursor(result?.nextCursor ?? null);
    if (currentPageData.length > 0) {
      if (cursor) {
        setAccumulatedCards(prev => {
          const existingIds = new Set(prev.map(c => c.id));
          const newCards = currentPageData.filter(c => !existingIds.has(c.id));
          return [...prev, ...newCards];
        });
      } else {
        setAccumulatedCards(currentPageData);
      }
    } else if (!cursor) {
      setAccumulatedCards([]);
    }
  }, [currentPageData, isLoading, isFetching, cursor, result?.hasMore, result?.nextCursor]);

  const cards: Card[] = accumulatedCards.length > 0
    ? accumulatedCards
    : (!cursor ? currentPageData : []);

  const isLoadingMore = cursor !== undefined && isFetching;

  const handleLoadMore = useCallback(() => {
    if (persistentNextCursor && !isFetching) {
      setCursor(persistentNextCursor);
    }
  }, [persistentNextCursor, isFetching]);

  const handleRefresh = () => {
    setAccumulatedCards([]);
    setCursor(undefined);
    setPersistentHasMore(false);
    setPersistentNextCursor(null);
    queryClient.invalidateQueries({ queryKey: ["/api/feed"] });
    queryClient.invalidateQueries({ queryKey: ["/api/feed/stats"] });
  };

  const handleStatusUpdate = (id: string, newStatus: "draft" | "processing" | "published" | "rejected" | "deleted") => {
    updateStatusMutation.mutate(
      { id, data: { status: newStatus } },
      {
        onSuccess: () => {
          toast({ description: `Content status updated to ${newStatus}.` });
          handleRefresh();
        },
        onError: (err: Error) => {
          toast({ variant: "destructive", title: "Error", description: err.message || "Failed to update status." });
        }
      }
    );
  };

  const handleDelete = (id: string) => {
    if (!confirm("Are you sure you want to permanently delete this content?")) return;
    
    deleteCardMutation.mutate(
      { id },
      {
        onSuccess: () => {
          toast({ description: "Content deleted successfully." });
          handleRefresh();
        },
        onError: (err: Error) => {
          toast({ variant: "destructive", title: "Error", description: err.message || "Failed to delete content." });
        }
      }
    );
  };

  const getStatusBadge = (status: string) => {
    switch(status) {
      case "published": return <Badge className="bg-green-100 text-green-700 border-green-200 hover:bg-green-200">Published</Badge>;
      case "draft": return <Badge variant="secondary">Draft</Badge>;
      case "processing": return <Badge className="bg-yellow-100 text-yellow-700 border-yellow-200 hover:bg-yellow-200">Pending Review</Badge>;
      case "rejected": return <Badge className="bg-red-100 text-red-700 border-red-200 hover:bg-red-200">Rejected</Badge>;
      default: return <Badge variant="outline">{status}</Badge>;
    }
  };

  const getProductInfo = (card: { type: string; metadata?: Record<string, unknown> | null }) => {
    if (card.type !== "product" || !card.metadata) return null;
    const meta = card.metadata;
    return {
      price: typeof meta.price === "number" ? meta.price : 0,
      inventory: meta.inventory as number | null | undefined,
      purchaseCount: (meta.purchaseCount as number) || 0,
    };
  };

  const isInitialLoad = isLoading && !cursor;

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      <header className="flex flex-col md:flex-row justify-between items-start md:items-end gap-4">
        <div>
          <h1 className="text-3xl font-serif font-bold text-foreground mb-2">Community Content</h1>
          <p className="text-muted-foreground">Review, publish, and manage community posts.</p>
        </div>
        <CreateProductDialog onSuccess={handleRefresh} />
      </header>

      {stats && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="bg-card border border-border rounded-xl p-4 flex items-center justify-between shadow-sm">
            <div>
              <p className="text-muted-foreground text-xs uppercase tracking-wider mb-1">Total</p>
              <p className="text-2xl font-bold text-foreground">{stats.totalCards}</p>
            </div>
            <FileText className="w-8 h-8 text-muted-foreground/30" />
          </div>
          <div className="bg-card border border-border rounded-xl p-4 flex items-center justify-between shadow-sm">
            <div>
              <p className="text-muted-foreground text-xs uppercase tracking-wider mb-1">Published</p>
              <p className="text-2xl font-bold text-green-600">{stats.totalPublished}</p>
            </div>
            <CheckCircle2 className="w-8 h-8 text-green-500/20" />
          </div>
          <div className="bg-card border border-border rounded-xl p-4 flex items-center justify-between shadow-sm">
            <div>
              <p className="text-muted-foreground text-xs uppercase tracking-wider mb-1">Drafts</p>
              <p className="text-2xl font-bold text-muted-foreground">{stats.totalDrafts}</p>
            </div>
            <Clock className="w-8 h-8 text-muted-foreground/20" />
          </div>
          <div className="bg-card border border-border rounded-xl p-4 flex items-center justify-between shadow-sm">
            <div>
              <p className="text-muted-foreground text-xs uppercase tracking-wider mb-1">Comments</p>
              <p className="text-2xl font-bold text-primary">{stats.totalComments}</p>
            </div>
            <Eye className="w-8 h-8 text-primary/20" />
          </div>
        </div>
      )}

      <div className="bg-card border border-border rounded-xl shadow-sm overflow-hidden flex flex-col">
        <div className="p-4 border-b border-border bg-muted/50">
          <Tabs value={statusFilter} onValueChange={handleTabChange} className="w-full sm:w-auto">
            <TabsList>
              <TabsTrigger value="published">Published</TabsTrigger>
              <TabsTrigger value="processing">Needs Review</TabsTrigger>
              <TabsTrigger value="draft">Drafts</TabsTrigger>
              <TabsTrigger value="rejected">Rejected</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        <div className="overflow-x-auto">
          <Table>
            <TableHeader className="bg-muted/50">
              <TableRow className="hover:bg-transparent">
                <TableHead>Content</TableHead>
                <TableHead>Author</TableHead>
                <TableHead>Topic</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Date</TableHead>
                <TableHead className="w-[50px]"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isInitialLoad ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={6} className="h-32 text-center">
                    <Loader2 className="w-6 h-6 animate-spin text-primary mx-auto" />
                  </TableCell>
                </TableRow>
              ) : cards.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={6} className="h-32 text-center text-muted-foreground">
                    No {statusFilter} content found.
                  </TableCell>
                </TableRow>
              ) : (
                cards.map(card => {
                  const productInfo = getProductInfo(card);
                  return (
                    <TableRow key={card.id} className="hover:bg-muted/50 transition-colors">
                      <TableCell className="max-w-[200px] lg:max-w-[400px]">
                        <div className="truncate text-foreground font-medium">
                          {card.title || card.content?.substring(0, 50) + "..." || "Untitled"}
                        </div>
                        <div className="truncate text-xs text-muted-foreground mt-1 flex items-center gap-2">
                          <span>{card.type.toUpperCase()} {"\u2022"} {card.visibility}</span>
                          {productInfo && (
                            <span className="inline-flex items-center gap-1 text-primary">
                              <DollarSign className="w-3 h-3" />
                              {(productInfo.price / 100).toFixed(2)}
                              {" \u2022 "}
                              {productInfo.purchaseCount} sold
                              {productInfo.inventory !== null && productInfo.inventory !== undefined && (
                                <> {"\u2022"} {productInfo.inventory} left</>
                              )}
                            </span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-sm text-foreground">
                        {card.author?.firstName ? `${card.author.firstName} ${card.author.lastName || ''}` : card.author?.username || 'Unknown'}
                      </TableCell>
                      <TableCell className="text-sm text-foreground">
                        {card.topicName || 'General'}
                      </TableCell>
                      <TableCell>
                        {getStatusBadge(card.status)}
                      </TableCell>
                      <TableCell className="text-right text-sm text-muted-foreground">
                        {formatDistanceToNow(new Date(card.createdAt), { addSuffix: true })}
                      </TableCell>
                      <TableCell>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" className="h-8 w-8">
                              <MoreVertical className="w-4 h-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-48">
                            
                            {card.status !== 'published' && (
                              <DropdownMenuItem onClick={() => handleStatusUpdate(card.id, 'published')} className="cursor-pointer text-green-600 focus:text-green-600">
                                <CheckCircle2 className="w-4 h-4 mr-2" /> Approve & Publish
                              </DropdownMenuItem>
                            )}
                            
                            {card.status === 'published' && (
                              <DropdownMenuItem onClick={() => handleStatusUpdate(card.id, 'draft')} className="cursor-pointer text-yellow-600 focus:text-yellow-600">
                                <Clock className="w-4 h-4 mr-2" /> Unpublish to Draft
                              </DropdownMenuItem>
                            )}

                            {card.status !== 'rejected' && card.status !== 'published' && (
                              <DropdownMenuItem onClick={() => handleStatusUpdate(card.id, 'rejected')} className="cursor-pointer text-red-600 focus:text-red-600">
                                <XCircle className="w-4 h-4 mr-2" /> Reject
                              </DropdownMenuItem>
                            )}

                            <DropdownMenuSeparator />
                            
                            <DropdownMenuItem onClick={() => handleDelete(card.id)} className="text-destructive focus:text-destructive cursor-pointer">
                              <Trash2 className="w-4 h-4 mr-2" /> Delete Permanently
                            </DropdownMenuItem>

                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      {!isInitialLoad && (
        <div className="flex items-center justify-between">
          <p className="text-sm text-muted-foreground">
            Showing {cards.length} item{cards.length !== 1 ? 's' : ''}
            {persistentHasMore ? '+' : ''}
          </p>
          {persistentHasMore && (
            <Button
              variant="outline"
              onClick={handleLoadMore}
              disabled={isLoadingMore}
              className="gap-2"
            >
              {isLoadingMore ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
              Load More
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
