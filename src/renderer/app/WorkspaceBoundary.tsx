import { Component, type ErrorInfo, type ReactNode } from 'react';

export class WorkspaceBoundary extends Component<
  { children: ReactNode },
  { error: string | null }
> {
  state: { error: string | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return {
      error:
        (error instanceof Error ? error.message.trim() : '') ||
        'The workspace could not be rendered.',
    };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('BirdSQL workspace render error:', error, info.componentStack);
  }

  render() {
    if (this.state.error)
      return (
        <main className="empty-editor-workspace" role="alert">
          <h2>BirdSQL could not open this workspace</h2>
          <p>{this.state.error}</p>
          <button className="subtle-button" onClick={() => window.location.reload()}>
            Reload workspace
          </button>
        </main>
      );
    return this.props.children;
  }
}
