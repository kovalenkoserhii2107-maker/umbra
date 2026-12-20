import { useState } from "react";
import { mcpAddress } from "../lib/api";
import { disconnect, useConnections } from "../lib/connections";

const date = (ms: number) =>
  ms
    ? new Date(ms).toLocaleDateString("uk-UA", {
        day: "numeric",
        month: "long",
      })
    : "";

/**
 * «Асистенти»: the address to paste into Claude (also Claude Duet and
 * Claude Code), the steps, and the assistants already connected.
 */
export function AssistantsCard({ uid }: { uid: string }) {
  const address = mcpAddress();
  const connections = useConnections(uid);
  const [copied, setCopied] = useState(false);
  if (!address) return null;

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* the address is selectable below */
    }
  }

  return (
    <section className="rounded-2xl border border-hairline bg-card p-5">
      <h2 className="text-lg">Асистенти: Claude</h2>
      <p className="mt-2 text-sm text-mute">
        Підключи Umbra до Claude — і в чаті, у Claude Duet чи Claude Code він
        шукатиме й підбиратиме фільми за твоїм смаком, додаватиме їх у колекцію,
        ставитиме оцінки й відкриватиме картку на телевізорі або телефоні.
      </p>
      <p className="mt-4 font-mono text-[10px] uppercase tracking-[0.16em] text-dim">
        посилання для підключення
      </p>
      <div className="mt-1 flex gap-2">
        <input
          readOnly
          value={address}
          aria-label="Посилання для підключення"
          onFocus={(e) => e.currentTarget.select()}
          className="min-w-0 flex-1 rounded-xl border border-hairline bg-canvas px-3 py-2 font-mono text-xs"
        />
        <button
          type="button"
          onClick={() => void copy()}
          className="shrink-0 rounded-full bg-accent px-4 py-2 text-sm text-black"
        >
          {copied ? "Скопійовано" : "Копіювати"}
        </button>
      </div>
      <ol className="mt-4 list-decimal space-y-1.5 pl-5 text-sm text-mute">
        <li>
          У Claude відкрий{" "}
          <a
            href="https://claude.ai/settings/connectors"
            target="_blank"
            rel="noreferrer"
            className="text-accent"
          >
            Налаштування → Конектори
          </a>{" "}
          і натисни «Додати власний конектор» (Add custom connector).
        </li>
        <li>Назва — Umbra, адреса — посилання вище.</li>
        <li>
          Натисни «Підключити»: відкриється Umbra — увійди (через Google теж
          можна) і натисни «Дозволити».
        </li>
      </ol>
      <p className="mt-2 text-xs text-dim">
        Конектор з’явиться в усіх застосунках Claude на цьому акаунті, зокрема в
        Claude Duet: там він сам підкаже про нові серії та прем’єри з «Хочу
        подивитися».
      </p>

      {connections?.length ? (
        <ul className="mt-5 space-y-2">
          {connections.map((c) => (
            <li
              key={c.id}
              className="flex items-center justify-between gap-3 rounded-xl border border-hairline px-3 py-2 text-sm"
            >
              <span className="min-w-0">
                <span className="block truncate">
                  {c.client} · {c.host}
                </span>
                <span className="block text-xs text-dim">
                  підключено {date(c.createdAt)}
                  {c.usedAt ? ` · востаннє ${date(c.usedAt)}` : ""}
                </span>
              </span>
              <button
                type="button"
                onClick={() => void disconnect(uid, c.id)}
                className="shrink-0 rounded-full border border-hairline px-3 py-1 text-xs"
              >
                Відключити
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
