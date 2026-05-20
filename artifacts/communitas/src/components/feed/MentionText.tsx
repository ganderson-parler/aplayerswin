export function MentionText({ text }: { text: string }) {
  const parts = text.split(/(@\w+)/g);
  return (
    <span>
      {parts.map((part, i) =>
        part.startsWith("@") ? (
          <a
            key={`m-${i}`}
            href={`/app/members?search=${part.slice(1)}`}
            className="text-primary font-medium hover:underline"
            onClick={(e) => e.stopPropagation()}
          >
            {part}
          </a>
        ) : (
          <span key={`m-${i}`}>{part}</span>
        )
      )}
    </span>
  );
}
