import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";

interface GatedCardOverlayProps {
  gateReason?: string | null;
}

export function GatedCardOverlay({ gateReason }: GatedCardOverlayProps) {
  return (
    <div className="bg-muted rounded-lg p-8 flex flex-col items-center justify-center text-center my-4 border border-border/50">
      <div className="w-12 h-12 bg-background rounded-full flex items-center justify-center text-muted-foreground mb-4 shadow-sm">
        <Lock className="w-5 h-5" />
      </div>
      <h4 className="font-medium text-foreground mb-2">Members-Only Content</h4>
      <p className="text-sm text-muted-foreground max-w-sm mb-4">
        {gateReason || "This content is restricted to certain members."}
      </p>
      <Button variant="default">Upgrade Access</Button>
    </div>
  );
}
