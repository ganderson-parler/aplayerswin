interface DateDividerProps {
  label: string;
}

export function DateDivider({ label }: DateDividerProps) {
  return (
    <div className="flex items-center gap-3 py-3 px-2">
      <div className="flex-1 h-px bg-border/40" />
      <span className="text-[11px] font-medium text-muted-foreground/70 uppercase tracking-wider select-none">
        {label}
      </span>
      <div className="flex-1 h-px bg-border/40" />
    </div>
  );
}
