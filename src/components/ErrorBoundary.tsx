import React from 'react';
import { safeStorage } from '../utils/safeStorage';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  sectionName?: string;
  compact?: boolean;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    const raw = error?.message || 'Unexpected rendering error.';
    const shortMsg = raw.length > 180 ? `${raw.slice(0, 177)}...` : raw;
    return { hasError: true, message: shortMsg };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const label = this.props.sectionName || 'KitchenAI';
    console.error(`[ErrorBoundary:${label}]`, error, info.componentStack);
  }

  handleReloadSection = (): void => {
    this.setState({ hasError: false, message: '' });
    if (this.props.onReset) {
      try {
        this.props.onReset();
      } catch {
        // Ignore errors from optional reset callback
      }
    }
  };

  handleResetCacheAndReload = (): void => {
    safeStorage.clearKitchenCaches();
    try {
      window.location.reload();
    } catch {
      this.setState({ hasError: false, message: '' });
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const section = this.props.sectionName || 'This section';

    if (this.props.compact) {
      return (
        <div
          role="alert"
          className="rounded-2xl border border-amber-200 bg-amber-50/90 p-4 text-left text-stone-800 shadow-sm"
        >
          <p className="text-sm font-semibold text-stone-900">
            {section} ran into a problem
          </p>
          <p className="mt-1 break-words text-xs text-stone-600">
            {this.state.message || 'Please try reloading this section.'}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={this.handleReloadSection}
              className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-800"
            >
              Reload Section
            </button>
            <button
              type="button"
              onClick={this.handleResetCacheAndReload}
              className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
            >
              Reset Local Cache &amp; Reload
            </button>
          </div>
        </div>
      );
    }

    return (
      <div
        role="alert"
        className="flex min-h-[260px] w-full items-center justify-center bg-[#faf7f2] p-6"
      >
        <div className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-6 text-center shadow-sm">
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-amber-100 text-lg font-bold text-amber-800">
            !
          </div>
          <h2 className="text-lg font-semibold text-stone-900">
            {section} ran into a problem
          </h2>
          <p className="mt-2 break-words rounded-lg bg-stone-50 px-3 py-2 text-xs text-stone-600">
            {this.state.message || 'An unexpected error occurred while displaying this view.'}
          </p>
          <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-center">
            <button
              type="button"
              onClick={this.handleReloadSection}
              className="rounded-xl bg-stone-900 px-4 py-2 text-sm font-medium text-white hover:bg-stone-800"
            >
              Reload Section
            </button>
            <button
              type="button"
              onClick={this.handleResetCacheAndReload}
              className="rounded-xl border border-stone-300 bg-white px-4 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50"
            >
              Reset Local Cache &amp; Reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
