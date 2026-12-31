import type { PremiereFact } from "../lib/premiere";

const TONE: Record<PremiereFact["tone"], { box: string; text: string }> = {
  soon: { box: "bg-accent/15", text: "text-accent" },
  fresh: { box: "bg-ok/15", text: "text-ok" },
  calm: { box: "bg-white/[0.06]", text: "text-ink" },
};

/** When it came out or will, at the top of a title's card. */
export function Premiere({ facts }: { facts: PremiereFact[] }) {
  if (!facts.length) return null;
  return (
    <div
      role="group"
      aria-label="Дата виходу"
      className={`grid gap-2 ${facts.length > 1 ? "grid-cols-2" : ""}`}
    >
      {facts.map((f) => (
        <div
          key={f.label}
          className={`min-w-0 rounded-2xl px-3.5 py-2.5 ${TONE[f.tone].box}`}
        >
          <p className="text-xs text-mute">{f.label}</p>
          <p
            className={`mt-0.5 text-lg font-medium leading-tight tracking-tight ${TONE[f.tone].text}`}
          >
            {f.main}
          </p>
          {f.note ? <p className="mt-0.5 text-xs text-mute">{f.note}</p> : null}
        </div>
      ))}
    </div>
  );
}

/** The same in one line, for the TV. */
export function PremiereLine({ facts }: { facts: PremiereFact[] }) {
  if (!facts.length) return null;
  return (
    <div
      role="group"
      aria-label="Дата виходу"
      className="mt-2.5 flex flex-wrap gap-2"
    >
      {facts.map((f) => (
        <p
          key={f.label}
          className={`rounded-xl px-3 py-1.5 text-[14px] text-white/70 ${TONE[f.tone].box}`}
        >
          {f.label}{" "}
          <span className={`text-[17px] font-medium ${TONE[f.tone].text}`}>
            {f.main}
          </span>
          {f.note ? <span className="text-[13px]"> · {f.note}</span> : null}
        </p>
      ))}
    </div>
  );
}
