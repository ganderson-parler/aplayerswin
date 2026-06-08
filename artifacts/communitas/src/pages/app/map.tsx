import { getApiBaseUrl } from "@/lib/capacitor";
import { assertArray } from "@/lib/api-shape";
import { useState, useMemo, useCallback } from "react";
import { useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { MemberMap, type MapMember } from "@/components/map/MemberMap";
import { MapFilters, type MapFilterState } from "@/components/map/MapFilters";
import { MemberListSidebar } from "@/components/map/MemberListSidebar";
import { Button } from "@/components/ui/button";
import { Loader2, PanelRightOpen, PanelRightClose, Map as MapIcon } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { EmptyState } from "@/components/ui/empty-state";

/**
 * Haversine distance in miles between two lat/lng points.
 * Used for client-side proximity filtering.
 */
function haversineDistance(
  lat1: number, lng1: number,
  lat2: number, lng2: number
): number {
  const R = 3959; // Earth radius in miles
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
    Math.cos((lat2 * Math.PI) / 180) *
    Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export default function MemberMapPage() {
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const [showList, setShowList] = useState(false);
  const [selectedMemberId, setSelectedMemberId] = useState<number | null>(null);
  const [flyTarget, setFlyTarget] = useState<[number, number] | null>(null);
  const [flyZoom, setFlyZoom] = useState<number | undefined>(undefined);
  const [userLocation, setUserLocation] = useState<{ lat: number; lng: number } | null>(null);
  const [isLocating, setIsLocating] = useState(false);

  const [filters, setFilters] = useState<MapFilterState>({
    selectedRoles: [],
    nearMe: false,
    proximityRadius: 50,
    showHeatMap: false,
  });

  const tokenKey = "lns_auth_token";
  const token = typeof window !== "undefined" ? localStorage.getItem(tokenKey) : null;

  const { data, isLoading, error } = useQuery<{ data: { members: MapMember[]; total: number } }>({
    queryKey: ["/api/users/map"],
    queryFn: async () => {
      const res = await fetch(`${getApiBaseUrl()}api/users/map`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("Failed to load map data");
      return res.json();
    },
    enabled: !!token,
  });

  const allMembers = assertArray<MapMember>(data?.data?.members, "/api/map/members");

  // Apply filters client-side for instant responsiveness
  const filteredMembers = useMemo(() => {
    let result = allMembers;

    // Filter by roles
    if (filters.selectedRoles.length > 0) {
      result = result.filter((m) =>
        m.roles.some((r) => filters.selectedRoles.includes(r.id))
      );
    }

    // Filter by proximity
    if (filters.nearMe && userLocation) {
      result = result.filter(
        (m) =>
          haversineDistance(
            userLocation.lat, userLocation.lng,
            m.latitude, m.longitude
          ) <= filters.proximityRadius
      );
    }

    return result;
  }, [allMembers, filters, userLocation]);

  const handleLocateMe = useCallback(() => {
    if (!navigator.geolocation) return;
    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const loc = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setUserLocation(loc);
        setFlyTarget([loc.lat, loc.lng]);
        setFlyZoom(8);
        setIsLocating(false);
      },
      () => setIsLocating(false),
      { enableHighAccuracy: false, timeout: 10000 }
    );
  }, []);

  const handleMemberListClick = useCallback((member: MapMember) => {
    setSelectedMemberId(member.id);
    setFlyTarget([member.latitude, member.longitude]);
    setFlyZoom(12);
  }, []);

  const handleMemberMapClick = useCallback((id: number) => {
    navigate(`/app/members/${id}`);
  }, [navigate]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full md:h-[calc(100vh-4rem)]">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="w-8 h-8 animate-spin text-primary/50" />
          <p className="text-sm text-muted-foreground">Loading member locations...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-full md:h-[calc(100vh-4rem)] px-4">
        <EmptyState
          icon={MapIcon}
          title="Map unavailable"
          description="We couldn't load member locations right now. Pull to refresh or try again in a moment."
        />
      </div>
    );
  }

  return (
    <div className="h-full md:h-screen flex flex-col overflow-hidden">
      {/* Map header bar */}
      <div className="shrink-0 h-12 bg-card/95 backdrop-blur-lg border-b border-border flex items-center justify-between px-4 z-10">
        <div className="flex items-center gap-2">
          <MapIcon className="w-4 h-4 text-primary" />
          <h1 className="font-serif font-semibold text-sm md:text-base">Member Map</h1>
          <span className="text-xs text-muted-foreground ml-2">
            {filteredMembers.length} of {allMembers.length} shown
          </span>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setShowList(!showList)}
          className="hidden md:flex text-xs"
        >
          {showList ? <PanelRightClose className="w-4 h-4 mr-1" /> : <PanelRightOpen className="w-4 h-4 mr-1" />}
          {showList ? "Hide list" : "Show list"}
        </Button>
      </div>

      {/* Main content: map + sidebar */}
      <div className="flex-1 flex overflow-hidden relative">
        {/* Map area */}
        <div className="flex-1 relative">
          <MemberMap
            members={filteredMembers}
            showHeatMap={filters.showHeatMap}
            onMemberClick={handleMemberMapClick}
            flyTarget={flyTarget}
            flyZoom={flyZoom}
          />

          {/* No-results overlay when filters hide every member */}
          {allMembers.length > 0 && filteredMembers.length === 0 && (
            <div className="absolute inset-x-4 top-1/2 -translate-y-1/2 z-[1000] flex justify-center pointer-events-none">
              <div className="pointer-events-auto max-w-sm w-full glass-chrome-strong rounded-2xl border border-border/50 shadow-2xl">
                <EmptyState
                  variant="bare"
                  icon={MapIcon}
                  title="No members match these filters"
                  description="Try widening your radius or clearing a filter to see more brothers nearby."
                />
              </div>
            </div>
          )}

          {/* Filter panel overlay (top-left of map) */}
          <div className="absolute top-3 left-3 z-[1000] w-64 max-h-[calc(100%-24px)] overflow-y-auto">
            <MapFilters
              members={allMembers}
              filters={filters}
              onFiltersChange={setFilters}
              onLocateMe={handleLocateMe}
              isLocating={isLocating}
            />
          </div>
        </div>

        {/* Member list sidebar (desktop only) */}
        {showList && (
          <div className="hidden md:block w-72 lg:w-80 shrink-0">
            <MemberListSidebar
              members={filteredMembers}
              total={allMembers.length}
              onMemberClick={handleMemberListClick}
              selectedMemberId={selectedMemberId}
            />
          </div>
        )}
      </div>
    </div>
  );
}
