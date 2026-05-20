interface Role {
  id: number;
  name: string;
  color?: string | null;
  slug?: string;
  type?: string;
}

interface RoleBadgesProps {
  roles?: Role[];
  size?: "sm" | "md";
}

const DEFAULT_COLOR = "#6366f1";

export function RoleBadges({ roles, size = "sm" }: RoleBadgesProps) {
  if (!roles || roles.length === 0) return null;

  const sizeClasses = size === "sm"
    ? "px-2 py-0.5 text-xs"
    : "px-2.5 py-0.5 text-xs";

  return (
    <div className="flex flex-wrap gap-1.5">
      {roles.map((role) => {
        const color = role.color || DEFAULT_COLOR;
        return (
          <span
            key={role.id}
            className={`inline-flex items-center rounded-full font-medium ${sizeClasses}`}
            style={{
              backgroundColor: `${color}15`,
              color: color,
            }}
          >
            {role.name}
          </span>
        );
      })}
    </div>
  );
}
