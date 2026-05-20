import { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

interface EmptyStateProps {
  icon?: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
  variant?: "card" | "bare";
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
  variant = "card",
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center text-center px-6 py-12",
        variant === "card" &&
          "bg-card border border-border/60 border-dashed rounded-2xl",
        className
      )}
    >
      {Icon && (
        <div className="relative mb-4">
          <div
            aria-hidden="true"
            className="absolute inset-0 -m-3 rounded-full bg-primary/10 blur-xl"
          />
          <div className="relative w-14 h-14 rounded-full bg-foreground/[0.04] border border-border/50 flex items-center justify-center">
            <Icon className="w-6 h-6 text-muted-foreground" aria-hidden="true" />
          </div>
        </div>
      )}
      <h3 className="text-lg font-semibold text-foreground mb-1.5 tracking-tight">
        {title}
      </h3>
      {description && (
        <p className="text-sm text-muted-foreground max-w-sm leading-relaxed">
          {description}
        </p>
      )}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
