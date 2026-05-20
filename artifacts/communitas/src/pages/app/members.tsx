import { useState, useMemo } from "react";
import { useLocation } from "wouter";
import { useListUsers } from "@workspace/api-client-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Input } from "@/components/ui/input";
import { RoleBadges } from "@/components/unified/RoleBadges";
import { Search, Loader2, MapPin, Link as LinkIcon, Calendar, ArrowUpDown, X, Users } from "lucide-react";
import { format } from "date-fns";
import { shortenLocation } from "@/lib/shortenLocation";
import { assertArray } from "@/lib/api-shape";
import { EmptyState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";

type SortOption = "newest" | "oldest" | "az";

export default function MemberDirectory() {
  const [, navigate] = useLocation();
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<SortOption>("newest");
  const [locationFilter, setLocationFilter] = useState<string | null>(null);

  const { data, isLoading } = useListUsers(
    { search: search || undefined },
    { query: { queryKey: ["/api/users", search] } }
  );

  const result = data as any;
  const rawUsers = assertArray<any>(result?.data, "/api/users");

  const locations = useMemo(() => {
    const locs = rawUsers
      .map((u: any) => u.profile?.location)
      .filter((l: string | undefined): l is string => !!l && l.trim() !== "")
      .map((l: string) => shortenLocation(l));
    return [...new Set(locs)].sort() as string[];
  }, [rawUsers]);

  const users = useMemo(() => {
    let filtered = [...rawUsers];

    if (locationFilter) {
      filtered = filtered.filter((u: any) => {
        const loc = u.profile?.location;
        if (!loc) return false;
        return shortenLocation(loc) === locationFilter;
      });
    }

    filtered.sort((a: any, b: any) => {
      if (sort === "newest") {
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      }
      if (sort === "oldest") {
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      }
      const nameA = (a.firstName ? `${a.firstName} ${a.lastName || ""}` : a.username || "").toLowerCase();
      const nameB = (b.firstName ? `${b.firstName} ${b.lastName || ""}` : b.username || "").toLowerCase();
      return nameA.localeCompare(nameB);
    });

    return filtered;
  }, [rawUsers, sort, locationFilter]);

  const sortOptions: { value: SortOption; label: string }[] = [
    { value: "newest", label: "Newest" },
    { value: "oldest", label: "Oldest" },
    { value: "az", label: "A–Z" },
  ];

  return (
    <div className="w-full px-4 md:px-8 lg:px-10 py-4 md:py-8 pb-24 md:pb-8">
      <header className="mb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-serif font-bold text-foreground">Member Directory</h1>
          <p className="text-muted-foreground mt-1">Connect with the community.</p>
        </div>
        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Search members..."
            className="pl-9 bg-card"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2 mb-6">
        <div className="flex items-center gap-1 mr-2">
          <ArrowUpDown className="w-3.5 h-3.5 text-muted-foreground" />
          <span className="text-xs text-muted-foreground font-medium">Sort:</span>
        </div>
        {sortOptions.map((opt) => (
          <button
            key={opt.value}
            onClick={() => setSort(opt.value)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
              sort === opt.value
                ? "bg-primary text-primary-foreground"
                : "bg-card border border-border text-muted-foreground hover:text-foreground hover:border-border/80"
            }`}
          >
            {opt.label}
          </button>
        ))}

        {locations.length > 0 && (
          <>
            <div className="w-px h-5 bg-border mx-1 hidden sm:block" />
            <div className="flex items-center gap-1 mr-1">
              <MapPin className="w-3.5 h-3.5 text-muted-foreground" />
              <span className="text-xs text-muted-foreground font-medium">Location:</span>
            </div>
            {locationFilter ? (
              <button
                onClick={() => setLocationFilter(null)}
                className="px-3 py-1.5 rounded-full text-xs font-medium bg-primary text-primary-foreground flex items-center gap-1.5"
              >
                {locationFilter}
                <X className="w-3 h-3" />
              </button>
            ) : (
              <select
                value=""
                onChange={(e) => {
                  if (e.target.value) setLocationFilter(e.target.value);
                }}
                className="px-3 py-1.5 rounded-full text-xs font-medium bg-card border border-border text-muted-foreground hover:text-foreground hover:border-border/80 cursor-pointer appearance-none pr-6 transition-colors"
                style={{
                  backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E")`,
                  backgroundRepeat: "no-repeat",
                  backgroundPosition: "right 8px center",
                }}
              >
                <option value="">All locations</option>
                {locations.map((loc) => (
                  <option key={loc} value={loc}>{loc}</option>
                ))}
              </select>
            )}
          </>
        )}

        {(locationFilter || sort !== "newest") && (
          <button
            onClick={() => { setSort("newest"); setLocationFilter(null); }}
            className="px-3 py-1.5 rounded-full text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
          >
            Clear all
          </button>
        )}
      </div>

      {isLoading ? (
        <div className="flex justify-center p-12">
          <Loader2 className="w-8 h-8 animate-spin text-primary/50" />
        </div>
      ) : users.length > 0 ? (
        <>
          <p className="text-xs text-muted-foreground mb-4">
            {users.length} member{users.length !== 1 ? "s" : ""}
            {locationFilter ? ` in ${locationFilter}` : ""}
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {users.map((user: any) => {
              const initials = user.firstName
                ? `${user.firstName[0]}${user.lastName?.[0] || ""}`.toUpperCase()
                : (user.username?.[0] || "?").toUpperCase();

              const name = user.firstName
                ? `${user.firstName} ${user.lastName || ""}`
                : user.username || "Unknown";

              return (
                <div
                  key={user.id}
                  className="bg-card rounded-xl border border-border p-6 flex flex-col items-center text-center transition-all hover:shadow-md hover:border-border/80 hover:-translate-y-1 duration-200 cursor-pointer"
                  onClick={() => navigate(`/app/members/${user.id}`)}
                >
                  <Avatar className="w-20 h-20 border-2 border-background shadow-sm mb-4 ring-2 ring-primary/10">
                    <AvatarImage src={user.profile?.avatarUrl} />
                    <AvatarFallback className="bg-primary/5 text-primary text-xl font-medium">
                      {initials}
                    </AvatarFallback>
                  </Avatar>

                  <h3 className="font-serif font-semibold text-lg text-foreground line-clamp-1 w-full">
                    {name}
                  </h3>
                  {user.roles && user.roles.length > 0 && (
                    <div className="mt-2">
                      <RoleBadges roles={user.roles} size="sm" />
                    </div>
                  )}
                  {user.profile?.bio ? (
                    <p className="text-sm text-muted-foreground mt-2 line-clamp-2">{user.profile.bio}</p>
                  ) : (
                    <p className="text-sm text-muted-foreground/50 mt-2 italic">No bio provided</p>
                  )}

                  <div className="w-full mt-6 pt-4 border-t border-border flex flex-wrap justify-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
                    {user.profile?.location && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setLocationFilter(shortenLocation(user.profile.location));
                        }}
                        className="flex items-center gap-1 hover:text-primary transition-colors"
                      >
                        <MapPin className="w-3 h-3" />
                        <span>{shortenLocation(user.profile.location)}</span>
                      </button>
                    )}
                    {user.profile?.website && (
                      <div className="flex items-center gap-1">
                        <LinkIcon className="w-3 h-3" />
                        <a
                          href={user.profile.website}
                          target="_blank"
                          rel="noreferrer"
                          className="hover:text-primary transition-colors"
                          onClick={(e) => e.stopPropagation()}
                        >
                          Website
                        </a>
                      </div>
                    )}
                    <div className="flex items-center gap-1 w-full justify-center mt-1 text-muted-foreground/60">
                      <Calendar className="w-3 h-3" />
                      <span>Joined {format(new Date(user.createdAt), "MMM yyyy")}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <EmptyState
          icon={Users}
          title={
            search
              ? "No matching members"
              : locationFilter
                ? `No members in ${locationFilter}`
                : "The directory is empty"
          }
          description={
            search
              ? `We couldn't find anyone matching "${search}". Try a different name or clear filters.`
              : locationFilter
                ? "Nobody from this area has joined yet. Try a different location or clear the filter."
                : "Members will appear here as the brotherhood grows."
          }
          action={
            (search || locationFilter) ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => { setSearch(""); setLocationFilter(null); }}
              >
                Clear filters
              </Button>
            ) : undefined
          }
        />
      )}
    </div>
  );
}
