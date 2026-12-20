import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  ApiError,
  connectAnswer,
  connectRequest,
  type ConnectRequest,
} from "../lib/api";
import { signOutAccount, useAuth } from "../lib/auth";

type State =
  | { stage: "loading" }
  | { stage: "ask"; info: ConnectRequest }
  | { stage: "sending"; info: ConnectRequest; allow: boolean }
  | { stage: "error"; message: string };

const ACCESS = [
  "бачити твою колекцію: переглянуте, оцінки, «Хочу подивитися», нотатки",
  "шукати фільми й серіали та підбирати їх під твій смак",
  "додавати фільми, ставити оцінки, змінювати статуси й серії",
  "відкривати картку на твоєму телевізорі",
];

/**
 * «Підключити Claude»: an AI assistant asks to use the account
 * (worker/src/mcpAuth.ts sends people here); one press says yes or no.
 */
export function ConnectPage() {
  const [params] = useSearchParams();
  const r = params.get("r") || "";
  const { account } = useAuth();
  const [state, setState] = useState<State>({ stage: "loading" });

  useEffect(() => {
    let alive = true;
    if (!r) {
      setState({
        stage: "error",
        message: "Посилання неповне. Почни підключення в Claude ще раз.",
      });
      return;
    }
    connectRequest(r)
      .then((info) => alive && setState({ stage: "ask", info }))
      .catch(
        (e) =>
          alive &&
          setState({
            stage: "error",
            message:
              e instanceof ApiError && e.code === "connect_expired"
                ? "Посилання застаріло. Почни підключення в Claude ще раз."
                : "Не вдалося відкрити запит. Перевір інтернет і спробуй ще раз.",
          }),
      );
    return () => {
      alive = false;
    };
  }, [r]);

  async function answer(info: ConnectRequest, allow: boolean) {
    setState({ stage: "sending", info, allow });
    try {
      const { redirect } = await connectAnswer(r, allow);
      window.location.assign(redirect);
    } catch {
      setState({ stage: "error", message: "Не вдалося. Спробуй ще раз." });
    }
  }

  return (
    <div className="rise mx-auto max-w-md py-6">
      <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-accent">
        підключення
      </p>
      {state.stage === "loading" ? (
        <p role="status" className="mt-4 text-sm text-mute">
          Завантаження…
        </p>
      ) : state.stage === "error" ? (
        <>
          <h1 className="mt-1 text-2xl tracking-tight">Не вийшло</h1>
          <p role="alert" className="mt-3 text-sm text-mute">
            {state.message}
          </p>
        </>
      ) : (
        <>
          <h1 className="mt-1 text-2xl tracking-tight">
            {state.info.client} хоче підключитися до Umbra
          </h1>
          <p className="mt-2 text-sm text-mute">
            Відповідь отримає <b className="text-ink">{state.info.host}</b>.
            Дозволяй, лише якщо ти сам почав підключення.
          </p>
          <ul className="mt-5 space-y-2 rounded-2xl border border-hairline bg-card p-4 text-sm">
            {ACCESS.map((line) => (
              <li key={line} className="flex gap-2">
                <span aria-hidden="true" className="text-accent">
                  ✓
                </span>
                {line}
              </li>
            ))}
          </ul>
          {account ? (
            <p className="mt-4 text-xs text-mute">
              Акаунт: {account.email || account.name}.{" "}
              <button
                type="button"
                className="text-accent"
                onClick={() => void signOutAccount()}
              >
                Інший акаунт
              </button>
            </p>
          ) : null}
          <div className="mt-5 flex gap-2">
            <button
              type="button"
              disabled={state.stage === "sending"}
              onClick={() => void answer(state.info, true)}
              className="flex-1 rounded-full bg-accent py-3 text-black disabled:opacity-50"
            >
              {state.stage === "sending" && state.allow
                ? "Підключаю…"
                : "Дозволити"}
            </button>
            <button
              type="button"
              disabled={state.stage === "sending"}
              onClick={() => void answer(state.info, false)}
              className="rounded-full border border-hairline px-5 py-3 disabled:opacity-50"
            >
              Скасувати
            </button>
          </div>
          <p className="mt-4 text-xs text-dim">
            Відключити можна будь-коли: Налаштування → Асистенти.
          </p>
        </>
      )}
    </div>
  );
}
