import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Flame, Locate, Layers, Filter, ChevronDown, ChevronUp, X } from "lucide-react";
import type { MapMember } from "./MemberMap";

interface RoleOption {
  id: number;
  name: string;
  color: string | null;
  count: number;
}

export interface MapFilterState {
  selectedRoles: number[];
  nearMe: boolean;
  proximityRadius: number; // miles
  showHeatMap: boolean;
}

interface MapFiltersProps {
  members: MapMember[];
  filters: MapFilterState;
  onFiltersChange: (filters: MapFilterState) => void;
  onLocateMe: () => void;
  isLocating: boolean;
}

export function MapFilters({ members, filters, onFiltersChange, onLocateMe, isLocating }: MapFiltersProps) {
  const [expanded, setExpanded] = useState(true);

  // Build unique role options with counts from the member data
  const roleOptions: RoleOption[] = [];
  const roleCounts = new Map<number, { name: string; color: string | null; count: number }>();
  for (const m of members) {
    for (const r of m.roles) {
      const existing = roleCounts.get(r.id);
      if (existing) {
        existing.count++;
      } else {
        roleCounts.set(r.id, { name: r.name, color: r.color, count: 1 });
      }
    }
  }
  for (const [id, data] of roleCounts) {
    roleOptions.push({ id, ...data });
  }
  roleOptions.sort((a, b) => b.count - a.count);

  const toggleRole = (roleId: number) => {
    const next = filters.selectedRoles.includes(roleId)
      ? filters.selectedRoles.filter((id) => id !== roleId)
      : [...filters.selectedRoles, roleId];
    onFiltersChange({ ...filters, selectedRoles: next });
  };

  const clearFilters = () => {
    onFiltersChange({
      selectedRoles: [],
      nearMe: false,
      proximityRadius: 50,
      showHeatMap: false,
    });
  };

  const hasActiveFilters = filters.selectedRoles.length > 0 || filters.nearMe;

  return (
    <div className="map-filter-panel backdrop-blur-lg border border-border rounded-xl shadow-lg overflow-hidden">
      {/* Header */}
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center justify-between px-4 py-3 hover:bg-secondary/50 transition-colors"
      >
        <div className="flex items-center gap-2">
          <Filter className="w-4 h-4 text-primary" />
          <span className="font-medium text-sm">Filters</span>
          {hasActiveFilters && (
            <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
              {filters.selectedRoles.length + (filters.nearMe ? 1 : 0)}
            </Badge>
          )}
        </div>
        {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
      </button>

      {expanded && (
        <div className="px-4 pb-4 space-y-5 border-t border-border pt-3">
          {/* Heat Map Toggle */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-muted-foreground" />
              <Label htmlFor="heatmap" className="text-sm">Heat Map</Label>
            </div>
            <Switch
              id="heatmap"
              checked={filters.showHeatMap}
              onCheckedChange={(v) => onFiltersChange({ ...filters, showHeatMap: v })}
            />
          </div>

          {/* Near Me */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Locate className="w-4 h-4 text-muted-foreground" />
                <Label htmlFor="nearme" className="text-sm">Near Me</Label>
              </div>
              <Switch
                id="nearme"
                checked={filters.nearMe}
                onCheckedChange={(v) => {
                  onFiltersChange({ ...filters, nearMe: v });
                  if (v) onLocateMe();
                }}
              />
            </div>
            {filters.nearMe && (
              <div className="pl-6 space-y-1.5">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Radius</span>
                  <span className="font-medium text-foreground">{filters.proximityRadius} mi</span>
                </div>
                <Slider
                  value={[filters.proximityRadius]}
                  min={5}
                  max={500}
                  step={5}
                  onValueChange={([v]) => onFiltersChange({ ...filters, proximityRadius: v })}
                />
              </div>
            )}
          </div>

          {/* Role Filters */}
          {roleOptions.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <Flame className="w-4 h-4 text-muted-foreground" />
                <Label className="text-sm">Roles</Label>
              </div>
              <div className="flex flex-wrap gap-1.5 pl-6">
                {roleOptions.map((role) => {
                  const active = filters.selectedRoles.includes(role.id);
                  return (
                    <button
                      key={role.id}
                      onClick={() => toggleRole(role.id)}
                      className={`text-xs px-2.5 py-1 rounded-full border transition-all ${
                        active
                          ? "border-primary bg-primary/15 text-primary font-medium"
                          : "border-border bg-background text-muted-foreground hover:border-primary/50"
                      }`}
                      style={active && role.color ? { borderColor: role.color, color: role.color, background: `${role.color}15` } : undefined}
                    >
                      {role.name} ({role.count})
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Clear Filters */}
          {hasActiveFilters && (
            <Button variant="ghost" size="sm" onClick={clearFilters} className="w-full text-xs">
              <X className="w-3 h-3 mr-1" />
              Clear filters
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
