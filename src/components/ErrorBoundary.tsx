import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = {
  children: ReactNode;
};

type State = {
  hasError: boolean;
  message: string;
};

function formatFriendlyError(error: Error): string {
  const raw = error.message ?? "";
  if (/quota exceeded/i.test(raw)) {
    return "Se alcanzó el límite diario gratuito de la base de datos. El límite se restablece al día siguiente (medianoche hora del Pacífico).";
  }
  try {
    const parsed = JSON.parse(raw) as { error?: string; operationType?: string; path?: string };
    if (parsed && typeof parsed.error === "string") {
      if (/permission|insufficient/i.test(parsed.error)) {
        return "No tienes permisos suficientes para realizar esta consulta en la base de datos. Verifica que iniciaste sesión con tu cuenta autorizada.";
      }
      return parsed.error;
    }
  } catch {
    // plain message
  }
  return "Ocurrió un error inesperado al cargar la información. Puedes intentar recargar la página.";
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: formatFriendlyError(error),
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("ErrorBoundary caught:", error, info.componentStack);
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-[60vh] items-center justify-center bg-background px-4 py-16">
          <div className="max-w-md rounded-xl border border-border bg-surface p-6 text-center shadow-sm">
            <h1 className="font-display text-xl font-semibold text-foreground">
              No pudimos cargar esta vista
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">{this.state.message}</p>
            <div className="mt-6 flex justify-center gap-3">
              <button
                type="button"
                onClick={() => {
                  this.setState({ hasError: false, message: "" });
                  window.location.reload();
                }}
                className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
              >
                Reintentar
              </button>
              <a
                href="/"
                className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
              >
                Ir al inicio
              </a>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
