import { Component, type ErrorInfo, type ReactNode } from "react";

/**
 * Keeps an error where it happened: a block of a screen (no fallback) is
 * left out, a whole screen shows the fallback, and the rest of the app goes
 * on. A new `on` (another title, another screen) starts afresh.
 */
export class Safe extends Component<
  { children: ReactNode; on?: string; fallback?: ReactNode },
  { failed: boolean; on?: string }
> {
  state: { failed: boolean; on?: string } = {
    failed: false,
    on: this.props.on,
  };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  static getDerivedStateFromProps(
    props: { on?: string },
    state: { failed: boolean; on?: string },
  ) {
    return props.on === state.on ? null : { failed: false, on: props.on };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Umbra:", error, info.componentStack);
  }
  render() {
    return this.state.failed
      ? (this.props.fallback ?? null)
      : this.props.children;
  }
}

/** A screen that failed; the menu around it still works. */
export function ScreenFailed() {
  return (
    <div
      role="alert"
      className="rounded-2xl border border-hairline bg-card p-6 text-sm text-mute"
    >
      <p className="text-ink">Не вдалося відкрити екран.</p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="mt-3 block rounded-full border border-hairline px-4 py-1.5 text-ink"
      >
        Спробувати ще раз
      </button>
    </div>
  );
}
