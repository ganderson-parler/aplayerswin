import React, { useState, useEffect } from "react";
import { assertArray } from "@/lib/api-shape";
import {
  useListTopics,
  useCreateTopic,
  useUpdateTopic,
  useDeleteTopic,
  useListRoles,
  useReorderTopics,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useToast } from "@/hooks/use-toast";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  Hash, Plus, MoreVertical, Loader2, Trash2, Edit, X, Users, GripVertical,
} from "lucide-react";
import { formatDistanceToNow } from "date-fns";

const topicSchema = z.object({
  name: z.string().min(1, "Name is required"),
  description: z.string().optional(),
  type: z.enum(["general", "course", "group", "channel"]).default("general"),
});

type TopicFormValues = z.infer<typeof topicSchema>;

export default function AdminTopicsPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [editingTopic, setEditingTopic] = useState<any | null>(null);
  const [createPostingRoleIds, setCreatePostingRoleIds] = useState<number[]>([]);
  const [editPostingRoleIds, setEditPostingRoleIds] = useState<number[]>([]);

  const { data: topicsData, isLoading } = useListTopics(undefined, {
    query: { queryKey: ["/api/feed/topics"] },
  });

  const { data: rolesData } = useListRoles();
  const allRoles = assertArray<any>(rolesData?.data, "/api/roles");

  const createMutation = useCreateTopic();
  const updateMutation = useUpdateTopic();
  const deleteMutation = useDeleteTopic();
  const reorderMutation = useReorderTopics();

  const [orderedTopics, setOrderedTopics] = useState<any[]>([]);

  useEffect(() => {
    if (topicsData?.data) {
      setOrderedTopics(topicsData.data);
    }
  }, [topicsData]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const oldIndex = orderedTopics.findIndex((t) => t.id === active.id);
    const newIndex = orderedTopics.findIndex((t) => t.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;

    const previous = orderedTopics;
    const next = arrayMove(orderedTopics, oldIndex, newIndex);
    setOrderedTopics(next);

    reorderMutation.mutate(
      { data: { topicIds: next.map((t) => t.id) } },
      {
        onSuccess: () => {
          toast({ description: "Topic order saved." });
          queryClient.invalidateQueries({ queryKey: ["/api/feed/topics"] });
        },
        onError: (err: any) => {
          setOrderedTopics(previous);
          toast({ variant: "destructive", title: "Error", description: err.message || "Failed to reorder topics." });
        },
      },
    );
  };

  const createForm = useForm<TopicFormValues>({
    resolver: zodResolver(topicSchema),
    defaultValues: { name: "", description: "", type: "general" },
  });

  const editForm = useForm<TopicFormValues>({
    resolver: zodResolver(topicSchema),
    defaultValues: { name: "", description: "", type: "general" },
  });

  const handleCreate = (values: TopicFormValues) => {
    createMutation.mutate(
      { data: { ...values, postingRoleIds: createPostingRoleIds } },
      {
        onSuccess: () => {
          toast({ description: "Topic created successfully." });
          setIsCreateOpen(false);
          createForm.reset();
          setCreatePostingRoleIds([]);
          queryClient.invalidateQueries({ queryKey: ["/api/feed/topics"] });
        },
        onError: (err: any) => {
          toast({ variant: "destructive", title: "Error", description: err.message || "Failed to create topic." });
        },
      }
    );
  };

  const handleEdit = (values: TopicFormValues) => {
    if (!editingTopic) return;
    updateMutation.mutate(
      { id: editingTopic.id, data: { name: values.name, description: values.description, postingRoleIds: editPostingRoleIds } },
      {
        onSuccess: () => {
          toast({ description: "Topic updated successfully." });
          setEditingTopic(null);
          queryClient.invalidateQueries({ queryKey: ["/api/feed/topics"] });
        },
        onError: (err: any) => {
          toast({ variant: "destructive", title: "Error", description: err.message || "Failed to update topic." });
        },
      }
    );
  };

  const handleDelete = (id: string) => {
    if (!confirm("Are you sure you want to delete this topic? Posts in this topic will become unlinked.")) return;

    deleteMutation.mutate(
      { id },
      {
        onSuccess: () => {
          toast({ description: "Topic deleted successfully." });
          queryClient.invalidateQueries({ queryKey: ["/api/feed/topics"] });
        },
        onError: (err: any) => {
          toast({ variant: "destructive", title: "Error", description: err.message || "Failed to delete topic." });
        },
      }
    );
  };

  const openEdit = (topic: any) => {
    setEditingTopic(topic);
    editForm.reset({
      name: topic.name,
      description: topic.description || "",
      type: topic.type || "general",
    });
    setEditPostingRoleIds(topic.postingRoleIds || []);
  };

  const topics = orderedTopics;

  const getTypeBadge = (type: string) => {
    switch (type) {
      case "general": return <Badge variant="outline" className="capitalize font-normal">General</Badge>;
      case "course": return <Badge className="bg-blue-100 text-blue-700 border-blue-200 font-normal">Course</Badge>;
      case "group": return <Badge className="bg-purple-100 text-purple-700 border-purple-200 font-normal">Group</Badge>;
      case "channel": return <Badge className="bg-green-100 text-green-700 border-green-200 font-normal">Channel</Badge>;
      default: return <Badge variant="outline" className="capitalize font-normal">{type}</Badge>;
    }
  };

  const RolePicker = ({ selectedIds, onChange }: { selectedIds: number[]; onChange: (ids: number[]) => void }) => (
    <div>
      <label className="text-sm font-medium flex items-center gap-1.5 mb-2">
        <Users className="w-3.5 h-3.5" />
        Who can post
      </label>
      <p className="text-xs text-muted-foreground mb-2">
        {selectedIds.length === 0 ? "Everyone can post in this topic." : "Only selected roles (and admins) can post."}
      </p>
      {selectedIds.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-2">
          {selectedIds.map(id => {
            const role = allRoles.find(r => r.id === id);
            if (!role) return null;
            return (
              <Badge
                key={id}
                variant="secondary"
                className="gap-1 pr-1 cursor-pointer hover:bg-destructive/20"
                onClick={() => onChange(selectedIds.filter(rid => rid !== id))}
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: role.color || "#6b7280" }}
                />
                {role.name}
                <X className="w-3 h-3 ml-0.5" />
              </Badge>
            );
          })}
        </div>
      )}
      <div className="flex flex-wrap gap-1.5">
        {allRoles
          .filter(r => !selectedIds.includes(r.id))
          .map(role => (
            <Badge
              key={role.id}
              variant="outline"
              className="gap-1 cursor-pointer hover:bg-accent"
              onClick={() => onChange([...selectedIds, role.id])}
            >
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: role.color || "#6b7280" }}
              />
              {role.name}
            </Badge>
          ))}
      </div>
    </div>
  );

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      <header className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <h1 className="text-3xl font-serif font-bold text-foreground mb-2">Topics & Channels</h1>
          <p className="text-muted-foreground">Organize your community feed into topics, channels, and groups.</p>
        </div>

        <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
          <DialogTrigger asChild>
            <Button className="gap-2">
              <Plus className="w-4 h-4" /> Create Topic
            </Button>
          </DialogTrigger>
          <DialogContent className="sm:max-w-[425px]">
            <DialogHeader>
              <DialogTitle className="font-serif text-xl">Create New Topic</DialogTitle>
              <DialogDescription>
                Add a new topic or channel for organizing community content.
              </DialogDescription>
            </DialogHeader>
            <Form {...createForm}>
              <form onSubmit={createForm.handleSubmit(handleCreate)} className="space-y-4 py-4">
                <FormField
                  control={createForm.control}
                  name="name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Topic Name</FormLabel>
                      <FormControl>
                        <Input placeholder="e.g. Announcements" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={createForm.control}
                  name="description"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Description</FormLabel>
                      <FormControl>
                        <Textarea placeholder="What is this topic about?" rows={3} {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={createForm.control}
                  name="type"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Type</FormLabel>
                      <Select onValueChange={field.onChange} defaultValue={field.value}>
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue placeholder="Select type" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="general">General</SelectItem>
                          <SelectItem value="channel">Channel</SelectItem>
                          <SelectItem value="group">Group</SelectItem>
                          <SelectItem value="course">Course</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <RolePicker selectedIds={createPostingRoleIds} onChange={setCreatePostingRoleIds} />

                <DialogFooter className="pt-4">
                  <Button type="button" variant="ghost" onClick={() => setIsCreateOpen(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" disabled={createMutation.isPending}>
                    {createMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                    Create Topic
                  </Button>
                </DialogFooter>
              </form>
            </Form>
          </DialogContent>
        </Dialog>
      </header>

      {/* Edit Dialog */}
      <Dialog open={!!editingTopic} onOpenChange={(open) => !open && setEditingTopic(null)}>
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle className="font-serif text-xl">Edit Topic</DialogTitle>
            <DialogDescription>
              Update the topic name, description, or posting permissions.
            </DialogDescription>
          </DialogHeader>
          <Form {...editForm}>
            <form onSubmit={editForm.handleSubmit(handleEdit)} className="space-y-4 py-4">
              <FormField
                control={editForm.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Topic Name</FormLabel>
                    <FormControl>
                      <Input {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={editForm.control}
                name="description"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Description</FormLabel>
                    <FormControl>
                      <Textarea rows={3} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <RolePicker selectedIds={editPostingRoleIds} onChange={setEditPostingRoleIds} />

              <DialogFooter className="pt-4">
                <Button type="button" variant="ghost" onClick={() => setEditingTopic(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={updateMutation.isPending}>
                  {updateMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                  Save Changes
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      <div className="bg-card border border-border rounded-xl overflow-hidden shadow-sm">
        <Table>
          <TableHeader className="bg-muted/50">
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-[40px]"></TableHead>
              <TableHead className="font-medium">Topic</TableHead>
              <TableHead className="font-medium">Type</TableHead>
              <TableHead className="font-medium">Posting</TableHead>
              <TableHead className="font-medium text-right">Members</TableHead>
              <TableHead className="font-medium text-right">Created</TableHead>
              <TableHead className="w-[50px]"></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={7} className="h-32 text-center">
                  <Loader2 className="w-6 h-6 animate-spin text-primary mx-auto" />
                </TableCell>
              </TableRow>
            ) : topics.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={7} className="h-32 text-center text-muted-foreground">
                  No topics yet. Create your first topic to organize the feed.
                </TableCell>
              </TableRow>
            ) : (
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragEnd={reorderMutation.isPending ? undefined : handleDragEnd}
              >
                <SortableContext items={topics.map((t: any) => t.id)} strategy={verticalListSortingStrategy}>
                  {topics.map((topic: any) => (
                    <SortableTopicRow
                      key={topic.id}
                      topic={topic}
                      getTypeBadge={getTypeBadge}
                      onEdit={openEdit}
                      onDelete={handleDelete}
                      disabled={reorderMutation.isPending}
                    />
                  ))}
                </SortableContext>
              </DndContext>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function SortableTopicRow({
  topic,
  getTypeBadge,
  onEdit,
  onDelete,
  disabled,
}: {
  topic: any;
  getTypeBadge: (type: string) => React.ReactElement;
  onEdit: (topic: any) => void;
  onDelete: (id: string) => void;
  disabled?: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: topic.id, disabled });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
    background: isDragging ? "hsl(var(--muted))" : undefined,
    position: isDragging ? "relative" : undefined,
    zIndex: isDragging ? 10 : undefined,
  };

  return (
    <TableRow ref={setNodeRef} style={style} className="hover:bg-muted/50 transition-colors">
      <TableCell className="w-[40px] p-2">
        <button
          {...attributes}
          {...listeners}
          aria-label="Drag to reorder"
          className="flex items-center justify-center w-8 h-8 text-muted-foreground hover:text-foreground cursor-grab active:cursor-grabbing touch-none"
        >
          <GripVertical className="w-4 h-4" />
        </button>
      </TableCell>
      <TableCell>
        <div className="flex items-center gap-2">
          <Hash className="w-4 h-4 text-muted-foreground" />
          <div>
            <span className="font-medium text-foreground">{topic.name}</span>
            {topic.description && (
              <p className="text-xs text-muted-foreground truncate max-w-[250px]">{topic.description}</p>
            )}
          </div>
        </div>
      </TableCell>
      <TableCell>{getTypeBadge(topic.type)}</TableCell>
      <TableCell>
        <div className="flex flex-wrap items-center gap-1 text-sm">
          {topic.postingRoleNames && topic.postingRoleNames.length > 0 ? (
            topic.postingRoleNames.map((name: string, i: number) => (
              <Badge key={`${name}-${i}`} variant="secondary" className="text-xs font-normal">{name}</Badge>
            ))
          ) : (
            <span className="text-muted-foreground">Everyone</span>
          )}
        </div>
      </TableCell>
      <TableCell className="text-right text-foreground">
        {topic.memberCount || 0}
      </TableCell>
      <TableCell className="text-right text-sm text-muted-foreground">
        {formatDistanceToNow(new Date(topic.createdAt), { addSuffix: true })}
      </TableCell>
      <TableCell>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-8 w-8">
              <MoreVertical className="w-4 h-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-40">
            <DropdownMenuItem onClick={() => onEdit(topic)} className="cursor-pointer">
              <Edit className="w-4 h-4 mr-2" /> Edit
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => onDelete(topic.id)}
              className="text-destructive focus:text-destructive cursor-pointer"
            >
              <Trash2 className="w-4 h-4 mr-2" /> Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  );
}
