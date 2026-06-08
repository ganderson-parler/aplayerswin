import { useEffect, useRef, useMemo, useState, useCallback } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { MapContainer, TileLayer, Marker, Popup, useMap, CircleMarker, ZoomControl } from "react-leaflet";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { RoleBadges } from "@/components/unified/RoleBadges";
import { Button } from "@/components/ui/button";
import { useLocation } from "wouter";
import { MapPin, ExternalLink } from "lucide-react";
import { useTheme } from "@/contexts/ThemeContext";

export interface MapMember {
  id: number;
  firstName: string | null;
  lastName: string | null;
  username: string | null;
  avatarUrl: string | null;
  bio: string | null;
  location: string | null;
  latitude: number;
  longitude: number;
  createdAt: string;
  roles: Array<{ id: number; name: string; color: string | null }>;
}

interface ClusterGroup {
  latitude: number;
  longitude: number;
  members: MapMember[];
  key: string;
}

/**
 * Groups members by proximity into clusters based on zoom level.
 * At low zoom levels, members close together merge into a single cluster.
 */
function clusterMembers(members: MapMember[], zoomLevel: number): ClusterGroup[] {
  // Grid cell size decreases as zoom increases (more granular at higher zoom)
  const gridSize = 180 / Math.pow(2, zoomLevel);
  const grid = new Map<string, MapMember[]>();

  for (const m of members) {
    const cellX = Math.floor(m.longitude / gridSize);
    const cellY = Math.floor(m.latitude / gridSize);
    const key = `${cellX}:${cellY}`;
    const list = grid.get(key) || [];
    list.push(m);
    grid.set(key, list);
  }

  return Array.from(grid.entries()).map(([key, group]) => {
    const avgLat = group.reduce((s, m) => s + m.latitude, 0) / group.length;
    const avgLng = group.reduce((s, m) => s + m.longitude, 0) / group.length;
    return { latitude: avgLat, longitude: avgLng, members: group, key };
  });
}

// Custom cluster icon with member count — styled to match the brand
function createClusterIcon(count: number): L.DivIcon {
  const size = count < 10 ? 40 : count < 100 ? 48 : 56;
  return L.divIcon({
    html: `<div style="
      width: ${size}px; height: ${size}px;
      background: hsl(var(--primary));
      color: hsl(var(--primary-foreground));
      border-radius: 50%;
      display: flex; align-items: center; justify-content: center;
      font-weight: 700; font-size: ${count < 10 ? 14 : 12}px;
      border: 3px solid hsl(var(--background));
      box-shadow: 0 2px 8px rgba(0,0,0,0.3);
      cursor: pointer;
    ">${count}</div>`,
    className: "custom-cluster-icon",
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

// Single member pin icon
function createMemberIcon(): L.DivIcon {
  return L.divIcon({
    html: `<div style="
      width: 28px; height: 28px;
      background: hsl(var(--primary));
      border-radius: 50%;
      border: 3px solid hsl(var(--background));
      box-shadow: 0 2px 6px rgba(0,0,0,0.3);
      cursor: pointer;
    "></div>`,
    className: "custom-member-icon",
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

// Hook to track map zoom level for dynamic clustering
function ZoomTracker({ onZoomChange }: { onZoomChange: (z: number) => void }) {
  const map = useMap();
  useEffect(() => {
    const handler = () => onZoomChange(map.getZoom());
    map.on("zoomend", handler);
    onZoomChange(map.getZoom());
    return () => { map.off("zoomend", handler); };
  }, [map, onZoomChange]);
  return null;
}

// Component to fly the map to a target
function FlyTo({ center, zoom }: { center: [number, number] | null; zoom?: number }) {
  const map = useMap();
  useEffect(() => {
    if (center) map.flyTo(center, zoom || map.getZoom(), { duration: 0.8 });
  }, [center, zoom, map]);
  return null;
}

interface MemberMapProps {
  members: MapMember[];
  showHeatMap: boolean;
  onMemberClick?: (id: number) => void;
  flyTarget?: [number, number] | null;
  flyZoom?: number;
}

export function MemberMap({ members, showHeatMap, onMemberClick, flyTarget, flyZoom }: MemberMapProps) {
  const [zoom, setZoom] = useState(4);
  const [, navigate] = useLocation();
  const { resolvedTheme } = useTheme();

  const clusters = useMemo(() => clusterMembers(members, zoom), [members, zoom]);

  const handleZoomChange = useCallback((z: number) => setZoom(z), []);

  const memberIcon = useMemo(() => createMemberIcon(), []);

  const tileStyle = resolvedTheme === "light" ? "light_all" : "dark_all";

  return (
    <MapContainer
      center={[39.5, -98.5]}
      zoom={4}
      className="w-full h-full"
      style={{ background: "hsl(var(--background))" }}
      zoomControl={false}
    >
      <ZoomControl position="topright" />
      <TileLayer
        key={tileStyle}
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        url={`https://{s}.basemaps.cartocdn.com/${tileStyle}/{z}/{x}/{y}{r}.png`}
      />
      <ZoomTracker onZoomChange={handleZoomChange} />
      {flyTarget && <FlyTo center={flyTarget} zoom={flyZoom} />}

      {showHeatMap ? (
        // Heat map mode: render translucent circles sized by cluster member count
        clusters.map((cluster) => (
          <CircleMarker
            key={cluster.key}
            center={[cluster.latitude, cluster.longitude]}
            radius={Math.min(8 + cluster.members.length * 4, 50)}
            pathOptions={{
              color: "transparent",
              fillColor: "hsl(var(--primary))",
              fillOpacity: Math.min(0.2 + cluster.members.length * 0.08, 0.7),
            }}
          />
        ))
      ) : (
        // Pin/cluster mode
        clusters.map((cluster) => {
          if (cluster.members.length === 1) {
            const m = cluster.members[0];
            const name = m.firstName
              ? `${m.firstName} ${m.lastName || ""}`.trim()
              : m.username || "Member";
            const initials = m.firstName
              ? `${m.firstName[0]}${m.lastName?.[0] || ""}`.toUpperCase()
              : (m.username?.[0] || "?").toUpperCase();

            return (
              <Marker
                key={`m-${m.id}`}
                position={[m.latitude, m.longitude]}
                icon={memberIcon}
              >
                <Popup className="member-popup" maxWidth={280} minWidth={240}>
                  <div className="flex flex-col items-center text-center p-1">
                    <Avatar className="w-14 h-14 border-2 border-border mb-2">
                      <AvatarImage src={m.avatarUrl || undefined} />
                      <AvatarFallback className="bg-primary/10 text-primary text-lg">
                        {initials}
                      </AvatarFallback>
                    </Avatar>
                    <p className="font-serif font-semibold text-base text-foreground">{name}</p>
                    {m.location && (
                      <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                        <MapPin className="w-3 h-3" />
                        {m.location}
                      </p>
                    )}
                    {m.roles.length > 0 && (
                      <div className="mt-2">
                        <RoleBadges roles={m.roles} size="sm" />
                      </div>
                    )}
                    {m.bio && (
                      <p className="text-xs text-muted-foreground mt-2 line-clamp-2">{m.bio}</p>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      className="mt-3 w-full text-xs"
                      onClick={() => {
                        if (onMemberClick) onMemberClick(m.id);
                        else navigate(`/app/members/${m.id}`);
                      }}
                    >
                      <ExternalLink className="w-3 h-3 mr-1" />
                      View Profile
                    </Button>
                  </div>
                </Popup>
              </Marker>
            );
          }

          // Cluster marker
          return (
            <Marker
              key={`c-${cluster.key}`}
              position={[cluster.latitude, cluster.longitude]}
              icon={createClusterIcon(cluster.members.length)}
              eventHandlers={{
                click: (e) => {
                  // Zoom in on cluster click
                  const map = e.target._map;
                  map.flyTo([cluster.latitude, cluster.longitude], zoom + 3, { duration: 0.6 });
                },
              }}
            >
              <Popup maxWidth={220}>
                <div className="text-center p-1">
                  <p className="font-semibold text-sm text-foreground">
                    {cluster.members.length} members
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">
                    {cluster.members.slice(0, 3).map((m) =>
                      m.firstName ? `${m.firstName} ${m.lastName?.[0] || ""}`.trim() : m.username
                    ).join(", ")}
                    {cluster.members.length > 3 ? ` +${cluster.members.length - 3} more` : ""}
                  </p>
                  <p className="text-xs text-primary mt-1.5 cursor-pointer">Click to zoom in</p>
                </div>
              </Popup>
            </Marker>
          );
        })
      )}
    </MapContainer>
  );
}
