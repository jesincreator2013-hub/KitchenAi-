import React from 'react';
import { safeStorage } from '../utils/safeStorage';
import { toSafeErrorMessage } from '../utils/formSecurity';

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
    const safeMsg = toSafeErrorMessage(
      error,
      'An unexpected error occurred while displaying this page.'
    );
    const shortMsg = safeMsg.length > 180 ? `${safeMsg.slice(0, 177)}...` : safeMsg;
    return { hasError: true, message: shortMsg };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const label = this.props.sectionName || 'KitchenAI';
    console.error(`[ErrorBoundary:${label}]`, error, info.componentStack);
  }

  handleReloadPage = (): void => {
    try {
      window.location.reload();
    } catch {
      this.setState({ hasError: false, message: '' });
    }
  };

  handleBackToHome = (): void => {
    this.setState({ hasError: false, message: '' });
    if (this.props.onReset) {
      try {
        this.props.onReset();
      } catch {
        // Ignore errors from optional reset callback
      }
    }
    try {
      if (window.location.pathname !== '/' || window.location.hash) {
        window.location.assign('/');
      }
    } catch {
      // Ignore navigation errors in restricted frames
    }
  };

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
    this.handleReloadPage();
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
          className="rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] p-4 text-left text-[#1F2937] shadow-xs"
        >
          <p className="text-sm font-bold text-[#1F2937]">
            Something went wrong in {section}
          </p>
          <p className="mt-1 break-words text-xs text-[#5C6573]">
            {this.state.message || 'Please try reloading this section.'}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={this.handleReloadSection}
              className="rounded-xl bg-[#1B7A43] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#156336]"
            >
              Reload Page
            </button>
            <button
              type="button"
              onClick={this.handleBackToHome}
              className="rounded-xl border border-[#EFE6D5] bg-white px-3 py-1.5 text-xs font-bold text-[#1F2937] hover:border-[#1B7A43]"
            >
              Back to Home
            </button>
          </div>
        </div>
      );
    }

    return (
      <div
        role="alert"
        className="flex min-h-screen w-full items-center justify-center bg-[#FFF8EE] p-6"
      >
        <div className="w-full max-w-md rounded-3xl border border-[#EFE6D5] bg-white p-7 text-center shadow-xs">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FEF3C7] text-lg font-bold text-[#92400E]">
            !
          </div>
          <h1 className="font-display text-xl font-bold text-[#1F2937]">
            Something went wrong
          </h1>
          <p className="mt-2 break-words rounded-xl bg-[#FFF8EE] px-3.5 py-2.5 text-xs text-[#5C6573]">
            {this.state.message || 'An unexpected error occurred while displaying this page.'}
          </p>
          <div className="mt-5 flex flex-col gap-2.5 sm:flex-row sm:justify-center">
            <button
              type="button"
              onClick={this.handleReloadPage}
              className="rounded-xl bg-[#1B7A43] px-5 py-2.5 text-sm font-bold text-white transition hover:bg-[#156336] min-h-[44px]"
            >
              Reload Page
            </button>
            <button
              type="button"
              onClick={this.handleBackToHome}
              className="rounded-xl border border-[#EFE6D5] bg-white px-5 py-2.5 text-sm font-bold text-[#1F2937] transition hover:border-[#1B7A43] min-h-[44px]"
            >
              Back to Home
            </button>
          </div>
          <button
            type="button"
            onClick={this.handleResetCacheAndReload}
            className="mt-4 text-[11px] font-semibold text-[#5C6573] underline hover:text-[#1F2937]"
          >
            Reset local cache &amp; reload
          </button>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
