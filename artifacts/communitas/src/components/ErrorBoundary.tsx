import { Component, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { AlertTriangle, RotateCw, Home } from "lucide-react";
import { useLocation } from "wouter";

interface Props {
  children: ReactNode;
  routeLabel?: string;
  resetKey?: string;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

class RouteErrorBoundaryInner extends Component<Props, State> {
  state: State = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    console.error(
      `[RouteErrorBoundary] crash in "${this.props.routeLabel ?? "route"}":`,
      error,
      info.componentStack,
    );
  }

  componentDidUpdate(prevProps: Props) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null });
    }
  }

  private handleRetry = () => {
    this.setState({ hasError: false, error: null });
  };

  private handleHome = () => {
    this.setState({ hasError: false, error: null });
    window.location.assign("/");
  };

  render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <div className="flex flex-col items-center justify-center text-center p-6 gap-5 min-h-[60vh]">
        <div className="w-14 h-14 rounded-full bg-destructive/10 text-destructive flex items-center justify-center">
          <AlertTriangle className="w-7 h-7" />
        </div>
        <div className="space-y-1.5 max-w-sm">
          <h2 className="text-lg font-semibold">Something went wrong</h2>
          <p className="text-sm text-muted-foreground">
            {this.props.routeLabel
              ? `We hit an unexpected error loading ${this.props.routeLabel}. You can try again or head back home.`
              : "We hit an unexpected error on this screen. You can try again or head back home."}
          </p>
          {this.state.error?.message && (
            <p className="text-[11px] text-muted-foreground/60 mt-2 break-words">
              {this.state.error.message}
            </p>
          )}
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={this.handleRetry} className="gap-2">
            <RotateCw className="w-4 h-4" /> Try again
          </Button>
          <Button onClick={this.handleHome} className="gap-2">
            <Home className="w-4 h-4" /> Go home
          </Button>
        </div>
      </div>
    );
  }
}

export function RouteErrorBoundary(props: Omit<Props, "resetKey">) {
  const [location] = useLocation();
  return <RouteErrorBoundaryInner {...props} resetKey={location} />;
}
