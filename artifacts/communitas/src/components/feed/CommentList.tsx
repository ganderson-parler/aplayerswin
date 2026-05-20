import { useState } from "react";
import { formatDistanceToNow } from "date-fns";
import {
  useGetComments,
  useCreateComment,
  useUpdateComment,
  useDeleteComment,
} from "@workspace/api-client-react";
import type { Comment } from "@workspace/api-client-react";
import { MentionText } from "@/components/feed/MentionText";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Loader2, Send, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { useQueryClient } from "@tanstack/react-query";
import { assertArray } from "@/lib/api-shape";
import { useAuth } from "@/hooks/use-auth";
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
import { ContentSafetyMenu } from "@/components/safety/ContentSafetyMenu";

interface CommentListProps {
  cardId: string;
}

const COMMENT_EDIT_WINDOW_MS = 15 * 60 * 1000;

export function CommentList({ cardId }: CommentListProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [newComment, setNewComment] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [pendingDelete, setPendingDelete] = useState<Comment | null>(null);

  const { data: commentsData, isLoading } = useGetComments(cardId, undefined, {
    query: { queryKey: ["/api/feed/cards", cardId, "comments"] },
  });

  const createCommentMutation = useCreateComment();
  const updateCommentMutation = useUpdateComment();
  const deleteCommentMutation = useDeleteComment();

  const comments: Comment[] = assertArray<Comment>(commentsData?.data, `/api/feed/cards/${cardId}/comments`);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/feed/cards", cardId, "comments"] });
    queryClient.invalidateQueries({ queryKey: ["/api/feed"] });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newComment.trim()) return;

    createCommentMutation.mutate(
      { id: cardId, data: { content: newComment } },
      {
        onSuccess: () => {
          setNewComment("");
          invalidate();
        },
        onError: () => {
          toast({ variant: "destructive", title: "Error", description: "Could not post comment." });
        },
      }
    );
  };

  const startEdit = (comment: Comment) => {
    setEditingId(comment.id);
    setEditDraft(comment.content);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditDraft("");
  };

  const saveEdit = (comment: Comment) => {
    const next = editDraft.trim();
    if (!next || next === comment.content) {
      cancelEdit();
      return;
    }
    updateCommentMutation.mutate(
      { id: cardId, commentId: comment.id, data: { content: next } },
      {
        onSuccess: () => {
          cancelEdit();
          invalidate();
        },
        onError: async (err: unknown) => {
          // Surface the same friendly message that the create-comment path
          // shows when the word filter rejects content.
          let description = "Could not save edit.";
          if (err instanceof Error && err.message) {
            try {
              const body = JSON.parse(err.message) as { error?: string; message?: string };
              description = body.message || body.error || description;
            } catch {
              description = err.message;
            }
          }
          toast({ variant: "destructive", title: "Edit blocked", description });
        },
      },
    );
  };

  const confirmDelete = () => {
    if (!pendingDelete) return;
    const target = pendingDelete;
    deleteCommentMutation.mutate(
      { id: cardId, commentId: target.id },
      {
        onSuccess: () => {
          setPendingDelete(null);
          toast({ description: "Comment deleted." });
          invalidate();
        },
        onError: () => {
          toast({ variant: "destructive", title: "Could not delete", description: "Try again in a moment." });
        },
      },
    );
  };

  const getInitials = (comment: Comment) => {
    const author = comment.author;
    if (!author) return "?";
    if (author.firstName) return `${author.firstName[0]}${author.lastName?.[0] ?? ""}`.toUpperCase();
    return (author.email?.[0] ?? "?").toUpperCase();
  };

  const getAuthorName = (comment: Comment) => {
    const author = comment.author;
    if (!author) return "Unknown";
    if (author.firstName) return `${author.firstName} ${author.lastName ?? ""}`;
    return author.username ?? "Unknown";
  };

  const canEdit = (comment: Comment) => {
    if (comment.isDeleted) return false;
    const created = new Date(comment.createdAt).getTime();
    return Date.now() - created <= COMMENT_EDIT_WINDOW_MS;
  };

  return (
    <div className="border-t border-border bg-muted/30">
      <div className="px-5 py-4 space-y-4 max-h-64 overflow-y-auto">
        {isLoading ? (
          <div className="flex justify-center py-4">
            <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
          </div>
        ) : comments.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-2">No comments yet.</p>
        ) : (
          comments.map((comment) => {
            const isMine = user?.id === comment.author?.id;
            const isDeleted = !!comment.isDeleted;
            const isEditing = editingId === comment.id && !isDeleted;
            const showOwnerActions = isMine && !isDeleted;
            const showAdminDelete = !isMine && !isDeleted && isAdmin;
            const showSafetyItems = !isMine && !isDeleted;
            const showMenu = showOwnerActions || showAdminDelete || showSafetyItems;

            return (
              <div key={comment.id} className="flex gap-2.5 group" data-testid={`comment-row-${comment.id}`}>
                <Avatar className="w-7 h-7 shrink-0">
                  <AvatarFallback className="bg-primary/10 text-primary text-[10px]">
                    {getInitials(comment)}
                  </AvatarFallback>
                </Avatar>
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline gap-2">
                    <span className="text-xs font-medium">{getAuthorName(comment)}</span>
                    <span className="text-[10px] text-muted-foreground">
                      {formatDistanceToNow(new Date(comment.createdAt), { addSuffix: true })}
                    </span>
                    {comment.updatedAt && !isDeleted && (
                      <span
                        className="text-[10px] italic text-muted-foreground"
                        data-testid={`comment-edited-tag-${comment.id}`}
                      >
                        edited
                      </span>
                    )}
                  </div>

                  {isDeleted ? (
                    <p
                      className="text-sm italic text-muted-foreground mt-0.5"
                      data-testid={`comment-deleted-${comment.id}`}
                    >
                      Comment deleted
                    </p>
                  ) : isEditing ? (
                    <div className="mt-1 space-y-2">
                      <textarea
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        className="w-full text-sm bg-background border border-input rounded-md px-2 py-1 resize-none min-h-[36px] max-h-[120px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                        rows={2}
                        autoFocus
                        data-testid={`comment-edit-input-${comment.id}`}
                      />
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          onClick={() => saveEdit(comment)}
                          disabled={updateCommentMutation.isPending || !editDraft.trim()}
                          data-testid={`comment-edit-save-${comment.id}`}
                        >
                          {updateCommentMutation.isPending ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            "Save"
                          )}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={cancelEdit}
                          disabled={updateCommentMutation.isPending}
                          data-testid={`comment-edit-cancel-${comment.id}`}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-sm text-foreground/90 mt-0.5">
                      <MentionText text={comment.content} />
                    </p>
                  )}
                </div>

                {showMenu && !isEditing && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        className="p-1 rounded hover:bg-muted text-muted-foreground/70 hover:text-foreground transition-colors"
                        aria-label="Comment actions"
                        data-testid={`button-comment-menu-${comment.id}`}
                      >
                        <MoreHorizontal className="w-3.5 h-3.5 text-muted-foreground" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {showOwnerActions && canEdit(comment) && (
                        <DropdownMenuItem
                          onSelect={(e) => { e.preventDefault(); startEdit(comment); }}
                          data-testid={`menu-edit-comment-${comment.id}`}
                        >
                          <Pencil className="mr-2 h-4 w-4" />
                          Edit
                        </DropdownMenuItem>
                      )}
                      {showOwnerActions && (
                        <DropdownMenuItem
                          onSelect={(e) => { e.preventDefault(); setPendingDelete(comment); }}
                          className="text-destructive focus:text-destructive"
                          data-testid={`menu-delete-comment-${comment.id}`}
                        >
                          <Trash2 className="mr-2 h-4 w-4" />
                          Delete
                        </DropdownMenuItem>
                      )}
                      {showSafetyItems && (
                        <ContentSafetyMenu
                          targetType="comment"
                          targetId={String(comment.id)}
                          targetLabel="this comment"
                          authorId={comment.author?.id ?? null}
                          authorName={getAuthorName(comment)}
                          invalidateKey={["/api/feed/cards", cardId, "comments"]}
                        />
                      )}
                      {showAdminDelete && (
                        <>
                          {showSafetyItems && <DropdownMenuSeparator />}
                          <DropdownMenuItem
                            onSelect={(e) => { e.preventDefault(); setPendingDelete(comment); }}
                            className="text-destructive focus:text-destructive"
                            data-testid={`menu-admin-delete-comment-${comment.id}`}
                          >
                            <Trash2 className="mr-2 h-4 w-4" />
                            Delete (admin)
                          </DropdownMenuItem>
                        </>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            );
          })
        )}
      </div>

      <form onSubmit={handleSubmit} className="px-5 py-3 border-t border-border flex gap-2 items-center" data-lpignore="true">
        <textarea
          value={newComment}
          onChange={(e) => setNewComment(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSubmit(e); } }}
          placeholder="Write a comment... Use @username to mention"
          className="flex-1 text-sm bg-background border border-input rounded-md px-3 py-2 resize-none min-h-[36px] max-h-[100px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring placeholder:text-muted-foreground"
          rows={1}
          autoComplete="off"
        />
        <Button
          type="submit"
          size="sm"
          variant="ghost"
          disabled={!newComment.trim() || createCommentMutation.isPending}
          className="shrink-0"
        >
          {createCommentMutation.isPending ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Send className="w-4 h-4" />
          )}
        </Button>
      </form>

      <AlertDialog open={!!pendingDelete} onOpenChange={(open) => !open && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this comment?</AlertDialogTitle>
            <AlertDialogDescription>
              The comment will be replaced with a "Comment deleted" placeholder. Replies stay visible. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteCommentMutation.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDelete}
              disabled={deleteCommentMutation.isPending}
              data-testid="confirm-delete-comment"
            >
              {deleteCommentMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
