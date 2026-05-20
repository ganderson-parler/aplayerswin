import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { RoleBadges } from "@/components/unified/RoleBadges";
import { MapPin, Users } from "lucide-react";
import type { MapMember } from "./MemberMap";

interface MemberListSidebarProps {
  members: MapMember[];
  total: number;
  onMemberClick: (member: MapMember) => void;
  selectedMemberId?: number | null;
}

export function MemberListSidebar({ members, total, onMemberClick, selectedMemberId }: MemberListSidebarProps) {
  return (
    <div className="flex flex-col h-full bg-card border-l border-border">
      {/* Header */}
      <div className="px-4 py-3 border-b border-border flex items-center gap-2 shrink-0">
        <Users className="w-4 h-4 text-primary" />
        <span className="font-medium text-sm">
          {members.length === total
            ? `${total} members`
            : `${members.length} of ${total} members`}
        </span>
      </div>

      {/* Scrollable member list */}
      <div className="flex-1 overflow-y-auto">
        {members.length === 0 ? (
          <div className="p-6 text-center text-sm text-muted-foreground">
            No members match your filters.
          </div>
        ) : (
          members.map((m) => {
            const name = m.firstName
              ? `${m.firstName} ${m.lastName || ""}`.trim()
              : m.username || "Member";
            const initials = m.firstName
              ? `${m.firstName[0]}${m.lastName?.[0] || ""}`.toUpperCase()
              : (m.username?.[0] || "?").toUpperCase();
            const isSelected = selectedMemberId === m.id;

            return (
              <button
                key={m.id}
                onClick={() => onMemberClick(m)}
                className={`w-full flex items-start gap-3 px-4 py-3 text-left transition-colors border-b border-border/50 ${
                  isSelected
                    ? "bg-primary/5 border-l-2 border-l-primary"
                    : "hover:bg-secondary/50"
                }`}
              >
                <Avatar className="w-10 h-10 border border-border shrink-0">
                  <AvatarImage src={m.avatarUrl || undefined} />
                  <AvatarFallback className="bg-primary/10 text-primary text-sm">
                    {initials}
                  </AvatarFallback>
                </Avatar>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground truncate">{name}</p>
                  {m.location && (
                    <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                      <MapPin className="w-3 h-3 shrink-0" />
                      <span className="truncate">{m.location}</span>
                    </p>
                  )}
                  {m.roles.length > 0 && (
                    <div className="mt-1">
                      <RoleBadges roles={m.roles} size="sm" />
                    </div>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
